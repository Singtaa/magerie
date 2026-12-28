#include "storage/OldCopy.h"

#include "fs/LongPath.h"
#include "os/Files.h"

#include <filesystem>
#include <system_error>

namespace magerie {

namespace fs = std::filesystem;

std::string OldCopyPath(const std::string& path) {
    const size_t slash = path.find_last_of("/\\");
    const size_t dot = path.find_last_of('.');
    const bool hasExtension = dot != std::string::npos && (slash == std::string::npos || dot > slash + 1);
    const size_t name = slash == std::string::npos ? 0 : slash + 1;
    const std::string folder = path.substr(0, name);
    std::string stem = path.substr(name, hasExtension ? dot - name : std::string::npos);
    const std::string extension = hasExtension ? path.substr(dot) : std::string();
    // A name is at most 255 bytes (Windows: 255 UTF-16 units, never more than
    // the bytes): a long one is cut, at a whole character, to fit the longest
    // ending and ".part".
    constexpr size_t kNameBytes = 255 - sizeof(" (old copy 1000).part") + 1;
    if (stem.size() + extension.size() > kNameBytes) {
        size_t end = extension.size() < kNameBytes ? kNameBytes - extension.size() : 0;
        while (end > 0 && (static_cast<unsigned char>(stem[end]) & 0xC0) == 0x80) end--;
        stem.resize(end);
    }
    for (int n = 1; n <= 1000; n++) {
        const std::string candidate = folder + stem + (n == 1 ? " (old copy)" : " (old copy " + std::to_string(n) + ")") + extension;
        std::error_code ec;
        if (fs::symlink_status(OsFsPath(candidate), ec).type() == fs::file_type::not_found) return candidate;
    }
    return "";
}

std::string KeepOldCopy(const std::string& path) {
    const std::string kept = OldCopyPath(path);
    if (kept.empty()) return "";
    if (os::CloneFileAt(path, kept)) return kept;
    // Under another name until it is whole.
    const std::string part = kept + ".part";
    std::error_code ec;
    fs::copy_file(OsFsPath(path), OsFsPath(part), fs::copy_options::overwrite_existing, ec);
    if (!ec) fs::rename(OsFsPath(part), OsFsPath(kept), ec);
    if (!ec) return kept;
    std::error_code ignored;
    fs::remove(OsFsPath(part), ignored);
    return "";
}

} // namespace magerie
