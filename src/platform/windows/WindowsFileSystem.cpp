#include "platform/windows/WindowsFileSystem.h"
#include "fs/LongPath.h"
#include "os/WinString.h"

#ifdef _WIN32

#include <windows.h>
#include <shlobj.h>  // For SHGetKnownFolderPath
#include <sddl.h>    // ConvertStringSecurityDescriptorToSecurityDescriptorW
#include <aclapi.h>  // SetNamedSecurityInfoW
#pragma comment(lib, "advapi32.lib")
#pragma comment(lib, "ntdll.lib")   // RtlGetLastNtStatus
#include <algorithm>
#include <chrono>
#include <cstdio>
#include <initializer_list>
#include <thread>

// The NT status behind the calling thread's last Win32 error (ntdll; no SDK
// header declares it). Read at once after the failing call.
extern "C" __declspec(dllimport) LONG NTAPI RtlGetLastNtStatus();

namespace magerie {

bool HoldFileForTests(const std::string& path, const std::string& share, int releaseAfterMs) {
    DWORD shareMode = 0;
    if (share == "read") shareMode = FILE_SHARE_READ;
    else if (share == "readwrite") shareMode = FILE_SHARE_READ | FILE_SHARE_WRITE;
    else if (share == "readwritedelete") shareMode = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;
    else return false;
    const std::wstring wide = OsWidePath(path);
    if (wide.empty()) return false;
    HANDLE h = CreateFileW(wide.c_str(), GENERIC_READ, shareMode, nullptr,
                           OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h == INVALID_HANDLE_VALUE) return false;
    std::thread([h, releaseAfterMs] {
        Sleep(static_cast<DWORD>(releaseAfterMs < 0 ? 0 : releaseAfterMs));
        CloseHandle(h);
    }).detach();
    return true;
}

bool SymlinkForTests(const std::string& target, const std::string& link) {
    const DWORD a = GetFileAttributesW(OsWidePath(target).c_str());  // a folder's: a directory link (mklink /D)
    const DWORD dir = a != INVALID_FILE_ATTRIBUTES && (a & FILE_ATTRIBUTE_DIRECTORY) ? SYMBOLIC_LINK_FLAG_DIRECTORY : 0;
    return CreateSymbolicLinkW(OsWidePath(link).c_str(), OsWidePath(target).c_str(),
                               SYMBOLIC_LINK_FLAG_ALLOW_UNPRIVILEGED_CREATE | dir) != 0;
}

namespace {
std::atomic<int> gDeleteProbeHoldMs{0};
std::atomic<int> gDeleteProbesHeld{0};
} // namespace

bool HoldDeleteProbesForTests(int ms) {
    gDeleteProbeHoldMs = ms < 0 ? 0 : ms;
    return true;
}

int DeleteProbesHeldForTests() {
    return gDeleteProbesHeld.load();
}

bool DeletePendingForTests(const std::string& path, int releaseAfterMs) {
    const std::wstring wide = OsWidePath(path);
    if (wide.empty()) return false;
    HANDLE h = CreateFileW(wide.c_str(), DELETE, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr,
                           OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h == INVALID_HANDLE_VALUE) return false;
    // FileDispositionInfo, not DeleteFileW: that one deletes POSIX-style on
    // NTFS, which frees the name before the handle closes.
    FILE_DISPOSITION_INFO dispose{TRUE};
    if (!SetFileInformationByHandle(h, FileDispositionInfo, &dispose, sizeof dispose)) {
        CloseHandle(h);
        return false;
    }
    std::thread([h, releaseAfterMs] {
        Sleep(static_cast<DWORD>(releaseAfterMs < 0 ? 0 : releaseAfterMs));
        CloseHandle(h);
    }).detach();
    return true;
}

WindowsFileSystem::WindowsFileSystem() {
    // Create event for waking up watch thread
    _watchThreadWakeEvent = CreateEventW(nullptr, FALSE, FALSE, nullptr);
}

WindowsFileSystem::~WindowsFileSystem() {
    // Stop watch thread
    _watchThreadRunning = false;
    if (_watchThreadWakeEvent) {
        SetEvent(_watchThreadWakeEvent);
    }
    if (_watchThread.joinable()) {
        _watchThread.join();
    }
    if (_watchThreadWakeEvent) {
        CloseHandle(_watchThreadWakeEvent);
    }

    // Clean up all watches (worker thread is already joined above, so the
    // cancel + drain here cannot race a concurrent GetOverlappedResult)
    std::lock_guard<std::mutex> lock(_watchMutex);
    for (auto& [handle, data] : _watches) {
        if (data->batcher) {
            data->batcher->Stop();
        }
        data->active = false;
        CancelAndDrainWatchIO(data.get());
        if (data->directoryHandle) {
            CloseHandle(data->directoryHandle);
        }
        if (data->overlappedEvent) {
            CloseHandle(data->overlappedEvent);
        }
    }
    _watches.clear();
}

// === String Conversion Utilities ===

std::string WindowsFileSystem::NormalizePath(const std::string& path) {
    std::string result = path;
    std::replace(result.begin(), result.end(), '/', '\\');
    return result;
}

FSError WindowsFileSystem::Win32ToFSError(unsigned long error, const std::string& path) {
    FSErrorCode code;
    std::string message;

    switch (error) {
        case ERROR_FILE_NOT_FOUND:
        case ERROR_PATH_NOT_FOUND:
            code = FSErrorCode::NotFound;
            message = "Path not found";
            break;
        case ERROR_ACCESS_DENIED:
            code = FSErrorCode::Permission;
            message = "Access denied";
            break;
        case ERROR_ALREADY_EXISTS:
        case ERROR_FILE_EXISTS:
            code = FSErrorCode::AlreadyExists;
            message = "Already exists";
            break;
        case ERROR_DIR_NOT_EMPTY:
            code = FSErrorCode::NotEmpty;
            message = "Directory not empty";
            break;
        case ERROR_DIRECTORY:
            code = FSErrorCode::IsDirectory;
            message = "Is a directory";
            break;
        case ERROR_INVALID_NAME:
            code = FSErrorCode::InvalidPath;
            message = "Invalid path";
            break;
        default:
            code = FSErrorCode::Unknown;
            message = "Error code: " + std::to_string(error);
            break;
    }

    return FSError{code, message, path};
}

// === Reading ===

bool WindowsFileSystem::Exists(const std::string& path) {
    std::wstring widePath = OsWidePath(path);
    DWORD attrs = GetFileAttributesW(widePath.c_str());
    return attrs != INVALID_FILE_ATTRIBUTES;
}

FSResult<FileStats> WindowsFileSystem::Stat(const std::string& path) {
    std::wstring widePath = OsWidePath(path);

    WIN32_FILE_ATTRIBUTE_DATA attrs;
    if (!GetFileAttributesExW(widePath.c_str(), GetFileExInfoStandard, &attrs)) {
        return Win32ToFSError(GetLastError(), path);
    }

    FileStats stats;
    stats.path = path;
    stats.name = Basename(path);
    stats.isDirectory = (attrs.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0;
    stats.isFile = !stats.isDirectory;
    stats.size = (static_cast<uint64_t>(attrs.nFileSizeHigh) << 32) | attrs.nFileSizeLow;

    // Convert FILETIME to Unix timestamp (ms)
    auto filetimeToMs = [](const FILETIME& ft) -> uint64_t {
        ULARGE_INTEGER ull;
        ull.LowPart = ft.dwLowDateTime;
        ull.HighPart = ft.dwHighDateTime;
        // FILETIME is 100-nanosecond intervals since Jan 1, 1601
        // Unix epoch is Jan 1, 1970 (11644473600 seconds later)
        return (ull.QuadPart / 10000) - 11644473600000ULL;
    };

    stats.createdAt = filetimeToMs(attrs.ftCreationTime);
    stats.modifiedAt = filetimeToMs(attrs.ftLastWriteTime);

    return stats;
}

FSResult<std::vector<FileStats>> WindowsFileSystem::ReadDir(const std::string& path,
                                                             const ReadDirOptions& options) {
    std::string normalizedPath = NormalizePath(path);
    std::wstring searchPath = OsWidePath(normalizedPath + "\\*");

    WIN32_FIND_DATAW findData;
    HANDLE hFind = FindFirstFileW(searchPath.c_str(), &findData);

    if (hFind == INVALID_HANDLE_VALUE) {
        return Win32ToFSError(GetLastError(), path);
    }

    std::vector<FileStats> entries;

    do {
        std::wstring name = findData.cFileName;

        // Skip . and ..
        if (name == L"." || name == L"..") continue;

        std::string utf8Name = os::WideToUtf8(name);

        // Skip hidden files unless requested
        if (!options.includeHidden && (findData.dwFileAttributes & FILE_ATTRIBUTE_HIDDEN)) continue;
        if (!options.includeHidden && !utf8Name.empty() && utf8Name[0] == '.') continue;

        std::string fullPath = Join({normalizedPath, utf8Name});

        FileStats stats;
        stats.path = fullPath;
        stats.name = utf8Name;
        stats.isDirectory = (findData.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0;
        stats.isFile = !stats.isDirectory;
        stats.size = (static_cast<uint64_t>(findData.nFileSizeHigh) << 32) | findData.nFileSizeLow;

        auto filetimeToMs = [](const FILETIME& ft) -> uint64_t {
            ULARGE_INTEGER ull;
            ull.LowPart = ft.dwLowDateTime;
            ull.HighPart = ft.dwHighDateTime;
            return (ull.QuadPart / 10000) - 11644473600000ULL;
        };

        stats.createdAt = filetimeToMs(findData.ftCreationTime);
        stats.modifiedAt = filetimeToMs(findData.ftLastWriteTime);

        entries.push_back(stats);

        // Recurse into directories if requested
        if (options.recursive && stats.isDirectory) {
            int depth = options.maxDepth;
            if (depth != -1) depth--;

            if (depth != 0) {
                ReadDirOptions subOptions = options;
                subOptions.maxDepth = depth;

                auto subResult = ReadDir(fullPath, subOptions);
                if (std::holds_alternative<std::vector<FileStats>>(subResult)) {
                    auto& subEntries = std::get<std::vector<FileStats>>(subResult);
                    entries.insert(entries.end(), subEntries.begin(), subEntries.end());
                }
            }
        }

    } while (FindNextFileW(hFind, &findData));

    FindClose(hFind);

    // Sort: directories first, then alphabetically
    std::sort(entries.begin(), entries.end(), [](const FileStats& a, const FileStats& b) {
        if (a.isDirectory != b.isDirectory) {
            return a.isDirectory > b.isDirectory;
        }
        return a.name < b.name;
    });

    return entries;
}

FSResult<std::string> WindowsFileSystem::ReadFile(const std::string& path) {
    std::wstring widePath = OsWidePath(path);

    // FILE_SHARE_WRITE as well as FILE_SHARE_READ (#663): the share mask says
    // what WE tolerate from other handles, and read-only tolerance means any
    // file somebody currently has open for writing comes back as a sharing
    // violation (ERROR_SHARING_VIOLATION -> code 32) instead of its contents.
    // A log being appended to is the obvious case - reading back
    // magerie_test_output.txt mid-run failed exactly this way. FILE_SHARE_DELETE
    // too (#939): an open asking DELETE access (CreateExclusive's GoneOnServer,
    // which every second claim of an owner file makes; another program's
    // delete or rename) refused the read while it lasted, so a release that
    // reads its owner file first kept it. macOS has no such restriction, so
    // this is also one less platform difference.
    HANDLE hFile = CreateFileW(widePath.c_str(), GENERIC_READ,
                               FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                               nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);

    if (hFile == INVALID_HANDLE_VALUE) {
        return Win32ToFSError(GetLastError(), path);
    }

    LARGE_INTEGER fileSize;
    if (!GetFileSizeEx(hFile, &fileSize)) {
        DWORD err = GetLastError();
        CloseHandle(hFile);
        return Win32ToFSError(err, path);
    }

    std::string content(static_cast<size_t>(fileSize.QuadPart), '\0');
    DWORD bytesRead;
    // ::ReadFile — qualify so MSVC doesn't bind to the WindowsFileSystem::ReadFile member.
    if (!::ReadFile(hFile, &content[0], static_cast<DWORD>(fileSize.QuadPart), &bytesRead, nullptr)) {
        DWORD err = GetLastError();
        CloseHandle(hFile);
        return Win32ToFSError(err, path);
    }

    CloseHandle(hFile);
    content.resize(bytesRead);
    return content;
}

FSResult<std::vector<uint8_t>> WindowsFileSystem::ReadFileBuffer(const std::string& path) {
    std::wstring widePath = OsWidePath(path);

    // Shared as ReadFile's read is (#663, #939).
    HANDLE hFile = CreateFileW(widePath.c_str(), GENERIC_READ,
                               FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                               nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);

    if (hFile == INVALID_HANDLE_VALUE) {
        return Win32ToFSError(GetLastError(), path);
    }

    LARGE_INTEGER fileSize;
    if (!GetFileSizeEx(hFile, &fileSize)) {
        DWORD err = GetLastError();
        CloseHandle(hFile);
        return Win32ToFSError(err, path);
    }

    std::vector<uint8_t> content(static_cast<size_t>(fileSize.QuadPart));
    DWORD bytesRead;
    if (!::ReadFile(hFile, content.data(), static_cast<DWORD>(fileSize.QuadPart), &bytesRead, nullptr)) {
        DWORD err = GetLastError();
        CloseHandle(hFile);
        return Win32ToFSError(err, path);
    }

    CloseHandle(hFile);
    content.resize(bytesRead);
    return content;
}

// === Writing ===

namespace {

// #866: a write another handle's hold blocks is tried again, 1 ms later,
// then 2, 4, ... until it lands or kHeldFileWaitMs (FileSystem.h) has
// passed. Each blocked try is logged. `held` are the errors a holder causes
// for this operation; any other error returns at once. `attempt` returns 0
// or the Win32 error.
template <typename Attempt>
DWORD RetryWhileHeld(const char* what, const std::string& path,
                     std::initializer_list<DWORD> held, Attempt attempt) {
    auto isHeld = [&](DWORD e) { return std::find(held.begin(), held.end(), e) != held.end(); };
    DWORD err = attempt();
    if (err == 0 || !isHeld(err)) return err;
    const auto start = std::chrono::steady_clock::now();
    auto waitedMs = [&] {
        return static_cast<long long>(std::chrono::duration_cast<std::chrono::milliseconds>(
            std::chrono::steady_clock::now() - start).count());
    };
    long long pauseMs = 1;
    for (int tries = 1;; ++tries) {
        const long long waited = waitedMs();
        if (waited >= kHeldFileWaitMs) {
            fprintf(stderr, "[fs] %s %s: still held after %d tries, %lld ms (error %lu); giving up\n",
                    what, path.c_str(), tries, waited, static_cast<unsigned long>(err));
            return err;
        }
        const long long pause = (std::min)(pauseMs, kHeldFileWaitMs - waited);
        fprintf(stderr, "[fs] %s %s: held by another handle (try %d, error %lu); again in %lld ms\n",
                what, path.c_str(), tries, static_cast<unsigned long>(err), pause);
        Sleep(static_cast<DWORD>(pause));
        pauseMs *= 2;
        err = attempt();
        if (err == 0) {
            fprintf(stderr, "[fs] %s %s: landed on try %d, %lld ms after the first\n",
                    what, path.c_str(), tries + 1, waitedMs());
            return 0;
        }
        if (!isHeld(err)) return err;
    }
}

// CREATE_ALWAYS, share 0, waiting out a holder that does not share writes.
DWORD OpenForWrite(const std::wstring& widePath, const std::string& path, HANDLE& h) {
    return RetryWhileHeld("write", path, {ERROR_SHARING_VIOLATION, ERROR_LOCK_VIOLATION}, [&]() -> DWORD {
        h = CreateFileW(widePath.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
        return h == INVALID_HANDLE_VALUE ? GetLastError() : 0;
    });
}

} // namespace

FSResult<FSVoid> WindowsFileSystem::WriteFile(const std::string& path, const std::string& content) {
    // Create parent directories if needed
    std::string parent = Dirname(path);
    if (!parent.empty() && !Exists(parent)) {
        auto result = Mkdir(parent);
        if (std::holds_alternative<FSError>(result)) {
            return std::get<FSError>(result);
        }
    }

    std::wstring widePath = OsWidePath(path);

    HANDLE hFile = INVALID_HANDLE_VALUE;
    if (const DWORD err = OpenForWrite(widePath, path, hFile); err != 0) {
        return Win32ToFSError(err, path);
    }

    // Test seam (InterruptNextWriteForTests): a kill mid-write leaves the
    // destination itself truncated.
    if (const int64_t cut = TakeWriteInterrupt(path); cut >= 0) {
        DWORD partial = 0;
        ::WriteFile(hFile, content.data(),
                    static_cast<DWORD>((std::min)(static_cast<size_t>(cut), content.size())), &partial, nullptr);
        CloseHandle(hFile);
        return FSError{FSErrorCode::Unknown, "Write interrupted (test)", path};
    }

    DWORD bytesWritten;
    if (!::WriteFile(hFile, content.data(), static_cast<DWORD>(content.size()), &bytesWritten, nullptr)) {
        DWORD err = GetLastError();
        CloseHandle(hFile);
        return Win32ToFSError(err, path);
    }

    CloseHandle(hFile);

    if (bytesWritten != content.size()) {
        return FSError{FSErrorCode::Unknown, "Failed to write all data", path};
    }

    return FSVoid{};
}

FSResult<FSVoid> WindowsFileSystem::WriteFileBuffer(const std::string& path,
                                                     const std::vector<uint8_t>& content) {
    // Create parent directories if needed
    std::string parent = Dirname(path);
    if (!parent.empty() && !Exists(parent)) {
        auto result = Mkdir(parent);
        if (std::holds_alternative<FSError>(result)) {
            return std::get<FSError>(result);
        }
    }

    std::wstring widePath = OsWidePath(path);

    HANDLE hFile = INVALID_HANDLE_VALUE;
    if (const DWORD err = OpenForWrite(widePath, path, hFile); err != 0) {
        return Win32ToFSError(err, path);
    }

    DWORD bytesWritten;
    if (!::WriteFile(hFile, content.data(), static_cast<DWORD>(content.size()), &bytesWritten, nullptr)) {
        DWORD err = GetLastError();
        CloseHandle(hFile);
        return Win32ToFSError(err, path);
    }

    CloseHandle(hFile);

    if (bytesWritten != content.size()) {
        return FSError{FSErrorCode::Unknown, "Failed to write all data", path};
    }

    return FSVoid{};
}

FSResult<FSVoid> WindowsFileSystem::Mkdir(const std::string& path) {
    std::string normalizedPath = NormalizePath(path);

    // Create parent directories recursively
    std::string parent = Dirname(normalizedPath);
    // A drive root is its own parent (Dirname): under a drive that is not
    // there, walking up never ended and overflowed the stack.
    if (!parent.empty() && parent != normalizedPath && !Exists(parent)) {
        auto result = Mkdir(parent);
        if (std::holds_alternative<FSError>(result)) {
            return result;
        }
    }

    std::wstring widePath = OsWidePath(normalizedPath);

    if (!CreateDirectoryW(widePath.c_str(), nullptr)) {
        DWORD err = GetLastError();
        if (err == ERROR_ALREADY_EXISTS) {
            // Check if it's actually a directory
            DWORD attrs = GetFileAttributesW(widePath.c_str());
            if (attrs != INVALID_FILE_ATTRIBUTES && (attrs & FILE_ATTRIBUTE_DIRECTORY)) {
                return FSVoid{};
            }
        }
        return Win32ToFSError(err, path);
    }

    return FSVoid{};
}

// === Modifying ===

namespace {

// Owner + SYSTEM full control, protected (no ACEs inherited from the profile
// dir), inherited by anything created inside a directory that carries it. The
// POSIX 0600 / 0700 of the Mac side: `chmod` cannot express it here, and the
// profile dir's inherited ACL is whatever the machine's policy made it.
constexpr wchar_t kOwnerOnlySddl[] = L"D:P(A;OICI;FA;;;OW)(A;OICI;FA;;;SY)";

struct OwnerOnlySecurity {
    PSECURITY_DESCRIPTOR sd = nullptr;
    SECURITY_ATTRIBUTES sa{};
    bool ok = false;
    OwnerOnlySecurity() {
        ok = ConvertStringSecurityDescriptorToSecurityDescriptorW(kOwnerOnlySddl, SDDL_REVISION_1, &sd, nullptr) != 0;
        sa.nLength = sizeof(sa);
        sa.lpSecurityDescriptor = sd;
        sa.bInheritHandle = FALSE;
    }
    ~OwnerOnlySecurity() { if (sd) LocalFree(sd); }
};

// A fresh name beside `target`, in the SAME directory so the final move
// never crosses a volume. CREATE_NEW refuses anything already there (a file,
// or a planted reparse point); `sa` sets the security at creation (null:
// the folder's, inherited). The handle, or INVALID_HANDLE_VALUE with `err`
// (0: no free name).
HANDLE OpenTempBeside(const std::string& target, SECURITY_ATTRIBUTES* sa, std::wstring& wideTmp, DWORD& err) {
    err = 0;
    for (int attempt = 0; attempt < 8; ++attempt) {
        const std::string tmp = target + ".tmp-" + std::to_string(GetCurrentProcessId()) + "-" +
                                std::to_string(GetTickCount64()) + "-" + std::to_string(attempt);
        wideTmp = OsWidePath(tmp);
        HANDLE h = CreateFileW(wideTmp.c_str(), GENERIC_WRITE, 0, sa, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr);
        if (h != INVALID_HANDLE_VALUE) return h;
        if (GetLastError() != ERROR_FILE_EXISTS) { err = GetLastError(); return INVALID_HANDLE_VALUE; }
    }
    return INVALID_HANDLE_VALUE;
}

constexpr DWORD kWriteInterrupted = 0xFFFFFFFF;

// All of `content` into the temp file, flushed to disk and closed: 0, or the
// error with the temp file deleted. The write seam for `path`
// (InterruptNextWriteForTests) stops it partway where a kill before the move
// would, leaving the temp file and the destination as it was:
// kWriteInterrupted.
DWORD FillTemp(HANDLE h, const std::wstring& wideTmp, const std::string& path, const std::string& content) {
    if (const int64_t cut = TakeWriteInterrupt(path); cut >= 0) {
        DWORD partial = 0;
        ::WriteFile(h, content.data(),
                    static_cast<DWORD>((std::min)(static_cast<size_t>(cut), content.size())), &partial, nullptr);
        CloseHandle(h);
        return kWriteInterrupted;
    }
    const char* data = content.data();
    size_t left = content.size();
    while (left > 0) {
        DWORD chunk = static_cast<DWORD>(left > 0x40000000 ? 0x40000000 : left);
        DWORD written = 0;
        if (!::WriteFile(h, data, chunk, &written, nullptr)) {
            const DWORD err = GetLastError();
            CloseHandle(h);
            DeleteFileW(wideTmp.c_str());
            return err;
        }
        data += written;
        left -= written;
    }
    if (!FlushFileBuffers(h)) {
        const DWORD err = GetLastError();
        CloseHandle(h);
        DeleteFileW(wideTmp.c_str());
        return err;
    }
    CloseHandle(h);
    return 0;
}

// The replaced file's access list onto its replacement (#871): a DACL the
// person set on the file itself goes with it. Entries it only inherits from
// the folder are recomputed for the replacement, made in the same folder.
void CopyOwnDacl(const std::wstring& from, const std::wstring& to) {
    PACL dacl = nullptr;
    PSECURITY_DESCRIPTOR sd = nullptr;
    if (GetNamedSecurityInfoW(from.c_str(), SE_FILE_OBJECT, DACL_SECURITY_INFORMATION,
                              nullptr, nullptr, &dacl, nullptr, &sd) != ERROR_SUCCESS) return;
    SECURITY_DESCRIPTOR_CONTROL control = 0;
    DWORD revision = 0;
    GetSecurityDescriptorControl(sd, &control, &revision);
    const SECURITY_INFORMATION info = DACL_SECURITY_INFORMATION |
        ((control & SE_DACL_PROTECTED) ? PROTECTED_DACL_SECURITY_INFORMATION : UNPROTECTED_DACL_SECURITY_INFORMATION);
    SetNamedSecurityInfoW(const_cast<LPWSTR>(to.c_str()), SE_FILE_OBJECT, info, nullptr, nullptr, dacl, nullptr);
    LocalFree(sd);
}

} // namespace

FSResult<AtomicWriteOutcome> WindowsFileSystem::WriteFileAtomic(const std::string& path,
                                                                const std::string& content,
                                                                int /*mode*/, bool exclusive) {
    OwnerOnlySecurity sec;
    if (!sec.ok) return Win32ToFSError(GetLastError(), path);
    std::string target = NormalizePath(path);
    std::wstring wideTarget = OsWidePath(target);

    // The DACL is set at creation, never loosened later.
    std::wstring wideTmp;
    DWORD openErr = 0;
    HANDLE h = OpenTempBeside(target, &sec.sa, wideTmp, openErr);
    if (h == INVALID_HANDLE_VALUE) {
        if (openErr == 0) return FSError{FSErrorCode::Unknown, "No free temp name for an atomic write", path};
        return Win32ToFSError(openErr, path);
    }
    if (const DWORD e = FillTemp(h, wideTmp, path, content); e != 0) {
        if (e == kWriteInterrupted) return FSError{FSErrorCode::Unknown, "Write interrupted (test)", path};
        return Win32ToFSError(e, path);
    }

    // A move within one volume keeps the temp file's own DACL.
    DWORD flags = MOVEFILE_WRITE_THROUGH | (exclusive ? 0 : MOVEFILE_REPLACE_EXISTING);
    // A replace fails while any other handle has the target open, whatever
    // its share mode (#857, #866): wait the holder out.
    const DWORD err = RetryWhileHeld("replace", path,
        {ERROR_ACCESS_DENIED, ERROR_SHARING_VIOLATION, ERROR_LOCK_VIOLATION}, [&]() -> DWORD {
            return MoveFileExW(wideTmp.c_str(), wideTarget.c_str(), flags) ? 0 : GetLastError();
        });
    if (err != 0) {
        DeleteFileW(wideTmp.c_str());
        if (exclusive && (err == ERROR_ALREADY_EXISTS || err == ERROR_FILE_EXISTS)) {
            return AtomicWriteOutcome::Exists;
        }
        return Win32ToFSError(err, path);
    }
    return AtomicWriteOutcome::Written;
}

FSResult<FSVoid> WindowsFileSystem::EnsurePrivateDir(const std::string& path) {
    OwnerOnlySecurity sec;
    if (!sec.ok) return Win32ToFSError(GetLastError(), path);
    std::wstring wide = OsWidePath(path);
    DWORD attrs = GetFileAttributesW(wide.c_str());
    if (attrs == INVALID_FILE_ATTRIBUTES) {
        std::string parent = Dirname(path);
        if (!parent.empty() && !Exists(parent)) {
            auto made = Mkdir(parent);
            if (std::holds_alternative<FSError>(made)) return made;
        }
        if (!CreateDirectoryW(wide.c_str(), &sec.sa) && GetLastError() != ERROR_ALREADY_EXISTS) {
            return Win32ToFSError(GetLastError(), path);
        }
        attrs = GetFileAttributesW(wide.c_str());
        if (attrs == INVALID_FILE_ATTRIBUTES) return Win32ToFSError(GetLastError(), path);
    }
    if (attrs & FILE_ATTRIBUTE_REPARSE_POINT) {
        return FSError{FSErrorCode::Permission, "Refusing a reparse point where a private directory belongs", path};
    }
    if (!(attrs & FILE_ATTRIBUTE_DIRECTORY)) {
        return FSError{FSErrorCode::NotDirectory, "Not a directory", path};
    }
    // Apply the owner-only DACL to an existing directory too (and, through
    // inheritance, to what is already inside it).
    BOOL present = FALSE, defaulted = FALSE;
    PACL dacl = nullptr;
    if (!GetSecurityDescriptorDacl(sec.sd, &present, &dacl, &defaulted) || !present) {
        return Win32ToFSError(GetLastError(), path);
    }
    std::vector<wchar_t> buf(wide.begin(), wide.end());
    buf.push_back(L'\0');
    DWORD rc = SetNamedSecurityInfoW(buf.data(), SE_FILE_OBJECT,
                                     DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                                     nullptr, nullptr, dacl, nullptr);
    if (rc != ERROR_SUCCESS) return Win32ToFSError(rc, path);
    return FSVoid{};
}

// The final path of an existing file or folder, every link followed, without
// the \\?\ (or \\?\UNC\) prefix. Empty when it does not exist or cannot open.
static std::string FinalPathOf(const std::string& normalized) {
    HANDLE real = CreateFileW(OsWidePath(normalized).c_str(), 0, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                              nullptr, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, nullptr);
    if (real == INVALID_HANDLE_VALUE) return "";
    wchar_t buf[4096];
    const DWORD n = GetFinalPathNameByHandleW(real, buf, ARRAYSIZE(buf), FILE_NAME_NORMALIZED | VOLUME_NAME_DOS);
    CloseHandle(real);
    if (n == 0 || n >= ARRAYSIZE(buf)) return "";
    std::wstring finalPath(buf, n);
    if (finalPath.rfind(L"\\\\?\\UNC\\", 0) == 0) finalPath = L"\\\\" + finalPath.substr(8);
    else if (finalPath.rfind(L"\\\\?\\", 0) == 0) finalPath = finalPath.substr(4);
    return os::WideToUtf8(finalPath);
}

FSResult<FSVoid> WindowsFileSystem::UpdateFileAtomic(const std::string& path, const std::string& content) {
    auto r = ReplaceAtomic(path, content, nullptr);
    if (auto* e = std::get_if<FSError>(&r)) return *e;
    return FSVoid{};
}

FSResult<bool> WindowsFileSystem::UpdateFileIfUnchanged(const std::string& path, const std::string& content,
                                                        const FileSnapshot& before) {
    return ReplaceAtomic(path, content, &before);
}

// A file Magerie cannot put back, moved beside `target` to a name never in
// use (.magerie-kept-<pid>-<n>), never deleted: where it is now.
static std::string KeepBeside(const std::string& from, const std::string& target) {
    const std::string stem = target + ".magerie-kept-" + std::to_string(GetCurrentProcessId()) + "-";
    const std::wstring wideFrom = OsWidePath(from);
    for (int n = 0; n < 100; ++n) {
        const std::string name = stem + std::to_string(n);
        if (MoveFileExW(wideFrom.c_str(), OsWidePath(name).c_str(), MOVEFILE_WRITE_THROUGH)) return name;
        const DWORD e = GetLastError();
        if (e != ERROR_ALREADY_EXISTS && e != ERROR_FILE_EXISTS) break;
    }
    return from;
}

static bool Holds(const FSResult<std::string>& read, const std::string& content) {
    return std::holds_alternative<std::string>(read) && std::get<std::string>(read) == content;
}

// Still what the caller read? (Not there counts when it was not there.)
bool WindowsFileSystem::StillAsRead(const std::string& target, const FileSnapshot& before) {
    if (GetFileAttributesW(OsWidePath(target).c_str()) == INVALID_FILE_ATTRIBUTES) {
        const DWORD e = GetLastError();
        return !before.existed && (e == ERROR_FILE_NOT_FOUND || e == ERROR_PATH_NOT_FOUND);
    }
    return before.existed && Holds(ReadFile(target), before.content);
}

// UpdateFileIfUnchanged's replace (Codex re-review high 2). Windows has no
// atomic swap of two names, so: compare before every try (a try a sharing
// holder delays compares again), then ReplaceFileW with a backup name, which
// leaves exactly the file it displaced there; that is compared with what was
// read. A difference is someone's write landing between the last compare
// and the replace: it is put back and the caller redoes its edit (false). A
// file that was not there goes in only while none is (no REPLACE_EXISTING).
// The recovery deletes only Magerie's own bytes or the bytes it read; any
// other write it cannot put back is kept beside, named (round 3). Unseen: a
// writer holding the file open from before the replace, writing into the
// displaced copy until it closes it (fs/README.md).
FSResult<bool> WindowsFileSystem::ReplaceIfUnchanged(const std::string& target, const std::wstring& wideTmp,
                                                     const std::string& content, const FileSnapshot& before,
                                                     const std::string& path) {
    const std::wstring wideTarget = OsWidePath(target);
    const std::string backup = target + ".was-" + std::to_string(GetCurrentProcessId()) + "-" + std::to_string(GetTickCount64());
    const std::wstring wideBackup = OsWidePath(backup);
    bool changed = false;
    bool hookRan = false;
    bool strandedBackup = false;
    const DWORD err = RetryWhileHeld("replace", path,
        {ERROR_ACCESS_DENIED, ERROR_SHARING_VIOLATION, ERROR_LOCK_VIOLATION, ERROR_UNABLE_TO_REMOVE_REPLACED}, [&]() -> DWORD {
            if (!StillAsRead(target, before)) {
                changed = true;
                return 0;
            }
            if (!hookRan) {
                hookRan = true;
                RunBeforeReplaceForTests(target);
            }
            if (!before.existed) {
                return MoveFileExW(wideTmp.c_str(), wideTarget.c_str(), MOVEFILE_WRITE_THROUGH) ? 0 : GetLastError();
            }
            if (ReplaceFileW(wideTarget.c_str(), wideTmp.c_str(), wideBackup.c_str(),
                             REPLACEFILE_IGNORE_MERGE_ERRORS | REPLACEFILE_IGNORE_ACL_ERRORS, nullptr, nullptr)) return 0;
            const DWORD e = GetLastError();
            // The replaced file went to the backup name and ours did not
            // follow: put it back where it was, only while the name is free.
            if (e == ERROR_UNABLE_TO_MOVE_REPLACEMENT_2) strandedBackup = !MoveFileExW(wideBackup.c_str(), wideTarget.c_str(), MOVEFILE_WRITE_THROUGH);
            return e;
        });
    if (changed) {
        DeleteFileW(wideTmp.c_str());
        return false;
    }
    if (err != 0) {
        DeleteFileW(wideTmp.c_str());
        if (strandedBackup) {
            return FSError{FSErrorCode::Unknown, "Replacing the file failed (error " + std::to_string(err)
                + ") and putting it back failed too. Nothing is lost: it is at " + KeepBeside(backup, target) + ".", path};
        }
        if (!before.existed && (err == ERROR_ALREADY_EXISTS || err == ERROR_FILE_EXISTS)) return false;
        return Win32ToFSError(err, path);
    }
    if (!before.existed) return true;
    auto displaced = ReadFile(backup);
    if (std::holds_alternative<std::string>(displaced) && std::get<std::string>(displaced) == before.content) {
        DeleteFileW(wideBackup.c_str());
        return true;
    }
    // Someone's write was in its place: put it back, what stands there now
    // to a name of its own.
    const std::string oursAside = backup + "-ours";
    const std::wstring wideOursAside = OsWidePath(oursAside);
    RunBeforeRestoreForTests(target);
    if (!ReplaceFileW(wideTarget.c_str(), wideBackup.c_str(), wideOursAside.c_str(),
                      REPLACEFILE_IGNORE_MERGE_ERRORS | REPLACEFILE_IGNORE_ACL_ERRORS, nullptr, nullptr)) {
        const DWORD e = GetLastError();
        // ERROR_UNABLE_TO_MOVE_REPLACEMENT_2: the file went to oursAside and
        // the write did not follow; either way both are kept, never deleted.
        std::string where = KeepBeside(backup, target);
        if (Exists(oursAside)) {
            const std::string second = KeepBeside(oursAside, target);
            if (Holds(ReadFile(second), content)) DeleteFileW(OsWidePath(second).c_str());
            else where += " and " + second;
        }
        return FSError{FSErrorCode::Unknown, "A write landed while Magerie replaced the file, and putting it back failed (error "
            + std::to_string(e) + "). Nothing is lost: it is kept at " + where + ".", path};
    }
    if (Holds(ReadFile(oursAside), content)) {
        DeleteFileW(wideOursAside.c_str());
        return false;
    }
    // A second write landed on Magerie's file before the restore: the first
    // stands in the file, the second is kept beside it.
    const std::string kept = KeepBeside(oursAside, target);
    return FSError{FSErrorCode::Unknown, "Two writes landed while Magerie replaced the file. Nothing is lost: one is in the file, the other is kept at "
        + kept + ". Merge them by hand.", path};
}

FSResult<bool> WindowsFileSystem::ReplaceAtomic(const std::string& path, const std::string& content,
                                                const FileSnapshot* before) {
    // The real file: a symlink at `path` stays a link and its target is what
    // is replaced.
    std::string target = NormalizePath(path);
    if (std::string real = FinalPathOf(target); !real.empty()) target = real;
    std::string parent = Dirname(target);
    if (!parent.empty() && !Exists(parent)) {
        auto made = Mkdir(parent);
        if (std::holds_alternative<FSError>(made)) return std::get<FSError>(made);
    }
    const std::wstring wideTarget = OsWidePath(target);

    // Made with the folder's inherited security, as a plain write's new file
    // would be; an access list of the file's own is copied on below.
    std::wstring wideTmp;
    DWORD openErr = 0;
    HANDLE h = OpenTempBeside(target, nullptr, wideTmp, openErr);
    if (h == INVALID_HANDLE_VALUE) {
        if (openErr == 0) return FSError{FSErrorCode::Unknown, "No free temp name for an atomic write", path};
        return Win32ToFSError(openErr, path);
    }
    if (const DWORD e = FillTemp(h, wideTmp, path, content); e != 0) {
        if (e == kWriteInterrupted) return FSError{FSErrorCode::Unknown, "Write interrupted (test)", path};
        return Win32ToFSError(e, path);
    }
    if (GetFileAttributesW(wideTarget.c_str()) != INVALID_FILE_ATTRIBUTES) CopyOwnDacl(wideTarget, wideTmp);

    if (before) return ReplaceIfUnchanged(target, wideTmp, content, *before, path);

    // A replace another handle blocks waits it out (#866).
    const DWORD err = RetryWhileHeld("replace", path,
        {ERROR_ACCESS_DENIED, ERROR_SHARING_VIOLATION, ERROR_LOCK_VIOLATION}, [&]() -> DWORD {
            return MoveFileExW(wideTmp.c_str(), wideTarget.c_str(),
                               MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH) ? 0 : GetLastError();
        });
    if (err != 0) {
        DeleteFileW(wideTmp.c_str());
        return Win32ToFSError(err, path);
    }
    return true;
}

namespace {

// All of `content` through `h` from where it stands: ERROR_SUCCESS, or the error.
DWORD WriteAllTo(HANDLE h, const std::string& content) {
    const char* data = content.data();
    size_t left = content.size();
    while (left > 0) {
        const DWORD chunk = static_cast<DWORD>(std::min<size_t>(left, 1u << 30));
        DWORD written = 0;
        if (!::WriteFile(h, data, chunk, &written, nullptr)) return GetLastError();
        data += written;
        left -= written;
    }
    return ERROR_SUCCESS;
}

// Whether the server says nothing is at `widePath`, past the SMB client's
// cache. After another machine deletes a file on its own disk (the Mac a
// share lives on), the Windows client keeps the deleted name for 9-14 s: a
// CREATE_NEW is refused, and opens, File.Exists and a folder listing still
// find it (even when the create asks for DELETE access). An open asking DELETE
// access reaches the server and comes back not found at once, and after that
// answer the client has forgotten the name: the next CREATE_NEW goes through.
// Measured 2026-10-19 between a Windows box and the Mac's share, OS calls only.
bool GoneOnServer(const std::wstring& widePath) {
    HANDLE h = CreateFileW(widePath.c_str(), DELETE, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                           nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h != INVALID_HANDLE_VALUE) {
        if (const int hold = gDeleteProbeHoldMs.load(); hold > 0) {   // HoldDeleteProbesForTests
            ++gDeleteProbesHeld;
            Sleep(static_cast<DWORD>(hold));
            --gDeleteProbesHeld;
        }
        CloseHandle(h);
        return false;
    }
    const DWORD err = GetLastError();
    return err == ERROR_FILE_NOT_FOUND || err == ERROR_PATH_NOT_FOUND;
}

}  // namespace

FSResult<bool> WindowsFileSystem::CreateExclusive(const std::string& path, const std::string& content, bool hidden) {
    const std::wstring widePath = OsWidePath(path);
    // Default security (what the folder gives), so another machine's account
    // can read it; shared so a reader on another machine is never refused.
    auto createNew = [&]() {
        return CreateFileW(widePath.c_str(), GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                           nullptr, CREATE_NEW, hidden ? FILE_ATTRIBUTE_HIDDEN : FILE_ATTRIBUTE_NORMAL, nullptr);
    };
    // A deleted file's name stays delete-pending until the delete's last
    // handle closes, and a create on it is refused with ERROR_ACCESS_DENIED
    // (STATUS_DELETE_PENDING), not FILE_EXISTS (#1117). On NTFS that is the
    // deleter's own close (another window's release); on a volume without
    // POSIX deletes (exFAT, a share) any open handle keeps it. The name is
    // going: refused, so a caller that waits for a release waits it out. A
    // real permission error (a folder this account cannot write) stays one.
    // `err` and the status are read at once, before any other call.
    auto refused = [](DWORD err, LONG status) {
        constexpr LONG kStatusDeletePending = static_cast<LONG>(0xC0000056);
        return err == ERROR_FILE_EXISTS || err == ERROR_ALREADY_EXISTS ||
               (err == ERROR_ACCESS_DENIED && status == kStatusDeletePending);
    };
    HANDLE h = createNew();
    if (h == INVALID_HANDLE_VALUE) {
        DWORD err = GetLastError();
        LONG status = RtlGetLastNtStatus();
        if (!refused(err, status)) return Win32ToFSError(err, path);
        if (err == ERROR_ACCESS_DENIED) return false;   // delete-pending: no probe opens it
        // Refused: there, or a name the SMB client kept after another machine
        // deleted the file. Ask the server; when it says gone, create again
        // (that answer clears the client's name).
        if (!GoneOnServer(widePath)) return false;
        h = createNew();
        if (h == INVALID_HANDLE_VALUE) {
            err = GetLastError();
            status = RtlGetLastNtStatus();
            if (refused(err, status)) return false;
            return Win32ToFSError(err, path);
        }
    }
    const DWORD err = WriteAllTo(h, content);
    CloseHandle(h);
    if (err != ERROR_SUCCESS) {
        DeleteFileW(widePath.c_str());
        return Win32ToFSError(err, path);
    }
    return true;
}

FSResult<FSVoid> WindowsFileSystem::OverwriteInPlace(const std::string& path, const std::string& content, bool create,
                                                     bool hidden) {
    const std::wstring widePath = OsWidePath(path);
    // Opened, not CREATE_ALWAYS: that refuses a hidden file unless the call
    // passes the attribute too (#928). The attribute here is only for a file
    // this makes; one already there keeps its own.
    HANDLE h = CreateFileW(widePath.c_str(), GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                           nullptr, create ? OPEN_ALWAYS : OPEN_EXISTING,
                           hidden ? FILE_ATTRIBUTE_HIDDEN : FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h == INVALID_HANDLE_VALUE) return Win32ToFSError(GetLastError(), path);
    DWORD err = WriteAllTo(h, content);
    if (err == ERROR_SUCCESS && !SetEndOfFile(h)) err = GetLastError();
    CloseHandle(h);
    if (err != ERROR_SUCCESS) return Win32ToFSError(err, path);
    return FSVoid{};
}

FSResult<PublishOutcome> WindowsFileSystem::PublishFile(const std::string& tmpPath, const std::string& finalPath) {
    const std::wstring wideTmp = OsWidePath(tmpPath);
    const std::wstring wideFinal = OsWidePath(finalPath);
    // A folder of that name refuses the replace with ERROR_ACCESS_DENIED, the
    // error a holder gives too, but no wait clears a folder: keep the file
    // beside it at once, and say why.
    const DWORD destAttrs = GetFileAttributesW(wideFinal.c_str());
    const bool folder = destAttrs != INVALID_FILE_ATTRIBUTES && (destAttrs & FILE_ATTRIBUTE_DIRECTORY) != 0;
    // One replace, never a delete first (#872); a holder is waited out (#866).
    const DWORD err = folder ? ERROR_ACCESS_DENIED : RetryWhileHeld("publish", finalPath,
        {ERROR_ACCESS_DENIED, ERROR_SHARING_VIOLATION, ERROR_LOCK_VIOLATION}, [&]() -> DWORD {
            return MoveFileExW(wideTmp.c_str(), wideFinal.c_str(),
                               MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH) ? 0 : GetLastError();
        });
    if (err == 0) return PublishOutcome{finalPath, false};
    if (GetFileAttributesW(wideTmp.c_str()) == INVALID_FILE_ATTRIBUTES) return Win32ToFSError(err, tmpPath);
    char why[64];
    if (folder) snprintf(why, sizeof why, "a folder has that name");
    else snprintf(why, sizeof why, "could not replace it (error %lu)", static_cast<unsigned long>(err));
    // Leave the destination as it is and keep the file beside it.
    for (int n = 2; n < 100; ++n) {
        const std::string aside = KeptAsidePath(finalPath, n);
        if (MoveFileExW(wideTmp.c_str(), OsWidePath(aside).c_str(), MOVEFILE_WRITE_THROUGH)) {
            fprintf(stderr, "[fs] publish %s: %s; kept the file as %s\n", finalPath.c_str(), why, aside.c_str());
            return PublishOutcome{aside, true};
        }
        const DWORD e = GetLastError();
        if (e != ERROR_ALREADY_EXISTS && e != ERROR_FILE_EXISTS) break;
    }
    fprintf(stderr, "[fs] publish %s: %s, and could not keep the file beside it; kept it at %s\n",
            finalPath.c_str(), why, tmpPath.c_str());
    return PublishOutcome{tmpPath, true};
}

FSResult<FSVoid> WindowsFileSystem::Rename(const std::string& oldPath, const std::string& newPath) {
    // Create parent directory of destination if needed
    std::string parent = Dirname(newPath);
    if (!parent.empty() && !Exists(parent)) {
        auto result = Mkdir(parent);
        if (std::holds_alternative<FSError>(result)) {
            return std::get<FSError>(result);
        }
    }

    std::wstring wideOld = OsWidePath(oldPath);
    std::wstring wideNew = OsWidePath(newPath);

    // A file replaces a file at newPath, as POSIX rename does (m148: a take's
    // .part onto its reserved name). A directory takes no replace flag, so it
    // moves as before. COPY_ALLOWED keeps MoveFileW's cross-volume move.
    const DWORD attrs = GetFileAttributesW(wideOld.c_str());
    const bool isDir = attrs != INVALID_FILE_ATTRIBUTES && (attrs & FILE_ATTRIBUTE_DIRECTORY);
    const DWORD flags = isDir ? MOVEFILE_COPY_ALLOWED
                              : MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH | MOVEFILE_COPY_ALLOWED;

    // Moving needs the file shared for delete: a reader that does not (a
    // virus scanner on a file just written, #866) blocks it for a moment.
    const DWORD err = RetryWhileHeld("rename", oldPath,
        {ERROR_ACCESS_DENIED, ERROR_SHARING_VIOLATION, ERROR_LOCK_VIOLATION}, [&]() -> DWORD {
            return MoveFileExW(wideOld.c_str(), wideNew.c_str(), flags) ? 0 : GetLastError();
        });
    if (err != 0) {
        return Win32ToFSError(err, oldPath);
    }

    return FSVoid{};
}

FSResult<FSVoid> WindowsFileSystem::Copy(const std::string& srcPath, const std::string& destPath) {
    auto statResult = Stat(srcPath);
    if (std::holds_alternative<FSError>(statResult)) {
        return std::get<FSError>(statResult);
    }

    auto& stats = std::get<FileStats>(statResult);

    // Create parent directory of destination if needed
    std::string parent = Dirname(destPath);
    if (!parent.empty() && !Exists(parent)) {
        auto result = Mkdir(parent);
        if (std::holds_alternative<FSError>(result)) {
            return std::get<FSError>(result);
        }
    }

    if (stats.isDirectory) {
        return CopyRecursive(srcPath, destPath);
    }

    std::wstring wideSrc = OsWidePath(srcPath);
    std::wstring wideDest = OsWidePath(destPath);

    if (!CopyFileW(wideSrc.c_str(), wideDest.c_str(), FALSE)) {
        return Win32ToFSError(GetLastError(), srcPath);
    }

    return FSVoid{};
}

FSResult<FSVoid> WindowsFileSystem::CopyRecursive(const std::string& src, const std::string& dest) {
    // Create destination directory
    auto mkdirResult = Mkdir(dest);
    if (std::holds_alternative<FSError>(mkdirResult)) {
        return std::get<FSError>(mkdirResult);
    }

    // Read source directory
    auto readResult = ReadDir(src, {.includeHidden = true});
    if (std::holds_alternative<FSError>(readResult)) {
        return std::get<FSError>(readResult);
    }

    auto& entries = std::get<std::vector<FileStats>>(readResult);
    for (const auto& entry : entries) {
        std::string srcChild = Join({src, entry.name});
        std::string destChild = Join({dest, entry.name});

        auto copyResult = Copy(srcChild, destChild);
        if (std::holds_alternative<FSError>(copyResult)) {
            return std::get<FSError>(copyResult);
        }
    }

    return FSVoid{};
}

FSResult<FSVoid> WindowsFileSystem::Delete(const std::string& path) {
    std::wstring widePath = OsWidePath(path);

    DWORD attrs = GetFileAttributesW(widePath.c_str());
    if (attrs == INVALID_FILE_ATTRIBUTES) {
        return Win32ToFSError(GetLastError(), path);
    }

    if (attrs & FILE_ATTRIBUTE_DIRECTORY) {
        if (!RemoveDirectoryW(widePath.c_str())) {
            return Win32ToFSError(GetLastError(), path);
        }
    } else {
        if (!DeleteFileW(widePath.c_str())) {
            return Win32ToFSError(GetLastError(), path);
        }
    }

    return FSVoid{};
}

// A link or junction (a reparse point) is removed, never entered: descending
// a directory link emptied the folder it points at. Delete removes the link
// alone, and GetFileAttributesW reads the link, so a dead one is found too.
FSResult<FSVoid> WindowsFileSystem::DeleteRecursive(const std::string& path) {
    const DWORD attrs = GetFileAttributesW(OsWidePath(path).c_str());
    if (attrs == INVALID_FILE_ATTRIBUTES) return Win32ToFSError(GetLastError(), path);
    if (!(attrs & FILE_ATTRIBUTE_DIRECTORY) || (attrs & FILE_ATTRIBUTE_REPARSE_POINT)) return Delete(path);

    // Delete all children first
    auto readResult = ReadDir(path, {.includeHidden = true});
    if (std::holds_alternative<FSError>(readResult)) {
        return std::get<FSError>(readResult);
    }

    auto& entries = std::get<std::vector<FileStats>>(readResult);
    for (const auto& entry : entries) {
        std::string childPath = Join({path, entry.name});
        auto deleteResult = DeleteRecursive(childPath);
        if (std::holds_alternative<FSError>(deleteResult)) {
            return std::get<FSError>(deleteResult);
        }
    }

    // Now delete the empty directory
    return Delete(path);
}

namespace {
// LockFileEx belongs to the handle: a second handle to the same file, in
// this process or another, cannot take it while this one holds it, and the
// kernel drops it when the handle closes or the process dies. The handle is
// opened non-inheritable (no SECURITY_ATTRIBUTES), so a child process (a
// Terminal node's shell) cannot keep it alive past a crash (#734).
class WindowsFileLock final : public FileLock {
public:
    explicit WindowsFileLock(HANDLE h) : _h(h) {}
    ~WindowsFileLock() override {
        OVERLAPPED ov = {};
        UnlockFileEx(_h, 0, 1, 0, &ov);
        CloseHandle(_h);
    }
private:
    HANDLE _h;
};
}  // namespace

std::unique_ptr<FileLock> WindowsFileSystem::TryLockFile(const std::string& path) {
    std::wstring widePath = OsWidePath(path);
    // Shared read/write/delete: the lock, not the share mode, is the claim,
    // and the owner deletes its dir right after unlocking.
    HANDLE h = CreateFileW(widePath.c_str(), GENERIC_READ | GENERIC_WRITE,
                           FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                           nullptr, OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h == INVALID_HANDLE_VALUE) return nullptr;
    OVERLAPPED ov = {};
    if (!LockFileEx(h, LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, &ov)) {
        CloseHandle(h);
        return nullptr;
    }
    return std::make_unique<WindowsFileLock>(h);
}

// Watching: WindowsFileSystem+Watch.cpp.

// === Path Utilities ===

std::string WindowsFileSystem::Join(const std::vector<std::string>& segments) {
    std::string result;
    for (const auto& seg : segments) {
        if (seg.empty()) continue;

        if (result.empty()) {
            result = seg;
        } else {
            // Remove trailing slashes from result
            while (!result.empty() && (result.back() == '\\' || result.back() == '/')) {
                result.pop_back();
            }
            // Remove leading slashes from segment
            size_t start = 0;
            while (start < seg.size() && (seg[start] == '\\' || seg[start] == '/')) {
                start++;
            }
            if (start < seg.size()) {
                result += '\\';
                result += seg.substr(start);
            }
        }
    }
    return result;
}

std::string WindowsFileSystem::Dirname(const std::string& path) {
    if (path.empty()) return "";

    std::string normalized = NormalizePath(path);

    // Find last non-trailing slash
    size_t end = normalized.size();
    while (end > 0 && normalized[end - 1] == '\\') {
        end--;
    }

    size_t lastSlash = normalized.rfind('\\', end - 1);
    if (lastSlash == std::string::npos) {
        // A bare drive root ("C:\" -> stripped "C:") is its own parent, matching
        // POSIX dirname("/") == "/" and the "\foo" -> "\" case below. Returning
        // "" here made a recursive mkdir walk PAST the drive root and attempt
        // CreateDirectory("C:\") -> ERROR_ACCESS_DENIED (the #417 addon-install /
        // model-download "mkdir failed for C:\" symptom, since js/src/addons
        // mkdirp stops only when dirname(dir) === dir).
        if (end >= 2 && normalized[1] == ':') {
            return normalized.substr(0, 2) + "\\";
        }
        return "";
    }

    // Handle drive letter (e.g., "C:\")
    if (lastSlash == 2 && normalized[1] == ':') {
        return normalized.substr(0, 3);
    }

    // Root child (e.g. "\foo") — dirname is the root "\" itself, matching
    // POSIX `dirname("/foo") == "/"`. Returning "" left callers without a
    // path to ascend from.
    if (lastSlash == 0) {
        return "\\";
    }

    return normalized.substr(0, lastSlash);
}

std::string WindowsFileSystem::Basename(const std::string& path) {
    if (path.empty()) return "";

    std::string normalized = NormalizePath(path);

    // Remove trailing slashes
    size_t end = normalized.size();
    while (end > 0 && normalized[end - 1] == '\\') {
        end--;
    }
    if (end == 0) return "";

    size_t lastSlash = normalized.rfind('\\', end - 1);
    if (lastSlash == std::string::npos) {
        return normalized.substr(0, end);
    }

    return normalized.substr(lastSlash + 1, end - lastSlash - 1);
}

std::string WindowsFileSystem::Extname(const std::string& path) {
    std::string base = Basename(path);
    size_t dot = base.rfind('.');
    if (dot == std::string::npos || dot == 0) {
        return "";
    }
    return base.substr(dot);
}

std::string WindowsFileSystem::Resolve(const std::string& path) {
    if (path.empty()) return "";

    // An existing path follows its links, like the Mac's realpath, so a path
    // policy sees where a link really leads (#1232); a missing one stays lexical.
    if (std::string real = FinalPathOf(NormalizePath(path)); !real.empty()) return real;

    const std::wstring widePath = os::Utf8ToWide(NormalizePath(path).c_str());
    const DWORD n = GetFullPathNameW(widePath.c_str(), 0, nullptr, nullptr);
    if (n == 0) return path;
    std::wstring resolved(n, L'\0');
    const DWORD got = GetFullPathNameW(widePath.c_str(), n, resolved.data(), nullptr);
    if (got == 0 || got >= n) return path;
    resolved.resize(got);
    return os::WideToUtf8(resolved);
}

std::string WindowsFileSystem::HomeDir() const {
    // %USERPROFILE% first, as the Mac reads $HOME first (AppleFileSystem):
    // for a person it IS the profile folder, and setting it gives a launched
    // instance a private ~/.magerie (settings, recents, the agent runtime
    // file), which the Windows golden path relies on. The auth helper already
    // resolves %USERPROFILE% (MCPBindings.cpp), so the two now agree.
    if (const wchar_t* env = _wgetenv(L"USERPROFILE"); env && *env) {
        return os::WideToUtf8(env);
    }
    wchar_t* path = nullptr;
    if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_Profile, 0, nullptr, &path))) {
        std::wstring widePath = path;
        CoTaskMemFree(path);
        return os::WideToUtf8(widePath);
    }
    return "";
}

std::string WindowsFileSystem::TempDir() const {
    wchar_t tempPath[MAX_PATH];
    DWORD len = GetTempPathW(MAX_PATH, tempPath);
    if (len > 0 && len < MAX_PATH) {
        return os::WideToUtf8(tempPath);
    }
    return "";
}

std::string WindowsFileSystem::BundleResourceDir() const {
    // Cached: exe path doesn't change at runtime. Mirrors the
    // ScriptLoader::LoadBundle layout on Windows: bundled resources
    // live at `<exe-dir>\Resources\`, matching the macOS
    // `Magerie.app/Contents/Resources/` shape.
    static std::string cached = []() -> std::string {
        wchar_t exePath[MAX_PATH];
        if (!GetModuleFileNameW(nullptr, exePath, MAX_PATH)) return "";
        std::wstring wpath(exePath);
        size_t lastSlash = wpath.find_last_of(L"\\/");
        if (lastSlash == std::wstring::npos) return "";
        std::wstring exeDir = wpath.substr(0, lastSlash);
        return os::WideToUtf8(exeDir + L"\\Resources");
    }();
    return cached;
}

FSResult<std::vector<uint8_t>> WindowsFileSystem::ReadFileRange(const std::string& path, uint64_t offset, size_t length) {
    const std::wstring wide = OsWidePath(path);
    HANDLE h = CreateFileW(wide.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                           nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h == INVALID_HANDLE_VALUE) return Win32ToFSError(GetLastError(), path);
    std::vector<uint8_t> out(length);
    size_t got = 0;
    LARGE_INTEGER at;
    at.QuadPart = static_cast<LONGLONG>(offset);
    if (!SetFilePointerEx(h, at, nullptr, FILE_BEGIN)) {
        const DWORD err = GetLastError();
        CloseHandle(h);
        return Win32ToFSError(err, path);
    }
    while (got < length) {
        DWORD n = 0;
        const DWORD want = static_cast<DWORD>(std::min<size_t>(length - got, 1u << 30));
        if (!::ReadFile(h, out.data() + got, want, &n, nullptr)) {
            const DWORD err = GetLastError();
            CloseHandle(h);
            return Win32ToFSError(err, path);
        }
        if (n == 0) break;
        got += n;
    }
    CloseHandle(h);
    out.resize(got);
    return out;
}

namespace {

struct CopyProgressContext {
    const std::function<bool(uint64_t, uint64_t)>* progress = nullptr;
    bool stopped = false;
};

DWORD CALLBACK CopyFileDataProgress(LARGE_INTEGER total, LARGE_INTEGER done, LARGE_INTEGER, LARGE_INTEGER,
                                    DWORD, DWORD, HANDLE, HANDLE, LPVOID data) {
    auto* c = static_cast<CopyProgressContext*>(data);
    if (c->progress && *c->progress
        && !(*c->progress)(static_cast<uint64_t>(done.QuadPart), static_cast<uint64_t>(total.QuadPart))) {
        c->stopped = true;
        return PROGRESS_CANCEL;
    }
    return PROGRESS_CONTINUE;
}

} // namespace

FSResult<FSVoid> WindowsFileSystem::CopyFileData(const std::string& srcPath, const std::string& destPath,
                                                 const std::function<bool(uint64_t, uint64_t)>& progress, bool flush) {
    const std::wstring wideSrc = OsWidePath(srcPath);
    const std::wstring wideDest = OsWidePath(destPath);
    CopyProgressContext ctx{&progress, false};
    // Block cloning where the volume has it (ReFS, Dev Drive) is CopyFileEx's own.
    if (!CopyFileExW(wideSrc.c_str(), wideDest.c_str(), &CopyFileDataProgress, &ctx, nullptr, 0)) {
        const DWORD err = GetLastError();
        DeleteFileW(wideDest.c_str());
        if (ctx.stopped || err == ERROR_REQUEST_ABORTED) return FSFailure<FSVoid>(FSErrorCode::Unknown, "Stopped", srcPath);
        return Win32ToFSError(err, srcPath);
    }
    if (flush) {
        HANDLE h = CreateFileW(wideDest.c_str(), GENERIC_WRITE, FILE_SHARE_READ, nullptr, OPEN_EXISTING,
                               FILE_ATTRIBUTE_NORMAL, nullptr);
        if (h == INVALID_HANDLE_VALUE) return Win32ToFSError(GetLastError(), destPath);
        // On a share, FlushFileBuffers asks the server to flush too.
        const BOOL ok = FlushFileBuffers(h);
        const DWORD err = GetLastError();
        CloseHandle(h);
        if (!ok) return Win32ToFSError(err, destPath);
    }
    return FSVoid{};
}

FSResult<FSVoid> WindowsFileSystem::RenameOver(const std::string& tmpPath, const std::string& finalPath) {
    const std::wstring wideTmp = OsWidePath(tmpPath);
    const std::wstring wideFinal = OsWidePath(finalPath);
    // One replace, never a delete first; a holder is waited out (#866). A
    // document another Magerie has open in place on this machine refuses the
    // replace (SQLite opens it without FILE_SHARE_DELETE): that stays an error.
    const DWORD err = RetryWhileHeld("replace", finalPath,
        {ERROR_ACCESS_DENIED, ERROR_SHARING_VIOLATION, ERROR_LOCK_VIOLATION}, [&]() -> DWORD {
            return MoveFileExW(wideTmp.c_str(), wideFinal.c_str(),
                               MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH) ? 0 : GetLastError();
        });
    if (err != 0) return Win32ToFSError(err, finalPath);
    return FSVoid{};
}

VolumeKind WindowsFileSystem::VolumeOf(const std::string& path) {
    const std::string normalized = NormalizePath(path);
    if (volume::IsUncPath(normalized)) return VolumeKind::Network;
    const std::string root = volume::DriveRoot(normalized);
    if (root.empty()) return VolumeKind::Unknown;
    const VolumeKind byDrive = volume::FromDriveType(GetDriveTypeW(OsWidePath(root).c_str()));
    if (byDrive != VolumeKind::Local) return byDrive;
    // A folder on a local drive can still be a symbolic link to a share: ask
    // where the nearest folder that exists really is.
    std::string at = normalized;
    for (int depth = 0; depth < 256 && !at.empty(); depth++) {
        HANDLE h = CreateFileW(OsWidePath(at).c_str(), 0,
                               FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr,
                               OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, nullptr);
        if (h != INVALID_HANDLE_VALUE) {
            wchar_t finalPath[MAX_PATH * 4];
            const DWORD n = GetFinalPathNameByHandleW(h, finalPath, static_cast<DWORD>(sizeof(finalPath) / sizeof(finalPath[0])),
                                                      FILE_NAME_NORMALIZED | VOLUME_NAME_DOS);
            CloseHandle(h);
            if (n == 0 || n >= sizeof(finalPath) / sizeof(finalPath[0])) return VolumeKind::Local;
            return volume::IsUncPath(os::WideToUtf8(std::wstring_view(finalPath, n))) ? VolumeKind::Network : VolumeKind::Local;
        }
        const DWORD err = GetLastError();
        if (err != ERROR_FILE_NOT_FOUND && err != ERROR_PATH_NOT_FOUND) return VolumeKind::Local;
        const std::string up = Dirname(at);
        if (up.empty() || up == at) break;
        at = up;
    }
    return VolumeKind::Local;
}

std::string WindowsFileSystem::MachineName() const {
    // The DNS host name, case as set ("Workstation"); the NetBIOS name
    // (COMPUTERNAME) is upper-cased.
    DWORD size = 0;
    GetComputerNameExW(ComputerNameDnsHostname, nullptr, &size);
    if (size == 0) return std::string{};
    std::wstring name(size, L'\0');
    if (!GetComputerNameExW(ComputerNameDnsHostname, name.data(), &size)) return std::string{};
    name.resize(size);
    return os::WideToUtf8(name);
}

} // namespace magerie

#endif // _WIN32
