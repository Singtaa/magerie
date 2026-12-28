// The headless host on Windows (WindowsHeadlessHost.h). Mirrors
// platform/apple/macos/HeadlessHost.mm: the same pass, the same clock, the
// same callbacks, with Win32 waits in place of the CFRunLoop.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include "platform/windows/WindowsHeadlessHost.h"

#include <windows.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <exception>
#include <functional>
#include <memory>
#include <string>
#include <thread>

#include "app/App.h"
#include "os/StderrTee.h"
#include "platform/windows/D2DRenderer.h"
#include "platform/windows/DirectWriteEngine.h"
#include "runtime/MainLoop.h"
#include "runtime/TestConfig.h"
#include "scripting/ScriptLoader.h"

namespace magerie {

namespace {

// MetalView's timer clock, as HeadlessHost.mm runs it: with no vsync, Update
// at 60 Hz while something wants frames, and a dirty frame drawn at most every
// 100 ms. A picture forces its own frame (forceRender).
constexpr double kTickSec = 1.0 / 60.0;
constexpr double kRenderSec = 0.1;

// Thread messages to the main thread (there is no window to post to). The
// OS main queue's items, as WM_MAGERIE_RUN_POSTED carries them in the
// windowed app: lParam owns a heap std::function<void()>.
constexpr UINT WM_HEADLESS_RUN_POSTED = WM_APP + 0x769;
// A quit from another thread (a console control event).
constexpr UINT WM_HEADLESS_QUIT = WM_APP + 0x76A;

DWORD g_mainThread = 0;
HANDLE g_wakeEvent = nullptr;
// Set by another process to quit this one cleanly, the Windows twin of the
// Mac's SIGTERM (the launcher's stop when the agent server cannot be
// reached): Local\MagerieQuit-<pid>.
HANDLE g_quitEvent = nullptr;
// Signalled once shutdown is done, so a console close waits for it.
HANDLE g_doneEvent = nullptr;
std::atomic<bool> g_shuttingDown{false};

double Now() {
    using namespace std::chrono;
    return duration<double>(steady_clock::now().time_since_epoch()).count();
}

// A throw out of a pass must not end the loop with the agent server still
// listening: every call into the App is guarded, as HeadlessHost.mm's are.
template <class F>
void Guarded(const char* what, F&& f) {
    try {
        f();
    } catch (const std::exception& e) {
        std::fprintf(stderr, "[headless] C++ exception in %s: %s\n", what, e.what());
    } catch (...) {
        std::fprintf(stderr, "[headless] unknown exception in %s\n", what);
    }
}

// Ctrl+C, Ctrl+Break, a console close, a logoff or a shutdown quit as
// quit_app does, so the runtime file goes and the server closes. Runs on a
// system thread: it asks the main thread, then (for the events after which
// Windows ends the process on return) waits for the shutdown to finish.
BOOL WINAPI ConsoleControl(DWORD type) {
    std::fprintf(stderr, "[headless] console event %lu: quitting\n", static_cast<unsigned long>(type));
    ::PostThreadMessageW(g_mainThread, WM_HEADLESS_QUIT, 0, 0);
    if (type == CTRL_CLOSE_EVENT || type == CTRL_LOGOFF_EVENT || type == CTRL_SHUTDOWN_EVENT) {
        if (g_doneEvent) ::WaitForSingleObject(g_doneEvent, 4000);
    }
    return TRUE;
}

// The launcher's pipe on stdin (--parent-pipe, #1286), the twin of
// HeadlessHost.mm's watchParent: EOF (the launcher closed its end, exited,
// crashed or was ended) quits as a console Ctrl+C does, and a quit not
// finished parentGraceMs later ends the process: the main thread is wedged,
// and the launcher holds no pid to end it by, by design. A `detach` line
// ends the watch, so the app outlives the pipe (start, once it is up). Read
// on a thread of its own, so a wedged main thread still sees EOF. Ended so,
// the app skips its shutdown: its runtime file stays (the launcher and the
// router skip a dead pid's) and nothing unsaved is saved (run quits
// discarding anyway). The exit code is timeout(1)'s.
constexpr UINT kParentGoneExit = 124;

void WatchParent() {
    // A pipe: WinMain refused anything else before this ran.
    HANDLE in = ::GetStdHandle(STD_INPUT_HANDLE);
    std::thread([in] {
        std::string pending;
        char buf[256];
        for (;;) {
            DWORD n = 0;
            if (!::ReadFile(in, buf, sizeof(buf), &n, nullptr) || n == 0) break;   // EOF or a broken pipe
            pending.append(buf, n);
            for (size_t nl; (nl = pending.find('\n')) != std::string::npos;) {
                std::string line = pending.substr(0, nl);
                pending.erase(0, nl + 1);
                if (!line.empty() && line.back() == '\r') line.pop_back();
                if (line == "detach") {
                    std::fprintf(stderr, "[headless] detached from the parent's pipe\n");
                    return;
                }
            }
        }
        std::fprintf(stderr, "[headless] the parent's pipe closed: quitting\n");
        ::PostThreadMessageW(g_mainThread, WM_HEADLESS_QUIT, 0, 0);
        const int graceMs = magerie::g_testConfig.parentGraceMs;
        if (g_doneEvent && ::WaitForSingleObject(g_doneEvent, static_cast<DWORD>(graceMs)) == WAIT_OBJECT_0) return;
        std::fprintf(stderr, "[headless] still running %d ms after the parent's pipe closed: ending it\n", graceMs);
        // TerminateProcess runs no atexit: the stderr tee would keep the line.
        magerie::os::FlushStderrTee();
        ::TerminateProcess(::GetCurrentProcess(), kParentGoneExit);
    }).detach();
}

class Host {
public:
    explicit Host(const HeadlessHostOptions& options) : _options(options) {}

