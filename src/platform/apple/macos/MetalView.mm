#import "platform/apple/macos/MetalView.h"
#import "platform/apple/macos/MagerieExternalDrag.h"
#import "platform/apple/macos/RefreshTurn.h"
#import "platform/apple/macos/TickLog.h"
#import "platform/apple/macos/Window.h"
#import <QuartzCore/QuartzCore.h>
#include "app/App.h"
#include "platform/apple/shared/PenLatency.h"
#include "input/PointerEvent.h"
#include "input/KeyboardEvent.h"
#include "elements/TextInputElement.h"
#include "scripting/bindings/ElementBindings.h"
#include "runtime/MainLoop.h"
#include "runtime/TestConfig.h"
#include <Carbon/Carbon.h>  // For key codes
#include <atomic>
#include <algorithm>
#include <cstdio>
#include <cstdlib>

// Frame-driver diagnostics (MAGERIE_FRAME_DIAG=1): once a second, from a
// background timer so it still prints while the main thread is not rendering
// (or the link is paused), one stderr line counting each stage a frame passes
// through: link = display-link callbacks, observed = run-loop observer took the vsync
// flag, entered = renderFrame ran, early = it returned before App::Update,
// updated = App::Update ran (which is what drains agent requests). The
// stage where the counts stop rising is where frames stall (an agent server
// that stops answering while Magerie sits behind another app).
namespace {
const bool s_frameDiag = [] { const char* e = std::getenv("MAGERIE_FRAME_DIAG"); return e && *e && e[0] != '0'; }();
std::atomic<uint64_t> s_fdLink{0}, s_fdObserverCalls{0}, s_fdObserved{0}, s_fdEntered{0}, s_fdEarly{0}, s_fdUpdated{0};
std::atomic<uint64_t> s_fdPresented{0};  // frames that rendered (App::Render ran)
std::atomic<uint64_t> s_fdServiced{0};   // App::Service passes (frames only for drawing)
// The link's current period and the window's screen maximum, written by the
// link callback, so the line says which rate the window is actually driven at.
std::atomic<double> s_fdLinkHz{0.0}, s_fdScreenMaxHz{0.0};
std::atomic<uint64_t> s_fdTimerTicks{0}; // paced ticks on the timer clock (Update, no Render)
std::atomic<uint64_t> s_fdTimerRenders{0}; // dirty frames drawn on the timer clock
std::atomic<int> s_fdClock{0};           // the paced clock last chosen (PacedClock)
// Why the link last ran: App::WantsFrameReason (a static name), "dirty", or
// "none". Written on the main thread in updateDriver, read by the diag timer.
std::atomic<const char*> s_fdWants{"none"};

// GCD's main queue: AVFoundation, AppKit and our own dispatch_async(main)
// completions land there, and the main run loop drains it, not App::Service.
// So the stall detector watches it with a marker: while the detector is on,
// a run-loop pass posts one block when none is outstanding, at most every
// kMarkerEverySec (a marker's drain is itself a run-loop iteration, so one
// per pass would keep the loop turning), and the probe is pending while it
// waits. FRAME-DIAG prints the worst wait since its last line as mainQMaxMs.
constexpr double kMarkerEverySec = 0.1;
std::atomic<bool> s_mqOutstanding{false};
// Tests (BreakVsyncSourceForTests): every link is dead, as one made while the
// display slept is: its callbacks deliver nothing, and a Stop and Start does
// not bring it back (an idle pass stops it, the next frame starts it). Only a
// rebuild does (the wake signal, the watchdog), as on Windows
// (g_vsyncBrokenForTests).
std::atomic<bool> s_linkDeadForTests{false};
std::atomic<double> s_mqPostedAt{0.0};
std::atomic<int> s_mqMaxMs{0};
// Run-loop passes so far (main thread). A marker that waited long names how
// many passes went by: about none means the main thread was busy (a long
// synchronous stretch), many means the run loop turned without draining the
// queue, which is starvation.
uint64_t s_passCount = 0;
uint64_t s_mqPassesAtPost = 0;
void PostMainQueueMarker() {
    if (!magerie::mainloop::StallDetectorOn() || s_mqOutstanding.load()) return;
    const double now = CACurrentMediaTime();
    if (now - s_mqPostedAt.load() < kMarkerEverySec) return;
    s_mqOutstanding.store(true);   // main thread only: posts and drains run here
    s_mqPostedAt.store(now);
    s_mqPassesAtPost = s_passCount;
    dispatch_async(dispatch_get_main_queue(), ^{
        const int ms = (int)((CACurrentMediaTime() - s_mqPostedAt.load()) * 1000.0);
        if (ms > s_mqMaxMs.load()) s_mqMaxMs.store(ms);
        if (ms > 200) {
            std::fprintf(stderr, "[MAINQ] GCD main queue waited %d ms across %llu run-loop passes\n",
                ms, (unsigned long long)(s_passCount - s_mqPassesAtPost));
        }
        s_mqOutstanding.store(false);
    });
}

// The vsync source is a CVDisplayLink, pointed at the display the window is
// on and re-pointed when the window moves to another screen. Its callback runs
// on CoreVideo's own thread and only raises the view's vsync flag and wakes the
// main run loop, so the main run loop still sleeps between frames and drains
// GCD's main queue. Two alternatives were measured and dropped:
//   - The view's CADisplayLink on the main run loop: its source is ready again
//     before a frame longer than two vsync periods ends, and GCD's main queue
//     never got a turn (AVFoundation completions waited seconds; batch 30).
//   - The view's CADisplayLink on a thread of its own: it never fired, 7 of 7
//     fresh processes including the app's first launch, made before or after
//     the view had a window, until an idle pause and resume happened to
//     rebind it (batch 33: frames that never drew).
// The paced clock. Paced work (pipeline slices, animations, rAF, canvas
// drains, video) ticks with Update, and one place (pacedClockAt:) picks the
// clock it ticks on:
//   vsync - the view's display link, while it delivers vsyncs. Frames are
//           drawn on it (Update + Render).
//   timer - the deadline timer, while the App wants frames or is dirty and
//           the running link has delivered no vsync for kVsyncGoneSec (the
//           display asleep, the window hidden). Paced work ticks Update at
//           kTimerTickSec; a dirty frame is drawn (Update + Render) at most
//           every kTimerRenderSec, so layout, the framebuffer and readbacks
//           stay current for an agent working while the display sleeps (its
//           screenshot shows the latest change), at a sixth of the vsync cost.
//   none  - nothing wanted and nothing dirty.
// So an agent's pipeline run on a locked Mac, or a test gate on a locked
// screen, keeps ticking and drawing (batch 35: with dirty frames waiting for
// vsync, a change made while the display slept was never drawn). FRAME-DIAG
// prints the clock as source=.
enum class PacedClock : int { None = 0, Vsync = 1, Timer = 2 };
constexpr double kVsyncGoneSec = 0.05;
constexpr double kTimerTickSec = 1.0 / 60.0;
constexpr double kTimerRenderSec = 0.1;
// A started link's first vsync comes a refresh late, so stopping it after every
// frame halved a scroll's rate: it runs on this long past the last frame wanted.
constexpr double kLinkTailSec = 0.1;
constexpr double kVsyncDeadSec = 1.0;   // the vsync watchdog (vsyncWatchdogAt:)
// Every frame, tick and service pass runs through here. An exception that
// escaped a run-loop observer callout leaves CFRunLoop believing the observer
// is still firing, and CF never calls a firing observer again: no more frames,
// so no layout, no render, no timers and no agent requests, while the process
// looks idle (the agent server silent for good after one bad frame). So a
// throwing one is caught and logged, and the next vsync renders as usual.
template <typename Fn>
void RunGuarded(const char* what, Fn&& fn) {
    try {
        @try {
            fn();
        } @catch (NSException* e) {
            std::fprintf(stderr, "[frame] exception in %s: %s: %s\n", what, e.name.UTF8String ?: "?", e.reason.UTF8String ?: "");
            if (s_frameDiag) {
                for (NSString* line in e.callStackSymbols) std::fprintf(stderr, "    %s\n", line.UTF8String);
            }
        }
    } catch (const std::exception& e) {
        std::fprintf(stderr, "[frame] C++ exception in %s: %s\n", what, e.what());
    } catch (...) {
        std::fprintf(stderr, "[frame] unknown exception in %s\n", what);
    }
}
const char* PacedClockName(int c) { return c == 1 ? "vsync" : c == 2 ? "timer" : "none"; }
std::atomic<int> s_fdLinksRunning{0};    // windows whose display link is started
std::atomic<double> s_fdLastPrint{0.0};
void FrameDiagMaybePrint() {
    double now = CACurrentMediaTime();
    double last = s_fdLastPrint.load();
    if (now - last < 1.0 || !s_fdLastPrint.compare_exchange_strong(last, now)) return;
    // The main run loop's current mode: the observer is registered for the
    // common modes only, so a main thread parked in another mode never renders.
    char mode[128] = "?";
    if (CFStringRef m = CFRunLoopCopyCurrentMode(CFRunLoopGetMain())) {
        CFStringGetCString(m, mode, sizeof(mode), kCFStringEncodingUTF8);
        CFRelease(m);
    }
    const magerie::mainloop::StallReport st = magerie::mainloop::Stalls();
    std::fprintf(stderr, "[FRAME-DIAG] linkHz=%.1f screenMaxHz=%.0f link=%llu observerCalls=%llu observed=%llu entered=%llu early=%llu updated=%llu presented=%llu serviced=%llu timerTicks=%llu timerRenders=%llu watchdog=%llu source=%s wants=%s mainQMaxMs=%d linksRunning=%d stalls=%d mode=%s\n",
        s_fdLinkHz.load(), s_fdScreenMaxHz.load(),
        (unsigned long long)s_fdLink.load(), (unsigned long long)s_fdObserverCalls.load(), (unsigned long long)s_fdObserved.load(),
        (unsigned long long)s_fdEntered.load(), (unsigned long long)s_fdEarly.load(),
        (unsigned long long)s_fdUpdated.load(), (unsigned long long)s_fdPresented.load(),
        (unsigned long long)s_fdServiced.load(),
        (unsigned long long)s_fdTimerTicks.load(), (unsigned long long)s_fdTimerRenders.load(),
        (unsigned long long)magerie::mainloop::VsyncStatsForTests().watchdogRebuilds, PacedClockName(s_fdClock.load()), s_fdWants.load(), s_mqMaxMs.exchange(0),
        s_fdLinksRunning.load(), st.count, mode);
}
// Frames only for drawing (core/runtime/MainLoop.h). One process-wide wake flag
// serves every window: the window whose run-loop pass consumes a wake bumps
// this epoch, and each window services its App once it sees an epoch it has
// not. Consuming per window instead would let window B swallow a wake meant
// for window A's queue. Main thread only.
uint64_t s_serviceEpoch = 0;
int s_linksRunning = 0;   // started display links, all windows; main thread

void InstallMainLoopWakeHandler() {
    static bool installed = false;
    if (installed) return;
    installed = true;
    // Any thread, once per pending wake: run a main run-loop pass, whose
    // BeforeWaiting observer consumes the wake and services.
    magerie::mainloop::SetWakeHandler([] { CFRunLoopWakeUp(CFRunLoopGetMain()); });
    magerie::mainloop::RegisterPendingProbe("GCD main queue", [] { return s_mqOutstanding.load(); }, /*anyTime=*/true);
    // The display the key (else first) window is on, asleep or not.
    magerie::mainloop::SetDisplayAsleepProbe([]() -> int {
        NSWindow* w = NSApp.keyWindow ?: NSApp.windows.firstObject;
        NSNumber* n = w.screen.deviceDescription[@"NSScreenNumber"];
        const CGDirectDisplayID id = n ? (CGDirectDisplayID)n.unsignedIntValue : CGMainDisplayID();
        return CGDisplayIsAsleep(id) ? 1 : 0;
    });
    // As if a window moved to another screen: AppKit posts the same
    // notification, and each view on that window rebinds its link.
    magerie::mainloop::SetScreenChangeSimulator([] {
        for (NSWindow* w in [NSApp windows]) {
            [[NSNotificationCenter defaultCenter] postNotificationName:NSWindowDidChangeScreenNotification object:w];
        }
    });
    // A link that went dead (made while the display slept), and the screens
    // sleeping and waking: NSWorkspace posts the same notifications the views
    // listen for.
    magerie::mainloop::SetVsyncSourceTestHooks(
        [] { s_linkDeadForTests.store(true); },
        [] {
            [[[NSWorkspace sharedWorkspace] notificationCenter]
                postNotificationName:NSWorkspaceScreensDidSleepNotification object:[NSWorkspace sharedWorkspace]];
        },
        [] {
            [[[NSWorkspace sharedWorkspace] notificationCenter]
                postNotificationName:NSWorkspaceScreensDidWakeNotification object:[NSWorkspace sharedWorkspace]];
        });
    // From a worker queue to the main queue, as AVFoundation and AppKit post.
    magerie::mainloop::SetOSMainQueuePost([](std::function<void()> fn) {
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_DEFAULT, 0), ^{
            dispatch_async(dispatch_get_main_queue(), ^{ fn(); });
        });
    });
    // Every test run watches GCD's main queue, not only a FRAME-DIAG run.
    if (magerie::g_testConfig.testMode) magerie::mainloop::EnableStallDetector(true);
    // FRAME-DIAG prints from the display-link thread, which is silent while
    // every link is stopped, so print from a background timer as well.
    if (s_frameDiag) {
        static dispatch_source_t diagTimer = dispatch_source_create(
            DISPATCH_SOURCE_TYPE_TIMER, 0, 0, dispatch_get_global_queue(QOS_CLASS_UTILITY, 0));
        dispatch_source_set_timer(diagTimer, dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC),
                                  NSEC_PER_SEC, NSEC_PER_SEC / 10);
        dispatch_source_set_event_handler(diagTimer, ^{ FrameDiagMaybePrint(); });
        dispatch_resume(diagTimer);
    }
}
} // namespace

