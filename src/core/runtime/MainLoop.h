#pragma once

// Frames only for drawing (P2 of the display-link work): the shape both
// platform loops build against, shared by the Mac driver and the
// Windows twin (WindowsFrameLoop); change it only by agreement.
//
// Work that is not drawing (agent/MCP requests, JS timers, terminal output,
// async completions, cross-thread posts) must not wait for a frame to tick:
// a stopped frame would stall it (an agent stall), and an idle window would
// pay ~120 Updates a second that draw nothing. So the two are separated:
//
//   - Work that ARRIVES from another thread wakes the main loop itself:
//     the producer enqueues, THEN calls mainloop::Wake().
//   - Work with a DEADLINE (JS timers, caret blink, debounces) is reported by
//     App::NextDeadline(); the loop waits until then.
//   - Work a main-thread CALLOUT leaves is due now: a native callback run
//     outside a pass (a GCD main-queue block, an AppKit delegate, a window
//     message) that resolves a Promise only queues the continuation. The
//     loop services App::HasPendingScriptJobs() like a wake. Every pass ends
//     with a microtask checkpoint, so only a callout outside a pass leaves
//     one (an awaited audio envelope parks until the next timer).
//   - Work that is PACED per frame (pipeline slices, timelapse/history drains,
//     video playback, animations, rAF) keeps frames coming while
//     App::WantsFrame() is true.
//   - Frames (App::Update: layout + render) run only while
//     App::IsDirty() || App::WantsFrame(); otherwise the loop runs
//     App::Service() on each wake or deadline and the display link may pause.
//
// A loop iteration, either platform (main thread):
//
//     mainloop::ConsumeWake();                  // clear BEFORE draining
//     if (frameTick && (app.IsDirty() || app.WantsFrame())) app.Update();
//     else if (woken || deadlineDue || app.HasPendingScriptJobs()) app.Service();
//     // then: keep or pause the display link on IsDirty() || WantsFrame(),
//     // and wait for: a wake, NextDeadline(), the display link, or input.
//
// The Mac also draws just AFTER a frameTick that drew nothing, when
// the change comes in the refresh's first half (macos/RefreshTurn.h, #1489).
//
// No fallback timer: a producer that forgets to wake is a bug, and the
// stall detector below makes it fail loudly in FRAME-DIAG and the e2e tests.
//
// The paced clock (the rule both platform loops follow). Paced work ticks
// with Update on ONE clock, chosen in one place per platform and logged in
// FRAME-DIAG as source=:
//   vsync - the display's refresh, while it is delivered. Frames are drawn
//           on it (Update + Render).
//   timer - a 60 Hz timer, only while WantsFrame() and the display delivers
//           no vsync (it sleeps, or the window is hidden: a locked Mac, a test
//           gate on a locked screen). Update only, NEVER Render.
//   none  - no paced work; drawing alone (IsDirty) waits for the next vsync.
// This is a clock for paced work, not a fallback that serves arriving work:
// that runs on wakes and deadlines only.
// Not needed while this rule holds: paced subsystems (pipeline slices,
// animations, canvas drains) owning their deadlines and leaving the frame
// clock entirely.

#include <chrono>
#include <cstdint>
#include <functional>
#include <optional>

