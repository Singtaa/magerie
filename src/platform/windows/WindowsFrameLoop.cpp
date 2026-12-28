#include "platform/windows/WindowsFrameLoop.h"

#include "platform/windows/D2DRenderer.h"
#include "platform/windows/WindowsPointer.h"
#include "platform/windows/WindowsWindow.h"
#include "app/App.h"
#include "runtime/MainLoop.h"
#include "async/MainThreadQueue.h"

#include <dwmapi.h>      // DwmGetCompositionTimingInfo (the vblank grid)

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <optional>
#include <thread>

namespace magerie {

static bool g_dirty = true;
// Frames only for drawing (core/runtime/MainLoop.h): mainloop::Wake() signals this
// auto-reset event from any thread, and the idle main loop waits on it with
// MsgWaitForMultipleObjectsEx. An event, not a thread message: DefWindowProc's
// modal loops (a window drag or resize) drop thread messages.
static HANDLE g_wakeEvent = nullptr;
// The paced clock (core/runtime/MainLoop.h), chosen in one place in the main
// loop. Windows has no display-link callback to starve: the loop paces
// itself on the compositor's vblank grid, or on a refresh-period wait with
// nothing to draw. One rule with the Mac (2026-10-11): a sleeping display is
// no vsync. No vsync here means a minimized window (nothing is shown, so
// nothing is presented and nothing is drawn), the display asleep
// (g_vsyncDisplayAsleep), a vsync source broken for a test
// (g_vsyncBrokenForTests), or the test hook _frameVsyncSuppressedForTests:
//   vsync - frames on the vblank grid (Update + Render); paced work with
//           nothing to draw ticks once a refresh period.
//   timer - no vsync and App::WantsFrame(): Update every kTimerTick.
//   none  - no paced work.
// With no vsync a dirty frame still draws, at most every
// kNoVsyncDrawInterval (the Mac's kTimerRenderSec), except while minimized
// (a restore's WM_SIZE marks the window dirty): layout, the framebuffer and
// readbacks stay current for an agent working while the display sleeps.
// FRAME-DIAG (MAGERIE_FRAME_DIAG=1) prints it as source= once a second.
enum class PacedClock : int { None = 0, Vsync = 1, Timer = 2 };
static const char* PacedClockName(PacedClock c) {
    return c == PacedClock::Vsync ? "vsync" : c == PacedClock::Timer ? "timer" : "none";
}
constexpr auto kTimerTick = std::chrono::microseconds(1000000 / 60);
constexpr auto kNoVsyncDrawInterval = std::chrono::milliseconds(100);
// The vsync watchdog (mainloop::NoteVsyncWatchdogRebuild): frames wanted, the
// display awake as the OS reports it, and no vsync pass for this long means a
// display signal was missed; the source is rebuilt and the rebuild reported.
constexpr auto kVsyncDeadInterval = std::chrono::seconds(1);
constexpr auto kVsyncWatchdogCheckInterval = std::chrono::milliseconds(500);
// The console display's power state as the OS last reported it
// (GUID_CONSOLE_DISPLAY_STATE, registered in InstallVsyncSource; dimmed counts as on):
// the "real" display state the display-asleep probe and the watchdog read,
// which nothing but WM_POWERBROADCAST writes. The loop's own flag,
// g_vsyncDisplayAsleep, follows the display signals and the test hooks.
static std::atomic<bool> g_osDisplayOff{false};
// {6FE69556-704A-47A0-8F24-C28D936FDA47}, spelled out so no GUID library
// has to provide the symbol.
static const GUID kConsoleDisplayStateGuid =
    {0x6fe69556, 0x704a, 0x47a0, {0x8f, 0x24, 0xc2, 0x8d, 0x93, 0x6f, 0xda, 0x47}};
// The vsync source. Its display: the monitor the window is on, its integer Hz
// and the refresh period derived from it, the FALLBACK when the DWM
// compositor clock (the primary period and phase source, read each frame) is
// unavailable or describes another monitor. Bound (BindVsyncSource) on the
// first vsync pass, when the window's monitor changes, on a display mode
// change (WM_DISPLAYCHANGE), on display wake and system resume, by the
// watchdog and by the screen-change test simulator; each bind is counted
// (mainloop::NoteVsyncSourceBound), as is each vsync pass
// (NoteVsyncDelivered). A bind is also the rebuild: it ends a test break.
// Main thread only.
static HMONITOR g_vsyncMonitor = nullptr;
static int g_vsyncMonitorHz = 0;        // 0: unknown (60 Hz period assumed)
static int64_t g_vsyncPeriodQpc = 0;
static bool g_vsyncDisplayAsleep = false;   // the display slept: no vsync until it wakes
static bool g_vsyncBrokenForTests = false;  // BreakVsyncSourceForTests: silent until rebound
static magerie::mainloop::Clock::time_point g_vsyncLastBindAt{};
static void BindVsyncSource(HMONITOR mon) {
    LARGE_INTEGER f; QueryPerformanceFrequency(&f);
    int hz = 0;
    MONITORINFOEXW mi = {}; mi.cbSize = sizeof(mi);
    DEVMODEW dm = {}; dm.dmSize = sizeof(dm);
    if (mon && GetMonitorInfoW(mon, &mi)
        && EnumDisplaySettingsW(mi.szDevice, ENUM_CURRENT_SETTINGS, &dm)
        && dm.dmDisplayFrequency > 1) {
        hz = static_cast<int>(dm.dmDisplayFrequency);
    }
    g_vsyncMonitor = mon;
    g_vsyncMonitorHz = hz;
    g_vsyncPeriodQpc = f.QuadPart / (hz > 0 ? hz : 60);
    g_vsyncBrokenForTests = false;
    g_vsyncLastBindAt = magerie::mainloop::Clock::now();
    magerie::mainloop::NoteVsyncSourceBound();
}
// The display's sleep and wake signals (WM_POWERBROADCAST, or the test hooks
// that stand in for them): asleep, the vsync clock stops and the timer clock
// draws dirty frames; awake, the source is rebound and frames return to vsync
// within a pass.
static void VsyncDisplaySlept() {
    g_vsyncDisplayAsleep = true;
}
static void VsyncDisplayWoke(HWND hwnd) {
    g_vsyncDisplayAsleep = false;
    BindVsyncSource(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST));
}
// RegisterPowerSettingNotification for the console display (InstallVsyncSource).
static HPOWERNOTIFY g_displayNotify = nullptr;

void InstallFrameWake() {
    g_wakeEvent = CreateEventW(nullptr, FALSE, FALSE, nullptr);
    magerie::mainloop::SetWakeHandler([] { if (g_wakeEvent) SetEvent(g_wakeEvent); });
}

void RemoveFrameWake() {
    // Under the handler mutex: once this returns no Wake() is inside SetEvent.
    magerie::mainloop::SetWakeHandler(nullptr);
    if (g_wakeEvent) { CloseHandle(g_wakeEvent); g_wakeEvent = nullptr; }
}

void InstallVsyncSource(HWND hwnd) {
    // Tests (frame-driver-link): as if the window moved to another screen, the
    // vsync clock rebinds to its display at once, as WM_DISPLAYCHANGE does.
    magerie::mainloop::SetScreenChangeSimulator([hwnd] {
        BindVsyncSource(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST));
    });
    // Tests (frame-driver-link, frame-driver-asleep): a vsync source that
    // silently delivers nothing until rebound, and the display's own sleep
    // and wake signals, through the paths WM_POWERBROADCAST takes.
    magerie::mainloop::SetVsyncSourceTestHooks(
        [] { g_vsyncBrokenForTests = true; },
        [] { VsyncDisplaySlept(); },
        [hwnd] { VsyncDisplayWoke(hwnd); });
    // The display turning off and on (WM_POWERBROADCAST PBT_POWERSETTINGCHANGE):
    // the vsync clock stops and starts with it, and the display-asleep test
    // probe reads the state the OS reported (g_osDisplayOff).
    g_displayNotify = ::RegisterPowerSettingNotification(hwnd, &kConsoleDisplayStateGuid, DEVICE_NOTIFY_WINDOW_HANDLE);
    magerie::mainloop::SetDisplayAsleepProbe([] { return g_osDisplayOff.load() ? 1 : 0; });
}