// Defined at the bottom of this file (live-pointer shim, #488).
namespace magerie { void RegisterActiveMetalView(MetalView* view); }

@implementation MetalView {
    // The frame source (see the CVDisplayLink note above): it follows the
    // window to whichever screen it is on, at that screen's refresh (60 Hz
    // external, 120 Hz ProMotion, 144 Hz and up). Stopped from the main thread
    // whenever nothing needs frames.
    CVDisplayLinkRef _displayLink;
    // CACurrentMediaTime of the last vsync, of the link's last start, and of
    // the last tick on the timer clock (PacedClock above).
    std::atomic<double> _lastVsyncAt;   // written on CoreVideo's thread
    std::atomic<double> _vsyncPeriod;   // seconds, by the same thread; 0 before the first
    magerie::RefreshTurn _refreshTurn;  // which refresh gets a frame
    id _screenObserver;                 // NSWindowDidChangeScreenNotification
    id _wakeObserver;                   // NSWorkspaceScreensDidWakeNotification
    id _sleepObserver;                  // NSWorkspaceScreensDidSleepNotification
    BOOL _displayAsleep;                // the link is held stopped: no vsync while asleep
    id _screenParamsObserver;           // NSApplicationDidChangeScreenParametersNotification
    BOOL _reconfigRegistered;           // CGDisplayRegisterReconfigurationCallback
    double _lastRebuildAt;              // CACurrentMediaTime of the last rebuild
    double _lastWatchdogCheckAt;
    double _linkStartedAt;
    double _lastWantedAt;               // when a frame was last wanted (kLinkTailSec)
    magerie::TickLog _tickLog;          // MAGERIE_TICK_LOG
    double _lastTimerTickAt;
    double _lastTimerRenderAt;
    CFRunLoopObserverRef _runLoopObserver;
    // Frames only for drawing: the link runs while the App is dirty or wants
    // frames, and stops otherwise; wakes and the deadline timer service it.
    BOOL _linkRunning;
    uint64_t _seenServiceEpoch;
    CFRunLoopTimerRef _deadlineTimer;
    std::optional<magerie::mainloop::Clock::time_point> _nextDeadline;
    BOOL _running;
    // FPS tracking
    CFTimeInterval _lastFrameTime;
    CFTimeInterval _frameTimes[60];  // Rolling window of frame times
    int _frameTimeIndex;
    float _currentFPS;
    // Flag-based vsync: display link sets this, main thread checks after events
    // This avoids dispatch_async which gets blocked during event floods
    std::atomic<bool> _vsyncPending;
    // Force Touch trackpad pressure tracking
    float _forceTouchPressure;
    BOOL _hasForceTouchPressure;
    // The pen's end (#899): AppKit names it only in tablet proximity events,
    // which reach no particular view, so a local monitor watches for them.
    BOOL _penEraser;
    id _tabletProximityMonitor;

    // IME routing state. keyDown: calls interpretKeyEvents: which dispatches
    // to insertText:/setMarkedText:/doCommandBySelector: synchronously; those
    // set _imeKeyConsumed if they did something so the caller knows whether
    // to fall through to raw-event dispatch. _imeKeyWasComposing captures the
    // "was composition active when this keystroke arrived" signal behind
    // KeyboardEvent.isComposing for JS.
    BOOL _imeKeyConsumed;
    BOOL _imeKeyWasComposing;
}

// Override to provide custom CAMetalLayer - this makes the view layer-backed with our custom layer type
- (CALayer*)makeBackingLayer {
    CAMetalLayer* metalLayer = [CAMetalLayer layer];
    _device = MTLCreateSystemDefaultDevice();
    metalLayer.device = _device;
    metalLayer.pixelFormat = MTLPixelFormatBGRA8Unorm;
    metalLayer.framebufferOnly = YES;
    // Stated, though the default: a pixel drawn with alpha below 1 never shows the desktop.
    metalLayer.opaque = YES;
    // Best-effort seed: the view is not in a window yet, so the window's own
    // screen is unknown. viewDidChangeBackingProperties corrects this (and the
    // drawable size, and the renderer's scale) as soon as the view is
    // installed, including when that window opens on a secondary display with
    // a different scale (#567).
    metalLayer.contentsScale = [[NSScreen mainScreen] backingScaleFactor];
    return metalLayer;
}

- (instancetype)initWithFrame:(NSRect)frame {
    self = [super initWithFrame:frame];
    if (self) {
        magerie::RegisterActiveMetalView(self);
        self.wantsLayer = YES;
        self.layerContentsRedrawPolicy = NSViewLayerContentsRedrawDuringViewResize;

        // Mouse event coalescing is left ENABLED (the default).
        // macOS delivers one mouseDragged per display frame (60–120Hz).
        // BrushEngine's spline interpolation + 1-Euro filter produce smooth
        // strokes from display-rate input. Disabling coalescing floods the
        // event loop at 500–1000Hz, causing lag in non-painting interactions.

        // Get the Metal layer created by makeBackingLayer
        _metalLayer = (CAMetalLayer*)self.layer;
        _metalLayer.drawableSize = CGSizeMake(frame.size.width * _metalLayer.contentsScale,
                                              frame.size.height * _metalLayer.contentsScale);

        // Initialize FPS tracking
        _lastFrameTime = CACurrentMediaTime();
        _frameTimeIndex = 0;
        _currentFPS = 60.0f;
        for (int i = 0; i < 60; i++) {
            _frameTimes[i] = 1.0 / 60.0;  // Initialize to 60 FPS
        }
        _vsyncPending.store(false);

        // Set up display link for vsync
        _running = YES;
        InstallMainLoopWakeHandler();
        _seenServiceEpoch = s_serviceEpoch;
        // Created on the active displays; rebuilt on the window's display when
        // the view joins it and on every display signal after
        // (rebuildDisplayLink:). Running until the first pass stops it if
        // nothing needs frames.
        if (CVDisplayLinkCreateWithActiveCGDisplays(&_displayLink) == kCVReturnSuccess && _displayLink) {
            CVDisplayLinkSetOutputCallback(_displayLink, &MagerieVsyncCallback, (__bridge void*)self);
            CVDisplayLinkStart(_displayLink);
        }
        _lastRebuildAt = 0;
        _lastWatchdogCheckAt = 0;
        _linkRunning = YES;
        _linkStartedAt = CACurrentMediaTime();
        _lastVsyncAt.store(0);
        _lastTimerTickAt = 0;
        _lastTimerRenderAt = 0;
        s_linksRunning++;
        s_fdLinksRunning.store(s_linksRunning);

        // One run-loop pass per main run-loop iteration, before it waits:
        // renders happen even during event floods, and wakes and deadlines
        // are serviced while no frame runs (runLoopPass).
        __weak MetalView* weakSelf = self;
        _runLoopObserver = CFRunLoopObserverCreateWithHandler(
            kCFAllocatorDefault,
            kCFRunLoopBeforeWaiting | kCFRunLoopExit,
            true,  // repeats
            0,     // order
            ^(CFRunLoopObserverRef observer, CFRunLoopActivity activity) {
                if (s_frameDiag) s_fdObserverCalls++;
                MetalView* strongSelf = weakSelf;
                if (strongSelf) [strongSelf runLoopPass];
            }
        );
        CFRunLoopAddObserver(CFRunLoopGetMain(), _runLoopObserver, kCFRunLoopCommonModes);

        // Wakes the run loop at App::NextDeadline (a JS timer, the caret
        // blink, the hot-reload check); the pass does the work. Re-armed
        // every pass; parked far in the future when none is due.
        _deadlineTimer = CFRunLoopTimerCreateWithHandler(
            kCFAllocatorDefault, CFAbsoluteTimeGetCurrent() + 1.0e9, 1.0e9, 0, 0,
            ^(CFRunLoopTimerRef timer) {});
        CFRunLoopTimerSetTolerance(_deadlineTimer, 0.001);
        CFRunLoopAddTimer(CFRunLoopGetMain(), _deadlineTimer, kCFRunLoopCommonModes);

        // Set up tracking area for mouse move events
        NSTrackingAreaOptions options = NSTrackingMouseMoved |
                                        NSTrackingActiveInKeyWindow |
                                        NSTrackingInVisibleRect;
        NSTrackingArea* trackingArea = [[NSTrackingArea alloc] initWithRect:self.bounds
                                                                    options:options
                                                                      owner:self
                                                                   userInfo:nil];
        [self addTrackingArea:trackingArea];

        // The pen's end (#899): every tablet proximity event the app
        // dispatches, before AppKit routes it anywhere.
        _tabletProximityMonitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskTabletProximity
                                                                        handler:^NSEvent*(NSEvent* e) {
            MetalView* strongSelf = weakSelf;
            if (strongSelf) [strongSelf notePenProximity:e];
            return e;
        }];

        // Register for drag-and-drop of file URLs
        // Use explicit UTI strings for maximum compatibility
        [self registerForDraggedTypes:@[
            @"public.file-url",  // Modern UTI for file URLs
            @"NSFilenamesPboardType",  // Legacy type
            @"com.apple.pasteboard.promised-file-url"  // For promised files
        ]];
        printf("[FileDrop] MetalView registered for: public.file-url, NSFilenamesPboardType, promised-file-url\n");
        printf("[FileDrop] Frame: %.0fx%.0f\n", frame.size.width, frame.size.height);
    }
    return self;
}

