#import "platform/apple/macos/HeadlessHost.h"

#import <AppKit/AppKit.h>
#import <Metal/Metal.h>
#import <QuartzCore/QuartzCore.h>

#include <algorithm>
#include <cerrno>
#include <chrono>
#include <csignal>
#include <cstdio>
#include <exception>
#include <memory>
#include <optional>
#include <string>
#include <thread>
#include <unistd.h>

#include "app/App.h"
#include "os/StderrTee.h"
#import "platform/apple/macos/MagerieCursorImages.h"
#include "platform/apple/shared/CoreTextEngine.h"
#include "platform/apple/shared/MetalRenderer.h"
#include "runtime/MainLoop.h"
#include "runtime/TestConfig.h"

namespace {
// MetalView's timer clock (MetalView.mm): with no vsync, Update at 60 Hz while
// something wants frames, and a dirty frame drawn at most every 100 ms. A
// window whose display sleeps runs exactly this, so the headless pump is not a
// new pacing to get right. A picture forces its own frame (forceRender).
constexpr double kTickSec = 1.0 / 60.0;
constexpr double kRenderSec = 0.1;

// The exit code of a process ended because its quit outlasted the parent's
// grace (TestConfig::parentGraceMs): timeout(1)'s.
constexpr int kParentGoneExit = 124;

// A throw out of a run-loop callout leaves CFRunLoop believing the observer
// still runs, and it never calls it again: no frames, no agent requests.
// Every call into the App is guarded, as MetalView's are.
template <class F>
void Guarded(const char* what, F&& f) {
    try {
        @try {
            f();
        } @catch (NSException* e) {
            std::fprintf(stderr, "[headless] exception in %s: %s: %s\n", what, e.name.UTF8String ?: "?",
                         e.reason.UTF8String ?: "");
        }
    } catch (const std::exception& e) {
        std::fprintf(stderr, "[headless] C++ exception in %s: %s\n", what, e.what());
    } catch (...) {
        std::fprintf(stderr, "[headless] unknown exception in %s\n", what);
    }
}
}  // namespace

@implementation HeadlessHost {
    std::unique_ptr<magerie::MetalRenderer> _renderer;
    std::unique_ptr<magerie::CoreTextEngine> _textEngine;
    std::unique_ptr<magerie::App> _app;
    CFRunLoopObserverRef _observer;
    CFRunLoopTimerRef _timer;
    double _lastTickAt;
    double _lastRenderAt;
    BOOL _quitting;
    dispatch_source_t _sigterm;
    dispatch_source_t _sigint;
}

- (instancetype)initWithDocumentPath:(NSString*)documentPath width:(int)width height:(int)height scale:(float)scale {
    self = [super init];
    if (!self) return nil;

    id<MTLDevice> device = MTLCreateSystemDefaultDevice();
    if (!device) {
        std::fprintf(stderr, "[headless] no Metal device: cannot run\n");
        return nil;
    }
    _renderer = std::make_unique<magerie::MetalRenderer>((__bridge void*)device, nullptr);
    _textEngine = std::make_unique<magerie::CoreTextEngine>((__bridge void*)device);
    // Before the App starts: a start that wedges still sees its parent go.
    if (magerie::g_testConfig.WatchesParent()) [self watchParent];

    _app = std::make_unique<magerie::App>();
    if (documentPath.length) _app->SetDocumentFilePath(documentPath.UTF8String);

    // The document commands a window answers (MagerieWindowController.mm)
    // have no meaning here but quit: one board per process, opened and
    // replaced in place by JS.
    __weak HeadlessHost* weakSelf = self;
    _app->SetDocumentCommandCallback([weakSelf](const std::string& command, const std::string&) -> bool {
        HeadlessHost* strongSelf = weakSelf;
        if (!strongSelf || command != "quit") return false;
        [strongSelf quitAfter:0.25];
        return true;
    });

    // An export draws the take's cursor into its frames, as a window's does.
    _app->SetCursorImages(MagerieSystemCursorImage);

    _app->Initialize(_renderer.get(), _textEngine.get());

    // The board's size: what a window would report from its view.
    _renderer->SetScale(scale);
    _app->SetBackingScale(scale);
    _renderer->Resize(width, height);
    _app->SetWindowSize(width, height);
    _app->MarkWindowChanged();

    [self startPump];
    [self catchSignals];
    std::fprintf(stderr, "[headless] board %dx%d at %.1fx, no window\n", width, height, scale);
    return self;
}

