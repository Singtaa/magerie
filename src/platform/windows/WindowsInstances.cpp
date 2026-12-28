#include "platform/windows/WindowsInstances.h"

#include "platform/windows/WindowsCloseFlow.h"
#include "platform/windows/WindowsWindow.h"   // kMainWindowClass
#include "runtime/AgentRuntimeFile.h"
#include "runtime/TestConfig.h"

#include <algorithm>
#include <cstdio>
#include <cwchar>
#include <cwctype>
#include <string>
#include <utility>
#include <vector>

namespace magerie {

namespace {

constexpr UINT_PTR kCloseOthersTimer = 0x7112;
constexpr UINT kCloseOthersMs = 100;
// How long an asked window may hang, or its process outlive it. A question
// left open is neither: it answers messages.
constexpr ULONGLONG kNotRespondingMs = 15000;

// Between two windows: wParam kAsk "close for an update, lParam asks", wParam
// kKept "lParam stays open".
constexpr WPARAM kAsk = 0;
constexpr WPARAM kKept = 1;
UINT CloseForUpdateMessage() {
    static const UINT msg = ::RegisterWindowMessageW(L"Magerie.CloseForUpdate");
    return msg;
}

struct OtherWindow {
    HWND hwnd;
    HANDLE process;
    bool asked = false;
    ULONGLONG respondedAt = 0;
};
std::vector<OtherWindow> g_others;
std::function<void(OthersClosed)> g_othersDone;

std::wstring ExePath(HANDLE process) {
    std::wstring path(32768, L'\0');
    DWORD n = static_cast<DWORD>(path.size());
    path.resize(::QueryFullProcessImageNameW(process, 0, path.data(), &n) ? n : 0);
    return path;
}

bool IsThisInstall(HANDLE process) {
    static const std::wstring self = ExePath(::GetCurrentProcess());
    return _wcsicmp(ExePath(process).c_str(), self.c_str()) == 0;
}

// A headless one saves only when its agent does, and no window could ask.
bool AgentHoldsWork() {
    const std::vector<long> pids = AgentRuntimeFile::OtherHeadlessWithUnsaved();
    return std::any_of(pids.begin(), pids.end(), [](long pid) {
        const HANDLE p = ::OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, static_cast<DWORD>(pid));
        const bool ours = p && IsThisInstall(p);
        if (p) ::CloseHandle(p);
        return ours;
    });
}

BOOL CALLBACK AddOtherWindow(HWND w, LPARAM) {
    wchar_t cls[64] = {};
    if (!::GetClassNameW(w, cls, 64) || wcscmp(cls, kMainWindowClass) != 0) return TRUE;
    DWORD pid = 0;
    ::GetWindowThreadProcessId(w, &pid);
    if (pid == ::GetCurrentProcessId()) return TRUE;
    const HANDLE p = ::OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
    if (!p) return TRUE;
    if (IsThisInstall(p)) {
        g_others.push_back({w, p});
    } else {
        ::CloseHandle(p);
    }
    return TRUE;
}

void FindOthers() {
    ::EnumWindows(&AddOtherWindow, 0);
}

void ForgetOthers() {
    for (const OtherWindow& o : g_others) ::CloseHandle(o.process);
    g_others.clear();
}

void FinishCloseOthers(HWND hwnd, OthersClosed result) {
    ::KillTimer(hwnd, kCloseOthersTimer);
    ForgetOthers();
    // Moved out first: done may ask again.
    if (auto done = std::exchange(g_othersDone, nullptr)) done(result);
}

// The first one still running is asked; the next once its process has ended,
// its teardown included.
void StepCloseOthers(HWND hwnd) {
    while (!g_others.empty() && ::WaitForSingleObject(g_others.front().process, 0) == WAIT_OBJECT_0) {
        ::CloseHandle(g_others.front().process);
        g_others.erase(g_others.begin());
    }
    if (g_others.empty()) return FinishCloseOthers(hwnd, OthersClosed::Yes);
    OtherWindow& next = g_others.front();
    const ULONGLONG now = ::GetTickCount64();
    if (next.asked) {
        if (::IsWindow(next.hwnd) && !::IsHungAppWindow(next.hwnd)) next.respondedAt = now;
        if (now - next.respondedAt < kNotRespondingMs) return;
        std::fprintf(stderr, "[update] Magerie pid %lu does not respond: the update waits\n", ::GetProcessId(next.process));
        return FinishCloseOthers(hwnd, OthersClosed::NotResponding);
    }
    next.asked = true;
    next.respondedAt = now;
    // Its question comes to the front, which only we, clicked last, can allow.
    ::AllowSetForegroundWindow(::GetProcessId(next.process));
    ::PostMessageW(next.hwnd, CloseForUpdateMessage(), kAsk, reinterpret_cast<LPARAM>(hwnd));
}

} // namespace

bool JoinInstall() {
    std::wstring name = ExePath(::GetCurrentProcess());
    for (wchar_t& c : name) c = c == L'\\' ? L'/' : static_cast<wchar_t>(::towlower(c));
    // Never closed: it marks this process until its end. Names stop at MAX_PATH.
    if (name.size() > 200) name = name.substr(name.size() - 200);
    ::CreateMutexW(nullptr, FALSE, (L"Local\\Magerie.Install." + name).c_str());
    return ::GetLastError() == ERROR_ALREADY_EXISTS;
}

void CloseOtherWindows(HWND hwnd, std::function<void(OthersClosed)> done) {
    // Under --test the other windows of this exe are other shards.
    if (g_testConfig.testMode) return done(OthersClosed::Yes);
    if (g_othersDone) return done(OthersClosed::KeptOpen);
    if (AgentHoldsWork()) return done(OthersClosed::AgentWork);
    g_othersDone = std::move(done);
    FindOthers();
    ::SetTimer(hwnd, kCloseOthersTimer, kCloseOthersMs, nullptr);
    StepCloseOthers(hwnd);
}

void ShowAwaitedWindow() {
    if (g_others.empty() || !g_others.front().asked) return;
    const HWND w = g_others.front().hwnd;
    if (::IsHungAppWindow(w)) return;
    if (::IsIconic(w)) ::ShowWindowAsync(w, SW_RESTORE);
    ::SetForegroundWindow(::GetLastActivePopup(w));   // its question, or its Save dialog
}

bool OthersHoldWork() {
    FindOthers();
    const bool open = !g_others.empty();
    ForgetOthers();
    return open || AgentHoldsWork();
}

bool HandleInstanceMessage(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam, LRESULT* out) {
    if (msg == WM_TIMER && wParam == kCloseOthersTimer) {
        StepCloseOthers(hwnd);
        *out = 0;
        return true;
    }
    if (msg != CloseForUpdateMessage() || g_testConfig.testMode) return false;
    const HWND other = reinterpret_cast<HWND>(lParam);
    if (wParam == kAsk) {
        RequestClose(hwnd, [hwnd, other](bool closing) {
            if (!closing) ::PostMessageW(other, CloseForUpdateMessage(), kKept, reinterpret_cast<LPARAM>(hwnd));
        });
    } else if (wParam == kKept && !g_others.empty() && g_others.front().hwnd == other) {
        FinishCloseOthers(hwnd, OthersClosed::KeptOpen);
    }
    *out = 0;
    return true;
}

} // namespace magerie