- (void)dealloc {
    [self removeDisplayObservers];
    [self releaseDeadlineTimer];
    if (_linkRunning) { _linkRunning = NO; s_linksRunning--; s_fdLinksRunning.store(s_linksRunning); }
    [self releaseDisplayLink];
    if (_runLoopObserver) {
        CFRunLoopRemoveObserver(CFRunLoopGetMain(), _runLoopObserver, kCFRunLoopCommonModes);
        CFRelease(_runLoopObserver);
    }
    if (_tabletProximityMonitor) [NSEvent removeMonitor:_tabletProximityMonitor];
}

// The link follows the window's display. It is rebuilt there when the view
// joins a window and on every display signal: the window moving to another
// screen, the screens waking, the screen parameters changing, a CoreGraphics
// display reconfiguration. A link made while the display slept never fires,
// even after the display wakes (batch 35': an app launched with the display
// off stays on the 10 Hz timer clock); the wake rebuild fixes that, and the
// watchdog in runLoopPass only reports a signal that was missed.
- (void)viewDidMoveToWindow {
    [super viewDidMoveToWindow];
    [self removeDisplayObservers];
    if (NSWindow* window = self.window) {
        __weak MetalView* weakSelf = self;
        _screenObserver = [[NSNotificationCenter defaultCenter]
            addObserverForName:NSWindowDidChangeScreenNotification object:window queue:nil
                    usingBlock:^(NSNotification*) { [weakSelf rebuildDisplayLink:"screen changed"]; }];
        _wakeObserver = [[[NSWorkspace sharedWorkspace] notificationCenter]
            addObserverForName:NSWorkspaceScreensDidWakeNotification object:nil queue:[NSOperationQueue mainQueue]
                    usingBlock:^(NSNotification*) { [weakSelf displayWoke]; }];
        _sleepObserver = [[[NSWorkspace sharedWorkspace] notificationCenter]
            addObserverForName:NSWorkspaceScreensDidSleepNotification object:nil queue:[NSOperationQueue mainQueue]
                    usingBlock:^(NSNotification*) { [weakSelf displaySlept]; }];
        _screenParamsObserver = [[NSNotificationCenter defaultCenter]
            addObserverForName:NSApplicationDidChangeScreenParametersNotification object:nil queue:[NSOperationQueue mainQueue]
                    usingBlock:^(NSNotification*) { [weakSelf rebuildDisplayLink:"screen parameters"]; }];
        CGDisplayRegisterReconfigurationCallback(&MagerieDisplayReconfigured, (__bridge void*)self);
        _reconfigRegistered = YES;
    }
    _displayAsleep = CGDisplayIsAsleep([self windowDisplay]);
    [self rebuildDisplayLink:"window"];
}

// A sleeping display is no vsync: the link is stopped, so main
// is not woken 120 times a second for frames nobody sees, and the timer clock
// draws dirty frames at 10 Hz at most (PacedClock). One rule with Windows.
- (void)displaySlept {
    _displayAsleep = YES;
    if (_displayLink) CVDisplayLinkStop(_displayLink);
    if (s_frameDiag) std::fprintf(stderr, "[FRAME-DIAG] vsync source stopped: display asleep\n");
}

- (void)displayWoke {
    _displayAsleep = NO;
    [self rebuildDisplayLink:"screens woke"];
}

- (void)removeDisplayObservers {
    if (_screenObserver) { [[NSNotificationCenter defaultCenter] removeObserver:_screenObserver]; _screenObserver = nil; }
    if (_wakeObserver) { [[[NSWorkspace sharedWorkspace] notificationCenter] removeObserver:_wakeObserver]; _wakeObserver = nil; }
    if (_sleepObserver) { [[[NSWorkspace sharedWorkspace] notificationCenter] removeObserver:_sleepObserver]; _sleepObserver = nil; }
    if (_screenParamsObserver) { [[NSNotificationCenter defaultCenter] removeObserver:_screenParamsObserver]; _screenParamsObserver = nil; }
    if (_reconfigRegistered) {
        CGDisplayRemoveReconfigurationCallback(&MagerieDisplayReconfigured, (__bridge void*)self);
        _reconfigRegistered = NO;
    }
}

// The display the window is on, else the main display.
- (CGDirectDisplayID)windowDisplay {
    NSNumber* n = self.window.screen.deviceDescription[@"NSScreenNumber"];
    return n ? (CGDirectDisplayID)n.unsignedIntValue : CGMainDisplayID();
}

// Main thread. A new link on the window's display, started if the driver
// wants frames and the display is awake (updateDriver keeps it so from here).
- (void)rebuildDisplayLink:(const char*)why {
    if (!_running) return;
    [self releaseDisplayLink];
    s_linkDeadForTests.store(false);   // a new link is a live one
    if (CVDisplayLinkCreateWithCGDisplay([self windowDisplay], &_displayLink) != kCVReturnSuccess || !_displayLink) {
        _displayLink = nullptr;
        std::fprintf(stderr, "[frame] vsync source: no display link for display %u (%s)\n", [self windowDisplay], why);
        return;
    }
    CVDisplayLinkSetOutputCallback(_displayLink, &MagerieVsyncCallback, (__bridge void*)self);
    const double now = CACurrentMediaTime();
    if (_linkRunning && !_displayAsleep) {
        CVDisplayLinkStart(_displayLink);
        _linkStartedAt = now;
    }
    _lastRebuildAt = now;
    if (s_frameDiag) std::fprintf(stderr, "[FRAME-DIAG] vsync source rebuilt on display %u (%s)\n", [self windowDisplay], why);
    magerie::mainloop::NoteVsyncSourceBound();
}

- (void)setWindow:(MagerieWindow*)window {
    _parentWindow = window;
}

- (void)stopDisplayLink {
    _running = NO;
    [self removeDisplayObservers];
    [self releaseDeadlineTimer];
    if (_linkRunning) { _linkRunning = NO; s_linksRunning--; s_fdLinksRunning.store(s_linksRunning); }
    [self releaseDisplayLink];
    if (_runLoopObserver) {
        CFRunLoopRemoveObserver(CFRunLoopGetMain(), _runLoopObserver, kCFRunLoopCommonModes);
        CFRelease(_runLoopObserver);
        _runLoopObserver = NULL;
    }
    _parentWindow = nil;
}

// CoreGraphics, on the main thread, once a display reconfiguration has
// finished (it calls twice: begin, then end).
static void MagerieDisplayReconfigured(CGDirectDisplayID, CGDisplayChangeSummaryFlags flags, void* context) {
    if (flags & kCGDisplayBeginConfigurationFlag) return;
    MetalView* view = (__bridge MetalView*)context;
    dispatch_async(dispatch_get_main_queue(), ^{ [view rebuildDisplayLink:"display reconfigured"]; });
}

// CoreVideo's thread, once per vsync while the link runs: atomics only, then
// wake the main run loop, whose pass renders the frame before it next waits
// (so an event flood cannot starve rendering either).
static CVReturn MagerieVsyncCallback(CVDisplayLinkRef, const CVTimeStamp*, const CVTimeStamp* outputTime,
                                     CVOptionFlags, CVOptionFlags*, void* context) {
    if (magerie::mainloop::SuppressVsyncForTests()) return kCVReturnSuccess;   // as if the display slept
    if (s_linkDeadForTests.load()) return kCVReturnSuccess;                     // a dead link (tests)
    MetalView* view = (__bridge MetalView*)context;
    view->_lastVsyncAt.store(CACurrentMediaTime());
    if (outputTime && outputTime->videoRefreshPeriod > 0 && outputTime->videoTimeScale > 0) {
        const double period = (double)outputTime->videoRefreshPeriod / (double)outputTime->videoTimeScale;
        view->_vsyncPeriod.store(period);
        if (s_frameDiag) s_fdLinkHz.store(1.0 / period);
    }
    if (s_frameDiag) s_fdLink++;
    magerie::mainloop::NoteVsyncDelivered();
    if (!view->_vsyncPending.exchange(true)) CFRunLoopWakeUp(CFRunLoopGetMain());
    return kCVReturnSuccess;
}

// Stop returns once no callback is running, so the view outlives every one.
- (void)releaseDisplayLink {
    if (!_displayLink) return;
    CVDisplayLinkStop(_displayLink);
    CVDisplayLinkRelease(_displayLink);
    _displayLink = nullptr;
}

