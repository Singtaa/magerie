# Power

How Magerie tells the OS what kind of work it is doing.

## Files

- `UserActivity.{h,cpp}`: while an agent drives the board, keep the OS from throttling a backgrounded Magerie. The agent server's HTTP worker calls `useractivity::Touch()` as it queues each request (before the push). On the main thread `Tick()` begins the platform activity and ends it `kHoldMs` (30 s) after the last request: the server runs it before dispatching a batch (`HTTPServer::SetBeforeDispatch`), so a request is always served under the hold, and `App::Update` / `App::Service` run it each pass so a lapsed hold ends. `App::NextDeadline` folds in `Deadline()`, so an idle loop still wakes once to release the hold.

Why: macOS App Nap drops a backgrounded app to priority 4 within about a minute, and agent edits then run about 2x slower (measured on #793, 2026-10-12). It is not held while a client is merely connected: an idle connected agent must cost the same power as none.

- `LongJob.{h,cpp}`: while a long job the person started runs, keep the machine out of idle system sleep. Each job takes a counted `longjob::Hold` for exactly its duration, at its binding: `exportComposition` (Video Exporter, GIF and PNG sequences) and `createProxy` (Make proxy) until their onDone, the hold riding in the callback; `createFrameExport` (the Render and every bake) until its Finish's onDone or its Cancel; `http.download` (an add-on model install) until its onComplete has run. Not taken, on purpose: imports, saves and PNG encodes (seconds), an add-on node's inference (one pipeline run), and the updater's own downloads (not started by the person). A hold is released on any thread; `Tick()` (main thread: the bindings, `App::Update` / `App::Service`) begins the platform hold on the first job and ends it after the last. Each hold names its `longjob::Kind` (video export, proxy, render, add-on download), and `magerie.power.longJobs()` (`PowerBindings`) lists the kinds running now, for the agent server's `wait`.

Why: an export can take many minutes, and the person walks away; idle sleep then stops it until someone wakes the machine (#941: no assertion from Magerie during a running export). Display sleep and the screen lock are untouched.

## Implementations

| Platform | File | Backing API |
|----------|------|-------------|
| macOS | `src/platform/apple/shared/AppleUserActivity.mm` | `NSProcessInfo beginActivityWithOptions:NSActivityUserInitiatedAllowingIdleSystemSleep` (no App Nap; idle system sleep stays allowed) |
| Windows | `src/platform/windows/WindowsUserActivity.cpp` | none: measured with no background throttling on AC; `ProcessPowerThrottling` is the body if a battery run ever shows one |
| macOS, long job | `src/platform/apple/shared/AppleUserActivity.mm` | `NSProcessInfo beginActivityWithOptions:NSActivityUserInitiated` (adds `NSActivityIdleSystemSleepDisabled`; the display still sleeps) |
| Windows, long job | `src/platform/windows/WindowsUserActivity.cpp` | `SetThreadExecutionState(ES_CONTINUOUS \| ES_SYSTEM_REQUIRED)`, cleared with `ES_CONTINUOUS`; per thread, so main thread only |

## Dependencies

`runtime/MainLoop.h` (the clock, `mainloop::Wake`).

## Tests

`magerie._userActivityForTests(advanceMs?)` returns `{ held, begins, ends, msLeft }` and moves this module's clock forward; `js/tests/agent-activity-hold.test.tsx` pins the hold through a real request to the agent server. `magerie._longJobHoldForTests()` returns `{ held, jobs, begins, ends }`; `js/tests/long-job-hold.test.tsx` runs real exports and frame exports and pins the hold during each and its release after a finish, a cancel and a failure.