void RemoveVsyncSource() {
    magerie::mainloop::SetScreenChangeSimulator(nullptr);
    magerie::mainloop::SetVsyncSourceTestHooks(nullptr, nullptr, nullptr);
    if (g_displayNotify) ::UnregisterPowerSettingNotification(g_displayNotify);
    g_displayNotify = nullptr;
    magerie::mainloop::SetDisplayAsleepProbe(nullptr);
}

void RebindVsyncSource(HWND hwnd) {
    BindVsyncSource(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST));
}

void VsyncPowerBroadcast(HWND hwnd, WPARAM wParam, LPARAM lParam) {
    // Resumed: the vsync source rebinds (the display may have changed
    // while the machine slept). A display still off stays no vsync:
    // only its display-on signal (below) ends that.
    if (wParam == PBT_APMRESUMEAUTOMATIC || wParam == PBT_APMRESUMESUSPEND) {
        BindVsyncSource(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST));
    }
    // The display turning off or on (registered in InstallVsyncSource; the
    // current state arrives once at registration). Off, the vsync
    // clock stops; back on, it rebinds. No redraw on wake: while
    // asleep every dirty frame still draws on the timer clock, so the
    // frame on screen is current (and a g_dirty with nothing to draw
    // would only take a frame-latency slot, see the vsync branch).
    if (wParam == PBT_POWERSETTINGCHANGE && lParam) {
        const auto* ps = reinterpret_cast<const POWERBROADCAST_SETTING*>(lParam);
        if (IsEqualGUID(ps->PowerSetting, kConsoleDisplayStateGuid) && ps->DataLength >= sizeof(DWORD)) {
            DWORD state = 0;   // 0 off, 1 on, 2 dimmed
            memcpy(&state, ps->Data, sizeof(state));
            const bool off = (state == 0);
            g_osDisplayOff = off;
            if (off) {
                VsyncDisplaySlept();
            } else if (g_vsyncDisplayAsleep) {
                VsyncDisplayWoke(hwnd);
            }
        }
    }
}

void MarkFrameDirty() {
    g_dirty = true;
}

// MAGERIE_FRAME_DIAG's pass accounting (#1163): where a long loop pass went.
// The waits, the message pump and its longest dispatch are timed; what is
// left is Update, Render and the drains. The thread's CPU time over the pass
// tells work (CPU near wall) from a thread that was ready but not run, or
// blocked in a call nothing here times (CPU far under wall).
constexpr DWORD kFrameDiagNoRet = 0xFFFFFFFFu;
struct FrameDiagPass {
    bool on = false;
    int64_t waitUs = 0, pumpUs = 0, dispatchMaxUs = 0;
    UINT dispatchMaxMsg = 0;
    // The pass's longest single wait: where, and the timeout it asked for. A
    // wait far past its own timeout is the OS not running the thread.
    int waits = 0;
    int64_t waitMaxUs = 0;
    const char* waitMaxSite = "none";
    DWORD waitMaxAskedMs = 0;
    DWORD waitMaxRet = kFrameDiagNoRet;   // what the wait returned (the MsgWait sites)
};
static FrameDiagPass g_fdPass;
constexpr int64_t kFrameDiagLongPassUs = 100000;

static void FrameDiagNoteWait(std::chrono::high_resolution_clock::time_point t0, const char* site, DWORD askedMs,
                              DWORD ret = kFrameDiagNoRet) {
    if (!g_fdPass.on) return;
    const int64_t us = std::chrono::duration_cast<std::chrono::microseconds>(std::chrono::high_resolution_clock::now() - t0).count();
    g_fdPass.waitUs += us;
    ++g_fdPass.waits;
    if (us > g_fdPass.waitMaxUs) {
        g_fdPass.waitMaxUs = us;
        g_fdPass.waitMaxSite = site;
        g_fdPass.waitMaxAskedMs = askedMs;
        g_fdPass.waitMaxRet = ret;
    }
}

// The calling thread's kernel + user time, in 100 ns units (the scheduler
// charges it a tick at a time, about 15.6 ms, so it reads coarse).
static uint64_t ThreadCpu100ns() {
    FILETIME created, exited, kernel, user;
    if (!GetThreadTimes(GetCurrentThread(), &created, &exited, &kernel, &user)) return 0;
    auto v = [](const FILETIME& f) { return (static_cast<uint64_t>(f.dwHighDateTime) << 32) | f.dwLowDateTime; };
    return v(kernel) + v(user);
}

// The whole process's kernel + user time (every thread), 100 ns units: a
// thread of ours spinning while the main one waits shows here, not above.
static uint64_t ProcessCpu100ns() {
    FILETIME created, exited, kernel, user;
    if (!GetProcessTimes(GetCurrentProcess(), &created, &exited, &kernel, &user)) return 0;
    auto v = [](const FILETIME& f) { return (static_cast<uint64_t>(f.dwHighDateTime) << 32) | f.dwLowDateTime; };
    return v(kernel) + v(user);
}

// Local wall time "hh:mm:ss.mmm", to line FRAME-DIAG up with a probe in
// another process.
static void FrameDiagWallClock(char (&out)[16]) {
    SYSTEMTIME st;
    GetLocalTime(&st);
    std::snprintf(out, sizeof(out), "%02u:%02u:%02u.%03u", st.wHour, st.wMinute, st.wSecond, st.wMilliseconds);
}

// A second thread of ours that naps 10 ms at a time and names any nap that
// ran 250 ms or more. If it stalls with the main thread, the whole process
// (or the box) stopped; if not, the main thread alone was held.
static void StartFrameDiagProbeThread() {
    std::thread([] {
        for (;;) {
            const auto t0 = std::chrono::high_resolution_clock::now();
            Sleep(10);
            const int64_t us = std::chrono::duration_cast<std::chrono::microseconds>(
                std::chrono::high_resolution_clock::now() - t0).count();
            if (us >= 250000) {
                char wall[16];
                FrameDiagWallClock(wall);
                std::fprintf(stderr, "[FRAME-DIAG] probe thread: a 10 ms nap took %.1f ms, ending %s\n", us / 1000.0, wall);
                std::fflush(stderr);
            }
        }
    }).detach();
}