- (void)releaseDeadlineTimer {
    if (_deadlineTimer) {
        CFRunLoopTimerInvalidate(_deadlineTimer);
        CFRelease(_deadlineTimer);
        _deadlineTimer = NULL;
    }
}

// One main run-loop pass for this window (the BeforeWaiting observer), in
// the order core/runtime/MainLoop.h gives both platforms: consume the wake
// before draining anything; frame on a vsync, or just after one that drew
// nothing (RefreshTurn), while the App is dirty or wants frames, else service
// on a wake or a reached deadline; then start or stop the display link and
// re-arm the deadline timer.
- (void)runLoopPass {
    s_passCount++;
    PostMainQueueMarker();
    if (magerie::mainloop::ConsumeWake()) s_serviceEpoch++;
    const bool frameTick = _vsyncPending.exchange(false);
    if (frameTick && s_frameDiag) s_fdObserved++;

    MagerieWindow* window = _parentWindow;
    magerie::App* app = (_running && window) ? [window getApp] : nullptr;
    if (!app) {
        if (frameTick) [self renderFrameGuarded];   // counts the early return
        return;
    }

    const bool paused = magerie::mainloop::ForcePausedForTests();
    const bool woken = _seenServiceEpoch != s_serviceEpoch;
    _seenServiceEpoch = s_serviceEpoch;
    const bool deadlineDue = _nextDeadline && *_nextDeadline <= magerie::mainloop::Clock::now();

    const double now = CACurrentMediaTime();
    [self vsyncWatchdogAt:now paused:paused];
    const PacedClock clock = [self pacedClockAt:now app:app paused:paused];
    s_fdClock.store(static_cast<int>(clock));
    const auto drawInRefresh = [&](bool tick) {
        const bool changed = app->IsDirty(), want = changed || app->WantsFrame();
        const double vsync = _lastVsyncAt.load();
        const bool run = clock == PacedClock::Vsync && _refreshTurn.Take(tick, vsync, _vsyncPeriod.load(), CACurrentMediaTime(), want, changed);
        if (magerie::TickLog::On()) _tickLog.Note(tick, vsync, want, changed, run);
        if (!run) return false;
        _lastWantedAt = now;   // nothing may be left undrawn for updateDriver to see
        const uint64_t renders = app->GetRenderCount();
        [self renderFrameGuarded];
        const bool drew = app->GetRenderCount() != renders;
        _refreshTurn.Ran(drew);
        if (magerie::TickLog::On()) _tickLog.Ran(drew);
        return true;
    };
    if (drawInRefresh(frameTick)) {
        // This refresh has its frame.
    } else if (clock == PacedClock::Timer && app->IsDirty() && now - _lastTimerRenderAt >= kTimerRenderSec * 0.9) {
        _lastTimerRenderAt = now;
        _lastTimerTickAt = now;
        if (s_frameDiag) s_fdTimerRenders++;
        [self renderFrameGuarded];   // Update + Render
    } else if (clock == PacedClock::Timer && app->WantsFrame() && now - _lastTimerTickAt >= kTimerTickSec * 0.9) {
        _lastTimerTickAt = now;
        [self timerTickGuarded:app];
    } else if (woken || deadlineDue || app->HasPendingScriptJobs()) {
        // A pending job is work due now: a GCD main-queue block or an AppKit
        // callout ran a JS callback since the last pass and resolved a
        // Promise (an audio envelope, a probe, a dialog). This observer runs
        // after those callouts and before the run loop sleeps.
        [self serviceGuarded:app];
        drawInRefresh(false);   // what a timer or an agent just changed
    }
    if (magerie::TickLog::On()) _tickLog.Note(false, 0, app->IsDirty() || app->WantsFrame(), app->IsDirty(), false);
    [self updateDriver:app paused:paused];
}

// The backstop: frames wanted, the display awake (read now, not the
// _displayAsleep flag) and no vsync for kVsyncDeadSec means a display signal
// was missed: a dead link, or a link still held stopped for a sleep that
// ended. Rebuild it, and say so loudly (FRAME-DIAG watchdog=, a
// [FRAME-STALL] the tests count), so a quiet watchdog never hides a missed
// signal.
- (void)vsyncWatchdogAt:(double)now paused:(bool)paused {
    if (!_displayLink || !_linkRunning || paused || !magerie::mainloop::VsyncWatchdogEnabled()) return;
    if (magerie::mainloop::SuppressVsyncForTests()) return;   // no vsync on purpose
    const double since = std::max(std::max(_lastVsyncAt.load(), _linkStartedAt), _lastRebuildAt);
    if (now - since < kVsyncDeadSec || now - _lastWatchdogCheckAt < 0.5) return;
    _lastWatchdogCheckAt = now;
    if (CGDisplayIsAsleep([self windowDisplay])) return;   // asleep: no vsync is right
    magerie::mainloop::NoteVsyncWatchdogRebuild();
    magerie::mainloop::ReportStall("vsync source silent while the display is awake (watchdog rebuilt it)", (int)((now - since) * 1000.0));
    _displayAsleep = NO;
    [self rebuildDisplayLink:"watchdog"];
}

// The one place the paced clock is chosen (PacedClock above).
- (PacedClock)pacedClockAt:(double)now app:(magerie::App*)app paused:(bool)paused {
    if (paused || !_linkRunning) return PacedClock::None;
    if (now - std::max(_lastVsyncAt.load(), _linkStartedAt) <= kVsyncGoneSec) return PacedClock::Vsync;
    return (app->WantsFrame() || app->IsDirty()) ? PacedClock::Timer : PacedClock::None;
}

// A tick on the timer clock: Update (which also services). A dirty frame on
// the timer clock renders through renderFrameGuarded instead.
- (void)timerTickGuarded:(magerie::App*)app {
    RunGuarded("a timer-clock tick", [&] {
        if (s_frameDiag) { s_fdTimerTicks++; s_fdUpdated++; }
        app->MaybeCheckHotReload();
        app->Update();
    });
}

- (void)serviceGuarded:(magerie::App*)app {
    RunGuarded("a service pass", [&] {
        if (s_frameDiag) s_fdServiced++;
        app->MaybeCheckHotReload();
        app->Service();
    });
}

- (void)updateDriver:(magerie::App*)app paused:(bool)paused {
    const bool want = !paused && (app->IsDirty() || app->WantsFrame());
    if (s_frameDiag) {
        const char* why = app->WantsFrameReason();
        s_fdWants.store(why ? why : (app->IsDirty() ? "dirty" : "none"));
        if (NSScreen* screen = self.window.screen) s_fdScreenMaxHz.store((double)screen.maximumFramesPerSecond);
    }
    const double now = CACurrentMediaTime();
    if (want) _lastWantedAt = now;
    const double tailLeft = _lastWantedAt + kLinkTailSec - now;
    const bool run = want || (!paused && _linkRunning && !_displayAsleep && tailLeft > 0);
    if (_displayLink && run != (bool)_linkRunning) {
        if (run) { if (!_displayAsleep) CVDisplayLinkStart(_displayLink); }
        else CVDisplayLinkStop(_displayLink);
        _linkRunning = run;
        if (run) _linkStartedAt = now;
        s_linksRunning += run ? 1 : -1;
        s_fdLinksRunning.store(s_linksRunning);
    }
    magerie::mainloop::SetDriverPaused(s_linksRunning == 0);

    _nextDeadline = app->NextDeadline();
    if (_deadlineTimer) {
        double in = 1.0e9;
        if (_nextDeadline) {
            in = std::chrono::duration<double>(*_nextDeadline - magerie::mainloop::Clock::now()).count();
            if (in < 0) in = 0;
        }
        // Paced work or a dirty frame pending on a running link: wake when
        // the vsync clock would be judged gone, then on the timer clock every
        // kTimerTickSec for paced work and kTimerRenderSec for a dirty frame.
        // While vsyncs keep arriving, each pass pushes this out again and it
        // never fires.
        const bool wants = app->WantsFrame();
        const bool dirty = app->IsDirty();
        if (_linkRunning && !wants && !dirty) {
            in = std::min(in, std::max(0.0, tailLeft) + 0.001);   // stop it even if no vsync comes
        } else if (_linkRunning) {
            double clockIn;
            if ([self pacedClockAt:now app:app paused:paused] == PacedClock::Timer) {
                clockIn = 1.0e9;
                if (wants) clockIn = std::max(0.0, _lastTimerTickAt + kTimerTickSec - now);
                if (dirty) clockIn = std::min(clockIn, std::max(0.0, _lastTimerRenderAt + kTimerRenderSec - now));
            } else {
                clockIn = std::max(0.0, std::max(_lastVsyncAt.load(), _linkStartedAt) + kVsyncGoneSec - now) + 0.001;
            }
            in = std::min(in, clockIn);
        }
        CFRunLoopTimerSetNextFireDate(_deadlineTimer, CFAbsoluteTimeGetCurrent() + in);
    }
}

- (void)renderFrameGuarded {
    RunGuarded("a frame (frames continue)", [&] { [self renderFrame]; });
}

- (void)renderFrame {
    if (s_frameDiag) s_fdEntered++;
    if (!_running) { if (s_frameDiag) s_fdEarly++; return; }

    MagerieWindow* window = _parentWindow;
    if (!window) { if (s_frameDiag) s_fdEarly++; return; }

    magerie::App* app = [window getApp];
    if (!app) { if (s_frameDiag) s_fdEarly++; return; }

    // Calculate FPS using rolling average
    CFTimeInterval currentTime = CACurrentMediaTime();
    CFTimeInterval frameTime = currentTime - _lastFrameTime;
    _lastFrameTime = currentTime;

    // Update rolling window
    _frameTimes[_frameTimeIndex] = frameTime;
    _frameTimeIndex = (_frameTimeIndex + 1) % 60;

    // Calculate average frame time
    CFTimeInterval totalTime = 0;
    for (int i = 0; i < 60; i++) {
        totalTime += _frameTimes[i];
    }
    _currentFPS = 60.0f / (float)totalTime;

    // Update app with current FPS
    app->SetCurrentFPS(_currentFPS);

    // #488 diag: how far the live cursor leads the last DELIVERED drag
    // event. Grows to hundreds of px when the OS paces a backlog replay.
    if (StrokeDiagEnabled() && s_diagButtonDown && s_diagDragCount > 0) {
        NSPoint live = [NSEvent mouseLocation];
        double dx = live.x - s_diagLastDragScreen.x;
        double dy = live.y - s_diagLastDragScreen.y;
        double d = sqrt(dx * dx + dy * dy);
        if (d > s_diagLiveLeadMax) s_diagLiveLeadMax = d;
    }

    // Dev hot reload, at most once a second (App::MaybeCheckHotReload).
    app->MaybeCheckHotReload();

    // Update layout if dirty
    if (s_frameDiag) s_fdUpdated++;
    app->Update();
    app->SetPointerArrivalClock(magerie::penlat::ArrivalClock());   // nullptr unless MAGERIE_PEN_LATENCY
    magerie::penlat::Frame(app->TakePointerArrivals(), currentTime, app->IsDirty());

    // Render if dirty
    if (app->IsDirty()) {
        app->Render();
        magerie::penlat::EndFrame();
        if (s_frameDiag) s_fdPresented++;
        magerie::LogPresent();

        // Update frame timing for profiling display
        app->GetRenderer().SetFrameTiming(app->GetLastLayoutTimeUs(), app->GetLastRenderTimeUs());

    }
}