- (void)startPump {
    magerie::mainloop::SetWakeHandler([] { CFRunLoopWakeUp(CFRunLoopGetMain()); });
    __weak HeadlessHost* weakSelf = self;
    _observer = CFRunLoopObserverCreateWithHandler(kCFAllocatorDefault, kCFRunLoopBeforeWaiting | kCFRunLoopExit,
                                                   true, 0, ^(CFRunLoopObserverRef, CFRunLoopActivity) {
                                                       HeadlessHost* strongSelf = weakSelf;
                                                       if (strongSelf) [strongSelf pass];
                                                   });
    CFRunLoopAddObserver(CFRunLoopGetMain(), _observer, kCFRunLoopCommonModes);
    // Wakes the loop at the next thing due; the pass does the work.
    _timer = CFRunLoopTimerCreateWithHandler(kCFAllocatorDefault, CFAbsoluteTimeGetCurrent() + 1.0e9, 1.0e9, 0, 0,
                                             ^(CFRunLoopTimerRef) {});
    CFRunLoopTimerSetTolerance(_timer, 0.001);
    CFRunLoopAddTimer(CFRunLoopGetMain(), _timer, kCFRunLoopCommonModes);
    CFRunLoopWakeUp(CFRunLoopGetMain());
}

// One pass per main run-loop iteration, before it waits (MetalView's
// runLoopPass on its timer clock).
- (void)pass {
    magerie::App* app = _app.get();
    if (!app || _quitting) return;
    // A headless export steps its frames back to back, one a run-loop turn,
    // so the agent's requests and a SIGTERM are still served between steps
    // (App::DrivesFrames, docs/design/record-mode.md "Headless export").
    if (app->DrivesFrames()) {
        magerie::mainloop::ConsumeWake();
        Guarded("an export step", [app] { app->StepFrame(); });
        if (!_app) return;
        _lastRenderAt = _lastTickAt = CACurrentMediaTime();
        magerie::mainloop::SetDriverPaused(false);
        CFRunLoopTimerSetNextFireDate(_timer, CFAbsoluteTimeGetCurrent());
        return;
    }
    const bool woken = magerie::mainloop::ConsumeWake();
    const double now = CACurrentMediaTime();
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
    if (!_app) return;   // quit ran inside the pass

    // Arm the wake for whatever is due next.
    const bool wants = app->WantsFrame();
    const bool dirty = app->IsDirty();
    magerie::mainloop::SetDriverPaused(!wants && !dirty);
    double in = 1.0e9;
    if (auto next = app->NextDeadline()) {
        in = std::max(0.0, std::chrono::duration<double>(*next - magerie::mainloop::Clock::now()).count());
    }
    const double after = CACurrentMediaTime();
    if (wants) in = std::min(in, std::max(0.0, _lastTickAt + kTickSec - after));
    if (dirty) in = std::min(in, std::max(0.0, _lastRenderAt + kRenderSec - after));
    CFRunLoopTimerSetNextFireDate(_timer, CFAbsoluteTimeGetCurrent() + in);
}

// SIGTERM and SIGINT quit as `quit_app` does, so a plain kill still removes
// the runtime file and closes the server instead of leaving them behind.
- (void)catchSignals {
    __weak HeadlessHost* weakSelf = self;
    auto make = ^dispatch_source_t(int sig) {
        signal(sig, SIG_IGN);
        dispatch_source_t s = dispatch_source_create(DISPATCH_SOURCE_TYPE_SIGNAL, sig, 0, dispatch_get_main_queue());
        dispatch_source_set_event_handler(s, ^{
            std::fprintf(stderr, "[headless] signal %d: quitting\n", sig);
            [weakSelf quitAfter:0];
        });
        dispatch_resume(s);
        return s;
    };
    _sigterm = make(SIGTERM);
    _sigint = make(SIGINT);
}

