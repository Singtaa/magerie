#include "fs/LongPath.h"

#ifdef _WIN32
#include "os/WinString.h"
#include <windows.h>
#include <algorithm>
#endif

namespace magerie {

#ifdef _WIN32

namespace {

// CreateDirectoryW's limit (MAX_PATH less an 8.3 name); the other calls take 259.
constexpr size_t kShortMax = MAX_PATH - 12;

// \\?\ or \\.\ already.
bool IsDevicePath(const std::wstring& p) {
    return p.size() >= 4 && p[0] == L'\\' && p[1] == L'\\' && (p[2] == L'?' || p[2] == L'.') && p[3] == L'\\';
}

bool IsAbsolute(const std::wstring& p) {
    return (p.size() >= 3 && p[1] == L':' && p[2] == L'\\') || (p.size() >= 2 && p[0] == L'\\' && p[1] == L'\\');
}

} // namespace

std::wstring OsWidePath(const std::string& utf8) {
    std::wstring wide = os::Utf8ToWide(utf8);
    std::replace(wide.begin(), wide.end(), L'/', L'\\');
    if (IsDevicePath(wide) || (IsAbsolute(wide) && wide.size() < kShortMax)) return wide;
    const DWORD n = GetFullPathNameW(wide.c_str(), 0, nullptr, nullptr);
    if (n == 0) return wide;
    std::wstring full(n, L'\0');
    const DWORD got = GetFullPathNameW(wide.c_str(), n, full.data(), nullptr);
    if (got == 0 || got >= n) return wide;
    full.resize(got);
    if (full.size() < kShortMax) return wide;
    if (full.rfind(L"\\\\", 0) == 0) return L"\\\\?\\UNC\\" + full.substr(2);
    return L"\\\\?\\" + full;
}

std::string OsPath(const std::string& utf8) {
    const std::wstring wide = OsWidePath(utf8);
    if (!IsDevicePath(wide) || IsDevicePath(os::Utf8ToWide(utf8))) return utf8;
    return os::WideToUtf8(wide);
}

std::filesystem::path OsFsPath(const std::string& utf8) {
    return std::filesystem::path(OsWidePath(utf8));
}

#else

std::string OsPath(const std::string& utf8) {
    return utf8;
}

std::filesystem::path OsFsPath(const std::string& utf8) {
    return std::filesystem::path(std::u8string(reinterpret_cast<const char8_t*>(utf8.data()), utf8.size()));
}

#endif

} // namespace magerie