namespace magerie {
namespace mainloop {

using Clock = std::chrono::steady_clock;

// Installed once by the platform loop, on the main thread, before any
// producer can run. Called from ANY thread, at most once per pending wake
// (Wake() coalesces), and must be cheap and non-blocking: the Mac driver
// does CFRunLoopWakeUp after flagging a service pass; WindowsFrameLoop signals an
// auto-reset event (or PostThreadMessage(WM_NULL)). Null = no handler (tests
// that drive Update themselves).
void SetWakeHandler(std::function<void()> handler);

// Any thread. Cheap, idempotent and coalescing: the first Wake() after a
// ConsumeWake() calls the handler; further calls before the next
// ConsumeWake() only keep the flag set. Producers call it AFTER their item is
// visible to the main thread (enqueue, then wake), so a drain that cleared
// the flag first cannot miss it.
void Wake();

// Main thread, at the top of each loop iteration, BEFORE draining anything.
// Returns whether a wake was pending, and clears it.
bool ConsumeWake();

// Stall detector (FRAME-DIAG and tests; off otherwise)
// A producer queue registers a thread-safe "has pending work" probe. While
// the platform reports its frame driver paused, a background checker (only
// running when MAGERIE_FRAME_DIAG is set or a test enabled it) samples the
// probes every 50 ms; a probe that stays true for more than 200 ms is a
// stall: it logs "[FRAME-STALL] <name> pending <ms> ms while paused" and is
// counted. That means a producer enqueued without waking, which is the bug
// class this design removes; it is a detector, never a fallback that runs the
// work.
// `name` must be a string literal (it is kept, not copied). Returns an id
// for UnregisterPendingProbe, which the owner calls before the queue the
// probe reads is destroyed (per-App producers: several windows, several Apps).
// A probe registered with `anyTime` is sampled while the driver runs too (a
// queue the platform's run loop drains, not a wake: GCD's main queue), and
// reports "while running" there.
int RegisterPendingProbe(const char* name, std::function<bool()> hasPending, bool anyTime = false);
void UnregisterPendingProbe(int id);
void SetDriverPaused(bool paused);   // platform loop, main thread
struct StallReport { int count = 0; const char* lastName = nullptr; int lastMs = 0; };
StallReport Stalls();                // any thread
// A stall the platform finds itself (not a probe): logs "[FRAME-STALL] <name>
// <ms> ms" and counts it, whether or not the sampling detector is on.
void ReportStall(const char* name, int ms);   // any thread; name a literal
void EnableStallDetector(bool on);   // tests; FRAME-DIAG turns it on at startup
bool StallDetectorOn();              // any thread

// Tests: hold the platform driver paused (no frames: Service() on wakes and
// deadlines only) whatever IsDirty()/WantsFrame() say, or release it. The
// platform loop reads it each iteration; setting it wakes the loop.
void SetForcePausedForTests(bool on);
bool ForcePausedForTests();

// Tests: the platform's display link delivers no vsync (it keeps running), as
// it does while the display sleeps or the window is hidden. Paced work must
// still tick through the driver's starved path (Update, no Render).
void SetSuppressVsyncForTests(bool on);
bool SuppressVsyncForTests();

// Tests: for `ms` from now, the Windows loop's frame-latency wait reads its
// waitable as unsignalled, as when the GPU still holds the last frame. The
// wait's own loop runs (1 ms steps, the pump between them) without taking the
// semaphore's count; each step it runs held is counted. Nothing reads it
// where there is no waitable (Metal).
void HoldFrameLatencyWaitForTests(int ms);
bool FrameLatencyWaitHeldForTests();       // main thread
void NoteFrameLatencyWaitHeldForTests();   // main thread: one held step
uint64_t FrameLatencyHeldStepsForTests();

// The platform's own main-thread queue, not ours (MainThreadQueue): GCD's
// main queue on the Mac, a posted window message on Windows. The OS and its
// frameworks deliver completions there, and the platform loop must keep
// draining it while frames run. The platform registers its post once;
// PostToOSMainQueueForTests runs `fn` on the main thread through it, posted
// from a worker thread as the frameworks do (false: none registered).
// Tests: the platform's vsync source. Every vsync it delivers and every time
// it (re)binds the source to the window's display is counted, so a test can
// show frames ran on vsync and not on the timer clock. The platform registers
// a simulator for "the window moved to another screen".
void NoteVsyncDelivered();           // the platform's vsync source, any thread
void NoteVsyncSourceBound();         // main thread
struct VsyncStats {
    uint64_t delivered = 0;
    uint64_t binds = 0;
    uint64_t starts = 0;             // times the frame driver went from paused to running
    uint64_t watchdogRebuilds = 0;
    double sinceMs = -1;             // since the last one delivered, -1 before any
};
VsyncStats VsyncStatsForTests();
void SetScreenChangeSimulator(std::function<void()> simulate);
bool SimulateScreenChangeForTests(); // false: none registered
// Tests: whether the display the window is on is asleep, read natively (1/0),
// -1 when the platform registered no probe. Vsync-only tests skip by name on
// 1 only; anything else runs them, so a source that never fires still fails.
void SetDisplayAsleepProbe(std::function<int()> probe);
int DisplayAsleepForTests();
// The vsync watchdog is a backstop that REPORTS: the platform's wake signals
// rebind the source; a running source that delivers nothing for a second
// while the display is awake means a signal was missed, and the platform
// rebuilds it, counts it here and reports a stall (ReportStall).
void NoteVsyncWatchdogRebuild();     // main thread
// Tests: silently stop the vsync source (as a source made while the display
// slept never fires), deliver the platform's display-sleep and display-wake
// signals, and hold the watchdog off so a test proves the signals alone.
void SetVsyncSourceTestHooks(std::function<void()> breakSource, std::function<void()> simulateSleep,
                             std::function<void()> simulateWake);
bool BreakVsyncSourceForTests();     // false: none registered
bool SimulateDisplaySleepForTests(); // false: none registered
bool SimulateDisplayWakeForTests();  // false: none registered
void SetVsyncWatchdogEnabledForTests(bool on);
bool VsyncWatchdogEnabled();

using OSMainQueuePost = std::function<void(std::function<void()>)>;
void SetOSMainQueuePost(OSMainQueuePost post);
bool PostToOSMainQueueForTests(std::function<void()> fn);

}  // namespace mainloop
}  // namespace magerie

// App's side (Service, WantsFrame, NextDeadline, MaybeCheckHotReload): App.h.
// Main-thread producers of paced work need no wake (WantsFrame is re-read each
// iteration); off-thread ones post through MainThreadQueue, which wakes.
//
// Wake sites (enqueue, then mainloop::Wake()): MainThreadQueue::Post, TaskQueue
// and EvalLane completion pushes, the MCP request enqueue, the terminal PTY
// reader. Each queue owner registers a pending probe (TaskQueue, HTTPServer
// while running, each TerminalSession, MainThreadQueue) and unregisters it
// before destruction.
//
// Test hooks: magerie._frame*ForTests (magerie-testing.d.ts).