// Fires when the view moves to a window, moves between displays with
// different backing scales, or the display's scaling mode changes (#567).
// Updating contentsScale alone is not enough: the drawable keeps its old
// pixel size until the next setFrameSize:, and the renderer keeps its old
// _scale until the next resize - so the window renders at the wrong
// resolution and CoreAnimation up/downscales the result.
- (void)viewDidChangeBackingProperties {
    [super viewDidChangeBackingProperties];

    CGFloat scale = self.window ? self.window.backingScaleFactor
                                : [[NSScreen mainScreen] backingScaleFactor];
    if (scale <= 0.0) scale = 1.0;
    _metalLayer.contentsScale = scale;

    NSSize size = self.bounds.size;
    _metalLayer.drawableSize = CGSizeMake(size.width * scale, size.height * scale);

    [_parentWindow syncRendererToBacking];
}

- (void)setFrameSize:(NSSize)newSize {
    [super setFrameSize:newSize];
    _metalLayer.drawableSize = CGSizeMake(newSize.width * _metalLayer.contentsScale,
                                          newSize.height * _metalLayer.contentsScale);
}

// Pointer Event Helpers

- (CGPoint)convertMousePoint:(NSEvent*)event {
    // An event with no window (one built from a CGEvent) carries its
    // location in screen coordinates.
    NSPoint inWindow = event.locationInWindow;
    if (!event.window && self.window) inWindow = [self.window convertPointFromScreen:inWindow];
    NSPoint location = [self convertPoint:inWindow fromView:nil];
    // Use logical points (not scaled) to match layout rect coordinates
    return CGPointMake(location.x, self.bounds.size.height - location.y);
}

- (magerie::PointerEvent)createPointerEvent:(NSEvent*)event type:(magerie::PointerEventType)type {
    CGPoint point = [self convertMousePoint:event];

    magerie::PointerEvent ptrEvent;
    ptrEvent.type = type;
    ptrEvent.x = point.x;
    ptrEvent.y = point.y;
    ptrEvent.pointerId = 0;  // Mouse is always pointer 0
    ptrEvent.pointerType = magerie::PointerType::Mouse;
    // Monotonic per-sample time (seconds since boot). Feeds the brush
    // smoothing / velocity dt + deterministic replay; only deltas matter.
    ptrEvent.timestamp = event.timestamp;

    // Pressure: prefer Force Touch trackpad value if available,
    // fall back to event.pressure for stylus/tablet (AppKit gives a plain
    // mouse 1.0 while a button is down), or 1.0 for the rest of a mouse's
    // events, the same as Windows (#861).
    // A tablet pen's LeftMouseUp carries the real lift pressure (~0), which
    // completes the natural lift-off taper ramp — without it the stroke's
    // final sample reported a flat value (brush audit; reference review R0).
    // Gated on the tablet subtype so a plain mouse stays flat on release.
    if (_hasForceTouchPressure) {
        ptrEvent.pressure = _forceTouchPressure;
    } else if (event.type == NSEventTypeLeftMouseDown ||
               event.type == NSEventTypeLeftMouseDragged ||
               event.type == NSEventTypePressure ||
               (event.type == NSEventTypeLeftMouseUp &&
                event.subtype == NSEventSubtypeTabletPoint)) {
        ptrEvent.pressure = event.pressure;
    } else {
        ptrEvent.pressure = 1.0f;
    }

    // Tilt + twist from a tablet stylus (Wacom Intuos etc.). NSEvent.tilt is a
    // normalized vector in [-1, 1] per axis: (0,0) = pen perpendicular to the
    // tablet, magnitude approaching 1 = laid flat. We keep that normalized form
    // verbatim in PointerEvent — the brush engine derives altitude (= hypot,
    // how far tilted) and azimuth (= atan2, lean direction) from it directly.
    // These properties are ONLY valid for tablet-point events; reading them on
    // a regular mouse event raises, so gate on the tablet subtype. (Windows
    // will convert its WM_POINTER degrees into this same normalized range.)
    if (event.subtype == NSEventSubtypeTabletPoint) {
        NSPoint tilt = event.tilt;
        ptrEvent.tiltX = static_cast<float>(tilt.x);
        ptrEvent.tiltY = static_cast<float>(tilt.y);
        ptrEvent.twist = static_cast<float>(event.rotation);
        ptrEvent.pointerType = magerie::PointerType::Pen;
        // Which end, from the last proximity event (#899).
        ptrEvent.eraser = _penEraser;
    } else if (event.subtype == NSEventSubtypeTabletProximity) {
        // Some drivers send proximity as a mouse event's subtype instead.
        [self notePenProximity:event];
    }

    // Extract modifiers
    NSEventModifierFlags flags = event.modifierFlags;
    if (flags & NSEventModifierFlagShift)   ptrEvent.modifiers |= magerie::Modifier::Shift;
    if (flags & NSEventModifierFlagControl) ptrEvent.modifiers |= magerie::Modifier::Ctrl;
    if (flags & NSEventModifierFlagOption)  ptrEvent.modifiers |= magerie::Modifier::Alt;
    if (flags & NSEventModifierFlagCommand) ptrEvent.modifiers |= magerie::Modifier::Meta;

    // Track currently pressed buttons
    NSUInteger pressedButtons = [NSEvent pressedMouseButtons];
    if (pressedButtons & (1 << 0)) ptrEvent.buttons |= magerie::MouseButton::Left;
    if (pressedButtons & (1 << 1)) ptrEvent.buttons |= magerie::MouseButton::Right;
    if (pressedButtons & (1 << 2)) ptrEvent.buttons |= magerie::MouseButton::Middle;

    return ptrEvent;
}

// A tablet proximity event (#899): entering with the eraser end makes the
// tablet points after it the eraser's; leaving forgets it.
- (void)notePenProximity:(NSEvent*)event {
    _penEraser = event.isEnteringProximity && event.pointingDeviceType == NSPointingDeviceTypeEraser;
}

// Test-only tablet events (#899)
//
// magerie._sendNativeMessageForTests on the Mac. The suite cannot hold a pen,
// so these build what a tablet driver sends from CGEvents: a proximity event
// goes through NSApp's sendEvent: (the local monitor sees it there, as it
// sees a driver's), a hovering tablet point straight to mouseMoved:. The
// messages are this seam's own. Every other one, Win32's probe (message 0)
// included, answers false, so the Win32 suites skip here.
static constexpr uint32_t kTestTabletProbe = 0x7A00;
static constexpr uint32_t kTestTabletProximity = 0x7A01;  // wParam 1 entering / 0 leaving, lParam NSPointingDeviceType
static constexpr uint32_t kTestTabletMove = 0x7A02;       // lParam: logical client x | y << 16

- (BOOL)sendTabletMessageForTests:(uint32_t)msg wParam:(uint64_t)wParam lParam:(int64_t)lParam {
    switch (msg) {
        case kTestTabletProbe:
            return YES;
        case kTestTabletProximity: {
            CGEventRef cg = CGEventCreate(NULL);
            if (!cg) return NO;
            CGEventSetType(cg, kCGEventTabletProximity);
            CGEventSetIntegerValueField(cg, kCGTabletProximityEventEnterProximity, wParam != 0 ? 1 : 0);
            CGEventSetIntegerValueField(cg, kCGTabletProximityEventPointerType, lParam);
            NSEvent* event = [NSEvent eventWithCGEvent:cg];
            CFRelease(cg);
            if (!event || event.type != NSEventTypeTabletProximity) return NO;
            [NSApp sendEvent:event];
            return YES;
        }
        case kTestTabletMove: {
            // Client logical points (top-left origin, as PointerEvent) to a
            // point on screen, in CGEvent space (top-left of the primary
            // screen). The event is built fresh there: one copied from an
            // NSEvent made for the window came back with a location AppKit
            // placed by its own idea of the window, off the aim by a scale
            // that changed with the machine's state (#1046). A fresh one
            // carries only its screen point, which convertMousePoint: turns
            // into the view's exactly.
            const CGFloat x = static_cast<CGFloat>(lParam & 0xFFFF);
            const CGFloat y = static_cast<CGFloat>((lParam >> 16) & 0xFFFF);
            NSPoint inWindow = [self convertPoint:NSMakePoint(x, self.bounds.size.height - y) toView:nil];
            NSPoint onScreen = [self.window convertPointToScreen:inWindow];
            const CGFloat primaryTop = NSMaxY(NSScreen.screens.firstObject.frame);
            CGEventRef cg = CGEventCreateMouseEvent(NULL, kCGEventMouseMoved, CGPointMake(onScreen.x, primaryTop - onScreen.y), kCGMouseButtonLeft);
            if (!cg) return NO;
            CGEventSetIntegerValueField(cg, kCGMouseEventSubtype, kCGEventMouseSubtypeTabletPoint);
            CGEventSetIntegerValueField(cg, kCGMouseEventWindowUnderMousePointer, self.window.windowNumber);
            CGEventSetIntegerValueField(cg, kCGMouseEventWindowUnderMousePointerThatCanHandleThisEvent, self.window.windowNumber);
            NSEvent* tablet = [NSEvent eventWithCGEvent:cg];
            CFRelease(cg);
            if (!tablet || tablet.subtype != NSEventSubtypeTabletPoint) return NO;
            [self mouseMoved:tablet];
            return YES;
        }
        default:
            return NO;
    }
}

// Window Dragging Control

// Disable native window dragging from this view - we handle it ourselves
// This prevents the native titlebar from intercepting mouse events
- (BOOL)mouseDownCanMoveWindow {
    return NO;
}

// Mouse Events