// The launcher's pipe on stdin (TestConfig::WatchesParent): a background
// export's parent (record/BackgroundTakeExport.h), or the magerie CLI that
// started this for run, export-take or start (--parent-pipe, #1286). EOF (the
// parent quit, crashed, was killed or closed its end) quits as SIGTERM does;
// an export aborts on the way out (App::ShutdownTakeRecorder): no file. A
// quit not finished parentGraceMs after EOF ends the process: the main
// thread is wedged, and the parent holds no pid to end it by, by design.
// Ended so, the app skips its shutdown: its runtime file stays (the CLI and
// the router skip a dead pid's), nothing unsaved is saved (run and
// export-take quit discarding anyway), and an export in flight leaves what
// it had written. Lines: `stop` ends an export's video where the take is;
// `detach` ends the watch, so the app outlives the pipe (start, once it is
// up). Read with a blocking read() on a thread of its own, so a wedged main
// thread still sees EOF: macOS kqueue reports no EOF on a named FIFO (the
// CLI's) when its last writer closes, so a dispatch read source never fires
// there. SIGPIPE is ignored, so a status line written after the parent went
// fails instead of killing this before the abort runs.
- (void)watchParent {
    signal(SIGPIPE, SIG_IGN);
    const bool exportWorker = magerie::g_testConfig.ExportWorker();
    // Stdin is a pipe: main refused anything else before this ran.
    __weak HeadlessHost* weakSelf = self;
    [NSThread detachNewThreadWithBlock:^{
        std::string pending;
        char buf[256];
        for (;;) {
            const ssize_t n = read(STDIN_FILENO, buf, sizeof(buf));
            if (n < 0 && errno == EINTR) continue;
            if (n <= 0) break;   // EOF or a broken pipe: the parent is gone
            pending.append(buf, static_cast<size_t>(n));
            // Each complete line before any EOF after it: a launcher writes
            // `detach` and closes at once.
            for (size_t nl; (nl = pending.find('\n')) != std::string::npos;) {
                const std::string line = pending.substr(0, nl);
                pending.erase(0, nl + 1);
                if (line == "detach") {
                    std::fprintf(stderr, "[headless] detached from the parent's pipe\n");
                    return;
                }
                if (line == "stop") {
                    dispatch_async(dispatch_get_main_queue(), ^{
                        HeadlessHost* strongSelf = weakSelf;
                        if (strongSelf && strongSelf->_app) {
                            Guarded("an export stop", [strongSelf] { strongSelf->_app->StopTakeExport(); });
                        }
                    });
                }
            }
        }
        std::fprintf(stderr, exportWorker ? "[headless] the parent went: aborting the export\n"
                                          : "[headless] the parent's pipe closed: quitting\n");
        dispatch_async(dispatch_get_main_queue(), ^{ [weakSelf quitAfter:0]; });
        // A quit that finishes exits the process before this wakes.
        const int graceMs = magerie::g_testConfig.parentGraceMs;
        std::this_thread::sleep_for(std::chrono::milliseconds(graceMs));
        std::fprintf(stderr, "[headless] still running %d ms after the parent's pipe closed: ending it\n", graceMs);
        // _exit runs no atexit: the stderr tee's pipe would keep the line.
        magerie::os::FlushStderrTee();
        _exit(kParentGoneExit);
    }];
}

- (void)quitAfter:(double)delay {
    if (_quitting) return;
    _quitting = YES;
    __weak HeadlessHost* weakSelf = self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(delay * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        HeadlessHost* strongSelf = weakSelf;
        if (strongSelf) [strongSelf shutdown];
        [NSApp terminate:nil];
    });
}

- (void)shutdown {
    if (_observer) {
        CFRunLoopRemoveObserver(CFRunLoopGetMain(), _observer, kCFRunLoopCommonModes);
        CFRelease(_observer);
        _observer = nullptr;
    }
    if (_timer) {
        CFRunLoopRemoveTimer(CFRunLoopGetMain(), _timer, kCFRunLoopCommonModes);
        CFRelease(_timer);
        _timer = nullptr;
    }
    if (_app) {
        Guarded("shutdown", [self] { _app->Shutdown(); });
        _app.reset();
    }
    _textEngine.reset();
    _renderer.reset();
}

@end
