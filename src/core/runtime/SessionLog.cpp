#include "runtime/SessionLog.h"

#include "fs/FileSystem.h"
#include "runtime/AppDataDir.h"

#include <algorithm>

namespace magerie {
namespace SessionLog {

namespace {

bool IsRunLog(const std::string& name) {
    const std::string ext = ".log";
    if (name.size() <= ext.size() || name.compare(name.size() - ext.size(), ext.size(), ext) != 0) return false;
    for (size_t i = 0; i < name.size() - ext.size(); i++) {
        if (name[i] < '0' || name[i] > '9') return false;
    }
    return true;
}

} // namespace

std::string Dir(IFileSystem& fs) {
    const std::string root = AppData::SessionRoot(fs);
    return root.empty() ? std::string{} : fs.Join({root, "logs"});
}

std::string FileName(unsigned long pid) {
    return std::to_string(pid) + ".log";
}

std::vector<std::string> ToPrune(std::vector<File> files, size_t keep, uint64_t maxTotalBytes) {
    files.erase(std::remove_if(files.begin(), files.end(), [](const File& f) { return !IsRunLog(f.name); }),
                files.end());
    std::stable_sort(files.begin(), files.end(),
                     [](const File& a, const File& b) { return a.modified > b.modified; });
    const size_t earlierKept = keep > 0 ? keep - 1 : 0;   // the new run is the last of `keep`
    std::vector<std::string> prune;
    size_t kept = 0;
    uint64_t total = 0;
    for (const File& f : files) {
        if (kept < earlierKept && total + f.size <= maxTotalBytes) {
            kept++;
            total += f.size;
        } else {
            prune.push_back(f.name);
        }
    }
    return prune;
}

} // namespace SessionLog
} // namespace magerie