int RunFrameLoop(HWND hwnd, App* app, D2DRenderer* renderer) {
    MSG msg = {};

    // Drain pending Win32 messages with a time budget. Two callers below:
    // (1) once per loop iteration at the top, (2) inside the wait-for-vblank
    // poll so input dispatched during the vsync window doesn't have to wait
    // a full frame to reach the JS handler. Returns true if WM_QUIT was seen
    // — caller must propagate the quit.
    //
    // WM_MOUSEMOVE coalescing: Windows already coalesces to "one pending in
    // queue", but a fresh move can land between PeekMessage calls inside a
    // busy pump — the peek-and-drop here collapses the burst to its latest
    // sample. Gated on `App::IsLowLatencyInput()`: paint strokes flag this
    // and want every sample (the JS spline interpolator improves with
    // density); drag/pan keep coalescing so per-call side effects in the JS
    // handler chain (`dragLayerBumpRef.current?.()`, `setPenStrokes`) don't
    // amplify.
    auto PumpMessages = [&msg, app]() -> bool {
        auto pumpStart = std::chrono::high_resolution_clock::now();
        constexpr int64_t kPumpBudgetUs = 4000;  // ~half of a 120Hz frame
        bool lowLatency = app && app->IsLowLatencyInput();
        while (PeekMessage(&msg, nullptr, 0, 0, PM_REMOVE)) {
            if (msg.message == WM_QUIT) return true;
            if (msg.message == WM_MOUSEMOVE && !lowLatency) {
                MSG nextMove;
                while (PeekMessage(&nextMove, nullptr,
                                   WM_MOUSEMOVE, WM_MOUSEMOVE, PM_REMOVE)) {
                    msg = nextMove;
                }
            }
            TranslateMessage(&msg);
            const UINT dispatched = msg.message;
            const auto dispatchStart = std::chrono::high_resolution_clock::now();
            DispatchMessage(&msg);
            auto pumpNow = std::chrono::high_resolution_clock::now();
            if (g_fdPass.on) {
                const int64_t us = std::chrono::duration_cast<std::chrono::microseconds>(pumpNow - dispatchStart).count();
                if (us > g_fdPass.dispatchMaxUs) { g_fdPass.dispatchMaxUs = us; g_fdPass.dispatchMaxMsg = dispatched; }
            }
            auto pumpElapsedUs = std::chrono::duration_cast<std::chrono::microseconds>(
                pumpNow - pumpStart).count();
            if (pumpElapsedUs > kPumpBudgetUs) break;
        }
        if (g_fdPass.on) {
            g_fdPass.pumpUs += std::chrono::duration_cast<std::chrono::microseconds>(std::chrono::high_resolution_clock::now() - pumpStart).count();
        }
        return false;
    };

    // Frame-log gate, hoisted above the loop so the top-of-loop pump and
    // MainThreadQueue drains can be timed too — both run BEFORE the frame's
    // `total` window starts (the "outside total" blind spot: per-move JS
    // dispatch and async-completion drains are invisible to the buckets).
    static const bool s_frameLogEnabled = []() {
        char buf[8];
        DWORD len = GetEnvironmentVariableA("MAGERIE_FRAME_LOG", buf, sizeof(buf));
        return len > 0 && len < sizeof(buf) && buf[0] != '0';
    }();
    // Outside-total accumulators, reset per 60-frame log window.
    static int64_t s_pumpAccUs = 0, s_pumpMaxUs = 0;
    static int64_t s_mtqAccUs = 0, s_mtqMaxUs = 0;

    // Frame-driver diagnostics, the Mac's twins (MetalView.mm):
    // MAGERIE_FRAME_DIAG=1 prints one [FRAME-DIAG] line a second;
    // MAGERIE_PRESENT_LOG=1 one "[PRESENT] <ms>" line per rendered frame (QPC),
    // so a paced stroke's frame rate and longest gap read off stderr.
    auto envOn = [](const char* name) {
        char buf[8];
        DWORD len = GetEnvironmentVariableA(name, buf, sizeof(buf));
        return len > 0 && len < sizeof(buf) && buf[0] != '0';
    };
    static const bool s_frameDiag = envOn("MAGERIE_FRAME_DIAG");
    static const bool s_presentLog = envOn("MAGERIE_PRESENT_LOG");
    static uint64_t s_fdPresented = 0, s_fdTimerTicks = 0;
    // Renders that drew nothing (a clean app), waits skipped because the
    // frame slot was already held (D2DRenderer::FrameSlotHeld), and waits
    // that ran out to the 100 ms cap.
    static uint64_t s_fdEmptyRenders = 0, s_fdSlotReuses = 0, s_fdWaitCaps = 0;
    // The longest EndDraw and Present since the last line (either blocking stalls the whole loop).
    static int64_t s_fdEndDrawMaxUs = 0, s_fdPresentMaxUs = 0;
    // Loop passes since the last line and the longest (frameDiagEndPass), and
    // the loop's start, for each line's t= (seconds).
    static uint64_t s_fdPasses = 0;
    static int64_t s_fdPassMaxUs = 0;
    static const auto s_fdLoopStart = std::chrono::steady_clock::now();
    if (s_frameDiag && !g_fdPass.on) {
        g_fdPass.on = true;
        StartFrameDiagProbeThread();
    }
    static PacedClock s_fdClock = PacedClock::None;
    static const char* s_fdWants = "none";
    static auto s_fdLastPrint = std::chrono::steady_clock::now();
    static int64_t s_diagQpcFreq = [] { LARGE_INTEGER f; QueryPerformanceFrequency(&f); return f.QuadPart; }();
    auto frameDiagMaybePrint = [&] {
        if (!s_frameDiag) return;
        const auto now = std::chrono::steady_clock::now();
        if (now - s_fdLastPrint < std::chrono::seconds(1)) return;
        s_fdLastPrint = now;
        const magerie::mainloop::StallReport st = magerie::mainloop::Stalls();
        const magerie::IRenderer::FrameSlotStats slot =
            renderer ? renderer->GetFrameSlotStats() : magerie::IRenderer::FrameSlotStats{};
        fprintf(stderr, "[FRAME-DIAG] updated=%llu presented=%llu emptyRenders=%llu waits=%llu unpaired=%llu slotReuses=%llu waitCaps=%llu serviced=%llu timerTicks=%llu source=%s wants=%s iconic=%d displayOff=%d asleep=%d broken=%d watchdog=%llu stalls=%d endDrawMaxMs=%.1f presentMaxMs=%.1f t=%.1f passes=%llu passMaxMs=%.1f\n",
            static_cast<unsigned long long>(app ? app->GetUpdateCount() : 0),
            static_cast<unsigned long long>(s_fdPresented),
            static_cast<unsigned long long>(s_fdEmptyRenders),
            static_cast<unsigned long long>(slot.waits),
            static_cast<unsigned long long>(slot.unpairedWaits),
            static_cast<unsigned long long>(s_fdSlotReuses),
            static_cast<unsigned long long>(s_fdWaitCaps),
            static_cast<unsigned long long>(app ? app->GetServiceCount() : 0),
            static_cast<unsigned long long>(s_fdTimerTicks),
            PacedClockName(s_fdClock), s_fdWants, IsIconic(hwnd) ? 1 : 0, g_osDisplayOff.load() ? 1 : 0,
            g_vsyncDisplayAsleep ? 1 : 0, g_vsyncBrokenForTests ? 1 : 0,
            static_cast<unsigned long long>(magerie::mainloop::VsyncStatsForTests().watchdogRebuilds), st.count,
            s_fdEndDrawMaxUs / 1000.0, s_fdPresentMaxUs / 1000.0,
            std::chrono::duration<double>(now - s_fdLoopStart).count(),
            static_cast<unsigned long long>(s_fdPasses), s_fdPassMaxUs / 1000.0);
        s_fdEndDrawMaxUs = s_fdPresentMaxUs = 0;
        s_fdPasses = 0;
        s_fdPassMaxUs = 0;
        fflush(stderr);
    };
    // One loop pass ends where the next begins: count it, and name a long one
    // at once with where its time went (FrameDiagPass above).
    static auto s_fdPassStart = std::chrono::high_resolution_clock::now();
    static uint64_t s_fdPassCpu = ThreadCpu100ns();
    static uint64_t s_fdPassProcCpu = ProcessCpu100ns();
    auto frameDiagEndPass = [&] {
        const auto now = std::chrono::high_resolution_clock::now();
        const uint64_t cpu = ThreadCpu100ns();
        const uint64_t procCpu = ProcessCpu100ns();
        const int64_t passUs = std::chrono::duration_cast<std::chrono::microseconds>(now - s_fdPassStart).count();
        ++s_fdPasses;
        if (passUs > s_fdPassMaxUs) s_fdPassMaxUs = passUs;
        if (passUs >= kFrameDiagLongPassUs) {
            char wall[16];
            FrameDiagWallClock(wall);
            const int64_t otherUs = passUs - g_fdPass.waitUs - g_fdPass.pumpUs;
            fprintf(stderr, "[FRAME-DIAG] long pass %.1f ms at t=%.3f (ending %s): cpu %.1f ms (process %.1f ms), waits %.1f ms (%d; longest %.1f ms at %s, asked %lu ms, returned %s), pump %.1f ms (longest dispatch %.1f ms, msg 0x%04X), other %.1f ms\n",
                passUs / 1000.0,
                std::chrono::duration<double>(std::chrono::steady_clock::now() - s_fdLoopStart).count(), wall,
                (cpu - s_fdPassCpu) / 10000.0, (procCpu - s_fdPassProcCpu) / 10000.0, g_fdPass.waitUs / 1000.0, g_fdPass.waits, g_fdPass.waitMaxUs / 1000.0,
                g_fdPass.waitMaxSite, static_cast<unsigned long>(g_fdPass.waitMaxAskedMs),
                g_fdPass.waitMaxRet == kFrameDiagNoRet ? "-" : g_fdPass.waitMaxRet == WAIT_OBJECT_0 ? "wake"
                    : g_fdPass.waitMaxRet == WAIT_OBJECT_0 + 1 ? "input" : g_fdPass.waitMaxRet == WAIT_TIMEOUT ? "timeout" : "failed",
                g_fdPass.pumpUs / 1000.0,
                g_fdPass.dispatchMaxUs / 1000.0, g_fdPass.dispatchMaxMsg, otherUs / 1000.0);
            fflush(stderr);
        }
        g_fdPass.waitUs = g_fdPass.pumpUs = g_fdPass.dispatchMaxUs = 0;
        g_fdPass.dispatchMaxMsg = 0;
        g_fdPass.waits = 0;
        g_fdPass.waitMaxUs = 0;
        g_fdPass.waitMaxSite = "none";
        g_fdPass.waitMaxAskedMs = 0;
        g_fdPass.waitMaxRet = kFrameDiagNoRet;
        s_fdPassStart = now;
        s_fdPassCpu = cpu;
        s_fdPassProcCpu = procCpu;
    };

    while (true) {
        if (s_frameDiag) frameDiagEndPass();
        // PUMP (top-of-iteration). Without the budget, every dispatched
        // mouse-move runs the full JS handler (React reconcile against the
        // NodeGraph tree) on the same thread; if a fresh WM_MOUSEMOVE
        // arrives before the previous handler returns, PeekMessage keeps
        // finding work and Render never runs — the rect freezes mid-drag
        // and snaps to cursor when the user slows down. macOS doesn't hit
        // this because CVDisplayLink + CFRunLoopObserver render on a
        // separate cadence; the wait-with-pump-interleaved path below is
        // the Win32 analogue.
        if (s_frameLogEnabled) {
            auto pumpT0 = std::chrono::high_resolution_clock::now();
            if (PumpMessages()) return static_cast<int>(msg.wParam);
            int64_t pumpUs = std::chrono::duration_cast<std::chrono::microseconds>(
                std::chrono::high_resolution_clock::now() - pumpT0).count();
            s_pumpAccUs += pumpUs;
            if (pumpUs > s_pumpMaxUs) s_pumpMaxUs = pumpUs;
        } else {
            if (PumpMessages()) return static_cast<int>(msg.wParam);
        }

        // Frames only for drawing (core/runtime/MainLoop.h): consume the wake
        // BEFORE draining anything, so work posted after this point wakes
        // the next wait instead of being lost.
        const bool woken = magerie::mainloop::ConsumeWake();

        // Dev hot reload, at most once a second and deferred while the
        // pointer is captured (App::MaybeCheckHotReload; it marks dirty).
        app->MaybeCheckHotReload();

        // Drain main-thread callbacks before Update so any state mutations
        // they trigger (e.g. WebSocket onMessage updating React state) are
        // reflected in this frame's render. Returns true if any ran — mark
        // dirty so the renderer picks up changes that didn't already do so.
        if (s_frameLogEnabled) {
            auto mtqT0 = std::chrono::high_resolution_clock::now();
            if (MainThreadQueue::Drain()) {
                g_dirty = true;
            }
            int64_t mtqUs = std::chrono::duration_cast<std::chrono::microseconds>(
                std::chrono::high_resolution_clock::now() - mtqT0).count();
            s_mtqAccUs += mtqUs;
            if (mtqUs > s_mtqMaxUs) s_mtqMaxUs = mtqUs;
        } else if (MainThreadQueue::Drain()) {
            g_dirty = true;
        }

        // Frame only while there is something to draw (dirty) or paced work
        // wants per-frame Updates (App::WantsFrame). Otherwise run the
        // service subset on a wake or a reached deadline, then sleep until
        // the next wake, deadline or input: an idle window costs nothing,
        // where it used to run Update every ~1 ms.
        static std::optional<magerie::mainloop::Clock::time_point> s_nextDeadline;
        static magerie::mainloop::Clock::time_point s_lastTimerTick{};
        static magerie::mainloop::Clock::time_point s_lastNoVsyncDraw{};
        // The watchdog's clock: since when frames have been wanted with no
        // vsync pass (unset while a vsync pass runs or none is wanted), and
        // its last check.
        static std::optional<magerie::mainloop::Clock::time_point> s_noVsyncSince;
        static magerie::mainloop::Clock::time_point s_lastWatchdogCheck{};
        const bool forcePaused = magerie::mainloop::ForcePausedForTests();
        // Vsync is held off: minimized, the test suppression. (The display
        // asleep and a broken source are no vsync too, but the watchdog
        // looks past those.)
        auto vsyncHeldOff = [hwnd] {
            return magerie::mainloop::SuppressVsyncForTests() || IsIconic(hwnd);
        };
        auto vsyncAvailable = [&] {
            return !vsyncHeldOff() && !g_vsyncDisplayAsleep && !g_vsyncBrokenForTests;
        };
        // The one place the paced clock is chosen (PacedClock above).
        auto pacedClock = [&] {
            if (forcePaused) return PacedClock::None;
            if (vsyncAvailable()) {
                return (app->IsDirty() || g_dirty || app->WantsFrame())
                    ? PacedClock::Vsync : PacedClock::None;
            }
            return app->WantsFrame() ? PacedClock::Timer : PacedClock::None;
        };
        PacedClock clock = pacedClock();
        if (s_frameDiag) {
            s_fdClock = clock;
            const char* why = app->WantsFrameReason();
            s_fdWants = why ? why : ((app->IsDirty() || g_dirty) ? "dirty" : "none");
            frameDiagMaybePrint();
        }
        if (clock != PacedClock::Vsync) {
            const auto now = magerie::mainloop::Clock::now();
            const bool deadlineDue = s_nextDeadline && *s_nextDeadline <= now;
            bool updated = false;
            if (clock == PacedClock::Timer && now - s_lastTimerTick >= kTimerTick * 9 / 10) {
                // A tick on the timer clock: Update (which also services).
                s_lastTimerTick = now;
                ++s_fdTimerTicks;
                app->Update();
                updated = true;
            } else if (woken || deadlineDue || app->HasPendingScriptJobs()) {
                // A pending job is work due now: a window message or a posted
                // OS-queue callback ran a JS callback since the last pass and
                // resolved a Promise (App::HasPendingScriptJobs).
                app->Service();
            }
            // No vsync (the test hook), but something to draw: a dirty frame
            // still draws, on the timer clock and at most
            // every kNoVsyncDrawInterval, so a change is seen without a
            // compositor to pace it. Not while held paused, and not while
            // minimized (nothing is shown; a restore's WM_SIZE marks it dirty).
            const bool noVsyncDrawable = !forcePaused && !IsIconic(hwnd);
            if (noVsyncDrawable && (app->IsDirty() || g_dirty)
                && now - s_lastNoVsyncDraw >= kNoVsyncDrawInterval) {
                s_lastNoVsyncDraw = now;
                if (!updated) app->Update();
                const uint64_t presentsBefore = renderer ? renderer->GetPresentCount() : 0;
                app->Render();
                g_dirty = false;
                if (s_frameDiag) {
                    const bool presented = renderer && renderer->GetPresentCount() != presentsBefore;
                    ++(presented ? s_fdPresented : s_fdEmptyRenders);
                    if (presented) {
                        s_fdEndDrawMaxUs = std::max(s_fdEndDrawMaxUs, renderer->_lastEndDrawUs);
                        s_fdPresentMaxUs = std::max(s_fdPresentMaxUs, renderer->_lastPresentUs);
                    }
                }
            }
            // The vsync watchdog (the Mac's vsyncWatchdogAt:): frames wanted,
            // vsync not held off, the display awake as the OS reports it (not
            // the loop's g_vsyncDisplayAsleep), and no vsync pass for
            // kVsyncDeadInterval mean a display-on signal was missed or the
            // source died. Rebuild it and say so (a stall the tests count, the
            // watchdog count FRAME-DIAG prints), so a quiet watchdog never
            // hides a missed signal.
            const bool vsyncWanted = !forcePaused && !vsyncHeldOff()
                && (app->IsDirty() || g_dirty || app->WantsFrame());
            if (!vsyncWanted || !magerie::mainloop::VsyncWatchdogEnabled()) {
                s_noVsyncSince.reset();
            } else if (!s_noVsyncSince) {
                s_noVsyncSince = now;
                if (s_frameDiag) {
                    fprintf(stderr, "[FRAME-DIAG] no vsync pass from t=%.3f: the watchdog counts from here\n",
                        std::chrono::duration<double>(std::chrono::steady_clock::now() - s_fdLoopStart).count());
                }
            } else {
                const auto since = std::max(*s_noVsyncSince, g_vsyncLastBindAt);
                if (now - since >= kVsyncDeadInterval && now - s_lastWatchdogCheck >= kVsyncWatchdogCheckInterval) {
                    s_lastWatchdogCheck = now;
                    if (!g_osDisplayOff.load()) {   // asleep: no vsync is right
                        const int ms = static_cast<int>(std::chrono::duration_cast<std::chrono::milliseconds>(now - since).count());
                        magerie::mainloop::NoteVsyncWatchdogRebuild();
                        magerie::mainloop::ReportStall("vsync source silent while the display is awake (watchdog rebuilt it)", ms);
                        g_vsyncDisplayAsleep = false;
                        BindVsyncSource(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST));
                        s_noVsyncSince.reset();
                        if (s_frameDiag) fprintf(stderr, "[FRAME-DIAG] vsync source rebuilt: watchdog (%d ms silent)\n", ms);
                    }
                }
            }
            // Either can leave drawing or paced work behind: choose again.
            clock = pacedClock();
            if (clock == PacedClock::Vsync) continue;
            magerie::mainloop::SetDriverPaused(clock == PacedClock::None);
            s_nextDeadline = app->NextDeadline();
            std::optional<magerie::mainloop::Clock::time_point> until = s_nextDeadline;
            if (clock == PacedClock::Timer) {
                const auto tickAt = s_lastTimerTick + kTimerTick;
                if (!until || tickAt < *until) until = tickAt;
            }
            if (noVsyncDrawable && (app->IsDirty() || g_dirty)) {
                const auto drawAt = s_lastNoVsyncDraw + kNoVsyncDrawInterval;
                if (!until || drawAt < *until) until = drawAt;
            }
            if (s_noVsyncSince) {
                const auto checkAt = std::max(std::max(*s_noVsyncSince, g_vsyncLastBindAt) + kVsyncDeadInterval,
                                              s_lastWatchdogCheck + kVsyncWatchdogCheckInterval);
                if (!until || checkAt < *until) until = checkAt;
            }
            DWORD timeoutMs = INFINITE;
            if (until) {
                const auto left = *until - magerie::mainloop::Clock::now();
                const auto ms = std::chrono::ceil<std::chrono::milliseconds>(left).count();
                timeoutMs = ms <= 0 ? 0 : static_cast<DWORD>(std::min<long long>(ms, 0x7FFFFFFE));
            }
            // FRAME-DIAG keeps printing while idle.
            if (s_frameDiag) timeoutMs = std::min<DWORD>(timeoutMs, 1000);
            // Input or a posted/sent message (MWMO_INPUTAVAILABLE also
            // returns for input the budgeted pump left queued), a wake, the
            // deadline or the timer tick. timeBeginPeriod(1) keeps the
            // timeout to ~1 ms.
            { const auto fdW0 = std::chrono::high_resolution_clock::now(); const DWORD r = MsgWaitForMultipleObjectsEx(1, &g_wakeEvent, timeoutMs, QS_ALLINPUT, MWMO_INPUTAVAILABLE); FrameDiagNoteWait(fdW0, "idle", timeoutMs, r); }
            continue;
        }
        magerie::mainloop::SetDriverPaused(false);
        // One pass of the vsync clock: drawing waits on the frame-latency
        // waitable and the vblank grid below, paced work with nothing to draw
        // waits one refresh period. The window may have moved monitors.
        magerie::mainloop::NoteVsyncDelivered();
        s_noVsyncSince.reset();
        if (HMONITOR mon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST); mon != g_vsyncMonitor) {
            BindVsyncSource(mon);
        }

        // Frame-time instrumentation: log Update + Render duration plus a
        // per-D2D-primitive breakdown every 60 rendered frames to stderr.
        // Gated on env MAGERIE_FRAME_LOG=1 so production runs stay quiet;
        // set it (e.g. `$env:MAGERIE_FRAME_LOG="1"; .\run.ps1`) when
        // diagnosing a perf regression. The QueryPerformanceCounter calls
        // themselves are sub-microsecond so the overhead when enabled is
        // negligible.
        static int s_renderedFrames = 0;
        static int64_t s_updateAccUs = 0;
        static int64_t s_renderAccUs = 0;
        static int64_t s_totalAccUs = 0;
        // Per-window max trackers — a single 32ms outlier in a 60-frame
        // window vanishes into the 15ms average, but it's the spike that
        // shows up as a visible stutter. Logged alongside the averages so
        // "stutter every few seconds" is diagnosable from the log alone.
        static int64_t s_updateMaxUs = 0;
        static int64_t s_renderMaxUs = 0;
        static int64_t s_totalMaxUs = 0;
        // Rolling FPS mirrored into the frame log. `total` excludes the
        // top-of-loop pump (where per-move JS dispatch runs), so total can
        // read ~16.7ms while the true period is 25ms; fps= is the ground
        // truth (same rolling average the overlay shows).
        static float s_logFps = 60.0f;

        // Frame-rate cap state (paired with the sync-interval-0 Present).
        // g_vsyncPeriodQpc / g_vsyncMonitorHz (BindVsyncSource): FALLBACK
        // refresh period from the window's CURRENT monitor (integer Hz, so 59
        // for a 59.94 Hz mode). The primary period + phase source is the DWM
        // compositor clock, queried fresh each frame at the pace loop.
        // s_paceDeadlineQpc is the vblank-grid deadline the
        // previous frame proceeded at - NOT its pace-exit time. Stamping the
        // pace-EXIT time here was the 54fps bug: each frame re-added the
        // Sleep(1) poll overshoot (~1 ms) to the cadence and the grid
        // free-ran against the compositor (~17.7-18.5 ms/frame measured,
        // a duplicated compositor frame ~4-6x/sec = judder on all motion).
        static int64_t s_paceDeadlineQpc = 0;
        static int64_t s_qpcFreq = 0;

        auto frameStart = std::chrono::high_resolution_clock::now();

        magerie::PointerFrame(hwnd);
        app->Update();
        auto afterUpdate = std::chrono::high_resolution_clock::now();
        int64_t updateUs = std::chrono::duration_cast<std::chrono::microseconds>(afterUpdate - frameStart).count();

        // Render if dirty. The swap chain is created with
        // FRAME_LATENCY_WAITABLE_OBJECT (see D2DRenderer::CreateSwapChain),
        // so instead of Present() blocking ~vsync inside DXGI (the message
        // pump dead and input piling up), we wait on the latency-semaphore
        // handle just before Render, draining the pump every 1 ms.
        // Brush dabs commit to the GPU texture synchronously inside the
        // pump (session.dab → Canvas::Dab → BrushStamp compute), so by
        // the time Render() runs the texture already reflects samples
        // that arrived during the wait. Net effect: paint dab freshness
        // tracks input rate (~1-2 ms latency to the texture) instead of
        // frame rate (~16 ms latency to dispatch).
        if (app->IsDirty() || g_dirty) {
            HANDLE waitable = renderer ? renderer->GetFrameLatencyWaitable() : nullptr;
            if (waitable) {
                // Pace to the display refresh. Present uses sync interval 0
                // (non-blocking) when the waitable is active, so without this
                // the loop renders faster than the panel — the frame log showed
                // ~130 fps on a 60 Hz display, ~half the frames discarded by
                // DWM (wasted GPU). Hold until the next deadline on the
                // compositor's vblank grid, pumping so input keeps draining
                // (timeBeginPeriod(1) makes the 1 ms ticks real). This replaces
                // redundant re-renders with a pumped wait — it does NOT delay
                // the displayed frame, so input latency is unchanged. A frame
                // whose work already exceeds the period skips the wait and
                // resyncs the grid (the deadline is a floor on interval, never
                // a ceiling on a slow frame).
                //
                // The grid is DwmGetCompositionTimingInfo's qpcVBlank +
                // k * qpcRefreshPeriod, re-anchored every frame: deadlines
                // advance by exactly one TRUE refresh period and stay
                // phase-locked to the compositor. Two bugs lived here before
                // (2026-06, the "54 fps cap"): pacing off the previous
                // pace-EXIT time re-added the Sleep(1) poll overshoot (~1 ms)
                // to every frame, and EnumDisplaySettings' integer Hz (59 for
                // 59.94) skewed the period — net ~17.7-18.5 ms free-running
                // cadence on a 60 Hz panel, duplicating a compositor frame
                // ~4-6x/sec (visible judder on every drag/pan/animation).
                // The monitor query below remains as the period FALLBACK when
                // the DWM clock is unavailable or describes a different
                // monitor (mixed-refresh multi-monitor: trust DWM only when
                // it agrees with this window's monitor Hz to within 5 Hz).
                if (s_qpcFreq == 0) {
                    LARGE_INTEGER f; QueryPerformanceFrequency(&f);
                    s_qpcFreq = f.QuadPart;
                }
                // The fallback period: the window's monitor, bound at the top
                // of this pass (BindVsyncSource).
                int64_t pacePeriod = g_vsyncPeriodQpc;
                int64_t paceVBlank = 0;
                {
                    DWM_TIMING_INFO ti = {};
                    ti.cbSize = sizeof(ti);
                    if (SUCCEEDED(DwmGetCompositionTimingInfo(nullptr, &ti))
                        && ti.qpcRefreshPeriod > 0) {
                        double dwmHz = static_cast<double>(s_qpcFreq)
                                     / static_cast<double>(ti.qpcRefreshPeriod);
                        if (g_vsyncMonitorHz <= 0
                            || (dwmHz > g_vsyncMonitorHz - 5.0
                                && dwmHz < g_vsyncMonitorHz + 5.0)) {
                            pacePeriod = static_cast<int64_t>(ti.qpcRefreshPeriod);
                            paceVBlank = static_cast<int64_t>(ti.qpcVBlank);
                        }
                    }
                }
                if (s_frameLogEnabled && pacePeriod > 0) {
                    // One-shot (re-armed on >1% change) pace-source line so a
                    // MAGERIE_FRAME_LOG capture states which clock paces us.
                    static int64_t s_loggedPeriod = 0;
                    if (pacePeriod < s_loggedPeriod * 99 / 100
                        || pacePeriod > s_loggedPeriod * 101 / 100) {
                        s_loggedPeriod = pacePeriod;
                        fprintf(stderr, "[pace] period=%.3fms (%.2f Hz) source=%s\n",
                                pacePeriod * 1000.0 / static_cast<double>(s_qpcFreq),
                                static_cast<double>(s_qpcFreq) / static_cast<double>(pacePeriod),
                                paceVBlank > 0 ? "dwm-vblank-grid" : "monitor-fallback");
                        fflush(stderr);
                    }
                }
                if (s_paceDeadlineQpc != 0 && pacePeriod > 0) {
                    int64_t target = s_paceDeadlineQpc + pacePeriod;
                    int64_t targetPreSnap = target;
                    if (paceVBlank > 0) {
                        // Snap to the NEAREST compositor grid point so
                        // arithmetic drift never accumulates. delta can be
                        // negative (qpcVBlank may describe the in-progress
                        // composition pass), so round symmetrically.
                        int64_t delta = target - paceVBlank;
                        int64_t half = pacePeriod / 2;
                        int64_t k = (delta >= 0)
                            ? (delta + half) / pacePeriod
                            : -((-delta + half) / pacePeriod);
                        target = paceVBlank + k * pacePeriod;
                    }
                    LARGE_INTEGER nowQpc; QueryPerformanceCounter(&nowQpc);
                    if (s_frameLogEnabled) {
                        // One-shot raw dump of the pace arithmetic (first 8
                        // paced frames) for diagnosing pacing misbehavior.
                        static int s_paceDbgN = 0;
                        if (s_paceDbgN < 8) {
                            ++s_paceDbgN;
                            double fq = static_cast<double>(s_qpcFreq);
                            fprintf(stderr,
                                "[paceDbg] gapMs=%.3f preSnapGapMs=%.3f vbAgeMs=%.3f periodMs=%.3f late=%d\n",
                                (target - nowQpc.QuadPart) * 1000.0 / fq,
                                (targetPreSnap - nowQpc.QuadPart) * 1000.0 / fq,
                                (nowQpc.QuadPart - paceVBlank) * 1000.0 / fq,
                                pacePeriod * 1000.0 / fq,
                                nowQpc.QuadPart >= target ? 1 : 0);
                            fflush(stderr);
                        }
                    }
                    if (nowQpc.QuadPart >= target) {
                        // Slow frame: consume the CURRENT grid slot and proceed
                        // immediately — never burst to catch up. Stamp the
                        // slot's grid point (floor of now on the grid), NOT raw
                        // `now`: an off-grid stamp lets the next nearest-snap
                        // pull the deadline up to half a period BELOW now,
                        // which re-trips this branch every frame and disables
                        // pacing entirely (the first cut of this code free-ran
                        // at ~9-13 ms/frame exactly that way).
                        int64_t stamp = nowQpc.QuadPart;
                        if (paceVBlank > 0) {
                            int64_t delta = nowQpc.QuadPart - paceVBlank;
                            int64_t q = delta / pacePeriod;
                            if (delta % pacePeriod < 0) q -= 1;  // floor, not trunc
                            stamp = paceVBlank + q * pacePeriod;
                        }
                        s_paceDeadlineQpc = stamp;
                    } else {
                        for (int paceIter = 0; paceIter < 240; ++paceIter) {
                            QueryPerformanceCounter(&nowQpc);
                            if (nowQpc.QuadPart >= target) break;
                            if (PumpMessages()) return static_cast<int>(msg.wParam);
                            // ~1 ms nap (timeBeginPeriod(1) is active). Deliberately a
                            // plain Sleep, NOT a wait on the frame-latency semaphore:
                            // that semaphore is consumed by the real wait below, and
                            // napping on it here could swallow a frame-retire signal
                            // the next frame's wait needs (a periodic 1-frame stall).
                            { const auto fdW0 = std::chrono::high_resolution_clock::now(); Sleep(1); FrameDiagNoteWait(fdW0, "pace nap", 1); }
                        }
                        // Stamp the DEADLINE, not the exit time: feeding the
                        // ~1 ms poll overshoot into the next deadline is what
                        // decayed the cadence to ~54 fps.
                        s_paceDeadlineQpc = target;
                    }
                } else {
                    LARGE_INTEGER nowQpc; QueryPerformanceCounter(&nowQpc);
                    s_paceDeadlineQpc = nowQpc.QuadPart;
                }

                // Reconcile any React state set by events dispatched during
                // the pace wait. Cheap (~30 µs) and only does real work if
                // something actually changed; without it, cursor preview /
                // stroke overlay / lasso preview state from late-arriving
                // input would lag by one frame. What was posted to the
                // MainThreadQueue during the wait drains first, as at the top
                // of the pass: this Update ticks the timers, and a timer due
                // in the wait ran ahead of a callback posted before it (#824).
                if (MainThreadQueue::Drain()) g_dirty = true;
                app->Update();

                // The frame slot is taken LAST, just before Render (#1305), after
                // the pace and the second Update. Taken first, it held a composed
                // window's slider drag at about 41 presents/s on a 60 Hz display,
                // against 52 taken last. Input that arrives during this wait is
                // dispatched (the pump below) and drawn by the next frame; a
                // brush dab still lands in the canvas texture at once.
                // The budget (#1305 set G, a 60 Hz display, the window composed):
                // a present later than about 10 ms after the vblank is shown a
                // refresh late; before 8 ms nearly all make the next vblank. So
                // the work between this wait's return (at the vblank) and the
                // present has to stay well under 8 ms.
                // One successful wait per Present (D2DRenderer::FrameSlotHeld).
                // This branch also runs on g_dirty alone (a MainThreadQueue
                // drain, MarkDirty) with a clean app, and App::Render() then
                // draws nothing: that pass keeps the slot it took, and the
                // next pass draws in it without waiting again. Waiting again
                // found the count spent and, unless DXGI happened to refill
                // it, ran out the 100 ms cap: a ~140 ms freeze on the first
                // frame drawn after a stroke's commit (b074107f, 133-158 ms
                // on the ASUS; frame-latency-slot.test.tsx).
                if (renderer->FrameSlotHeld()) {
                    if (s_frameDiag) ++s_fdSlotReuses;
                } else {
                    renderer->NoteFrameSlotWaitBegun();
                    // 100 × 1 ms = 100 ms safety cap, well beyond any
                    // reasonable vsync interval. If the wait keeps timing
                    // out past that, DXGI is wedged: fall through to
                    // Render() so DXGI either succeeds or surfaces an error
                    // on Present (which the RECREATE_TARGET / DEVICE_REMOVED
                    // branches handle).
                    int waitIter = 0;
                    for (; waitIter < 100; ++waitIter) {
                        // Third arg is bAlertable=FALSE: we don't dispatch
                        // APCs during the wait, so let the kernel skip the
                        // alertable bookkeeping. (WaitForSingleObject would
                        // work too; WaitForSingleObjectEx is just the more
                        // explicit form.)
                        DWORD result = WAIT_TIMEOUT;
                        if (mainloop::FrameLatencyWaitHeldForTests()) {
                            // A test's hold (_holdFrameLatencyWaitForTests): the
                            // waitable reads unsignalled, as when the GPU still
                            // holds the frame, and its count stays untaken.
                            { const auto fdW0 = std::chrono::high_resolution_clock::now(); Sleep(1); FrameDiagNoteWait(fdW0, "slot-held nap", 1); }
                            mainloop::NoteFrameLatencyWaitHeldForTests();
                        } else {
                            { const auto fdW0 = std::chrono::high_resolution_clock::now(); result = WaitForSingleObjectEx(waitable, 1, FALSE); FrameDiagNoteWait(fdW0, "frame slot", 1); }
                        }
                        if (result == WAIT_OBJECT_0) {
                            renderer->NoteFrameSlotTaken();
                            break;
                        }
                        if (result != WAIT_TIMEOUT) break;
                        if (PumpMessages()) return static_cast<int>(msg.wParam);
                    }
                    if (waitIter == 100 && s_frameDiag) ++s_fdWaitCaps;
                }
            }

            // FPS tracking: rolling average over the last 60 RENDERED frames.
            // Mirrors macOS MetalView's renderFrame — SetCurrentFPS BEFORE
            // Render so the debug overlay drawn inside EndFrame shows the
            // fresh value, SetFrameTiming AFTER (1-frame-old layout/render ms,
            // same ordering as Mac). Only rendered iterations sample here;
            // an idle gap (the Sleep(1) branch doesn't render) yields one
            // oversized delta on resume, which we drop (>0.1s) rather than
            // let it crater the average toward 0 fps.
            {
                static double s_frameTimes[60];
                static int s_fpsIndex = 0;
                static bool s_fpsPrimed = false;
                static auto s_lastFpsTime = std::chrono::high_resolution_clock::now();

                auto fpsNow = std::chrono::high_resolution_clock::now();
                double dt = std::chrono::duration<double>(fpsNow - s_lastFpsTime).count();
                s_lastFpsTime = fpsNow;

                if (!s_fpsPrimed) {
                    for (int i = 0; i < 60; i++) s_frameTimes[i] = 1.0 / 60.0;
                    s_fpsPrimed = true;
                } else if (dt > 0.0 && dt < 0.1) {
                    s_frameTimes[s_fpsIndex] = dt;
                    s_fpsIndex = (s_fpsIndex + 1) % 60;
                }

                double total = 0.0;
                for (int i = 0; i < 60; i++) total += s_frameTimes[i];
                float fps = total > 0.0 ? static_cast<float>(60.0 / total) : 60.0f;
                app->SetCurrentFPS(fps);
                s_logFps = fps;
            }

            // App::Render() draws (and presents) only a dirty app, so a pass
            // that ran on g_dirty alone presents nothing and keeps the frame
            // slot for the next one (the wait above).
            const uint64_t presentsBefore = renderer ? renderer->GetPresentCount() : 0;
            app->Render();
            g_dirty = false;
            const bool presented = renderer && renderer->GetPresentCount() != presentsBefore;
            if (presented && TestWindowShownCheckDue(renderer->GetPresentCount())) {
                int lag = -1;
                const bool live = renderer->FrameStatisticsLive(&lag);
                NoteTestWindowShown(hwnd, renderer->GetPresentCount(), live, lag);
            }
            if (s_frameDiag) {
                ++(presented ? s_fdPresented : s_fdEmptyRenders);
                if (presented) {
                    s_fdEndDrawMaxUs = std::max(s_fdEndDrawMaxUs, renderer->_lastEndDrawUs);
                    s_fdPresentMaxUs = std::max(s_fdPresentMaxUs, renderer->_lastPresentUs);
                }
            }
            if (s_presentLog && presented) {
                LARGE_INTEGER q; QueryPerformanceCounter(&q);
                fprintf(stderr, "[PRESENT] %.3f\n", static_cast<double>(q.QuadPart) * 1000.0 / s_diagQpcFreq);
            }

            // #490: re-render one extra frame after the very first present.
            // The first frame's draw composites freshly-created text/glyph
            // textures whose D2D content has not necessarily completed by
            // composite time, so frame 1 can present blank or garbage glyph
            // cells (field symptom: the JS caption buttons showing as a
            // single "box with an X" at the top-right). The render loop is
            // dirty-gated, so without this the bad frame stays on screen
            // until the first input/activation event re-renders. One extra
            // frame at the next vsync redraws from the now-complete cached
            // textures; verified to clear the artifact with no input.
            static bool s_firstPresentDone = false;
            if (!s_firstPresentDone) {
                s_firstPresentDone = true;
                app->SetDirty();
            }

            // Push this frame's layout/render timings for the FPS overlay's
            // L:/R: readouts (mirrors MetalView.mm:242).
            app->GetRenderer().SetFrameTiming(app->GetLastLayoutTimeUs(),
                                                app->GetLastRenderTimeUs());

            auto afterRender = std::chrono::high_resolution_clock::now();
            int64_t renderUs = std::chrono::duration_cast<std::chrono::microseconds>(afterRender - afterUpdate).count();
            int64_t totalUs = std::chrono::duration_cast<std::chrono::microseconds>(afterRender - frameStart).count();

            s_updateAccUs += updateUs;
            s_renderAccUs += renderUs;
            s_totalAccUs += totalUs;
            if (updateUs > s_updateMaxUs) s_updateMaxUs = updateUs;
            if (renderUs > s_renderMaxUs) s_renderMaxUs = renderUs;
            if (totalUs > s_totalMaxUs) s_totalMaxUs = totalUs;
            ++s_renderedFrames;

            if (s_renderedFrames >= 60) {
                if (s_frameLogEnabled) {
                    int64_t layoutUs = app->GetLastLayoutTimeUs();
                    int64_t innerRenderUs = app->GetLastRenderTimeUs();
                    int64_t endDrawUs = renderer ? renderer->_lastEndDrawUs : 0;
                    int64_t presentUs = renderer ? renderer->_lastPresentUs : 0;
                    fprintf(stderr,
                        "[frame x60] fps=%.1f total=%lldus(max=%lldus) update=%lldus(max=%lldus) "
                        "render=%lldus(max=%lldus) "
                        "(last frame: layout=%lldus innerRender=%lldus endDraw=%lldus present=%lldus) "
                        "outside: pump=%lldus(max=%lldus) mtq=%lldus(max=%lldus)\n",
                        s_logFps,
                        static_cast<long long>(s_totalAccUs / s_renderedFrames),
                        static_cast<long long>(s_totalMaxUs),
                        static_cast<long long>(s_updateAccUs / s_renderedFrames),
                        static_cast<long long>(s_updateMaxUs),
                        static_cast<long long>(s_renderAccUs / s_renderedFrames),
                        static_cast<long long>(s_renderMaxUs),
                        static_cast<long long>(layoutUs),
                        static_cast<long long>(innerRenderUs),
                        static_cast<long long>(endDrawUs),
                        static_cast<long long>(presentUs),
                        static_cast<long long>(s_pumpAccUs / s_renderedFrames),
                        static_cast<long long>(s_pumpMaxUs),
                        static_cast<long long>(s_mtqAccUs / s_renderedFrames),
                        static_cast<long long>(s_mtqMaxUs));

                    if (renderer) {
                        const auto& p = renderer->_lastPrim;
                        fprintf(stderr,
                            "  prim/frame: fillRect=%dx/%lldus fillRR=%dx/%lldus grad=%dx/%lldus "
                            "strokeRect=%dx/%lldus strokeRR=%dx/%lldus text=%dx/%lldus "
                            "texQuad=%dx/%lldus tri=%dx/%lldus triA=%dx/%lldus "
                            "pushLayer=%dx/%lldus popLayer=%dx/%lldus "
                            "pushClip=%dx/%lldus pushRClip=%dx/%lldus\n",
                            p.fillRectCalls,         static_cast<long long>(p.fillRectUs),
                            p.fillRoundedRectCalls,  static_cast<long long>(p.fillRoundedRectUs),
                            p.fillGradientCalls,     static_cast<long long>(p.fillGradientUs),
                            p.strokeRectCalls,       static_cast<long long>(p.strokeRectUs),
                            p.strokeRoundedRectCalls,static_cast<long long>(p.strokeRoundedRectUs),
                            p.drawTextCalls,         static_cast<long long>(p.drawTextUs),
                            p.drawTexturedQuadCalls, static_cast<long long>(p.drawTexturedQuadUs),
                            p.drawTrianglesCalls,    static_cast<long long>(p.drawTrianglesUs),
                            p.drawTriAlphaCalls,     static_cast<long long>(p.drawTriAlphaUs),
                            p.pushLayerCalls,        static_cast<long long>(p.pushLayerUs),
                            p.popLayerCalls,         static_cast<long long>(p.popLayerUs),
                            p.pushClipCalls,         static_cast<long long>(p.pushClipUs),
                            p.pushRoundedClipCalls,  static_cast<long long>(p.pushRoundedClipUs));
                    }
                    fflush(stderr);
                }
                s_renderedFrames = 0;
                s_updateAccUs = 0;
                s_renderAccUs = 0;
                s_totalAccUs = 0;
                s_updateMaxUs = 0;
                s_renderMaxUs = 0;
                s_totalMaxUs = 0;
                s_pumpAccUs = 0;
                s_pumpMaxUs = 0;
                s_mtqAccUs = 0;
                s_mtqMaxUs = 0;
            }
        } else {
            // Paced work but nothing to draw (a pipeline slice, a video
            // session between frames, rAF, a gesture holding still): the next
            // Update is one refresh away, as a display link would tick it.
            // Nothing is presented, so the phase does not matter, only the
            // period. Input, a wake or a sent message ends the wait early.
            int64_t period = g_vsyncPeriodQpc;
            if (s_qpcFreq == 0) {
                LARGE_INTEGER f; QueryPerformanceFrequency(&f);
                s_qpcFreq = f.QuadPart;
            }
            if (period <= 0) period = s_qpcFreq / 60;
            const auto tickAt = frameStart + std::chrono::microseconds(period * 1000000 / s_qpcFreq);
            const auto left = std::chrono::ceil<std::chrono::milliseconds>(
                tickAt - std::chrono::high_resolution_clock::now()).count();
            if (left > 0) {
                const auto fdW0 = std::chrono::high_resolution_clock::now();
                const DWORD r = MsgWaitForMultipleObjectsEx(1, &g_wakeEvent, static_cast<DWORD>(left),
                                                            QS_ALLINPUT, MWMO_INPUTAVAILABLE);
                FrameDiagNoteWait(fdW0, "refresh tick", static_cast<DWORD>(left), r);
            }
        }
    }
}

} // namespace magerie
