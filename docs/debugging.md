# Debugging Guide

## Systematic Debugging

When debugging rendering issues, work through layers:

1. **JavaScript layer**: Is React state correct? Check with console.log
2. **Reconciler layer**: Is commitUpdate called with correct props?
3. **C++ Element layer**: Is SetBackgroundColor receiving correct values?
4. **Renderer layer**: Is the draw call being made with correct data?
5. **GPU layer**: Is the batch ordering / z-ordering correct?

**Key technique:** Isolate by elimination. In the z-ordering bug, removing `borderRadius` from the parent immediately proved the issue was SDF vs regular batch ordering.

## Red Flags for Renderer-Level Bugs

- "The color/style is set correctly in JS but doesn't render"
- "Works for some elements but not others with the same code"
- "Works after hover-out and hover-in again" (re-render with different batch state)
- "First child doesn't work but siblings do" (batch ordering during tree traversal)

## Debug Visualization Mode

Press **Cmd+Shift+D** (macOS) / **Ctrl+Shift+D** (Windows) to cycle debug visualization (`IRenderer::ToggleDebugMode`, both Metal and D2D):

1. **Off** - Normal rendering
2. **ShowBounds** - Colored outlines around each element
3. **All** - Outlines + draw order indicators + batch type colors

**Batch type colors:**
- Blue: Regular batch (no borderRadius)
- Green: SDF batch (has borderRadius)
- Yellow: Gradient batch
- Orange: Textured (text/images)

Small squares in top-left show draw order (brighter = later in draw order).

## Frame Debugger

The frame debugger (`js/src/frame-debugger/`) captures structured snapshots of the full rendering stack (element tree, GPU draw calls, layout/render timing) in a compact text format designed for LLM consumption.

### Quick Usage

```typescript
import { captureFrame, diffFrames, formatSnapshot, formatDiff } from "../frame-debugger"

// Capture current state
const frame = captureFrame()
console.log(formatSnapshot(frame, "minimal"))

// Diff before/after an interaction
const before = captureFrame()
click("my-button")
const after = captureFrame()
console.log(formatDiff(diffFrames(before, after)))
```

### When to Use

- **Regression detection**: Capture snapshots before/after changes, diff to see what moved or changed
- **GPU performance**: Check draw call counts, vertex counts, batch type distribution
- **Layout debugging**: See exact element rects, identify layout shifts after interactions
- **Test assertions**: Use `captureAndDiff()` from test utils to assert UI changes in tests

### Interactive Playground

```bash
./run.sh frame-debugger
```

Full docs: [js/src/frame-debugger/README.md](../js/src/frame-debugger/README.md)

## GPU Refcount / Texture Lifecycle Tracing

When a texture mysteriously disappears mid-display (image renders as checker, "No image" downstream, etc.) and pipeline diagnostics say the texture is alive at the moment of binding, the refcount is draining behind your back. The pattern that pinned commit `1fe15438` ("snapshotTextureId propagation bug"):

1. **Log every retain/release at the registry boundary.** Temporarily edit `src/core/renderer/TextureRegistry.cpp:RetainTexture` + `ReleaseTexture` to `fprintf(stderr, ...)` for the suspect id (or all ids). Output shows the actual refcount delta per call, which JS-side tracking misses for paths that bypass `realRetainTexture` (e.g., direct `context.gpu.retainTexture` from executors).

