#include "runtime/ProcessCacheDir.h"
#include "os/Process.h"
#include "fs/FileSystem.h"

#include <cctype>
#include <cstdlib>
#include <variant>

namespace magerie {
namespace ProcessCacheDir {

void PruneDead(IFileSystem& fs, const std::string& parent, const std::string& prefix) {
    auto listed = fs.ReadDir(parent, ReadDirOptions{});
    if (!std::holds_alternative<std::vector<FileStats>>(listed)) return;
    const long self = os::CurrentProcessId();
    for (const FileStats& e : std::get<std::vector<FileStats>>(listed)) {
        const std::string& name = e.name;
        if (!e.isDirectory) continue;
        if (name.size() <= prefix.size() || name.compare(0, prefix.size(), prefix) != 0) continue;
        const std::string digits = name.substr(prefix.size());
        bool numeric = digits.size() <= 10;
        for (char c : digits) numeric = numeric && std::isdigit(static_cast<unsigned char>(c));
        if (!numeric) continue;
        const long pid = std::strtol(digits.c_str(), nullptr, 10);
        if (pid == self || os::IsProcessAlive(pid)) continue;
        fs.DeleteRecursive(fs.Join({parent, name}));
    }
}

std::string For(const std::string& base, const std::string& name) {
    if (base.empty() || name.empty() || name == "." || name == "..") return "";
    if (name.find_first_of("/\\:") != std::string::npos) return "";
    IFileSystem& fs = GetFileSystem();
    const std::string parent = fs.Join({base, name});
    PruneDead(fs, parent, "");
    const std::string mine = fs.Join({parent, std::to_string(os::CurrentProcessId())});
    if (std::holds_alternative<FSError>(fs.Mkdir(mine))) return "";
    return mine;
}

} // namespace ProcessCacheDir
} // namespace magerie