// #488 diag: native-boundary event counters (env-gated). Split "moves
// stopped reaching the app" (nativeDrags matches the JS drained count)
// from "moves reached the app but not the paint handler" (nativeDrags
// far above drained), and detect mid-drag gesture reclassification
// (mouseMoved arriving while the button is logically down) + force-click
// stage transitions.
static bool s_strokeDiagEnabled = false;
static bool s_strokeDiagChecked = false;
static int s_diagDragCount = 0;
static int s_diagMoveDuringDrag = 0;
static bool s_diagButtonDown = false;
static NSInteger s_diagLastStage = -1;
// #488: live-cursor lead. [NSEvent mouseLocation] is the window server's
// CURRENT pointer position (what the on-screen cursor renders from),
// independent of the event stream. When macOS paces a pointer backlog
// out at the refresh cap (26.2+ downsampler), delivered drag events fall
// behind the live cursor - liveLeadMax measures how far (screen px).
static CGPoint s_diagLastDragScreen = {0, 0};
static double s_diagLiveLeadMax = 0;
// Delivery age (arrival uptime - event.timestamp, same since-boot epoch):
// how far behind the live device the event STREAM is running. Under the
// 26.2+ paced replay this is the persistent lag a small stall leaves for
// the rest of the stroke - and upAge is the smoking gun for "the stroke
// keeps drawing after pen-up": the Up event queues behind the paced
// backlog, so the stroke can only END upAge ms after the physical lift.
static double s_diagDragAgeMaxMs = 0;
static inline double DiagEventAgeMs(NSEvent* event) {
    return ([[NSProcessInfo processInfo] systemUptime] - event.timestamp) * 1000.0;
}
static inline bool StrokeDiagEnabled() {
    if (!s_strokeDiagChecked) {
        s_strokeDiagChecked = true;
        const char* e = ::getenv("MAGERIE_STROKE_DIAG");
        s_strokeDiagEnabled = e && e[0] == '1';
    }
    return s_strokeDiagEnabled;
}

- (void)mouseDown:(NSEvent*)event {
    magerie::App* app = [_parentWindow getApp];
    if (!app) return;

    CGPoint point = [self convertMousePoint:event];

    // Check if this is in a window-draggable region
    if (app->IsPointInWindowDraggableRegion(point.x, point.y)) {
        // Double-click in draggable region triggers zoom (maximize/restore)
        if (event.clickCount == 2) {
            [_parentWindow zoom:nil];
            return;
        }
        // Single click initiates window drag
        [_parentWindow performWindowDragWithEvent:event];
        return;
    }

    // Normal pointer event handling
    if (StrokeDiagEnabled()) {
        s_diagDragCount = 0;
        s_diagMoveDuringDrag = 0;
        s_diagButtonDown = true;
        s_diagLastStage = -1;
        s_diagLiveLeadMax = 0;
        s_diagDragAgeMaxMs = 0;
        NSRect r = [self.window convertRectToScreen:NSMakeRect(event.locationInWindow.x, event.locationInWindow.y, 0, 0)];
        s_diagLastDragScreen = r.origin;
    }
    magerie::PointerEvent ptrEvent = [self createPointerEvent:event type:magerie::PointerEventType::Down];
    ptrEvent.button = 0;  // Left
    ptrEvent.buttons |= magerie::MouseButton::Left;

    app->OnPointerEvent(ptrEvent);
}

- (void)mouseUp:(NSEvent*)event {
    if (StrokeDiagEnabled() && s_diagButtonDown) {
        fprintf(stderr, "[STROKE-DIAG] nativeDrags=%d movedDuringDrag=%d liveLeadMax=%.0fpx"
                " dragAgeMax=%.0fms upAge=%.0fms\n",
                s_diagDragCount, s_diagMoveDuringDrag, s_diagLiveLeadMax,
                s_diagDragAgeMaxMs, DiagEventAgeMs(event));
        s_diagButtonDown = false;
    }
    _hasForceTouchPressure = NO;

    magerie::PointerEvent ptrEvent = [self createPointerEvent:event type:magerie::PointerEventType::Up];
    ptrEvent.button = 0;  // Left

    magerie::App* app = [_parentWindow getApp];
    if (app) {
        app->OnPointerEvent(ptrEvent);
    }
}

- (void)rightMouseDown:(NSEvent*)event {
    magerie::PointerEvent ptrEvent = [self createPointerEvent:event type:magerie::PointerEventType::Down];
    ptrEvent.button = 2;  // Right
    ptrEvent.buttons |= magerie::MouseButton::Right;

    magerie::App* app = [_parentWindow getApp];
    if (app) {
        app->OnPointerEvent(ptrEvent);
    }
}

- (void)rightMouseUp:(NSEvent*)event {
    magerie::PointerEvent ptrEvent = [self createPointerEvent:event type:magerie::PointerEventType::Up];
    ptrEvent.button = 2;  // Right

    magerie::App* app = [_parentWindow getApp];
    if (app) {
        app->OnPointerEvent(ptrEvent);
    }
}

- (void)otherMouseDown:(NSEvent*)event {
    magerie::PointerEvent ptrEvent = [self createPointerEvent:event type:magerie::PointerEventType::Down];
    ptrEvent.button = 1;  // Middle
    ptrEvent.buttons |= magerie::MouseButton::Middle;

    magerie::App* app = [_parentWindow getApp];
    if (app) {
        app->OnPointerEvent(ptrEvent);
    }
}

- (void)otherMouseUp:(NSEvent*)event {
    magerie::PointerEvent ptrEvent = [self createPointerEvent:event type:magerie::PointerEventType::Up];
    ptrEvent.button = 1;  // Middle

    magerie::App* app = [_parentWindow getApp];
    if (app) {
        app->OnPointerEvent(ptrEvent);
    }
}

- (void)mouseMoved:(NSEvent*)event {
    if (StrokeDiagEnabled() && s_diagButtonDown) s_diagMoveDuringDrag++;
    magerie::PointerEvent ptrEvent = [self createPointerEvent:event type:magerie::PointerEventType::Move];

    magerie::App* app = [_parentWindow getApp];
    if (app) {
        app->OnPointerEvent(ptrEvent);
    }
}

- (void)mouseDragged:(NSEvent*)event {
    if (StrokeDiagEnabled()) {
        s_diagDragCount++;
        double age = DiagEventAgeMs(event);
        if (age > s_diagDragAgeMaxMs) s_diagDragAgeMaxMs = age;
        NSRect r = [self.window convertRectToScreen:NSMakeRect(event.locationInWindow.x, event.locationInWindow.y, 0, 0)];
        s_diagLastDragScreen = r.origin;
    }
    magerie::PointerEvent ptrEvent = [self createPointerEvent:event type:magerie::PointerEventType::Move];
    ptrEvent.buttons |= magerie::MouseButton::Left;

    magerie::App* app = [_parentWindow getApp];
    if (app) {
        app->OnPointerEvent(ptrEvent);
    }
}

- (void)rightMouseDragged:(NSEvent*)event {
    magerie::PointerEvent ptrEvent = [self createPointerEvent:event type:magerie::PointerEventType::Move];
    ptrEvent.buttons |= magerie::MouseButton::Right;

    magerie::App* app = [_parentWindow getApp];
    if (app) {
        app->OnPointerEvent(ptrEvent);
    }
}

- (void)otherMouseDragged:(NSEvent*)event {
    magerie::PointerEvent ptrEvent = [self createPointerEvent:event type:magerie::PointerEventType::Move];
    ptrEvent.buttons |= magerie::MouseButton::Middle;

    magerie::App* app = [_parentWindow getApp];
    if (app) {
        app->OnPointerEvent(ptrEvent);
    }
}

// Force Touch Pressure

- (void)pressureChangeWithEvent:(NSEvent*)event {
    if (StrokeDiagEnabled() && event.stage != s_diagLastStage) {
        fprintf(stderr, "[STROKE-DIAG] pressureStage=%ld p=%.2f\n",
                (long)event.stage, (double)event.pressure);
        s_diagLastStage = event.stage;
    }
    // Store pressure for the next mouseDragged: event to pick up via createPointerEvent:.
    // Do NOT dispatch a Move event here — mouseDragged: already fires at display rate
    // and picks up the stored pressure. Dispatching from here would insert duplicate
    // samples with potentially stale positions into the brush engine's spline window.
    _forceTouchPressure = event.pressure;
    _hasForceTouchPressure = YES;
}

// Scroll Events

- (void)scrollWheel:(NSEvent*)event {
    float deltaX = event.scrollingDeltaX;
    float deltaY = event.scrollingDeltaY;

    if (!event.hasPreciseScrollingDeltas) {
        // Mouse wheel - scale up for usability
        deltaX *= 10.0f;
        deltaY *= 10.0f;
    }
    // Trackpad: use raw deltas (1:1 movement)

    CGPoint point = [self convertMousePoint:event];
    magerie::App* app = [_parentWindow getApp];
    if (app) {
        app->OnScroll(deltaX, deltaY, point.x, point.y, !event.hasPreciseScrollingDeltas);
    }
}

- (void)magnifyWithEvent:(NSEvent*)event {
    // Pinch-to-zoom gesture (two finger spread/pinch on trackpad)
    // magnification is a delta: positive = zoom in, negative = zoom out
    float magnification = event.magnification;

    CGPoint point = [self convertMousePoint:event];
    magerie::App* app = [_parentWindow getApp];
    if (app) {
        // Drawn on the next vsync, like a scroll: a frame drawn here too keeps
        // the queue full, and every frame lands late.
        app->OnMagnify(magnification, point.x, point.y);
    }
}

// Keyboard Events

- (void)keyDown:(NSEvent*)event {
    magerie::App* app = [_parentWindow getApp];
    if (!app) return;

    NSEventModifierFlags flags = event.modifierFlags;

    // Check for debug mode toggle: Cmd+Shift+D
    if ((flags & NSEventModifierFlagCommand) &&
        (flags & NSEventModifierFlagShift) &&
        event.keyCode == kVK_ANSI_D) {
        app->ToggleDebugMode();
        return;
    }

    // Check for FPS display toggle: Cmd+Shift+F
    if ((flags & NSEventModifierFlagCommand) &&
        (flags & NSEventModifierFlagShift) &&
        event.keyCode == kVK_ANSI_F) {
        app->ToggleFPSDisplay();
        return;
    }

    // The input method's callbacks and the key event are one dispatch (#784).
    app->RunInputDispatch(magerie::InputDispatch::Key, [&] { [self dispatchKeyDown:event app:app]; });
    _declinedKeyEquivalent = nil;
}

