// Links, out of WindowsFileSystem.cpp at its size cap. WindowsFileSystem::
// ReadLink: what a symbolic link or a junction names, read from its reparse
// point, so a path policy judges a link that leads nowhere by where it would
// lead. JunctionForTests: a junction, which needs no privilege, so a test of
// a folder link runs on a box without Developer Mode.
#include "platform/windows/WindowsFileSystem.h"
#include "fs/LongPath.h"
#include "os/WinString.h"

#include <windows.h>
#include <winioctl.h>  // FSCTL_GET_REPARSE_POINT, FSCTL_SET_REPARSE_POINT

#include <algorithm>
#include <cstring>
#include <vector>

namespace magerie {

bool JunctionForTests(const std::string& target, const std::string& link) {
    const std::wstring at = OsWidePath(link);
    if (!CreateDirectoryW(at.c_str(), nullptr)) return false;
    HANDLE h = CreateFileW(at.c_str(), GENERIC_WRITE, 0, nullptr, OPEN_EXISTING,
                           FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS, nullptr);
    if (h == INVALID_HANDLE_VALUE) {
        RemoveDirectoryW(at.c_str());
        return false;
    }
    std::wstring print = os::Utf8ToWide(target);
    std::replace(print.begin(), print.end(), L'/', L'\\');
    const std::wstring substitute = L"\\??\\" + print;
    // The mount point's REPARSE_DATA_BUFFER: tag, data length, reserved; the
    // substitute and print names' offsets and lengths (bytes); the names,
    // each ending in a NUL.
    const size_t subBytes = substitute.size() * sizeof(wchar_t);
    const size_t printBytes = print.size() * sizeof(wchar_t);
    const size_t names = subBytes + printBytes + 2 * sizeof(wchar_t);
    std::vector<BYTE> buf(16 + names, 0);
    const auto put16 = [&](size_t offset, size_t value) { const USHORT v = static_cast<USHORT>(value); memcpy(buf.data() + offset, &v, sizeof(v)); };
    const ULONG tag = IO_REPARSE_TAG_MOUNT_POINT;
    memcpy(buf.data(), &tag, sizeof(tag));
    put16(4, 8 + names);
    put16(8, 0);
    put16(10, subBytes);
    put16(12, subBytes + sizeof(wchar_t));
    put16(14, printBytes);
    memcpy(buf.data() + 16, substitute.data(), subBytes);
    memcpy(buf.data() + 16 + subBytes + sizeof(wchar_t), print.data(), printBytes);
    DWORD got = 0;
    const BOOL made = DeviceIoControl(h, FSCTL_SET_REPARSE_POINT, buf.data(), static_cast<DWORD>(buf.size()), nullptr, 0, &got, nullptr);
    CloseHandle(h);
    if (!made) RemoveDirectoryW(at.c_str());
    return made != 0;
}

std::string WindowsFileSystem::ReadLink(const std::string& path) {
    // The link itself, not what it leads to, so one that leads nowhere opens.
    HANDLE h = CreateFileW(OsWidePath(path).c_str(), 0, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr,
                           OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS, nullptr);
    if (h == INVALID_HANDLE_VALUE) return "";
    std::vector<BYTE> buf(MAXIMUM_REPARSE_DATA_BUFFER_SIZE);
    DWORD got = 0;
    const BOOL ok = DeviceIoControl(h, FSCTL_GET_REPARSE_POINT, nullptr, 0, buf.data(), static_cast<DWORD>(buf.size()), &got, nullptr);
    CloseHandle(h);
    if (!ok || got < 16) return "";
    // ntifs.h's REPARSE_DATA_BUFFER, which the user-mode headers leave out:
    // the tag, then the substitute and print names' offsets and lengths
    // (bytes), then a symbolic link's flags; the names follow.
    const auto u16 = [&](size_t at) { USHORT v; memcpy(&v, buf.data() + at, sizeof(v)); return static_cast<size_t>(v); };
    ULONG tag;
    memcpy(&tag, buf.data(), sizeof(tag));
    size_t names;
    if (tag == IO_REPARSE_TAG_SYMLINK) names = 20;
    else if (tag == IO_REPARSE_TAG_MOUNT_POINT) names = 16;
    else return "";
    const auto name = [&](size_t offset, size_t length) -> std::wstring {
        if (length == 0 || names + offset + length > got) return L"";
        return std::wstring(reinterpret_cast<const wchar_t*>(buf.data() + names + offset), length / sizeof(wchar_t));
    };
    std::wstring named = name(u16(12), u16(14));
    if (named.empty()) {
        named = name(u16(8), u16(10));
        if (named.rfind(L"\\??\\UNC\\", 0) == 0) named = L"\\\\" + named.substr(8);
        else if (named.rfind(L"\\??\\", 0) == 0) named = named.substr(4);
    }
    return os::WideToUtf8(named);
}

} // namespace magerie
