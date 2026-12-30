#include "settings/Settings.h"

#include "fs/FileSystem.h"
#include "runtime/AppDataDir.h"
#include "json/Json.h"

#include <algorithm>
#include <cstdio>
#include <iomanip>
#include <mutex>
#include <set>
#include <sstream>
#include <unordered_set>

namespace magerie {

namespace {

// JSON helpers
//
// The persisted shape is a flat top-level object whose values are
// opaque JSON. The core reader (core/json, #819) checks the whole file
// and hands back each value's raw text, and the same shape is emitted on
// write.

void JsonEscapeString(std::ostringstream& os, const std::string& s) {
    os << '"';
    for (char c : s) {
        switch (c) {
            case '"':  os << "\\\""; break;
            case '\\': os << "\\\\"; break;
            case '\b': os << "\\b";  break;
            case '\f': os << "\\f";  break;
            case '\n': os << "\\n";  break;
            case '\r': os << "\\r";  break;
            case '\t': os << "\\t";  break;
            default:
                if (static_cast<unsigned char>(c) < 0x20) {
                    os << "\\u" << std::hex << std::setw(4) << std::setfill('0')
                       << static_cast<int>(static_cast<unsigned char>(c)) << std::dec;
                } else {
                    os << c;
                }
        }
    }
    os << '"';
}

bool ParseTopLevel(const std::string& src,
                   std::unordered_map<std::string, std::string>& out,
                   json::ParseError& error) {
    std::vector<json::RawMember> members;
    if (!json::ParseObjectMembers(src, members, &error)) return false;
    // A repeated key keeps its last value, as JSON.parse does.
    for (auto& m : members) out[std::move(m.key)] = std::string(m.value);
    return true;
}

// Every stored value must be JSON the reader accepts, or the next Load
// rejects the whole file. JS is the only writer, through JSON.stringify,
// so a refusal is rare: a string cut inside a surrogate pair is the known
// case (stringify writes a lone \uD83D, which the reader rejects).
bool IsStorableValue(const std::string& key, const std::string& jsonValue) {
    json::Value parsed;
    json::ParseError error;
    if (json::Parse(jsonValue, parsed, &error)) return true;
    std::fprintf(stderr, "[settings] not stored: \"%s\" is not valid JSON at byte %zu: %s\n",
                 key.c_str(), error.offset, error.message.c_str());
    return false;
}

std::string SerializeTopLevel(const std::unordered_map<std::string, std::string>& entries) {
    // Sort keys for stable on-disk output. JSON.stringify preserves
    // insertion order; we don't have that, so go alphabetical. The
    // file ends up readable + diffable.
    std::vector<std::string> keys;
    keys.reserve(entries.size());
    for (const auto& [k, _] : entries) keys.push_back(k);
    std::sort(keys.begin(), keys.end());

    std::ostringstream os;
    os << "{\n";
    for (size_t i = 0; i < keys.size(); i++) {
        const auto& k = keys[i];
        os << "  ";
        JsonEscapeString(os, k);
        os << ": ";
        os << entries.at(k);
        if (i + 1 < keys.size()) os << ",";
        os << "\n";
    }
    os << "}\n";
    return os.str();
}

}  // namespace

// Impl

struct Settings::Impl {
    std::string filePath;
    std::unordered_map<std::string, std::string> values;
    mutable std::mutex mu;
};

// Note: not exposed publicly — the impl is heap-only via Create.
Settings::Settings(const std::string& filePath)
    : _impl(std::make_unique<Impl>()) {
    _impl->filePath = filePath;
}

Settings::~Settings() = default;

std::unique_ptr<Settings> Settings::Create(const std::string& filePath) {
    return std::unique_ptr<Settings>(new Settings(filePath));
}

const std::string& Settings::FilePath() const {
    return _impl->filePath;
}

bool Settings::Load() {
    auto& fs = GetFileSystem();
    if (!fs.Exists(_impl->filePath)) return false;
    auto result = fs.ReadFile(_impl->filePath);
    auto* text = std::get_if<std::string>(&result);
    if (!text) return false;

    std::unordered_map<std::string, std::string> parsed;
    json::ParseError error;
    if (!ParseTopLevel(*text, parsed, error)) {
        // Keep the unreadable file: without this the next Save overwrote it
        // with only this session's keys, and every setting in it was lost.
        // Only the latest one is kept.
        const std::string aside = _impl->filePath + ".bad";
        if (fs.Exists(aside)) fs.Delete(aside);
        const bool moved = std::holds_alternative<FSVoid>(fs.Rename(_impl->filePath, aside));
        std::fprintf(stderr, "[settings] %s is not valid JSON at byte %zu (%s); %s\n",
                     _impl->filePath.c_str(), error.offset, error.message.c_str(),
                     moved ? "moved aside to settings.json.bad" : "could not move it aside");
        return false;
    }

    {
        std::lock_guard<std::mutex> lock(_impl->mu);
        _impl->values = std::move(parsed);
    }
    return true;
}

bool Settings::Save() const {
    auto& fs = GetFileSystem();

    // Ensure parent directory exists. Pretty common scenario on first
    // run when ~/.magerie/ doesn't exist yet.
    std::string parent = fs.Dirname(_impl->filePath);
    if (!parent.empty() && !fs.Exists(parent)) {
        auto mk = fs.Mkdir(parent);
        if (!std::holds_alternative<FSVoid>(mk)) return false;
    }

    std::string serialized;
    {
        std::lock_guard<std::mutex> lock(_impl->mu);
        serialized = SerializeTopLevel(_impl->values);
    }

    // Never in place (#871): a kill partway through a plain write left a
    // partial file, and the next launch started with no settings. The update
    // keeps a symlinked settings.json a link and its permissions as they are.
    auto writeResult = fs.UpdateFileAtomic(_impl->filePath, serialized);
    return std::holds_alternative<FSVoid>(writeResult);
}

bool Settings::Flush() const {
    return Save();
}

std::optional<std::string> Settings::Get(const std::string& key) const {
    std::lock_guard<std::mutex> lock(_impl->mu);
    auto it = _impl->values.find(key);
    if (it == _impl->values.end()) return std::nullopt;
    return it->second;
}

bool Settings::Has(const std::string& key) const {
    std::lock_guard<std::mutex> lock(_impl->mu);
    return _impl->values.find(key) != _impl->values.end();
}

std::unordered_map<std::string, std::string> Settings::GetAll() const {
    std::lock_guard<std::mutex> lock(_impl->mu);
    return _impl->values;  // copy under lock
}

void Settings::Set(const std::string& key, const std::string& jsonValue) {
    if (!IsStorableValue(key, jsonValue)) return;
    bool changed = false;
    {
        std::lock_guard<std::mutex> lock(_impl->mu);
        auto it = _impl->values.find(key);
        if (it == _impl->values.end() || it->second != jsonValue) {
            _impl->values[key] = jsonValue;
            changed = true;
        }
    }
    if (changed) NotifyListeners({key});
}

void Settings::SetMany(const std::vector<std::pair<std::string, std::string>>& entries) {
    std::vector<std::string> changed;
    changed.reserve(entries.size());
    {
        std::lock_guard<std::mutex> lock(_impl->mu);
        for (const auto& [k, v] : entries) {
            if (!IsStorableValue(k, v)) continue;
            auto it = _impl->values.find(k);
            if (it == _impl->values.end() || it->second != v) {
                _impl->values[k] = v;
                changed.push_back(k);
            }
        }
    }
    if (!changed.empty()) NotifyListeners(changed);
}

void Settings::Remove(const std::string& key) {
    bool removed = false;
    {
        std::lock_guard<std::mutex> lock(_impl->mu);
        auto it = _impl->values.find(key);
        if (it != _impl->values.end()) {
            _impl->values.erase(it);
            removed = true;
        }
    }
    if (removed) NotifyListeners({key});
}

void Settings::Replace(const std::unordered_map<std::string, std::string>& requested) {
    std::vector<std::string> changed;
    {
        std::lock_guard<std::mutex> lock(_impl->mu);
        // A value that is not storable keeps the key's old value, if any.
        std::unordered_map<std::string, std::string> entries;
        for (const auto& [k, v] : requested) {
            if (IsStorableValue(k, v)) {
                entries[k] = v;
            } else if (auto old = _impl->values.find(k); old != _impl->values.end()) {
                entries[k] = old->second;
            }
        }
        // Dedupe the union of old + new key sets, then keep only the
        // ones whose value actually changed.
        std::unordered_set<std::string> seen;
        for (const auto& [k, _] : _impl->values)   seen.insert(k);
        for (const auto& [k, _] : entries)         seen.insert(k);
        for (const auto& k : seen) {
            auto oldIt = _impl->values.find(k);
            auto newIt = entries.find(k);
            const bool inOld = (oldIt != _impl->values.end());
            const bool inNew = (newIt != entries.end());
            if (inOld && inNew) {
                if (oldIt->second != newIt->second) changed.push_back(k);
            } else {
                changed.push_back(k);
            }
        }
        _impl->values = entries;
    }
    if (!changed.empty()) NotifyListeners(changed);
}

// Change listeners

namespace {
struct Listener {
    std::weak_ptr<void> owner;
    Settings::OnChangeCallback callback;
};
std::mutex g_listenersMu;
std::vector<Listener>& Listeners() {
    static std::vector<Listener> listeners;
    return listeners;
}
bool SameOwner(const std::weak_ptr<void>& a, const std::shared_ptr<void>& b) {
    return !a.owner_before(b) && !b.owner_before(a);
}
}  // namespace

void Settings::AddOnChange(const std::shared_ptr<void>& owner, OnChangeCallback callback) {
    if (!owner) return;
    std::lock_guard<std::mutex> lock(g_listenersMu);
    auto& ls = Listeners();
    ls.erase(std::remove_if(ls.begin(), ls.end(), [&](const Listener& l) {
        return l.owner.expired() || SameOwner(l.owner, owner);
    }), ls.end());
    if (callback) ls.push_back({owner, std::move(callback)});
}

void Settings::RemoveOnChange(const std::shared_ptr<void>& owner) {
    AddOnChange(owner, {});
}

void Settings::NotifyListeners(const std::vector<std::string>& changedKeys) {
    std::vector<std::pair<std::shared_ptr<void>, OnChangeCallback>> live;
    {
        std::lock_guard<std::mutex> lock(g_listenersMu);
        for (const auto& l : Listeners()) {
            if (auto owner = l.owner.lock()) live.emplace_back(std::move(owner), l.callback);
        }
    }
    // Each owner stays alive for its own call.
    for (const auto& [owner, callback] : live) callback(changedKeys);
}

// Singleton

namespace {
std::unique_ptr<Settings>& MutableGlobal() {
    static std::unique_ptr<Settings> instance;
    return instance;
}

std::string DefaultSettingsPath() {
    // ~/.magerie, or ~/.magerie-dev for a dev launch (runtime/AppDataDir.h).
    // Under --test the run's own temp folder: loading sets an unreadable file
    // aside, so no test, bench or fixture run opens the person's, whatever the
    // build.
    auto& fs = GetFileSystem();
    const std::string dir = AppData::ScriptDir(fs);
    if (dir.empty()) return std::string{};
    return fs.Join({dir, "settings.json"});
}
}  // namespace

Settings* GetSettings() {
    auto& global = MutableGlobal();
    if (!global) {
        std::string path = DefaultSettingsPath();
        if (path.empty()) return nullptr;
        global = Settings::Create(path);
        global->Load();
    }
    return global.get();
}

void SetSettings(std::unique_ptr<Settings> instance) {
    MutableGlobal() = std::move(instance);
}

}  // namespace magerie
