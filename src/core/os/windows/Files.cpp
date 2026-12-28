#include "os/Files.h"
#include "os/WinString.h"

#include <cstdio>
#include <cstdlib>
#include <ctime>
#include <fcntl.h>
#include <fstream>
#include <io.h>
#include <sstream>
#include <windows.h>

namespace magerie::os {

char PathSeparator() { return '\\'; }

std::string JoinPath(const std::string& dir, const std::string& name) {
    if (dir.empty()) return name;
    return dir.back() == '\\' || dir.back() == '/' ? dir + name : dir + "\\" + name;
}

std::vector<std::string> ListFileNames(const std::string& dir) {
    std::vector<std::string> names;
    WIN32_FIND_DATAW data;
    HANDLE h = FindFirstFileW(Utf8ToWide(JoinPath(dir, "*")).c_str(), &data);
    if (h == INVALID_HANDLE_VALUE) return names;
    do {
        if (!(data.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY)) names.push_back(WideToUtf8(data.cFileName));
    } while (FindNextFileW(h, &data));
    FindClose(h);
    return names;
}

bool PathExists(const std::string& path) {
    return GetFileAttributesW(Utf8ToWide(path).c_str()) != INVALID_FILE_ATTRIBUTES;
}

bool ReadFileBytes(const std::string& path, std::string& out) {
    std::ifstream in(Utf8ToWide(path), std::ios::binary);
    if (!in) return false;
    std::ostringstream ss;
    ss << in.rdbuf();
    out = ss.str();
    return true;
}

std::string HomeDir() {
    // The wide environment: getenv's is ANSI, and a profile name outside the
    // code page comes back as '?'.
    const wchar_t* home = _wgetenv(L"USERPROFILE");
    return home ? WideToUtf8(home) : "";
}

bool WriteFileBytes(const std::string& path, const std::string& data) {
    FILE* f = _wfopen(Utf8ToWide(path).c_str(), L"wb");
    if (!f) return false;
    const bool ok = std::fwrite(data.data(), 1, data.size(), f) == data.size();
    return std::fclose(f) == 0 && ok;
}

void RemoveFile(const std::string& path) { _wremove(Utf8ToWide(path).c_str()); }

bool CloneFileAt(const std::string&, const std::string&) { return false; }

bool MakeDir(const std::string& path) {
    CreateDirectoryW(Utf8ToWide(path).c_str(), nullptr);
    const DWORD a = GetFileAttributesW(Utf8ToWide(path).c_str());
    return a != INVALID_FILE_ATTRIBUTES && (a & FILE_ATTRIBUTE_DIRECTORY);
}

std::string TempDir() {
    wchar_t buf[MAX_PATH + 1];
    const DWORD n = GetTempPathW(MAX_PATH + 1, buf);
    std::string dir = n ? WideToUtf8(std::wstring(buf, n)) : "C:\\Windows\\Temp";
    while (!dir.empty() && (dir.back() == '\\' || dir.back() == '/')) dir.pop_back();
    return dir;
}

void RemoveFilesOlderThan(const std::string& dir, long long seconds) {
    const long long cutoff = static_cast<long long>(std::time(nullptr)) - seconds;
    WIN32_FIND_DATAW data;
    HANDLE h = FindFirstFileW(Utf8ToWide(JoinPath(dir, "*")).c_str(), &data);
    if (h == INVALID_HANDLE_VALUE) return;
    do {
        if (data.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) continue;
        ULARGE_INTEGER t;
        t.LowPart = data.ftLastWriteTime.dwLowDateTime;
        t.HighPart = data.ftLastWriteTime.dwHighDateTime;
        const long long unixSeconds = static_cast<long long>(t.QuadPart / 10000000ULL) - 11644473600LL;
        if (unixSeconds < cutoff) _wremove(Utf8ToWide(JoinPath(dir, WideToUtf8(data.cFileName))).c_str());
    } while (FindNextFileW(h, &data));
    FindClose(h);
}

void SetBinaryStdio() {
    _setmode(_fileno(stdin), _O_BINARY);
    _setmode(_fileno(stdout), _O_BINARY);
}

} // namespace magerie::os