    bool Start() {
        const int pxW = std::max(1, static_cast<int>(std::lround(_options.width * _options.scale)));
        const int pxH = std::max(1, static_cast<int>(std::lround(_options.height * _options.scale)));
        _renderer = std::make_unique<D2DRenderer>();
        if (!_renderer->InitializeOffscreen(pxW, pxH, _options.scale, _options.light)) {
            std::fprintf(stderr, _options.light ? "[headless] no WARP Direct3D 11 device: cannot run --light\n"
                                                : "[headless] no Direct3D 11 device: cannot run\n");
            return false;
        }
        _textEngine = std::make_unique<DirectWriteEngine>();
        if (!_textEngine->Initialize(_renderer.get())) {
            std::fprintf(stderr, "[headless] DirectWrite did not start: cannot run\n");
            return false;
        }
        _app = std::make_unique<App>();
        if (!_options.documentPath.empty()) _app->SetDocumentFilePath(_options.documentPath);

        // The document commands a window answers (WinMain.cpp) have no
        // meaning here but quit: one board per process, opened and replaced
        // in place by JS.
        _app->SetDocumentCommandCallback([this](const std::string& command, const std::string&) -> bool {
            if (command != "quit") return false;
            QuitAfter(0.25);
            return true;
        });

        // The board's size: what a window would report from its client area,
        // before the bundle mounts against it (#490).
        _app->SetBackingScale(_options.scale);
        _app->SetWindowSize(_options.width, _options.height);
        _app->Initialize(_renderer.get(), _textEngine.get());
        if (!_options.bundlePath.empty()) ScriptLoader::SetScriptPath(_options.bundlePath);
        _app->MarkWindowChanged();
        std::fprintf(stderr, "[headless] board %dx%d at %.1fx, no window%s\n", _options.width, _options.height,
                     _options.scale, _options.light ? ", on the CPU (WARP)" : "");
        return true;
    }