2. **Read the stderr lines.** `./test.sh` and `.\test.ps1` filter them from the console, but keep the last run's whole output, stderr included, in `build/test-output/last-run.log` (one section per shard or `--repeat` run, #922 H4): `./test.sh --filter <file>`, then `grep "DIAG-" build/test-output/last-run.log`. Or run the binary directly:

   ```bash
   # macOS: test mode inherits stdio, so the pipe carries the diagnostics.
   build/Magerie-harness.app/Contents/MacOS/Magerie --test 2>&1 | grep "DIAG-"
   ```
   A direct run has no muted audio tap, so its sound is silenced and a test that plays sound fails the run (#1004); `MAGERIE_TEST_AUDIBLE=1` to hear it on purpose.

   ```powershell
   # Windows: do NOT pipe. Since #663 (e5a58706) test mode dups stdout AND
   # stderr onto <exeDir>\magerie_test_output.txt, so `2>&1 |` yields an empty
   # stream. Run the binary, then read the log.
   .\build\Release\Magerie.exe --test
   Select-String "DIAG-" build\Release\magerie_test_output.txt
   ```

   Run from the repo root (it loads js/dist/test-bundle.js). To narrow to one test, bake a filtered bundle first (`./test.sh --no-build --filter "pattern"`), then run the binary. Do NOT pass a test name after `--test` (`--test my-test` or `--test=my-test`): it is read as the bundle PATH, and a path that names nothing exits 2 ("no such bundle", `src/core/runtime/TestConfig.cpp`).

3. **Add an `ImageElement::Render` log** to confirm the binding the renderer actually sees:
   ```cpp
   // ImageElement.cpp inside Render()
   fprintf(stderr, "[DIAG-RENDER] %s tex=%p\n", _testId.c_str(), _texture);
   ```
   A transition from non-null pointer → `0x0` tells you the texture was released between two render frames.

4. **Layer the tracing**: JS-side `realRetainTexture`/`realReleaseTexture` covers the shim retain/release paths. C++ `TextureRegistry` covers everything (including executor allocations + direct `gpu.retainTexture` calls). Run with BOTH to spot the gap: paths in the C++ trace but not the JS trace are bypassing JS bookkeeping.

5. **Diff retains vs. releases.** For a single id over a session: `refcount = (initial 1 from RegisterTexture) + (RETs - RELs)`. If it hits 0 while still bound to an Image element, you have a leak. The "extra release" pinpoints the offending path.

Always strip the diagnostics before committing: `git grep "DIAG-"` catches leftovers.

## Idle Work and Stale Frames (#760)

Every timer or requestAnimationFrame callback that runs marks the whole frame dirty (`App::Update`), so an idle board that polls repaints itself on every poll (#758: 45% CPU). And a change that reaches the scene without marking the frame dirty stays off screen until something unrelated redraws: tests never see it, because they `forceRender()` before reading pixels.

- **What runs on an idle board:** `magerie ui activity` (dev-ui) prints the timer and rAF callbacks run, frames rendered and stale frames found since launch, plus every timer still waiting (its function name, one-shot or interval, delay). Read it twice over a quiet stretch: an idle board adds no timer or rAF callback, and no frame beyond one per Update that served an agent request (`agentRequestUpdates`; the reads themselves are requests). Each pending timer carries `dueInMs`: a one-shot due later is not idle work yet. Golden-path step 9 does this on `fixtures/steam-showcase.mage` and names the timer that keeps firing.
- **What a step keeps:** `magerie ui memory` (dev-ui) prints `heapBytes` and `gpuBytes` after a collection, the test runner's live-allocation probe (#1276). Read it before and after the step. `footprint` is no stand-in for the GPU: a Metal private texture counts only the pages its compressed contents touch, so a 512 MiB pair showed as about 50 MB (#1279).
- **Reload the script, keeping the board:** `magerie ui reload` (dev-ui) reloads as a changed bundle does in a `run.sh --dev` run, in any dev build. A dirty board comes back baked whole (pixels, Frames, the view), a saved one as its file; undo history does not cross over (#1028).
- **Which bundle is running?** `magerie ui version` (dev-ui) prints the running JS bundle's id, whether the binary was built from the native sources the bundle was built against, and each app bundle on disk (the app's `Resources/bundle.js`, the checkout's `js/dist/bundle.js`) with whether it is the running one. A bare `npm run build` changes only `js/dist`; `./run.sh` / `.\run.ps1` copy it in. The ids come from `js/build.js` (`__BUNDLE_ID__`, also on the bundle's first line), the stamps from `scripts/source-stamp.mjs`.
- **Is the screen the scene?** `magerie ui stale-check on` reads back every rendered frame from then on; `magerie ui stale-check` then redraws the scene as it is, without an Update, and diffs: `stale` = it changed and nothing marked the frame dirty (`box` is the region, physical pixels). In tests: `magerie.setStaleFrameCheck(true)` + `magerie.checkStaleFrame()` (`js/tests/stale-frame-check.test.tsx`).
- **Whole sessions:** `MAGERIE_STALE_FRAME_CHECK=1` checks idle frames twice a second by itself and logs `[STALE-FRAME] <n> px differ ... in [x0,y0]-[x1,y1]`; `./golden-path.sh --stale-frames` (`.\golden-path.ps1 -StaleFrames`) runs every launch that way and fails on any. Each rendered frame then waits on the GPU, so it is off by default.
- **Retained layers (#1116):** `MAGERIE_RETAIN_CHECK=1` draws every frame where a retained layer's picture stood in for its subtree (the board's `node-graph`) a second time in full and logs `[RETAIN-CHECK] <n> px differ ...`; `=eager` keeps a picture after every quiet draw, so far more frames are compared. While it is on, Metal renders single-sample, as for the stale check (`SetExactRendering`: 4x MSAA flips edge samples on identical input, and a picture kept from such a frame differs at those edges in every frame that draws it). `MAGERIE_RETAIN_DUMP=<dir>` writes each difference's pixels, both values and the elements painted there (`retain-<n>.txt`, with `-shown` / `-full` / `-diff` PPM crops). A test run prints `[RETAIN-CHECK] N frames compared, M differed` at its end; `./golden-path.sh --retain-check` (`.\golden-path.ps1 -RetainCheck`) runs every launch eager and fails on any. A stale picture means a change under the board marked nothing: find the setter or binding (`scripts/check-element-setters.mjs` covers setters and the selection mutators).
- **What marks the frame:** a reconciler commit that changes something (#760 phase 1: layout only when a layout VALUE changed), and every native element setter that changes something drawn (phase 2: `Element::SetPainted` assigns and marks only on a change, so a setter called every frame with the same value costs nothing; `scripts/check-element-setters.mjs` gates it). A new setter that changes a drawn value goes through `SetPainted`.
- **Writing a stale case on purpose:** an in-place write into a texture an `Image` already shows (`gpu.clearTexture(id, ...)`) marks nothing until phase 3 (`stale-frame-check.test.tsx`, "a change nothing reports").

## Where JS Time Goes (#793)

A native profiler (`/usr/bin/sample`, Instruments) sees a JS-heavy stall as `JS_CallInternal` and property lookups, with no function names. `MAGERIE_JS_PROFILE=<path>` turns on a JS sampling profiler (`JSRuntime.cpp`): at most once per `MAGERIE_JS_PROFILE_US` (default 1000) it records the JS stack from QuickJS's interrupt handler. Every 2 s it rewrites `<path>` in folded form (`count<TAB>outer;...;leaf`, most frequent first), which flame-graph tools read as is. It is off by default and costs a few percent while on.

- **Profile an unminified bundle.** The shipping bundle is minified, so frames would read `a`, `b`... (those carry their bundle line, `a@1`). Build with `minify: false` (same `keepNames`) and put that `bundle.js` in the app you profile.
- **QuickJS polls its interrupt handler every 10000 calls and backward jumps**, so a sample lands every few milliseconds of busy JS, whatever the interval. Repeat the slow action a dozen times to get a usable count.
- **Real app, not the suite:** the suite never boots the App, so a whole-board cost shows only there. Time the requests over the agent server in a harness clone (scratch `HOME`): `./bench.sh --app` does exactly that (below); `--profile` adds this sampler.

## A Timer Fires Early or a Chain Ticks Slowly (#1259)

Timers fire only inside a native pass. A timer counts its delay from its call, less one frame of its pass (the last pass's length, kept within 1/60..1/30 s): within that frame it counts from the pass's top, so a frame-rate `setTimeout` chain is due at the next top. `MAGERIE_TIMER_LATE_LOG=1` prints a `[timer-late]` line once a second: timers made, how many past one frame of their pass, the latest one's lateness, and the latest a pass began ticking timers. A slow chain with nothing past one frame is not the timer clock: look at how often passes run (`MAGERIE_FRAME_LOG=1` on Windows).

## Real-App Timing (`./bench.sh --app`, #822 item 16)

`./bench.sh --app` (`scripts/bench-app.mjs`) times what an agent and a person do on a 160-node board in the real app: single `graph_action` edits through `/cli`, and on a dev build the ui-verb gestures (drag, F2 rename, Tab add), each round trip timed from outside. To compare two builds, give each an arm (`--arm before=../wt-a/build/Magerie.app --arm after=build/Magerie.app,js/dist/bundle.js --rounds 3`): launches alternate, so load and battery drift fall on both, and the summary gives the ratio. From an agent session run it through `scripts/normal-prio.sh` (the band check refuses otherwise).

- **App Nap is the trap it exists for.** A Magerie that is never frontmost drops from pri 54 to 46, then 4, about a minute in, and every timing after that doubles or goes bimodal (#793's A/B, 2026-10-12). Every launch carries `MAGERIE_BACKGROUND=1` (the run activity since #820) and `-NSAppSleepDisabled YES` (older arms). Each step's line logs the app's pri, and the summary counts steps under pri 31: if any, those numbers measure the scheduler.
- **Read power and lock state beside each number.** A line carries the power source and battery, load, the frontmost pid and screen lock; compare locked with locked and battery with battery. The run stops at a 20% battery floor and prints what finished.
- **Outside load is flagged per step (#822 item 26).** A background `top -l 0 -s 1` sampler gives each line the outside CPU (every process but the app, the bench and its children; WindowServer and kernel_task, which the app's own frames load, listed but not counted); a step at one core (100%, `BENCH_APP_OUTSIDE_CPU`) or more is contaminated and counted per arm. Spotlight or backupd counts too: re-take the arm, never raise the threshold. The sampler costs a few percent of a core, so an idle-power measurement samples sparsely instead.
- **`top -l`'s IDLEW is a running count, not a rate.** It only rises within a run, so averaging it gives a count (the 0.1.32 check's first "17 wakeups/s" was one); the rate is (last - first) / seconds between the samples (0.1.32 idle: about 0.2/s; 0.1.31: 1.1-1.4/s). `%CPU` is per interval and averages fine.
- **Arms run their own bundle.** An arm without a bundle runs its own `Contents/Resources/bundle.js`: a newer `js/dist` bundle on an older binary can call bindings it lacks. `--steps hand` refuses a release build up front (the ui verbs are dev-only).

## Common Bug Patterns

### Stroke lag / stroke keeps drawing after pen-up / laggy-then-jumpy strokes

The macOS 26.2+ paced event-delivery pathology. Do NOT debug from the
event stream - its timing is the bug. Run with `MAGERIE_STROKE_DIAG=1`
and read the per-stroke lines against the field-range table in
[stroke-input-pipeline.md](stroke-input-pipeline.md), which also states
the live-poll invariant any fix must preserve (#488/#511).

### Video playback falls behind or drops frames (Mac)

Measure the stage, do not infer it. Run with `MAGERIE_VIDEO_TRACE=1` and
send stderr to a file: every played frame stamps when the compositor was
asked, when its render ran, the live filter ask and answer, when the reader delivered
it (with its `copyNextSampleBuffer` wait and the ring depth) and when a
Tick showed it, each with its thread QoS. `node scripts/analyze-video-trace.mjs
<log>` prints the wait per stage and, for every stretch where the shown
frame ran more than 100 ms behind the clock, the stage the frames waited in.
The stages are listed in `src/platform/apple/shared/AppleVideoTrace.h`. A
compositor that inherited utility QoS from an AVAssetReader and starved
under load was found this way (#762).

### "Events work once then stop working"

Likely an input event grace period anti-pattern. See [Architecture](architecture.md#input-event-grace-period).

### Intermittent SIGSEGV in JS_CallInternal

QuickJS callback reentrancy crash. Use `SafeJSCall` instead of `JS_Call`. See [Technical Insights](technical-insights.md#quickjs-callback-reentrancy-critical).

### Stutter during pinch zoom

CSS `transition: "all"` on elements affected by gestures. Only transition colors/opacity. See [Architecture](architecture.md#css-transition-all-causes-zoom-stutter).

### Z-ordering wrong with mixed borderRadius

Metal batch ordering issue. SDF and regular elements need proper flush ordering. See [Architecture](architecture.md#metal-renderer-batch-types).

### "Works in node-graph example but not in mine"

**Cause:** Reimplemented interaction logic instead of reusing hooks.

**Symptoms:**
- Connection drag doesn't work (no drag threshold, wrong coordinates)
- Selection doesn't work (modifier keys not detected, single-click moves all)
- Zoom makes nodes "float" (wrong coordinate transforms)

**Debug steps:**
1. Compare imports: `grep "from.*node-graph" js/src/examples/node-graph/node-graph.tsx`
2. Check if your example imports hooks like `useConnectionDrag`, `useNodeSelection`
3. If reimplementing, look for missing patterns:
   - 5px drag threshold before starting connection drag
   - World-to-screen coordinate conversion with scale
   - Separate port layer rendered after nodes
   - `e.stopPropagation()` in port/node event handlers
   - `hitSlop` for expanded port hit areas

**Fix:** Import hooks from `node-graph` module instead of reimplementing.

### The window stops drawing and the agent server goes quiet (frame loop wedged)

Mac: the frame driver is a CFRunLoop observer. An Objective-C exception that
escaped a frame left CoreFoundation thinking the observer was still running, so
it was never called again: no frames, no timers, the agent server silent, while
the process stayed alive (field 2026-10-05; the throw was a nil NSString from a
cursor index that landed inside a UTF-8 character). `MetalView.mm`
`renderFrameGuarded` now catches and logs `[frame] exception in a frame
(frames continue)`; that line in a log means a real bug to fix, not noise.
To see whether frames are being driven at all, launch with
`MAGERIE_FRAME_DIAG=1`: once a second it prints observer calls, display-link
ticks, frames entered and presented, service passes, the paced clock
(`source=vsync|timer|none`, see `core/runtime/MainLoop.h`) and the link rate
(`linkHz`, `screenMaxHz`); a caught exception prints its call stack.
`MAGERIE_PEN_LATENCY=1` (Mac) prints a `[pen-lat]` line per second of a drag: delay from a pointer move to the frame on screen (`presentedTime`), split into wait, build, GPU and show ([how to read it](../src/platform/apple/shared/README.md#pen-to-screen-delay)).
`MAGERIE_PRESENT_LOG=1` prints one `[PRESENT] <ms>` line per rendered frame,
so a paced stroke's frame rate and longest gap between presents can be read
off stderr. `MAGERIE_TICK_LOG=1` (Mac) prints what became of each vsync, in the same clock: `drew, waited <ms>`
(how long its first change had waited), `clean` (no frame wanted) or `empty` (a frame ran, as in a drag, and had
nothing to draw), then `dirty +<ms>` for the first change after either, and `drew owed` if that change was still drawn in the same refresh
(`RefreshTurn.h`, #1489). A refresh with no frame and no line never reached the app. `MAGERIE_FRAME_DIAG` and `MAGERIE_PRESENT_LOG` work on Windows too (`WindowsFrameLoop.cpp`): its FRAME-DIAG
line prints updates, presents, service passes, timer-clock ticks, `source=`,
`wants=`, `iconic=` (a minimized window is Windows' "no vsync") and stalls, then `t=` (seconds
since the loop started), `passes=` and `passMaxMs=`. A loop pass of 100 ms or more prints a
`long pass` line at once, stamped with the local wall time: the main thread's CPU time and
the whole process's, its waits (how many, the longest, where, the timeout it asked for and
what it returned), its message pump with the longest dispatch and its message id, and the
rest (Update, Render, the drains). A probe thread naps 10 ms at a time and prints any nap of
250 ms or more. A wait that returns on its timeout seconds late, with no CPU in the process
and the probe thread stalled for the same span, means the process was suspended from outside:
a debugger attaching, such as ProcDump (#1163: a box watcher that attached about 5 s into
each test process froze it for about 11 s). A `no vsync pass from t=` line marks where the
vsync watchdog starts counting.
`[PRESENT]` stamps are QPC milliseconds.
Text that crosses into CoreText goes through `NSStringFromUTF8`
(`platform/apple/shared/AppleStrings.h`), which never returns nil.

### An `await` on a native result waits for the next timer (no microtask checkpoint)

The completion ran (its callback logs, its value is right) but the code after
the `await` runs seconds later, at the next JS timer: a test times out at
its 30 s guard. A native callback that resolves a Promise only QUEUES the
continuation; QuickJS runs it in `JSRuntime::ExecutePendingJobs`. A callback
run outside a pass (a GCD main-queue block such as `audioEnvelope`'s, an
AppKit delegate, a window message) left it queued while nothing was dirty:
audio-priming and signal-audio-e2e timed out 2-4 of 5 cases a run
(2026-10-11; measured: `video.audioEnvelope callback ran, jobPending=1`,
then the next job run exactly 30 s later). Two rules now hold (`MainLoop.h`):
every pass ends with a microtask checkpoint, and both platform loops service
`App::HasPendingScriptJobs()` like a wake. Pinned by
`js/tests/native-callback-jobs.test.tsx` (a GCD post and a MainThreadQueue
post, each awaited with the driver paused). A new platform loop, or a new
way JS runs outside a pass, must keep both.

### OS completions arrive late while frames run (GCD main-queue starvation)

AVFoundation, AppKit and every `dispatch_async(dispatch_get_main_queue())`
completion wait for the main run loop to drain GCD's main queue. With the
view's display link on the main run loop, a frame longer than two vsync
periods (a loaded machine, a heavy graph) left the link ready again before the
frame ended, and the queue never got a turn: `extractAudio`'s completion
waited past 15 s in a full suite run (batch 30, 2026-10-10). The vsync source
is now a CVDisplayLink (`MetalView.mm`, `MagerieVsyncCallback`), retargeted to
the window's display, whose callback runs on CoreVideo's thread and only wakes
the main run loop. (A CADisplayLink on a thread of its own never fired in a
fresh process: `frame-driver-link.test.tsx` pins that vsyncs arrive.) Pinned by `js/tests/frame-driver-mainq.test.tsx`. The stall
detector watches the queue with a marker block (on in every test run and
under `MAGERIE_FRAME_DIAG=1`): FRAME-DIAG prints the worst wait as
`mainQMaxMs`, a wait over 200 ms logs `[FRAME-STALL] GCD main queue pending
... while running`, and the marker itself logs `[MAINQ] ... waited N ms
across P run-loop passes`. P near zero means the main thread was busy (a long
synchronous stretch: find what ran), many passes means the run loop turned
without draining the queue: starvation, a driver bug.
On Windows the OS queue is the window's posted messages (`WM_MAGERIE_RUN_POSTED`,
`WinMain.cpp`): the frame loop's pump drains them on every pass, framing or not,
and the same test pins it there (no marker block: the stall detector does not
watch it).

### "My change is live but the app ignores it" (stale instance holding the port)

A dev instance launched by RELATIVE path (`build/Magerie.app/...`) survives a
`pkill -f <absolute path>` and keeps its port; the instance you just launched
silently falls back to the next port (`MCP server started on ...:7898` in its
log) and every "live" check you run against the old port tests old code.
Before trusting a live run: `lsof -nP -iTCP:<port> -sTCP:LISTEN` and compare the
PID with `pgrep -fl MacOS/Magerie`. Both platforms: an MCP client that reports
"endpoint not found" or a missing feature right after a rebuild is this until
proven otherwise. (Burned during #618: two instances, the live test hit the
old one.)

## More

- **Test infra before another manual repro.** An e2e test driving the user's exact sequence (templates: `js/tests/bug-d-e2e-repro.test.tsx`, `image-instance-redo-after-paint.test.tsx`), then instrument: `fprintf(stderr, ...)` at C++ boundaries, `console.log` in JS hooks, `magerie.readPixel` on-screen, `gpu.readbackTexture` offscreen. Test passes, bug real: the harness lacks production wiring; fix the harness (it calls the same `syncInstanceSharedState` and `syncSingleNodeSharedState` from `js/src/pipeline` as the app does), don't repeat the manual loop.
- **Screenshots for diagnosis, `readPixel` for pinning.** `screenshot("label")` (`js/tests/framework/explore.ts`) writes a PNG to `build/explore-screenshots/`; open it with the Read tool. `magerie.readPixel(x, y)` after `forceRender()` returns framebuffer RGBA; use it in regression tests so the assertion is numeric. `readPixel` takes whole logical points (one device pixel in four at 2x); to pin a sub-point offset use `magerie.readDevicePixel(px, py)` with `magerie.getDevicePixelRatio()` (`js/tests/test-helpers/pillInk.ts`).
- **Diagnostic stderr in tests.** `./test.sh` filters stderr. Bake a filtered bundle (`./test.sh --no-build --filter <file>`), then from the repo root run the harness copy: `build/Magerie-harness.app/Contents/MacOS/Magerie --test 2>&1 | grep "MY-DIAG"` (`com.magerie.app.harness`; `build/Magerie.app` is a dev build, `com.magerie.app.dev`, so no direct launch writes the installed app's preferences). Or, either platform, run `./test.sh --filter <file>` / `.\test.ps1 -Filter <file>` and grep `build/test-output/last-run.log`: it keeps the whole run, stderr included. On Windows never pipe a direct run: test mode writes both streams to `build\Release\magerie_test_output.txt` (#663), so run `.\build\Release\Magerie.exe --test`, then `Select-String "MY-DIAG" build\Release\magerie_test_output.txt`. A filter after `--test` (bare or `--test=`) is read as the bundle path, and a path that names nothing exits 2 ("no such bundle"); filter with `./test.sh --filter` instead. Playbook: [docs/debugging.md](debugging.md).
- **A crash dump on Windows: `MAGERIE_CRASH_DUMP_DIR=<folder>`.** A test-mode (or session-log) process that crashes writes a full-memory minidump of itself there, `Magerie-<pid>-<yyyymmdd-hhmmss>.dmp`, and logs a `crash-dump: <path>` line in its `__MAGERIE_CRASH__` block (`src/platform/windows/WindowsTestLog.cpp`). Unset by default: `test.ps1` and the golden path leave it so. Never attach a debugger to take dumps of a test process (ProcDump `-e` included): its attach suspends every thread, about 11 s on the gate box, and fails whatever timing test is running then (#1163). `scripts/check-crash-dump.ps1` pins it.
