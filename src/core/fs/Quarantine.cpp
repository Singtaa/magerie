#include "fs/Quarantine.h"

#ifdef __APPLE__

#include <sys/xattr.h>
#include <sys/stat.h>
#include <dirent.h>
#include <cerrno>

namespace magerie {
namespace {

constexpr const char* kQuarantine = "com.apple.quarantine";

// Remove the xattr from a single path entry. A missing attribute is success.
// XATTR_NOFOLLOW: act on a symlink itself rather than its target.
bool RemoveOne(const std::string& path) {
    if (removexattr(path.c_str(), kQuarantine, XATTR_NOFOLLOW) == 0) return true;
    return errno == ENOATTR;
}

bool ClearRecursive(const std::string& path) {
    bool ok = RemoveOne(path);

    struct stat st;
    if (lstat(path.c_str(), &st) != 0) return ok;
    if (!S_ISDIR(st.st_mode)) return ok;

    DIR* dir = opendir(path.c_str());
    if (!dir) return ok;
    struct dirent* entry;
    while ((entry = readdir(dir)) != nullptr) {
        const std::string name = entry->d_name;
        if (name == "." || name == "..") continue;
        if (!ClearRecursive(path + "/" + name)) ok = false;
    }
    closedir(dir);
    return ok;
}

} // namespace

bool ClearQuarantine(const std::string& path) {
    return ClearRecursive(path);
}

} // namespace magerie

#else // non-Apple

namespace magerie {
bool ClearQuarantine(const std::string&) { return true; }
} // namespace magerie

#endif