    int Run() {
        HANDLE waits[2] = {g_wakeEvent, g_quitEvent};
        const DWORD waitCount = g_quitEvent ? 2 : 1;
        while (!_done) {
            Drain();
            if (_done) break;
            if (_quitAt > 0 && Now() >= _quitAt) {
                Shutdown();
                break;
            }
            const double in = Pass();
            if (_done) break;
            double wait = in;
            if (_quitAt > 0) wait = std::min(wait, std::max(0.0, _quitAt - Now()));
            const DWORD ms = wait >= 3600.0 ? INFINITE : static_cast<DWORD>(std::ceil(wait * 1000.0));
            const DWORD r = ::MsgWaitForMultipleObjectsEx(waitCount, waits, ms, QS_ALLINPUT, MWMO_INPUTAVAILABLE);
            if (g_quitEvent && r == WAIT_OBJECT_0 + 1) {
                std::fprintf(stderr, "[headless] quit event: quitting\n");
                QuitAfter(0);
            }
        }
        return _exitCode;
    }

    void QuitAfter(double delay) {
        if (_quitAt > 0) return;
        _quitAt = Now() + std::max(0.0, delay);
        if (g_wakeEvent) ::SetEvent(g_wakeEvent);
    }

    void Shutdown() {
        if (_done) return;
        _done = true;
        g_shuttingDown = true;
        magerie::mainloop::SetOSMainQueuePost(nullptr);
        if (_app) {
            Guarded("shutdown", [this] { _app->Shutdown(); });
            _app.reset();
        }
        if (_textEngine) _textEngine->Shutdown();
        _textEngine.reset();
        if (_renderer) _renderer->Shutdown();
        _renderer.reset();
        // Items still queued go unrun, as the windowed app's do at exit.
        MSG m;
        while (::PeekMessageW(&m, nullptr, WM_HEADLESS_RUN_POSTED, WM_HEADLESS_RUN_POSTED, PM_REMOVE)) {
            delete reinterpret_cast<std::function<void()>*>(m.lParam);
        }
    }

private:
    // Every message this thread has: the OS queue's items, a quit, and the
    // hidden windows COM and Media Foundation keep on this thread.
    void Drain() {
        MSG msg;
        while (!_done && ::PeekMessageW(&msg, nullptr, 0, 0, PM_REMOVE)) {
            if (msg.message == WM_QUIT) {
                _exitCode = static_cast<int>(msg.wParam);
                QuitAfter(0);
                continue;
            }
            if (msg.hwnd == nullptr && msg.message == WM_HEADLESS_RUN_POSTED) {
                std::unique_ptr<std::function<void()>> fn(reinterpret_cast<std::function<void()>*>(msg.lParam));
                if (fn && *fn && _app) Guarded("a posted item", [&fn] { (*fn)(); });
                continue;
            }
            if (msg.hwnd == nullptr && msg.message == WM_HEADLESS_QUIT) {
                QuitAfter(0);
                continue;
            }
            ::TranslateMessage(&msg);
            ::DispatchMessageW(&msg);
        }
    }

    // One pass (HeadlessHost.mm -pass); returns seconds until the next thing due.
    double Pass() {
        App* app = _app.get();
        if (!app || _quitAt > 0) return 1.0e9;
        // A headless export steps its frames back to back, one a pass, so
        // requests and a quit are still served between steps.
        if (app->DrivesFrames()) {
            magerie::mainloop::ConsumeWake();
            Guarded("an export step", [app] { app->StepFrame(); });
            _lastRenderAt = _lastTickAt = Now();
            magerie::mainloop::SetDriverPaused(false);
            return 0.0;
        }
        const bool woken = magerie::mainloop::ConsumeWake();
        const double now = Now();
        const auto deadline = app->NextDeadline();
        const bool deadlineDue = deadline && *deadline <= magerie::mainloop::Clock::now();

        if (app->IsDirty() && now - _lastRenderAt >= kRenderSec * 0.9) {
            _lastRenderAt = now;
            _lastTickAt = now;
            Guarded("a frame", [app] {
                app->MaybeCheckHotReload();
                app->Update();
                if (app->IsDirty()) app->Render();
            });
        } else if (app->WantsFrame() && now - _lastTickAt >= kTickSec * 0.9) {
            _lastTickAt = now;
            Guarded("a tick", [app] {
                app->MaybeCheckHotReload();
                app->Update();
            });
        } else if (woken || deadlineDue || app->HasPendingScriptJobs()) {
            Guarded("a service pass", [app] {
                app->MaybeCheckHotReload();
                app->Service();
            });
        }
        if (_done || !_app || _quitAt > 0) return 0.0;   // quit asked inside the pass

        // Wait for whatever is due next.
        const bool wants = app->WantsFrame();
        const bool dirty = app->IsDirty();
        magerie::mainloop::SetDriverPaused(!wants && !dirty);
        double in = 1.0e9;
        if (auto next = app->NextDeadline()) {
            in = std::max(0.0, std::chrono::duration<double>(*next - magerie::mainloop::Clock::now()).count());
        }
        const double after = Now();
        if (wants) in = std::min(in, std::max(0.0, _lastTickAt + kTickSec - after));
        if (dirty) in = std::min(in, std::max(0.0, _lastRenderAt + kRenderSec - after));
        return in;
    }

