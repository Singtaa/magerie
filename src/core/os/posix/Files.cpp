#include "os/Files.h"

#include <cstdio>
#include <cstdlib>
#include <ctime>
#include <dirent.h>
#include <fstream>
#include <sstream>
#include <sys/stat.h>

#ifdef __APPLE__
#include <sys/clonefile.h>
#endif

namespace magerie::os {

char PathSeparator() { return '/'; }

std::string JoinPath(const std::string& dir, const std::string& name) {
    if (dir.empty()) return name;
    return dir.back() == '/' ? dir + name : dir + "/" + name;
}

std::vector<std::string> ListFileNames(const std::string& dir) {
    std::vector<std::string> names;
    DIR* d = opendir(dir.c_str());
    if (!d) return names;
    while (dirent* e = readdir(d)) {
        struct stat st;
        if (stat(JoinPath(dir, e->d_name).c_str(), &st) == 0 && S_ISREG(st.st_mode)) names.emplace_back(e->d_name);
    }
    closedir(d);
    return names;
}

bool PathExists(const std::string& path) {
    struct stat st;
    return stat(path.c_str(), &st) == 0;
}

bool ReadFileBytes(const std::string& path, std::string& out) {
    std::ifstream in(path, std::ios::binary);
    if (!in) return false;
    std::ostringstream ss;
    ss << in.rdbuf();
    out = ss.str();
    return true;
}

std::string HomeDir() {
    const char* home = std::getenv("HOME");
    return home ? home : "";
}

bool WriteFileBytes(const std::string& path, const std::string& data) {
    FILE* f = std::fopen(path.c_str(), "wb");
    if (!f) return false;
    const bool ok = std::fwrite(data.data(), 1, data.size(), f) == data.size();
    return std::fclose(f) == 0 && ok;
}

void RemoveFile(const std::string& path) { std::remove(path.c_str()); }

bool CloneFileAt(const std::string& from, const std::string& to) {
#ifdef __APPLE__
    return clonefile(from.c_str(), to.c_str(), 0) == 0;
#else
    (void)from;
    (void)to;
    return false;
#endif
}

bool MakeDir(const std::string& path) {
    mkdir(path.c_str(), 0700);
    struct stat st;
    return stat(path.c_str(), &st) == 0 && S_ISDIR(st.st_mode);
}

std::string TempDir() {
    const char* t = std::getenv("TMPDIR");
    std::string dir = t && *t ? t : "/tmp";
    while (dir.size() > 1 && dir.back() == '/') dir.pop_back();
    return dir;
}

void RemoveFilesOlderThan(const std::string& dir, long long seconds) {
    const time_t cutoff = std::time(nullptr) - static_cast<time_t>(seconds);
    for (const std::string& name : ListFileNames(dir)) {
        const std::string p = JoinPath(dir, name);
        struct stat st;
        if (stat(p.c_str(), &st) == 0 && st.st_mtime < cutoff) std::remove(p.c_str());
    }
}

void SetBinaryStdio() {}

} // namespace magerie::os