- (void)dispatchKeyDown:(NSEvent*)event app:(magerie::App*)app {
    // When a native text input is focused, route through the input method.
    // interpretKeyEvents: fans out to three NSTextInputClient callbacks:
    //   • insertText:         → commit composed text into the element
    //   • setMarkedText:      → update in-progress composition preview
    //   • doCommandBySelector:→ editing commands (arrows, Enter, delete, …)
    // We only treat the first two as "consumed" — commands fall through to
    // the existing raw-KeyboardEvent dispatch so JS onKeyDown + native
    // HandleKeyDown keep working exactly as they did before IME wiring.
    // Renderer-mode text inputs (CodeEditor) own their own editing model
    // and are excluded, same as the clipboard shortcut path.
    auto* focusedTI = dynamic_cast<magerie::TextInputElement*>(app->GetFocusedElement());
    if (focusedTI && !focusedTI->IsRendererMode()) {
        // The key held to talk, before the field types it; a tap types it later, through here again.
        magerie::KeyboardEvent offered = [self createKeyboardEvent:event type:magerie::KeyEventType::Down];
        offered.isComposing = focusedTI->HasMarkedText();
        __weak MetalView* weakSelf = self;
        if (app->OfferHoldKey(offered, [weakSelf, event, app] { [weakSelf dispatchKeyDown:event app:app]; })) return;
        _imeKeyConsumed = NO;
        _imeKeyWasComposing = focusedTI->HasMarkedText();
        [self interpretKeyEvents:@[event]];
        if (_imeKeyConsumed) return;

        magerie::KeyboardEvent keyEvent = [self createKeyboardEvent:event type:magerie::KeyEventType::Down];
        // isComposing is true if composition was active entering the event
        // OR is active leaving it — covers both the "Enter commits candidate"
        // case (entered composing, exited not) and the "arrow key during
        // composition moves the candidate" case (entered and exited composing).
        keyEvent.isComposing = _imeKeyWasComposing || focusedTI->HasMarkedText();
        app->OnKeyboardEvent(keyEvent);
        return;
    }

    // No text input focused — make sure AppKit isn't holding any stale IME
    // state from a previous composition (can happen if focus moved away via
    // mouse click mid-composition, since AppKit doesn't see our focus model).
    if (self.inputContext) [self.inputContext discardMarkedText];
    magerie::KeyboardEvent keyEvent = [self createKeyboardEvent:event type:magerie::KeyEventType::Down];
    app->OnKeyboardEvent(keyEvent);
}

- (void)keyUp:(NSEvent*)event {
    magerie::KeyboardEvent keyEvent = [self createKeyboardEvent:event type:magerie::KeyEventType::Up];

    magerie::App* app = [_parentWindow getApp];
    if (app) {
        app->OnKeyboardEvent(keyEvent);
    }
}

// flagsChanged fires when modifier keys (Shift / Control / Option / Command)
// are pressed or released alone, with no character key. AppKit does NOT route
// these through keyDown:/keyUp:, so without this handler the JS layer never
// learns of pure-modifier transitions — which the tooltip HUD needs to
// switch into Alt detail mode on hover.
- (void)flagsChanged:(NSEvent*)event {
    magerie::App* app = [_parentWindow getApp];
    if (!app) return;

    NSEventModifierFlags flags = event.modifierFlags;
    uint32_t mods = 0;
    if (flags & NSEventModifierFlagShift)   mods |= magerie::Modifier::Shift;
    if (flags & NSEventModifierFlagControl) mods |= magerie::Modifier::Ctrl;
    if (flags & NSEventModifierFlagOption)  mods |= magerie::Modifier::Alt;
    if (flags & NSEventModifierFlagCommand) mods |= magerie::Modifier::Meta;

    app->OnModifierChanged(mods);
}

// Key Equivalents (intercept Cmd+key before macOS Edit menu consumes them)

// Control-(Shift-)Tab is the Window menu's Show Next Tab (window tabbing), which
// AppKit offers before keyDown:. The JS keybindings hear it first (the Omni menu's
// Nodes / Library); declined, the menu gets it as before. YES when JS took it.
- (BOOL)offerControlTabFirst:(NSEvent*)event {
    const NSEventModifierFlags flags = event.modifierFlags;
    if (event.keyCode != kVK_Tab || !(flags & NSEventModifierFlagControl)
        || (flags & (NSEventModifierFlagCommand | NSEventModifierFlagOption))) return NO;
    magerie::App* app = [_parentWindow getApp];
    if (!app) return NO;
    magerie::KeyboardEvent keyEvent = [self createKeyboardEvent:event type:magerie::KeyEventType::Down];
    app->NoteKeyEquivalent(keyEvent);
    bool handled = false;
    app->RunInputDispatch(magerie::InputDispatch::Key, [&] { handled = magerie::ElementBindings::CallGlobalKeyHandler(app, keyEvent); });
    if (handled) { app->SetDirty(); return YES; }
    // keyDown: may still get it (no menu took it) and must not ask again.
    _declinedKeyEquivalent = event;
    return NO;
}

- (BOOL)performKeyEquivalent:(NSEvent*)event {
    if (event.type == NSEventTypeKeyDown && [self offerControlTabFirst:event]) return YES;
    // Only intercept key-down events with the Command modifier
    if (event.type != NSEventTypeKeyDown || !(event.modifierFlags & NSEventModifierFlagCommand)) {
        return [super performKeyEquivalent:event];
    }

    magerie::App* app = [_parentWindow getApp];
    // Record Mode hears the chord first, whichever end takes it: the menu's
    // Close (Cmd+W) frees `app` with this window inside its own call.
    magerie::KeyboardEvent keyEvent = [self createKeyboardEvent:event type:magerie::KeyEventType::Down];
    if (app) app->NoteKeyEquivalent(keyEvent);

    // While the UI is recording a new keybinding, do NOT let the native menu bar
    // consume Cmd+key chords — route them straight to the JS keybindings handler
    // so the recorder captures the chord (Cmd+N, Cmd+S, …) instead of firing the
    // menu action (New, Save, …). See App::IsCapturingShortcut.
    BOOL capturing = app && app->IsCapturingShortcut();

    // The Edit and history items' chords go to the keybindings, not the menu
    // (isKeybindingChord:, MetalView+EditMenu.mm).
    BOOL keybindingChord = !capturing && app && [MetalView isKeybindingChord:event textFocused:app->IsTextInputFocused()];

    // Otherwise let the native menu bar handle its shortcuts first (Cmd+N, Cmd+W,
    // Cmd+Q, etc.) so system menu items always work, even if JS registers the
    // same shortcut. Taken: return at once, `app` may be freed (Cmd+W).
    if (!capturing && !keybindingChord && [MetalView performMainMenuKeyEquivalent:event window:self.window]) {
        return YES;
    }

    if (!app) return NO;

    // The JS keybindings, in one input dispatch as keyDown: runs its own (#784).
    bool handled = false;
    app->RunInputDispatch(magerie::InputDispatch::Key, [&] { handled = magerie::ElementBindings::CallGlobalKeyHandler(app, keyEvent); });
    if (handled) {
        // JS handled it — trigger render and suppress further processing
        app->SetDirty();
        return YES;
    }
    // Declined: keyDown: gets the same press and must not ask again.
    _declinedKeyEquivalent = event;

    // Return NO so AppKit falls through to keyDown:, which has dedicated
    // Cmd+Shift+D / Cmd+Shift+F debug toggles and then routes through
    // OnKeyboardEvent to the focused element.
    return NO;
}

// First Responder

- (BOOL)acceptsFirstResponder {
    return YES;
}

- (BOOL)becomeFirstResponder {
    return YES;
}

- (BOOL)isOpaque {
    return YES;  // MetalView is fully opaque
}

- (BOOL)acceptsFirstMouse:(NSEvent*)event {
    return YES;  // Accept clicks even when window is not key
}

// Cursor

// Registers `currentCursor` as a cursor rect for the whole view. AppKit
// re-runs this when -invalidateCursorRectsForView: is called, so cursor
// changes triggered by JS (e.g. switching tools) take effect immediately
// instead of waiting for the next mouseMoved: event.
- (void)resetCursorRects {
    [super resetCursorRects];
    if (_currentCursor) {
        [self addCursorRect:self.bounds cursor:_currentCursor];
    }
}

// Drag and Drop (MagerieExternalDrag.h): a drag from another app, its enter,
// moves and exit to the App (Record Mode records them), then its drop.

- (NSDragOperation)reportDrag:(id<NSDraggingInfo>)sender phase:(magerie::ExternalDrag::Phase)phase {
    const NSDragOperation op = MagerieDragOperation(sender);
    if (magerie::App* app = [_parentWindow getApp]) app->OnExternalDrag(MagerieExternalDragFrom(sender, self, phase, op));
    return op;
}
- (NSDragOperation)draggingEntered:(id<NSDraggingInfo>)sender { return [self reportDrag:sender phase:magerie::ExternalDrag::Phase::Enter]; }
- (NSDragOperation)draggingUpdated:(id<NSDraggingInfo>)sender { return [self reportDrag:sender phase:magerie::ExternalDrag::Phase::Move]; }
- (void)draggingExited:(id<NSDraggingInfo>)sender { [self reportDrag:sender phase:magerie::ExternalDrag::Phase::Exit]; }
// After a drop the App has ended the drag already; after a refused one, here.
- (void)draggingEnded:(id<NSDraggingInfo>)sender { [self reportDrag:sender phase:magerie::ExternalDrag::Phase::Exit]; }

- (BOOL)performDragOperation:(id<NSDraggingInfo>)sender {
    std::vector<std::string> files;
    float x = 0, y = 0;
    if (!MagerieDroppedFiles(sender, self, &files, &x, &y)) return NO;
    if (magerie::App* app = [_parentWindow getApp]) app->OnFileDrop(files, x, y);
    return YES;
}

// NSTextInputClient (IME support: Pinyin, Kotoeri, Hangul, dead keys)
//
// AppKit owns the input-method UI (candidate windows, marked-text underline,
// dead-key composition). We just need to advertise ourselves as a text client
// and translate its callbacks into TextInputElement state transitions.
// NSTextInputClient speaks UTF-16 character indices (NSString-native), our
// text model is UTF-8 bytes — conversion happens at this boundary only.

// UTF-8 / UTF-16 index conversion. Both directions go through NSString so the
// code unit accounting is AppKit's, not ours — avoids getting surrogate pair
// math wrong for characters outside the BMP.
static NSUInteger MagerieUTF8ToUTF16Index(const std::string& utf8, size_t byteOffset) {
    if (byteOffset == 0 || utf8.empty()) return 0;
    if (byteOffset > utf8.size()) byteOffset = utf8.size();
    NSString* prefix = [[NSString alloc] initWithBytes:utf8.data()
                                                 length:byteOffset
                                               encoding:NSUTF8StringEncoding];
    return prefix ? prefix.length : 0;
}