    HeadlessHostOptions _options;
    std::unique_ptr<D2DRenderer> _renderer;
    std::unique_ptr<DirectWriteEngine> _textEngine;
    std::unique_ptr<App> _app;
    double _lastTickAt = 0;
    double _lastRenderAt = 0;
    double _quitAt = 0;
    bool _done = false;
    int _exitCode = 0;
};

}  // namespace

int RunHeadlessHost(const HeadlessHostOptions& options) {
    g_mainThread = ::GetCurrentThreadId();
    // Make this thread's message queue before anything posts to it.
    MSG peek;
    ::PeekMessageW(&peek, nullptr, WM_USER, WM_USER, PM_NOREMOVE);

    // The main loop's wake, before App exists so no producer wakes first.
    g_wakeEvent = ::CreateEventW(nullptr, FALSE, FALSE, nullptr);
    magerie::mainloop::SetWakeHandler([] { if (g_wakeEvent) ::SetEvent(g_wakeEvent); });
    // The OS main queue: each item rides a thread message posted from a
    // thread-pool thread, as the windowed app's ride a window message.
    struct Post { DWORD thread; std::function<void()>* item; };
    magerie::mainloop::SetOSMainQueuePost([](std::function<void()> fn) {
        if (g_shuttingDown) return;
        auto* post = new Post{g_mainThread, new std::function<void()>(std::move(fn))};
        const bool submitted = ::TrySubmitThreadpoolCallback([](PTP_CALLBACK_INSTANCE, void* ctx) {
            std::unique_ptr<Post> p(static_cast<Post*>(ctx));
            if (!::PostThreadMessageW(p->thread, WM_HEADLESS_RUN_POSTED, 0, reinterpret_cast<LPARAM>(p->item))) delete p->item;
        }, post, nullptr);
        if (!submitted) { delete post->item; delete post; }
    });

    const std::wstring quitName = L"Local\\MagerieQuit-" + std::to_wstring(::GetCurrentProcessId());
    g_quitEvent = ::CreateEventW(nullptr, TRUE, FALSE, quitName.c_str());
    g_doneEvent = ::CreateEventW(nullptr, TRUE, FALSE, nullptr);
    ::SetConsoleCtrlHandler(ConsoleControl, TRUE);
    // Before the App starts: a start that wedges still sees its parent go.
    if (magerie::g_testConfig.WatchesParent()) WatchParent();

    int code = 0;
    {
        Host host(options);
        if (host.Start()) {
            code = host.Run();
        } else {
            code = 1;
        }
        host.Shutdown();
    }

    ::SetConsoleCtrlHandler(ConsoleControl, FALSE);
    magerie::mainloop::SetWakeHandler(nullptr);
    if (g_doneEvent) ::SetEvent(g_doneEvent);
    if (g_quitEvent) { ::CloseHandle(g_quitEvent); g_quitEvent = nullptr; }
    if (g_wakeEvent) { ::CloseHandle(g_wakeEvent); g_wakeEvent = nullptr; }
    return code;
}

}  // namespace magerie
