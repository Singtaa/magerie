#include "os/CommandPath.h"

#include <cstddef>
#include <vector>

namespace magerie::os {
namespace {

std::vector<std::string> SplitPath(const std::string& path) {
    std::vector<std::string> out;
    size_t start = 0;
    while (true) {
        size_t semi = path.find(';', start);
        out.push_back(path.substr(start, semi == std::string::npos ? std::string::npos : semi - start));
        if (semi == std::string::npos) break;
        start = semi + 1;
    }
    return out;
}

std::string JoinPath(const std::vector<std::string>& parts) {
    std::string out;
    for (size_t i = 0; i < parts.size(); ++i) {
        if (i) out += ';';
        out += parts[i];
    }
    return out;
}

std::string Normal(const std::string& entry, const CommandPathProbe& probe) {
    std::string s = probe.expand ? probe.expand(entry) : entry;
    // Quotes a person may have typed round an entry with spaces.
    if (s.size() >= 2 && s.front() == '"' && s.back() == '"') s = s.substr(1, s.size() - 2);
    for (char& c : s) {
        if (c == '/') c = '\\';
        else if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
    }
    while (s.size() > 1 && s.back() == '\\') s.pop_back();
    return s;
}

bool Blank(const std::string& s) {
    return s.find_first_not_of(" \t") == std::string::npos;
}

} // namespace

bool SamePathEntry(const std::string& a, const std::string& b, const CommandPathProbe& probe) {
    return !Blank(a) && !Blank(b) && Normal(a, probe) == Normal(b, probe);
}

std::optional<std::string> PathAddingCommandDir(const std::string& path, const std::string& dir, const CommandPathProbe& probe) {
    std::vector<std::string> parts = Blank(path) ? std::vector<std::string>{} : SplitPath(path);
    for (const auto& p : parts) {
        if (Blank(p)) continue;
        if (SamePathEntry(p, dir, probe)) return std::nullopt;
        if (probe.holdsCommand && probe.holdsCommand(probe.expand ? probe.expand(p) : p)) return std::nullopt;
    }
    // A trailing ';' would leave an empty entry between the old tail and ours.
    while (!parts.empty() && parts.back().empty()) parts.pop_back();
    parts.push_back(dir);
    return JoinPath(parts);
}

std::optional<std::string> PathRemovingCommandDir(const std::string& path, const std::string& dir, const CommandPathProbe& probe,
                                                  const std::string& recorded) {
    if (Blank(path) || !SamePathEntry(recorded, dir, probe)) return std::nullopt;
    std::vector<std::string> parts = SplitPath(path);
    // The install appends only where no copy stands, so it leaves exactly
    // one. A second exact copy is the person's, and two equal strings cannot
    // be told apart: both stay (round 3).
    size_t copies = 0, at = 0;
    for (size_t i = 0; i < parts.size(); ++i) {
        if (parts[i] == recorded) {
            ++copies;
            at = i;
        }
    }
    if (copies != 1) return std::nullopt;
    parts.erase(parts.begin() + static_cast<std::ptrdiff_t>(at));
    return JoinPath(parts);
}

namespace {

// Read, plan, read again, write (Codex re-review medium 8): a PATH someone
// else wrote between the first read and the write is planned again, never
// written over. nullopt from the plan: leave it. The window left: from the
// second read to the write landing (on Windows, through writePath's own
// look at the value's type and RegSetValueExW), which the registry gives no
// way to close (no compare-and-set on a value).
template <typename Plan>
bool EditPath(const UserPathStore& store, Plan plan, bool* changed) {
    if (changed) *changed = false;
    for (int attempt = 0; attempt < 5; ++attempt) {
        const std::optional<std::string> was = store.readPath();
        if (!was) return false;
        const std::optional<std::string> next = plan(*was);
        if (!next) return true;
        if (store.readPath() != was) continue;
        if (!store.writePath(*next)) return false;
        if (changed) *changed = true;
        return true;
    }
    return false;
}

} // namespace

bool AddCommandDirToPath(const UserPathStore& store, const std::string& dir, const CommandPathProbe& probe, bool* changed) {
    bool wrote = false;
    const bool ok = EditPath(store, [&](const std::string& path) { return PathAddingCommandDir(path, dir, probe); }, &wrote);
    // Magerie appended it: the uninstall's to take back.
    if (wrote) store.writeRecord(dir);
    if (changed) *changed = wrote;
    return ok;
}

bool RemoveCommandDirFromPath(const UserPathStore& store, const std::string& dir, const CommandPathProbe& probe, bool* changed) {
    const std::string recorded = store.readRecord();
    const bool ok = EditPath(store, [&](const std::string& path) { return PathRemovingCommandDir(path, dir, probe, recorded); }, changed);
    // The record is this folder's: done with once its entry is gone (taken
    // now, or by the person). Another folder's uninstall leaves it, and so
    // does one another install saved meanwhile: it is read again, and
    // cleared only while it is still what was read (round 3; the same
    // registry window as above).
    if (ok && !recorded.empty() && SamePathEntry(recorded, dir, probe) && store.readRecord() == recorded) store.writeRecord("");
    return ok;
}

} // namespace magerie::os
