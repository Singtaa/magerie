# Demo-video shot system

Data + camera math for demo clips rendered from the app on a virtual clock. The recorder, `js/tests/video-recorder.test.tsx`, is generic: applies a shot's state at time t, advances the clock 1/fps, forces a render, captures the framebuffer. Nothing clip-specific lives in it; everything a clip needs is a `Shot`.

Producing a clip, beat sheets, review: docs/video-demos/README.md.

```sh
MAGERIE_RECORD=1 MAGERIE_SHOT=add-a-glow ./test.sh --filter "video recorder"
./scripts/encode-demo.sh add-a-glow 60      # PNG frames in build/video-out/ -> mp4
```

- The recorder suite registers only under `MAGERIE_RECORD=1`: a normal run never records.
- `MAGERIE_SHOT` picks the clip (default `DEFAULT_SHOT`); an unknown name fails, listing the known ones.
- `MAGERIE_RECORD_SECONDS` truncates a take; `MAGERIE_RECORD_TIMEOUT_MS` widens the test timeout (default 1h).
- `MAGERIE_SETTLE_MS` stretches the per-frame wall cost (default 8, event frames ten times it): the instrument for the wall-clock-leak class, not a tuning knob (gotcha below).

## Files

| File | Purpose |
|------|---------|
| `index.ts` | Public surface: the `Shot` types, camera helpers, `SHOTS` registry + `DEFAULT_SHOT` |
| `types.ts` | Shape file. `Shot` (fps, duration, brush, `layout`, `initialGraph`, `canvasSeed`, `setup`, `events`, `tracks`, `camera` keys, `captions`, `pointer` steps, `playWindows`, `closeCard`, `verifyOutputs`) plus `Target`, `PointerStep`, `CamKey`, `Ease`, `BBox` |
| `human.ts` | Human stroke motion: minimum-jerk submovements, band-limited tremor, speed-derived pressure; the `Motion` spec a `paint` step opts into. No `motion`: the legacy one-sample-per-frame path, older shots untouched |
| `camera.ts` | `boundsOf(shot, ids, pad)`, `cameraBoxAt(shot, t)`, `lerpBox`, `applyEase`. Keys frame AUTHORED layout bounds (`shot.layout`), never live node state, so a key can frame a slot before its node exists. Boxes expand to the 1280x720 composition aspect: exact fit on both axes |
| `defaults.ts` | Series look: `CANVAS_WHITE` (default canvas seed), `CANVAS_DARK` (opt-out for glow clips); `shotLayers()`, `initializeLayers()` with a take-stable layer id (#673) |
| `tool.ts` | `brushWindows(shot)` / `brushArms(shot)`: the tool in hand at t, and when to load the next brush. Derived from the shot's own steps; a clip declares nothing extra |
| `brushNode.ts` | `resolveNodeBoundBrush(graph, nodeId, tool, textureFor)`: the brush a paint step takes from a board Brush node (`fromBrushNode`), resolved at ARM with the app's own `node:<id>` rule (`resyncNodeBoundToolSettings` over `hydrateBrushNodeFromConnections`): the node supplies the brush, the tool keeps size, colour, opacity. `armMismatch` is the liveness gate: a node not holding the expected category = an upstream chip click didn't land; the take leads with `BRUSH-MISMATCH`. Pinned by `video-shot-tool.test.tsx` |
| `frameFixture.ts` | `buildFrameFixture(opts)`: a Frame with one ellipse and one text member. Members are world-space ANNOTATIONS tagged `frameId`, not node params; the executor reads `params._members`, which the app injects and the recorder Stage doesn't, so the fixture calls `injectFrameMembers` itself |
| `created.ts` | `CreatedNodes`: nodes the APP made mid-take (the omni menu's new Image, Cmd+G's Subgraph, an Alt-click's Curve), named `{ created: "<type>", nth? }` (ids are generated at runtime). Baseline right before frame 0, observed at the top of every frame; usable as a port / canvas / `node` target, a paint step's `node`, and `{id}` inside a testId target. Pinned by `video-shot-created.test.tsx` |
| `target.ts` | `testIdPoint(rect, target)`: where in an element a `testId` target points. Centre unless the step names `u`/`v`: a drag within one control (slider track, tone-curve canvas) needs two distinct endpoints |
| `steps.ts` | Step primitives: `modifierMask(mods)` (gap C: held modifiers as an injection bitmask; `cmd` = `primaryModifier()`, the command key on both OSes) and `typedCount(length, u)` (gap B: how much of a `type` step's word shows at eased progress `u`). Not in the recorder: `record()` is gated behind `MAGERIE_RECORD`, so a rule there is one the normal suite never runs. Pinned by `video-recorder-steps.test.tsx` |
| `ink.ts` | Did the take do what the shot asked: `checkInk`, `paintedNodes`, `inkReport`, the `INK-SHORTFALL` / `INK-UNVERIFIED` / `INK-PARTIAL` markers; `checkParams`, `paramReport`, `PARAM-MISMATCH` for a beat whose subject is a value changing |
| `settle.ts` | `settlePipeline`, `settleVideoClock`, `settleVideoReads`: the three pumps before each capture (Gotchas § Settling) |
| `pipelineBridge.ts` | `applyActionToPipeline(action, finalGraph, pipe)`: the Stage's graph to pipeline mirror (node adds, addConnection, paramChange, layerOp, flipbookOp, setGraph, the vector / group / text member actions, which re-raster every Frame's `_members` like the app's `syncFrameMembers`, #688). False for an action it doesn't carry. Pinned by `video-recorder-bridge.test.tsx` (NORMAL suite) |
| `commands.ts` | The recorder's `CommandRegistry` (gap J): `createRecorderRegistry()` registers the app's commands so tool letters and combos bind; `recorderCommandContext(api)` serves their handlers; `activeToolFor` / `toolModeFor` / `designToolFor` map tool state. Pinned by `video-recorder-commands.test.tsx` |
| `footage.ts` | `FOOTAGE` specs + `footagePath(name)`: the procedural footage `../video-footage.test.tsx` renders (`MAGERIE_FOOTAGE=1`) and the `video` shot loads. Not re-exported by `index.ts` |
| `shots/` | One file per clip + the registry (own README) |

## Gotchas

### Clocks: a take reads nothing off the machine

**A take reads NOTHING off the machine it renders on (#667, #672).**

- Three seams, installed by the recorder, restored in a `finally`: `paintClock` (the take's frame clock, passed to `<NodeGraph>`); the stroke clock (`StrokeCoordinator`'s constructor `clock`: ages dab births, the width catch-up, the settle and the lift together); `livePointerCatchup.setPointerSource(() => null)` plus `setStrokeIdSource` (no physical pointer in a take; the take names its own strokes, so every per-dab random draw replays).
- Two 420-frame `stroke-feel` takes are byte-identical. Before the stroke clock, 57 of those frames differed MID-STROKE while converging to the same picture: the tip-zone width aged on the wall clock, and a recorded frame costs far more real time than its 16.67ms.
- The one that cost a clip: the live-pointer catch-up dropped a take's samples once the stroke walked near the OPERATOR'S PARKED MOUSE; the drawing stopped there, stable until someone touched the mouse.
- Painting starts reading `Date.now()`, `Math.random()` or a live OS source: it needs a seam here too.

**Painting reads the TAKE's clock (#667).** The recorder passes `paintClock` to `<NodeGraph>`; anything time-based in painting reads it, not `Date.now`, or a real-time hitch reads as the user's hand. QuickShape's dwell bit: `onSnap` clears the stroke layer, so a spurious dwell destroyed the stroke rather than adding a shape. Two takes are byte-identical, including under an injected 1500ms stall.

**Every CSS transition reads the take's clock (#676).**

- A `transition` prop goes through the reconciler into `magerie.animateTiming` and the native AnimationController, which `App::Update` ticked with REAL elapsed time on top of `advanceTime`'s virtual delta.
- A recorded frame costs 40-70ms of wall for 16.67ms, and the #669 settle pump renders it several times: a 100ms hover fade covered 1.4 frames in a take at 70.6ms/frame, 2.0 at 48.9. Two `node-graph` takes differed on exactly the two frames where the cursor crossed Export Image, by up to 17 levels in 255.
- Fix: the take pushes `magerie.setAnimationClockMs(takeClockMs)` once per frame, restores null in the same `finally`; animations advance by the difference between pushes, so extra renders in one frame move nothing. Pinned by `js/tests/animation-take-clock.test.tsx` (NORMAL suite).

**A real-time TIMER is a machine read too, even counting its own fires (#674).**

- The marching ants advance on a 20fps `setInterval` by fire COUNT, not wall time: deterministic live, not in a take. Native `magerie.advanceTime` ticks the same timer queue the real frame loop ticks, so the count is part virtual clock, part "how fast this machine rendered".
- Measured on a recorder-shaped 120-frame loop: 67 fires; virtual time alone predicts 40, virtual + wall 80. Two `selection` takes differed on 15 of 720 frames: both selection edges, up to 11 levels in 255.
- The ants once had their own seam (`setAntsPhaseMs`) until #708 found the same class in the video status poll. Now the take runs the WHOLE timer queue on its clock (`magerie.setTimerClockMs`, pushed at step 6 where `advanceTime` was; rAF timestamps ride the same clock); real time moves none of it; the ants seam is gone.
- The recorder's own waits are real time on purpose (`magerie.setRealTimeout`): they wait for the machine, never the shot.
- Visible consequence: a preview publishes on a 32 ms `setTimeout` (`schedulePlaybackFlush`), now two frames after its execute at 60 fps, as on screen, not inside the same frame whenever the machine was slow enough.
- Pinned in `../video-take-status.test.tsx` and `../marching-ants-take-clock.test.tsx`.

**The TEXT CARET needed a NATIVE seam (#675, fixed).**

- `TextInputElement::UpdateCursorBlink` read `std::chrono::high_resolution_clock::now()` itself, toggling every `BLINK_INTERVAL_MS = 530`: the raw wall clock, neither the JS timer queue `magerie.advanceTime` feeds nor the animation controller #676 drives, so no JS seam existed.
- Now `App::Update` decides the clock and passes it in; `magerie.setCaretClockMs(ms | null)` installs the take's own; the element reads no machine state.
- An ABSOLUTE phase, not a delta like `setAnimationClockMs`: a caret has a phase, not a velocity. Pushing the same value twice leaves it alone, so a frame the settle pump renders several times draws the same caret.
- Measured on two `getting-started` takes (420 frames, 22.9s and 22.1s): 411 identical, 9 differing, each exactly the same 3x44 caret bar (132 px, y 392-436, x stepping with the typed characters).
- Affects every clip with a focused field: `getting-started`, `frames`, `code-nodes`, `share`. Cosmetic on screen, fatal to a frame comparison.
- After: two `getting-started` takes 1.5x apart in wall time (41.0s and 61.9s) are 840 of 840 identical. Pinned in `../caret-take-clock.test.tsx`.

**A code node commits on the take clock (`codeEditClock`).**

- CodeNode commits its source 500ms after the last keystroke; on a plain `setTimeout` that fired a frame or two apart between takes (the timer queue also advances on the wall).
- The Stage passes `takeClock`: the fourth clock seam after `paintClock`, `previewClock` and the caret / animation clocks.
- The editor takes no pointer until its node is SELECTED, so a shot clicks twice: one click selects; a Backspace after it deletes the node.

**To check for wall-clock leaks, stretch the wall and see if frames move (`MAGERIE_SETTLE_MS`).**

- A take reading the wall only disagrees with one that ran at a DIFFERENT SPEED: two takes on an idle box can agree while the leak is there, which is why this class keeps being found by accident.
- The per-frame settle costs wall time with the virtual clock still, so raising it renders the same take "slowly" on purpose. `MAGERIE_SETTLE_MS=32` is 4x, the factor #676 verified its fix with (then by editing the constant; an env var now, so the check re-runs instead of being re-derived).
- Frames at 8 and 32 byte-identical: nothing reads the wall. Not identical: the differing pixels localize what does.

**Anything a Text draws is on camera, even OFFSCREEN (#673).**

- Every Text rasterizes into ONE shared glyph atlas, including the hidden debug-state Text at `left: -9999`, and a glyph doesn't sample bit-identically in every atlas cell: a string nobody sees decides where visible glyphs pack.
- Two `stroke-feel` takes differed on 42 frames, two antialiasing pixels on the 's' of "cross flick": a hidden Text printed the canvas layer id (`Date.now()` + `Math.random()`), and its random suffix pushed that 's' from atlas x=211 to 240 / 241 / 261.
- Shots build their canvas through `shotLayers()` (./defaults.ts); the recorder installs `setLayerIdSource` for layers made mid-take.
- It first LOOKED like a load effect (loaded takes diverged more often in a small sample); the fix was confirmed against both.
- A two-state take: log the glyph atlas inserts; a moved glyph means some rendered string isn't the shot's own.

### Settling and the Stage

**`settle.ts`: three pumps before each capture, each pinned in the NORMAL suite.**

- `settlePipeline(engine, pump)`: pump `App::Update` until nothing is dirty or in flight, so a frame captures after the graph caught up (#669). Pinned by `video-recorder-settle.test.tsx`.
- `settleVideoClock(engineVideoClock, pump, yieldHost)`: after the take pushes its clock into every video session (`magerie.video.setPlaybackClockMs`), pump until `anyClockPending()` clears. It ends on progress, not a clock (#975): for each pending session (`clockPendingSessions()`), `VIDEO_CLOCK_OPEN_MS` of wall time while it opens a reader, then as long as its own decode keeps producing frames, a stall reported once none has come for `VIDEO_CLOCK_STILL_MS`, and `VIDEO_CLOCK_CEILING_MS` behind both; then the take line leads with `VIDEO-CLOCK-STALL`. `clockSettleTrace` wraps the reads to name what a stalled session waited on. Pinned by `video-recorder-clock.test.tsx` (a scripted clock and the real engine).
- `settleVideoReads(magerie.video, sinceDone, pump, yieldHost)`, last (#708): pump until `pendingReads()` is 0, so a filmstrip, poster or audio peaks lands on the same frame every take; once more when `readsDone()` moved since the previous frame (a read landing during the frame's sleep gets laid out); out of passes leads with `VIDEO-READ-STALL`. The count lives at the binding boundary (`VideoBindings.cpp`): every video-binding read, and a read whose callback the engine drops stops counting when the callback dies. Pinned by `video-read-settle.test.tsx`.

**The pipeline is settled before each capture (#669).**

- `Pipeline::Tick` alone starts an execute epoch, once per `App::Update`, and in test mode only `magerie.forceRender()` calls `App::Update`: ONE scheduling decision per captured frame, against a wall clock the take doesn't control. Whether it produced a settled node came out as a resonance with `debounceMs`.
- Distinct preview values across a 30-frame tone-curve drag, before the settle: 1 at `debounceMs` 0, 3 at 1, 23 at 8, 1 at 16, 1 at 33, 5 at 50, 4 at 100 (a whole second of drag captured as ONE step). The app, whose `App::Update` runs continuously, was fine. With the pump: 29 at every value.
- A frame that can't settle within the cap counts as `SETTLE-SHORTFALL` on the take line; `settle[passes=N]` is the pump's cost.

**A frame that changes the NODE SET waits for the display flush.**

- A node new to the display layer (added, or a subgraph level swap) executes inside the settle pump, but its preview publishes on the pipeline's 32ms real-time `setTimeout`, which the pump doesn't wait for: wall-dependent.
- Scoped to those frames: every frame would shift every clip's previews a frame earlier. `node-graph` and `stroke-feel` still reproduce their reference rollups.

**The Stage's `graphRef` follows `onActionApplied`, like App's.** Syncing it from render lost a subgraph entry: `enterSubgraph` swaps it to the interior and a render from its own first state update copied the outer graph back. The Stage runs the app's `useSubgraphNavigation` and `useLassoTransformMode`, not stand-ins.

**An action the Stage doesn't mirror is invisible on camera.**

- A node previews the native paint session, so the clip looks right while the pipeline's cached output is stale or INCOMPLETE; neither `verifyOutputs` (uniform only) nor `inkExtent` tells "the take lost strokes" from "the pipeline never heard about a layer".
- `layerOp` bit: layer adds, reorders, opacity and visibility travel as one `layerOp` carrying the whole stack, never `paramChange("layers")`. Dropping it left the pipeline compositing one layer with two on screen; a two-layer canvas measured `frac` far below what a viewer sees.
- A shot using a new action type: add it to `pipelineBridge.ts` and pin it; `applyActionToPipeline` returns false for anything it doesn't carry.

**`Shot.titleBar` is the only real "Play".** It mounts the app's TitleBar, whose transport advances a BOARD CLOCK in shot time (the `seekTime` bake pattern, one frame per frame). `playWindows` only raises NodeGraph's `isPlaying` prop, so a Time node under one stays at its paused value. Opt-in: a title bar changes every frame of a clip.

**Video-domain nodes render frozen unless a `playWindows` entry arms the board clock**: the recorder drives a virtual clock; playback never starts by itself.

**A take's settings are the operator's.** `SettingsProvider` loads `~/.magerie/settings.json`, so QuickShape's enable and dwell (and every other setting) are machine state. This Mac records at defaults; a machine with QuickShape off records no snap. The user LIBRARY is isolated (an empty directory); settings aren't, yet.

### Layout and targets

- **Node sizes come from `createGraphNode`** (it applies `calculateNodeMinSize`), never hand-authored numbers: hand sizes desynced the camera from what rendered.
- **Pointer targets resolve live every frame** (`{ kind: "port" | "canvas" | "testId" }`); hardcode `xy` only for things the graph doesn't know about.
- **`paint` steps map normalized [0,1] paths to the node's live rect**; dabs outside the letterboxed texture drop silently, so `paintInset` is per shot.

### Canvas seed

**`canvasSeed` is a FLAT fill; starting from a real picture is not a code gap.**

- A filter of a flat fill is the same flat fill: a clip whose payoff is a filter puts its own subject on the canvas first (why `node-graph` opens by drawing).
- Seeding a real image already works end to end: set `assetRef` on the Image node; `executeWithLayers` (the pipeline composite) and `seedNativeLayerBootstrap` (the native stroke session) both decode it, no recorder change.
- Missing: an image to point at. Everything tracked under `assets/` is a brush shape or grain, SHIPPED in the app bundle; a demo photograph doesn't belong there. Cost: a licensed file, a `PROVENANCE.md` entry, a decision on a test-only media root that resolves from the binary's CWD (`build/`). Small code, real bookkeeping: cost it before promising such a clip.

**The seed reaches the NATIVE layer too, if it runs first.**

- `seedCanvas` writes a white blank texture to `paintCanvasTextureId:<bottom layer>`: the same key and the same `createBlankTexture(w, h, 1, 1, 1, 1)` call as the image node's own bottom-layer bootstrap for an unpainted document. `seedNativeLayerBootstrap` blits it into the native stroke layer at creation, so a selection lifted off a seeded canvas carries opaque white paper and leaves a hole only where the cut was.
- Measured: `js/tests/canvas-seed-reaches-native-layer.test.tsx` reads pixels off the native layer, the lifted piece and the hole, and pins that the recorder's seed and the app's bootstrap lift identically.
- The condition is ORDER: the bootstrap runs once, at layer creation, and reads the key then. A seed written after anything brought the session up (a lasso hover, a layer op, a colour drop all call `ensureNativeSession`) is display-only: the composite goes white (`executeWithLayers` reads the instance-state texture directly) while the native layer the lasso lifts from stays empty.
- The recorder is safe by sequence: `seedCanvas` runs in the setup block before frame 0, ahead of any pointer input. Re-seeding mid-take must go through the native layer.

**`canvasSeed` is required by a clip that PAINTS**: a stroke needs a filled texture to anchor on. A clip that paints nothing omits it; the take reports `seeded=n/a`. `rgba` is optional: default `CANVAS_WHITE`, the series look; `CANVAS_DARK` only when the subject needs a dark ground (a glow). A shot flipping to white must darken its brush colours too, or it records an empty canvas that still passes the uniform-output check.

### Steps

**A `paint` step names its TOOL; the recorder forces it every frame.**

- Default `brush`. Without it, a shot that pressed `H` had the tool yanked back a frame later and recorded a brush stroke, silently, every check green.
- heal and clone take their source anchor from an Alt-click MID-GESTURE: for those the reach spans the whole move-click-move run and a click doesn't close the window (for a brush it does: a click would leave a stray dab).
- Failure mode is total: with no anchor, `useNodeGraphPointerHandlers` returns early and the heal stroke paints nothing.

**A key between the reach and the stroke must not hide the reach.** `brushArms` / `brushWindows` attach to the `move` a paint step reaches in on; `reachBefore` looks PAST `key` steps to find it. Once it didn't: a `]` between reach and paint lost the reach, the arm fell back to the paint step's own time, and since step 0 arms before the frame's keys run, the arm overwrote what the key did. Nothing failed; the fat stroke wasn't fat. A `click` DOES end the reach (it needs select). Pinned in `../video-shot-tool.test.tsx`.

**A `type` step is PACED; text goes to the FOCUSED element (gap B).**

- Characters land one at a time across the step's `dur`, evenly spaced strictly inside it: a word appearing whole in one frame reads as a paste.
- The recorder types the DELTA each frame: a frame spanning several characters emits all of them, in order.
- Most surfaces focus themselves (the omni menu's search row on open, a new text object's editor); `focus` is for those that don't. A `type` step at an unfocused surface types into nothing, silently.

**`mods` on a `drag` is held for the WHOLE gesture (gap C):** press, every move, release, as from a hand on Shift+Alt; a handler committing on pointerUp reads the modifier there. `cmd` is `primaryModifier()`: Meta on the Mac, Ctrl on Windows, the key a user of each presses. A step naming no modifier injects the bare event: older shots byte-identical.

**`paint` steps take an optional `motion`**; with it, `path` is PURE GEOMETRY and speed comes from the submovement model. A path encoding its own speed warp shouldn't opt in. Rationale and the A/B clip: docs/video-demos/README.md § Stroke motion.

**The tail a long stroke didn't paint (#672, FIXED).** Here because shots written under its workaround still show it.

- A long `paint` path used to stop short: on `node-graph`, the SAME 250 samples (identical `n`, `peak`, `lift`, `taper` on the take line) painted to the end on one batch of runs and stopped ~80% along on another, stable within a batch.
- Not the measurement reading early (a two-agreeing-reads settle changed nothing, removed rather than kept as a charm), not the hand accelerating off the edge (slowing the last segment changed nothing).
- `cf314f1c` found it in the live-pointer age classifier: a take stamps samples on the take's clock, nowhere near the mach-uptime epoch `age = uptime() - ts` assumes, so every sample read as ancient replay and the catch-up swallowed the dabs.
- **Author full-length paths again.** No early finish plus slack; `minSpan*` just under the measured take. A shot still carrying slack predates the fix: re-measure when you next touch it.

### Pointer and brush cursor

**The recorder draws the pointer; the APP draws it while a brush is in hand.**

- A captured framebuffer has no OS cursor, so the recorder composites an arrow. Under 128px the app's brush ring is an OS cursor bitmap too, which the capture never sees.
- `softwareBrushCursor` on `<NodeGraph>` (`BrushCursor`'s `softwareOnly`) draws the real ring in-frame at every size, including mid-stroke; the recorder stands its arrow down meanwhile.
- The brush is picked up at the REACH into a stroke and stays in hand until a `drag` or `click` needs `select` (`tool.ts`): no ring flicker between strokes.

### Checking a take

**THE TAKE LINE CANNOT TELL YOU A CLIP IS WRONG. ONLY PIXELS CAN.** Four shot-API bugs in one sitting, each reporting its strokes, ink and a full set of green checks while wrong:

- `]` was registered by gap J and inert (its factory resolves `ctx.brushSizeUp`; the context carried none): the "fatter stroke" beat recorded three identical strokes.
- The reach lookback was one step: a key between reach and paint hid the reach, and the arm overwrote what the key did.
- Step 0 forced `brush` every frame: an `H` was yanked back a frame later, and a heal recorded as a brush stroke.
- The reach ended at an Alt-click: the click landed with `select`, set no anchor, the heal painted NOTHING, while the take line still said 83 samples (what the recorder INJECTED, not what the app painted).
- **Visual payoff: measure the payoff.** Stroke thickness by scanning a column for dark runs; dark-pixel count in the canvas rect; a patch through `inspect`; a bbox from PIL. Cheap, decisive, none in the report.
- Two configurations giving the identical number to one decimal place isn't agreement: both are doing nothing.

**A registry entry is not a working shortcut.** Gap J put the app's whole `CommandRegistry` into the recorder, so `]` had a binding from day one and did nothing: its factory resolves `ctx.brushSizeUp`, which `recorderCommandContext` didn't carry. A keystroke beat: check the CONTEXT serves its handler AND its `enabled` gate, not just that the command exists: a command whose gate reads false does not run on its key (B, E and the other brush tools read `hasAnyBrushPreset`). `js/tests/video/commands.ts` is deliberately small: what it doesn't serve, it doesn't pretend to.

**Heal is TONE-PRESERVING: a blemish clip needs a textured ground.** `healed = sharp(src) - blur(src) + blur(dest)` (../healing-brush.test.tsx): the source's detail, the DESTINATION's tone. On a photo the destination's low frequency is surrounding skin and the blemish vanishes; on flat paper it's the speck itself, so the speck heals to itself and the scrub spreads it. Measured both ways in docs/video-demos/retouch.md; shrinking the speck doesn't help, so no radius tunes around it. "It heals" needs real texture, or the clone tool.

**Read `ink[...]` in the take line before watching anything.** The only number separating a truncated take from a good one, so it guards whatever couples to real time next.

- A take can truncate and still report `frames=600 captured=600 unresolvedTargets=0`, an identical `strokes[...]` line (computed from INJECTED positions) and a passing `colors[...]` (one surviving dab isn't uniform).
- A shot declares `verifyInk`; a short take LEADS its report with `INK-SHORTFALL`; declaring nothing says `INK-UNVERIFIED`; `MAGERIE_RECORD_SECONDS` says `INK-PARTIAL`.
- Measure the numbers off a take you've looked at: coverage depends on stroke width, dynamics, taper, overlap; nothing to derive them from.

**`verifyOutputs`** lists nodes whose cached output must not be uniform at the end of a take: uniform output downstream of a painted canvas = the pipeline served a stale pre-paint cache, invisible on screen.

**`build/video-out` must exist before a take.** `captureScreenshot` resolves a relative path against the test process's cwd and returns false, not throwing, when the directory is missing; the recorder reports `captured=` and flags `CAPTURE-SHORTFALL`.

- `closeCard` deliberately carries no CTA and no price number (the store page has real buttons below the video; a dollar figure dates it).
- Automation judges correctness, not quality: every cut gets a human review.
