#include "video/ProxyCache.h"

#include "fs/LongPath.h"
#include "storage/BlobStore.h"
#include "storage/Sha256.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <filesystem>
#include <fstream>
#include <mutex>
#include <set>
#include <sstream>
#include <system_error>
#include <thread>
#include <unordered_set>

namespace magerie {
namespace proxycache {

namespace {

namespace fs = std::filesystem;

constexpr uint64_t kSample = 1ull << 20;          // one sampled MiB
constexpr uint64_t kAlign = 4096;
constexpr size_t kHexChars = 32;                  // 128 bits of the digest
constexpr auto kStrayAge = std::chrono::hours(1);

struct SourceStat {
    uint64_t size = 0;
    long long mtimeSec = 0;
};

bool StatSource(const std::string& path, SourceStat& out) {
    if (path.empty()) return false;
    std::error_code ec;
    const fs::path p = OsFsPath(path);
    if (!fs::is_regular_file(p, ec) || ec) return false;
    const uintmax_t size = fs::file_size(p, ec);
    if (ec) return false;
    const auto t = fs::last_write_time(p, ec);
    if (ec) return false;
    out.size = (uint64_t)size;
    out.mtimeSec = (long long)std::chrono::duration_cast<std::chrono::seconds>(t.time_since_epoch()).count();
    return true;
}

// Size and time from a key's clear prefix.
bool ParseKey(const std::string& key, uint64_t& size, long long& mtimeSec) {
    const size_t first = key.find('-');
    const size_t last = key.rfind('-');
    if (first == std::string::npos || last == first || first == 0) return false;
    if (key.size() - last - 1 != kHexChars) return false;
    for (size_t i = last + 1; i < key.size(); ++i) {
        const char c = key[i];
        if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return false;
    }
    const std::string sizeText = key.substr(0, first);
    const std::string timeText = key.substr(first + 1, last - first - 1);
    if (timeText.empty()) return false;
    for (char c : sizeText) if (c < '0' || c > '9') return false;
    for (size_t i = 0; i < timeText.size(); ++i) {
        const char c = timeText[i];
        if (!((c >= '0' && c <= '9') || (i == 0 && c == '-' && timeText.size() > 1))) return false;
    }
    try {
        size = std::stoull(sizeText);
        mtimeSec = std::stoll(timeText);
    } catch (...) {
        return false;
    }
    return true;
}

std::string Utf8Name(const fs::path& p) {
    const auto u8 = p.filename().u8string();
    return std::string(reinterpret_cast<const char*>(u8.data()), u8.size());
}

bool EndsWith(const std::string& s, const std::string& suffix) {
    return s.size() >= suffix.size() && s.compare(s.size() - suffix.size(), suffix.size(), suffix) == 0;
}

bool IsLowerHex(const std::string& s, size_t from) {
    for (size_t i = from; i < s.size(); ++i) {
        const char c = s[i];
        if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return false;
    }
    return true;
}

constexpr size_t kShaHexChars = 64;

// Proxies carried inside a document (Adopt) were made by it.
constexpr int kFirstRecipe = 1;
std::atomic<int> s_engineRecipe{kFirstRecipe};
std::atomic<int> s_recipeForTests{0};

bool IsEmbeddedKey(const std::string& key) {
    return key.size() == 2 + kShaHexChars && key.compare(0, 2, "e-") == 0 && IsLowerHex(key, 2);
}

// Joined by std::filesystem, so the platform's separator; no long-path form
// (OsFsPath) in a path handed back to JS.
std::string FileForKey(const std::string& dir, const std::string& key, int recipe) {
    const bool plain = recipe <= kFirstRecipe || IsEmbeddedKey(key);
    const std::string name = key + (plain ? "" : ".r" + std::to_string(recipe)) + ".mp4";
    if (dir.empty()) return name;
    const fs::path joined = fs::path(std::u8string(reinterpret_cast<const char8_t*>(dir.data()), dir.size()))
                          / fs::path(std::u8string(reinterpret_cast<const char8_t*>(name.data()), name.size()));
    const auto u8 = joined.u8string();
    return std::string(reinterpret_cast<const char*>(u8.data()), u8.size());
}

bool IsFile(const std::string& path) {
    std::error_code ec;
    return fs::is_regular_file(OsFsPath(path), ec) && !ec;
}

} // namespace

int ProxyRecipe() {
    const int forTests = s_recipeForTests.load();
    return forTests > 0 ? forTests : s_engineRecipe.load();
}

void SetProxyRecipe(int recipe) { s_engineRecipe.store(recipe); }

void SetProxyRecipeForTests(int recipe) { s_recipeForTests.store(recipe); }

int ClampHeight(int h) {
    if (h <= 0) h = 540;
    if (h < 144) h = 144;
    if (h > 2160) h = 2160;
    return h;
}

std::string KeyForSource(const std::string& sourcePath, int targetHeight) {
    SourceStat st;
    if (!StatSource(sourcePath, st)) return "";
    std::ifstream in(OsFsPath(sourcePath), std::ios::binary);
    if (!in) return "";

    Sha256 hash;
    // Never the recipe (ProxyRecipe): saved documents hold these keys.
    const std::string head = std::string("magerie-proxy|r1")
                           + "|h" + std::to_string(ClampHeight(targetHeight))
                           + "|s" + std::to_string(st.size) + "|";
    hash.Update(head.data(), head.size());

    // Small sources are read whole; larger ones at four fixed points.
    std::vector<uint64_t> offsets;
    if (st.size <= 4 * kSample) {
        for (uint64_t off = 0; off < st.size; off += kSample) offsets.push_back(off);
    } else {
        const uint64_t last = st.size - kSample;
        offsets = {
            0,
            ((last / 2) / kAlign) * kAlign,
            last,
            ((uint64_t)((double)st.size * 0.618) / kAlign) * kAlign,
        };
    }
    std::vector<char> buf(kSample);
    for (uint64_t off : offsets) {
        const uint64_t want = std::min<uint64_t>(kSample, st.size - std::min(off, st.size));
        in.clear();
        in.seekg((std::streamoff)off);
        in.read(buf.data(), (std::streamsize)want);
        if ((uint64_t)in.gcount() != want) return "";
        hash.Update(buf.data(), (size_t)want);
    }
    hash.Finalize();
    return std::to_string(st.size) + "-" + std::to_string(st.mtimeSec) + "-" + hash.HexDigest().substr(0, kHexChars);
}

bool IsKey(const std::string& key) {
    uint64_t size = 0;
    long long mtime = 0;
    return IsEmbeddedKey(key) || ParseKey(key, size, mtime);
}

std::string EmbeddedKey(const std::string& sha256Hex) {
    const std::string key = "e-" + sha256Hex;
    return IsEmbeddedKey(key) ? key : "";
}

std::string PathForKey(const std::string& dir, const std::string& key) {
    return FileForKey(dir, key, ProxyRecipe());
}

std::string KeyOfFile(const std::string& path) {
    const size_t slash = path.find_last_of("/\\");
    const std::string name = slash == std::string::npos ? path : path.substr(slash + 1);
    if (!EndsWith(name, ".mp4")) return "";
    const std::string stem = name.substr(0, name.size() - 4);
    if (IsKey(stem)) return stem;
    const size_t mark = stem.rfind(".r");
    if (mark == std::string::npos || mark + 2 == stem.size()) return "";
    for (size_t i = mark + 2; i < stem.size(); ++i) if (stem[i] < '0' || stem[i] > '9') return "";
    const std::string key = stem.substr(0, mark);
    return IsKey(key) && !IsEmbeddedKey(key) ? key : "";
}

std::string Find(const std::string& dir, const std::string& key, const std::string& sourcePath) {
    uint64_t size = 0;
    long long mtime = 0;
    if (dir.empty()) return "";
    int recipe = ProxyRecipe();
    std::string path = FileForKey(dir, key, recipe);
    // An embedded video's key is its content: nothing to go stale against.
    if (!IsEmbeddedKey(key)) {
        if (!ParseKey(key, size, mtime)) return "";
        SourceStat st;
        const bool sourceHere = StatSource(sourcePath, st);
        if (sourceHere && (st.size != size || st.mtimeSec != mtime)) {
            const std::string held = KeyOfFile(sourcePath);
            if (!IsEmbeddedKey(held) || sourcePath != PathForKey(dir, held)) return "";
        }
        // Without its source an older recipe's file may be the only copy.
        while (!sourceHere && recipe > kFirstRecipe && !IsFile(path)) path = FileForKey(dir, key, --recipe);
    }
    if (!IsFile(path)) return "";
    std::error_code ec;
    const fs::path p = OsFsPath(path);

    static std::mutex s_mutex;
    static std::unordered_set<std::string> s_touched;
    bool touch = false;
    {
        std::lock_guard<std::mutex> lock(s_mutex);
        touch = s_touched.insert(path).second;
    }
    if (touch) fs::last_write_time(p, fs::file_time_type::clock::now(), ec);
    return path;
}

TrimResult Trim(const std::string& dir, uint64_t capBytes, const std::vector<std::string>& keep) {
    TrimResult result;
    if (dir.empty()) return result;
    struct Entry {
        fs::path path;
        std::string key;
        uint64_t size;
        fs::file_time_type used;
    };
    std::vector<Entry> entries;
    const std::set<std::string> keepSet(keep.begin(), keep.end());
    const auto now = fs::file_time_type::clock::now();

    std::error_code ec;
    for (fs::directory_iterator it(OsFsPath(dir), ec), end; !ec && it != end; it.increment(ec)) {
        std::error_code fec;
        if (!it->is_regular_file(fec) || fec) continue;
        const std::string name = Utf8Name(it->path());
        const uint64_t size = (uint64_t)it->file_size(fec);
        if (fec) continue;
        const auto used = it->last_write_time(fec);
        if (fec) continue;
        const std::string key = KeyOfFile(name);
        if (!key.empty()) {
            entries.push_back({it->path(), key, size, used});
            continue;
        }
        // Not a finished proxy: a job's temp or an older build's name.
        if (now - used > kStrayAge) {
            std::error_code rec;
            if (fs::remove(it->path(), rec)) {
                result.removedFiles++;
                result.removedBytes += size;
            }
        }
    }

    uint64_t total = 0;
    for (const Entry& e : entries) total += e.size;
    std::sort(entries.begin(), entries.end(), [](const Entry& a, const Entry& b) { return a.used < b.used; });
    for (const Entry& e : entries) {
        if (total <= capBytes) break;
        if (keepSet.count(e.key)) continue;
        std::error_code rec;
        if (fs::remove(e.path, rec)) {
            total -= e.size;
            result.removedFiles++;
            result.removedBytes += e.size;
        }
    }
    result.keptBytes = total;
    return result;
}

std::string Adopt(const std::string& dir, const std::string& key, const std::string& fromPath) {
    if (dir.empty() || !IsKey(key) || fromPath.empty()) return "";
    const std::string dest = FileForKey(dir, key, kFirstRecipe);
    std::error_code ec;
    fs::create_directories(OsFsPath(dir), ec);
    if (fs::is_regular_file(OsFsPath(dest), ec)) return dest;
    const std::string tmp = dest + ".adopt.tmp";
    ec.clear();
    fs::copy_file(OsFsPath(fromPath), OsFsPath(tmp), fs::copy_options::overwrite_existing, ec);
    if (!ec) fs::rename(OsFsPath(tmp), OsFsPath(dest), ec);
    // A copy may keep the old file's time; the entry is new to the cache.
    if (!ec) {
        std::error_code tec;
        fs::last_write_time(OsFsPath(dest), fs::file_time_type::clock::now(), tec);
    }
    if (ec) {
        std::error_code rec;
        fs::remove(OsFsPath(tmp), rec);
        return "";
    }
    return dest;
}

std::string ExtractEmbedded(const std::string& dir, const std::string& storePath,
                            const std::string& assetId, const std::string& hash) {
    const std::string key = EmbeddedKey(hash);
    if (dir.empty() || key.empty() || storePath.empty() || assetId.empty()) return "";
    if (std::string hit = Find(dir, key, ""); !hit.empty()) return hit;

    std::unique_ptr<BlobStore> store = BlobStore::OpenReadOnly(storePath);
    if (!store) return "";
    const std::optional<AssetMeta> meta = store->GetAsset(assetId);
    if (!meta || meta->hash != hash) return "";

    std::error_code ec;
    fs::create_directories(OsFsPath(dir), ec);
    const std::string dest = PathForKey(dir, key);
    // Two asks for the same bytes may run at once: each writes its own temp,
    // and the second rename replaces the first with the same bytes.
    std::ostringstream tid;
    tid << std::this_thread::get_id();
    const std::string tmp = dest + "." + tid.str() + ".extract.tmp";
    bool ok = false;
    {
        std::ofstream out(OsFsPath(tmp), std::ios::binary | std::ios::trunc);
        if (out) {
            Sha256 sha;
            ok = store->ReadAssetChunks(assetId, [&out, &sha](const uint8_t* data, size_t n) {
                sha.Update(data, n);
                out.write(reinterpret_cast<const char*>(data), (std::streamsize)n);
                return (bool)out;
            });
            out.close();
            if (ok && !out.fail()) {
                sha.Finalize();
                ok = sha.HexDigest() == hash;
            } else {
                ok = false;
            }
        }
    }
    if (ok) {
        ec.clear();
        fs::rename(OsFsPath(tmp), OsFsPath(dest), ec);
        ok = !ec;
    }
    if (!ok) {
        std::error_code rec;
        fs::remove(OsFsPath(tmp), rec);
        return "";
    }
    return dest;
}

} // namespace proxycache
} // namespace magerie