static size_t MagerieUTF16ToUTF8Bytes(const std::string& utf8, NSUInteger u16Index) {
    if (u16Index == 0 || utf8.empty()) return 0;
    NSString* full = [[NSString alloc] initWithBytes:utf8.data()
                                               length:utf8.size()
                                             encoding:NSUTF8StringEncoding];
    if (!full) return 0;
    if (u16Index >= full.length) return utf8.size();
    NSString* prefix = [full substringToIndex:u16Index];
    return [prefix lengthOfBytesUsingEncoding:NSUTF8StringEncoding];
}

// Resolve the current focused TextInputElement (or nullptr). Renderer-mode
// inputs are excluded — their JS editor model owns composition itself.
- (magerie::TextInputElement*)focusedTextInput {
    magerie::App* app = [_parentWindow getApp];
    if (!app) return nullptr;
    auto* ti = dynamic_cast<magerie::TextInputElement*>(app->GetFocusedElement());
    if (!ti || ti->IsRendererMode()) return nullptr;
    return ti;
}

// A text-input-client call that reaches JS (onChange) runs as one input
// dispatch (#784). Inside keyDown:'s interpretKeyEvents: it is already part of
// keyDown:'s dispatch, so it joins that batch.
static void RunTextInputDispatch(magerie::App* app, const std::function<void()>& dispatch) {
    if (app) app->RunInputDispatch(magerie::InputDispatch::TextInput, dispatch);
    else dispatch();
}

// Committing composed text

- (void)insertText:(id)string replacementRange:(NSRange)replacementRange {
    (void)replacementRange;  // we don't support replace-existing-range from IME
    NSString* str = [string isKindOfClass:[NSAttributedString class]]
        ? [(NSAttributedString*)string string]
        : (NSString*)string;
    auto* ti = [self focusedTextInput];
    if (ti && str.length > 0) {
        // InsertTextAtCursor clears any in-flight marked text itself, so a
        // plain IME commit is just this one call.
        const std::string utf8 = [str UTF8String];
        if (auto* app = [_parentWindow getApp]) app->NoteTextInput(magerie::TakeTextKind::Insert, utf8);
        RunTextInputDispatch([_parentWindow getApp], [ti, &utf8] { ti->InsertTextAtCursor(utf8); });
    }
    _imeKeyConsumed = YES;
}

// In-progress composition preview

- (void)setMarkedText:(id)string
        selectedRange:(NSRange)selectedRange
     replacementRange:(NSRange)replacementRange {
    (void)replacementRange;
    NSString* str = [string isKindOfClass:[NSAttributedString class]]
        ? [(NSAttributedString*)string string]
        : (NSString*)string;
    auto* ti = [self focusedTextInput];
    if (ti) {
        if (!str || str.length == 0) {
            if (auto* app = [_parentWindow getApp]) app->NoteTextInput(magerie::TakeTextKind::Unmark, "");
            RunTextInputDispatch([_parentWindow getApp], [ti] { ti->UnmarkText(); });
        } else {
            const std::string utf8 = [str UTF8String];
            if (auto* app = [_parentWindow getApp]) app->NoteTextInput(magerie::TakeTextKind::Mark, utf8);
            // selectedRange is in UTF-16 units relative to the marked string.
            // Translate to UTF-8 byte offsets so the caret lands on the same
            // grapheme boundary regardless of BMP vs. surrogate pair.
            const size_t selStart = MagerieUTF16ToUTF8Bytes(utf8, selectedRange.location);
            const size_t selEnd = MagerieUTF16ToUTF8Bytes(utf8, selectedRange.location + selectedRange.length);
            RunTextInputDispatch([_parentWindow getApp], [ti, &utf8, selStart, selEnd] { ti->SetMarkedText(utf8, selStart, selEnd); });
        }
    }
    _imeKeyConsumed = YES;
}

- (void)unmarkText {
    auto* ti = [self focusedTextInput];
    if (!ti) return;
    if (auto* app = [_parentWindow getApp]) app->NoteTextInput(magerie::TakeTextKind::Unmark, "");
    RunTextInputDispatch([_parentWindow getApp], [ti] { ti->UnmarkText(); });
}

- (BOOL)hasMarkedText {
    auto* ti = [self focusedTextInput];
    return ti ? ti->HasMarkedText() : NO;
}

- (NSRange)markedRange {
    auto* ti = [self focusedTextInput];
    if (!ti || !ti->HasMarkedText()) return NSMakeRange(NSNotFound, 0);
    NSUInteger startU16 = MagerieUTF8ToUTF16Index(ti->GetText(), ti->GetMarkedAnchor());
    NSUInteger lenU16 = MagerieUTF8ToUTF16Index(ti->GetMarkedText(), ti->GetMarkedText().size());
    return NSMakeRange(startU16, lenU16);
}

- (NSRange)selectedRange {
    auto* ti = [self focusedTextInput];
    if (!ti) return NSMakeRange(NSNotFound, 0);
    size_t selStart = std::min(ti->GetSelectionStart(), ti->GetSelectionEnd());
    size_t selEnd = std::max(ti->GetSelectionStart(), ti->GetSelectionEnd());
    NSUInteger startU16 = MagerieUTF8ToUTF16Index(ti->GetText(), selStart);
    NSUInteger endU16 = MagerieUTF8ToUTF16Index(ti->GetText(), selEnd);
    return NSMakeRange(startU16, endU16 - startU16);
}

- (nullable NSAttributedString*)attributedSubstringForProposedRange:(NSRange)range
                                                         actualRange:(nullable NSRangePointer)actualRange {
    // Returning nil is legal and means "I don't serve substrings"; most IMEs
    // cope fine without this. Revisit if an IME actually needs context (rare;
    // typically only handwriting recognition wants surrounding text).
    (void)range;
    if (actualRange) *actualRange = NSMakeRange(NSNotFound, 0);
    return nil;
}

- (NSRect)firstRectForCharacterRange:(NSRange)range actualRange:(nullable NSRangePointer)actualRange {
    // AppKit uses this rect to anchor the candidate window (e.g. the Pinyin
    // floating palette) below the caret. We return the caret rect — IMEs
    // treat a zero-width rect as "draw my UI next to this point".
    if (actualRange) *actualRange = range;
    auto* ti = [self focusedTextInput];
    if (!ti || !self.window) return NSZeroRect;

    // GetCursorScreenRect returns element-local layout coords (top-left
    // origin, Y-down). Convert to the NSView's flipped-to-AppKit coords, then
    // window, then screen.
    auto cursor = ti->GetCursorScreenRect();
    CGFloat height = cursor.height > 0 ? cursor.height : 16.0f;
    NSRect viewRect = NSMakeRect(cursor.x,
                                 self.bounds.size.height - cursor.y - height,
                                 1.0,
                                 height);
    NSRect windowRect = [self convertRect:viewRect toView:nil];
    return [self.window convertRectToScreen:windowRect];
}

- (NSUInteger)characterIndexForPoint:(NSPoint)point {
    // Used by IMEs that allow clicking inside the composition region to
    // reposition the candidate caret. Not supporting it returns NSNotFound,
    // which IMEs handle gracefully — they simply don't offer that affordance.
    (void)point;
    return NSNotFound;
}

- (NSArray<NSAttributedStringKey>*)validAttributesForMarkedText {
    // We render marked text with a single flat underline (see
    // TextInputElement::Render). Returning an empty list tells AppKit not to
    // send us per-range styling — the visual is ours to decide.
    return @[];
}

- (void)doCommandBySelector:(SEL)selector {
    // interpretKeyEvents: routes editing commands (insertNewline:, moveLeft:,
    // deleteBackward:, copy:, paste:, …) here. We deliberately do NOT handle
    // them — leaving _imeKeyConsumed = NO lets keyDown: fall through to its
    // existing raw-KeyboardEvent dispatch, so JS onKeyDown handlers and
    // TextInputElement::HandleKeyDown keep their current behavior. The IME
    // is only consulted for *text*; editing semantics stay where they were.
    (void)selector;
}

@end

// Mouse/tablet event coalescing toggle (#395, P1c coalesced-sample harvest).
// AppKit coalesces mouse-moved / dragged / tablet-point events to one per
// event-loop pass by default, discarding the intermediate samples of a high-Hz
// pen. During a stroke (low-latency input on) we turn coalescing OFF so the
// spline + 1-Euro smoothing see every recovered sample (each now carries its
// own timestamp), then back ON at stroke end. The recovered events flow through
// the existing mouseDragged -> createPointerEvent -> OnPointerEvent path, so no
// other wiring is needed. NOTE (Open-Q#3): this raises the per-stroke event
// count (a 240Hz pen is ~4x a 60Hz display), so the per-event continueStroke
// cost must stay cheap; watch for flood-induced stutter on very high-rate
// devices and fall back to coalesced if it bites.
namespace magerie {
void SetMacMouseCoalescing(bool enabled) {
    [NSEvent setMouseCoalescingEnabled:enabled ? YES : NO];
}

// #488 live pointer poll. The window server keeps the CURRENT pointer
// position live even while it paces a queued event backlog out at the
// display-refresh cap (macOS 26.2+ downsampler) - the on-screen cursor
// renders from it. mouseLocationOutsideOfEventStream reads that live
// position outside the event stream; converting with the same logic as
// convertMousePoint yields the PointerEvent.x/y coordinate space. Used
// by the brush live-pointer catch-up (paintLivePointer.ts) so a stroke
// follows the real cursor when event delivery falls behind.
static __weak MetalView* s_activeMetalView = nil;
void RegisterActiveMetalView(MetalView* view) { s_activeMetalView = view; }

bool GetMacLivePointer(float& outX, float& outY) {
    MetalView* view = s_activeMetalView;
    if (!view || !view.window) return false;
    NSPoint inWindow = view.window.mouseLocationOutsideOfEventStream;
    NSPoint location = [view convertPoint:inWindow fromView:nil];
    outX = static_cast<float>(location.x);
    outY = static_cast<float>(view.bounds.size.height - location.y);
    return true;
}

// #511 live button poll. +[NSEvent pressedMouseButtons] is the window
// server's CURRENT button state (same live source as the pointer above),
// so it sees a physical lift immediately even while the event stream is
// still replaying a paced backlog - the mouse-up event itself queues
// BEHIND that backlog (field capture: upAge=1032ms), which is why a
// stroke "keeps drawing after pen-up". PointerEvent-style bitmask:
// left=1, right=2, middle=4 (NSEvent bit order matches 1:1).
uint32_t GetMacLiveButtons() {
    NSUInteger pressed = [NSEvent pressedMouseButtons];
    return static_cast<uint32_t>(pressed & 0x7);
}
}
