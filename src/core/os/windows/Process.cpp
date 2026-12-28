#include "os/Process.h"
#include "os/WinString.h"
#include <cstdlib>
#include <iterator>
#include <string>
#include <vector>
#include <windows.h>
#include <malloc.h>
#include <psapi.h>

namespace magerie::os {

namespace {

// The user SID a process token carries, copied into `out`. False on failure.
bool TokenUserSid(HANDLE process, std::vector<unsigned char>& out) {
    HANDLE token = nullptr;
    if (!OpenProcessToken(process, TOKEN_QUERY, &token)) return false;
    DWORD size = 0;
    GetTokenInformation(token, TokenUser, nullptr, 0, &size);
    std::vector<unsigned char> buf(size);
    bool ok = size > 0 && GetTokenInformation(token, TokenUser, buf.data(), size, &size);
    CloseHandle(token);
    if (!ok) return false;
    PSID sid = reinterpret_cast<TOKEN_USER*>(buf.data())->User.Sid;
    const DWORD len = GetLengthSid(sid);
    out.assign(static_cast<unsigned char*>(sid), static_cast<unsigned char*>(sid) + len);
    return true;
}

// True when `process` runs as the same user as this process.
bool SameUserAsThisProcess(HANDLE process) {
    std::vector<unsigned char> theirs, mine;
    if (!TokenUserSid(process, theirs) || !TokenUserSid(GetCurrentProcess(), mine)) return false;
    return theirs.size() == mine.size() && EqualSid(theirs.data(), mine.data());
}

} // namespace

long CurrentProcessId() {
    return static_cast<long>(GetCurrentProcessId());
}

std::string GetEnv(const std::string& name) {
    const wchar_t* v = _wgetenv(Utf8ToWide(name).c_str());
    return v ? WideToUtf8(v) : "";
}

void SetEnv(const std::string& name, const std::string& value) {
    _putenv_s(name.c_str(), value.c_str());
    SetEnvironmentVariableW(Utf8ToWide(name).c_str(), Utf8ToWide(value).c_str());
}

void UnsetEnv(const std::string& name) {
    _putenv_s(name.c_str(), "");   // an empty value removes it from the C runtime's copy
    SetEnvironmentVariableW(Utf8ToWide(name).c_str(), nullptr);
}

bool StdinIsPipe() {
    HANDLE in = GetStdHandle(STD_INPUT_HANDLE);
    return in != nullptr && in != INVALID_HANDLE_VALUE && GetFileType(in) == FILE_TYPE_PIPE;
}

std::string CurrentExecutablePath() {
    std::wstring path(MAX_PATH, L'\0');
    for (;;) {
        const DWORD n = GetModuleFileNameW(nullptr, path.data(), static_cast<DWORD>(path.size()));
        if (n == 0) return std::string();
        if (n < path.size()) {
            path.resize(n);
            return WideToUtf8(path);
        }
        path.resize(path.size() * 2);
    }
}

bool IsProcessAlive(long pid) {
    if (pid <= 0) return false;
    HANDLE h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, static_cast<DWORD>(pid));
    if (!h) return GetLastError() == ERROR_ACCESS_DENIED;  // exists, not ours to open
    DWORD code = 0;
    const bool alive = GetExitCodeProcess(h, &code) && code == STILL_ACTIVE;
    CloseHandle(h);
    return alive;
}

bool IsOwnMagerieProcess(long pid) {
    if (pid <= 0) return false;
    HANDLE h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, static_cast<DWORD>(pid));
    if (!h) return false;  // includes ACCESS_DENIED: another account's process
    DWORD code = 0;
    wchar_t image[MAX_PATH * 2] = {};
    DWORD len = static_cast<DWORD>(std::size(image));
    const bool alive = GetExitCodeProcess(h, &code) && code == STILL_ACTIVE;
    const bool named = QueryFullProcessImageNameW(h, 0, image, &len) != 0;
    // An elevated user can open other accounts' processes, so a successful
    // OpenProcess does not prove "ours": compare the token owners.
    const bool ours = alive && named && SameUserAsThisProcess(h);
    CloseHandle(h);
    return ours && std::wstring(image, len).find(L"Magerie") != std::wstring::npos;
}


double ProcessMemoryFootprintBytes() {
    PROCESS_MEMORY_COUNTERS_EX pmc = {};
    pmc.cb = sizeof(pmc);
    if (K32GetProcessMemoryInfo(GetCurrentProcess(), reinterpret_cast<PROCESS_MEMORY_COUNTERS*>(&pmc), sizeof(pmc))) {
        return static_cast<double>(pmc.PrivateUsage);
    }
    return 0;
}

size_t MallocUsableSize(const void* ptr) {
    return _msize(const_cast<void*>(ptr));
}

double LiveHeapBytes() {
    // The Windows heap gives a freed large block back to the system, so
    // private bytes keeps no cache of them as macOS malloc does.
    const double bytes = ProcessMemoryFootprintBytes();
    return bytes > 0 ? bytes : -1;
}

double ProcessBytesWritten() {
    IO_COUNTERS io = {};
    return GetProcessIoCounters(GetCurrentProcess(), &io) ? static_cast<double>(io.WriteTransferCount) : -1;
}

long long ThreadCpuTimeNs() {
    return -1;
}

double SystemUptimeSeconds() {
    return 0;
}

std::string OsVersion() {
    // RtlGetVersion tells the truth; GetVersionEx answers the version the
    // manifest claims. Looked up at run time: ntdll exports it, the SDK's
    // import library does not declare it for user mode.
    using RtlGetVersionFn = LONG (WINAPI*)(OSVERSIONINFOW*);
    HMODULE ntdll = GetModuleHandleW(L"ntdll.dll");
    if (!ntdll) return std::string();
    auto get = reinterpret_cast<RtlGetVersionFn>(GetProcAddress(ntdll, "RtlGetVersion"));
    if (!get) return std::string();
    OSVERSIONINFOW info {};
    info.dwOSVersionInfoSize = sizeof(info);
    if (get(&info) != 0) return std::string();
    return std::to_string(info.dwMajorVersion) + "." + std::to_string(info.dwMinorVersion) + "." + std::to_string(info.dwBuildNumber);
}

} // namespace magerie::os
