#include "platform/windows/WebView2DataDir.h"
#include "runtime/TestConfig.h"

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <shellapi.h>

#include <cstdlib>
#include <cwchar>
#include <string>

namespace magerie {

namespace {

bool ProcessAlive(DWORD pid) {
    HANDLE h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
    if (!h) return GetLastError() == ERROR_ACCESS_DENIED;   // there, but not ours to open
    DWORD code = 0;
    const bool alive = GetExitCodeProcess(h, &code) && code == STILL_ACTIVE;
    CloseHandle(h);
    return alive;
}

// %TEMP% with its trailing backslash.
std::wstring TempFolder() {
    wchar_t temp[MAX_PATH];
    const DWORD n = GetTempPathW(MAX_PATH, temp);
    return n > 0 && n < MAX_PATH ? std::wstring(temp, n) : std::wstring();
}

// The folders of runs whose process is gone. A folder a browser process still
// holds fails to go and is tried again next run.
void SweepDeadRuns(const std::wstring& parent) {
    WIN32_FIND_DATAW fd;
    HANDLE find = FindFirstFileW((parent + L"\\*").c_str(), &fd);
    if (find == INVALID_HANDLE_VALUE) return;
    const DWORD self = GetCurrentProcessId();
    do {
        if (!(fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) || fd.cFileName[0] == L'.') continue;
        wchar_t* end = nullptr;
        const unsigned long pid = std::wcstoul(fd.cFileName, &end, 10);
        if (end == fd.cFileName || *end != L'-' || pid == self || ProcessAlive((DWORD)pid)) continue;
        // SHFileOperation takes a double-null-terminated list.
        std::wstring from = parent + L"\\" + fd.cFileName;
        from.push_back(L'\0');
        SHFILEOPSTRUCTW op{};
        op.wFunc = FO_DELETE;
        op.pFrom = from.c_str();
        op.fFlags = FOF_NO_UI;
        SHFileOperationW(&op);
    } while (FindNextFileW(find, &fd));
    FindClose(find);
}

} // namespace

std::wstring WebView2DataDir(const wchar_t* name) {
    return g_testConfig.testMode ? WebView2RunDir(name) : TempFolder() + L"Magerie-" + name;
}

std::wstring WebView2RunDir(const wchar_t* name) {
    const std::wstring parent = TempFolder() + (g_testConfig.testMode ? L"Magerie-test-webview2" : L"Magerie-webview2-runs");
    static bool swept = false;
    if (!swept) {
        swept = true;
        CreateDirectoryW(parent.c_str(), nullptr);
        SweepDeadRuns(parent);
    }
    return parent + L"\\" + std::to_wstring(GetCurrentProcessId()) + L"-" + name;
}

} // namespace magerie
