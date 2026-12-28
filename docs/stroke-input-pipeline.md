# Stroke Input Pipeline: the macOS Event-Delivery Pathology and Its Defenses

How pointer events become paint strokes, why the event stream CANNOT be
trusted for timing on macOS 26.2+, and the invariant every future change
to stroke handling must preserve. History: #395, #488, #511 (and
#492 for deferred polish). This doc exists because the same OS pathology
produced two separate field bugs a month apart; read it before touching
anything in the event -> stroke path.

## The pipeline

```
NSEvent (MetalView.mm mouseDown/mouseDragged/mouseUp; coalescing OFF during strokes, #395)
  -> App::OnPointerEvent -> JS onPointerDown/Move/Up (useNodeGraphPointerHandlers)
  -> usePainting beginStroke / continueStroke / endStroke
  -> per-frame strokeFrame rAF loop: sample-queue drain (P2a) + QuickShape tick
     + live-pointer catch-up (#488) + physical-lift check (#511) + width catch-up taper
  -> StrokeCoordinator -> handleWorldDab -> native Canvas dab batches
```

## The pathology (macOS 26.2+)

The window server delivers mouse events to the app at most ~one per
display refresh, and when delivery falls behind it replays the backlog
PACED at that cap instead of bursting it. Two independent triggers,
both field-confirmed:

1. **App/main-thread stall mid-stroke** (#488): autosave bake, GC, any
   100ms+ hitch. Events queue during the stall; the replay afterward is
   a slow-motion re-delivery of the past. Since input devices produce at
   roughly the delivery cap, the backlog may NEVER drain.
2. **Device rate > refresh rate, no stall at all** (#511): a 200Hz+
   pen/trackpad against a ~120Hz display grows the backlog continuously
   from the first sample. Field capture: `evHz=203`, delivery age
   reaching 1020ms by stroke end, `frameGapMax=13ms` (main thread
   perfectly healthy).

Two facts make the pathology survivable: the window server keeps LIVE
out-of-stream state (`mouseLocationOutsideOfEventStream`,
`+[NSEvent pressedMouseButtons]`) that is always current regardless of
the queue, and event timestamps are honest (a replayed sample carries
its original device time, so its AGE at arrival exposes it).

## THE INVARIANT

**No part of the stroke lifecycle may depend on timely event delivery.**
Anything that needs "now" must read the live out-of-stream sources
(`magerie.window.livePointerPosition()` -> `{x, y, buttons}`); anything
that consumes real samples must classify them by age
(`STALE_AGE_S`) before painting. Concretely:

- Stroke **positions**: live-pointer catch-up (`js/src/node-graph/hooks/paintLivePointer.ts`)
  drops stale replay samples and synthesizes at the live cursor.
- Stroke **end**: `frameLift()` polls live `buttons` once per frame and
  force-ends ~2 frames after the physical lift. The mouse-up EVENT
  queues at the TAIL of the backlog (field capture: `upAge=1032ms`), so
  waiting for it painted the hover path for a second-plus after pen-up.
- The large-brush **ring** (the software cursor above the hardware
  cursor's 128 px limit) is placed at the live pointer for a replayed
  move (`ringPosition()`), never at the event: placing it at replayed
  events walked it back along the stroke's end after a lift (#767).
- Stroke **timing**: each queued sample carries its event time mapped onto
  the stroke clock at pen-down (`strokeTo`'s `sampleTime`), so smoothing
  and speed see when a sample was TAKEN, not when the frame drained it.
  A real sample taken before the last synthesized tip is dropped like a
  stale one (`paintedTs`): painting it drew the stroke back on itself.
- Stroke **begin** stays event-driven BY DESIGN: a Down delivered late
  describes a real past press; replaying it is correct. The protection
  gates (below) keep the #511 force-end away from such replayed strokes.

When adding any new stroke-lifecycle feature, ask: *what happens when
this event arrives one second late?* If the answer is "state sticks
until it arrives", wire it to the live poll or the frame loop instead.

## The counter-invariant: INJECTED input has no physical pointer (#672)

Every defense above is keyed on a REAL cursor. Injected input - the demo
recorder, MCP agent strokes, `./test.sh --explore`, any harness - has
none, and reading the OS's live pointer then means reading wherever the
person at the machine happened to leave the mouse. Two ways that bit,
both of them the same mistake in different clothes:

- **The age classifier subtracted two different clocks.** `age =
  systemUptime() - event.timestamp` is a duration only when both sides
  share an epoch. The recorder stamps samples on the TAKE's clock
  (seconds from take start); `systemUptime()` is seconds since boot. The
  difference came out in the tens of thousands of seconds, so EVERY
  timestamped sample read as ancient backlog replay and was dropped -
  and because the classifier is gated on `trusted` (a real sample having
  agreed with the live cursor), a take painted until the stroke walked
  within `STALE_CLASSIFY_PX` of the parked mouse and then stopped dead.
  Nobody moves the mouse between back-to-back runs, so a batch of takes
  agreed with itself and the next batch did not. `MAX_PLAUSIBLE_AGE_S`
  now decides whether the number is a duration at all; past it, geometry
  classifies instead. A real backlog is bounded (field: `upAge=1032ms`),
  so nothing legitimate is near that bound.
- **Geometry classifies an injected stroke against an unrelated cursor.**
  Even in-epoch, a sample walking away from a parked mouse looks exactly
  like replay walking away from a live pen. That judgement is CORRECT for
  a real hand and cannot be tightened away, so a driver of injected input
  declares itself instead: `livePointerCatchup.setPointerSource(() =>
  null)` takes the whole feature inert - no classification, no synthesis,
  no physical-lift force-end. The recorder installs it for the length of
  a take and restores it in a `finally`.
- **Every injected sample now declares itself.** Relying on each driver to
  call `setPointerSource(() => null)` left 27 test and bench files and the
  dev-ui `ui path` verb exposed: an injected stroke that passed within
  `STALE_CLASSIFY_PX` of the parked mouse made the classifier trust it, then
  dropped every later sample farther than that from it, so the stroke
  stopped short wherever the mouse happened to be. The native injection
  bindings (`TestInjectionBindings.cpp`) set `PointerEvent::injected` on
  every event they build, the JS event carries `injected`, and `realSample()`
  skips classification and trust calibration for it: always fresh, never
  synthesized after, never force-ended. Real input is untouched. A driver
  that wants the whole feature inert (the recorder) still uses
  `setPointerSource`. Pinned in `js/tests/paint-injected-input.test.tsx`.

Same shape as `paintClock` (#667) and the stroke clock (`StrokeCoordinator`'s
constructor `clock`): a deterministic driver must be able to say where
"now" and "the pointer" come from, and production keeps the defaults.
Pinned in `js/tests/paint-take-determinism.test.tsx`.

## Defense inventory

| Defense | Where | Issue |
|---------|-------|-------|
| Coalescing OFF during strokes (device-rate samples, macOS) | `SetMacMouseCoalescing` (MetalView.mm), `setLowLatencyInput` | #395 |
| Mouse-trail harvest during strokes (device-rate samples, Windows) | `DispatchMouseMoveWithTrail` in WinMain.cpp (`GetMouseMovePointsEx`, fenced at press) | #395 twin |
| Pen-history harvest during strokes (device-rate pen samples, Windows Ink and Wintab) | `HandlePenPointerMessage` (`GetPointerPenInfoHistory`), `HandleWintabPacket` in WindowsPointer.cpp, gated on `setLowLatencyInput` | #395 P1c, #965 |
| Post-lift taper settle (flick tapers converge over frames, commit deferred) | `StrokeCoordinator.beginSettle/settleTick/finishSettle` (`js/src/brush/StrokeCoordinator.ts`) + usePainting settle frame loop | #552 |
| Per-frame sample queue drain | `pendingStrokeSamplesRef` in usePainting | #488 P2a |
| Stale-replay classification by event age | `realSample()` in paintLivePointer.ts | #488 v4 |
| Live-pointer synthesis while delivery lags | `frameSample()` (engagement model) | #488 v3 |
| Physical-lift force-end from live button state | `frameLift()` + usePainting strokeFrame | #511 |
| One stroke-end cleanup for every end path (Up, physical lift, lost capture, unmount) | usePainting `onStrokeEnded` (from endStroke's finally); NodeGraph `onLostPointerCapture` | #767 |
| Ring at the live pointer for replayed moves | `ringPosition()` + useNodeGraphPointerHandlers | #767 |
| Real samples behind the synthesized tip dropped | `paintedTs` in `realSample()` | #767 |
| Autosave bake deferral during strokes | `isStrokeInFlight` gate in useSession wiring | #311/#488 |

`frameLift()` protection gates - both must hold before a force-end:
`trusted` (a real sample agreed with the live pointer this stroke, so
the poll describes THIS stroke's device) and `sawButtonDown` (the poll
observed the press live). Injected strokes (tests, MCP automation) and
backlog-replayed strokes fail the second gate and are never force-ended.
Pinned in `js/tests/paint-live-pointer.test.tsx`.

## Diagnosing in the field

Run with `MAGERIE_STROKE_DIAG=1` (plain `./run.sh` keeps env + stderr).
Two lines per stroke:

```
[STROKE-DIAG] nativeDrags=N movedDuringDrag=N liveLeadMax=Npx dragAgeMax=Nms upAge=Nms
[STROKE-DIAG] frames=F frameGapMax=Nms drained=D dropped=K maxQ=M ms=T evHz=H
              evGapMax=Nms@Sms dispGapMax=Nms synth=S staleDrop=K [liftForced=1] [stall=Nms] mem=NMB
```

The native line prints at mouse-up ARRIVAL; the JS line at stroke end
(which #511 may fire earlier). Windows prints the same native line from
WindowsPointer.cpp (#890), with the live cursor read by `GetCursorPos`, and four
fields more, read once per frame before Update: `frameLeadMax=Npx
laggedFrames=L/F`, the live cursor ahead of the NEWEST sample the app has
and how many of the stroke's frames it led by more than the catch-up's 24 px
activation, and `frameAgeMax=Nms staleFrames=S/F`, the newest sample's age
and how many frames it was older than the catch-up's 60 ms replay age.
`liveLeadMax` reads a coalesced history replay's whole span even when it all
paints in one frame; the per-frame fields say whether the lag outlived that
frame. The cursor fields need a cursor that follows the input: a synthetic
pen (`InjectSyntheticPointerInput`) never moves it, so read the clock fields
for one. Field ranges - healthy vs pathological:

| Field | Healthy | Pathological | Meaning |
|-------|---------|--------------|---------|
| `dragAgeMax` / `upAge` | 1-16ms | 100ms-2s+ | Event delivery age at the native boundary; `upAge` = how long the stroke USED to overrun after lift |
| `evHz` vs display Hz | <= refresh | > refresh | Device out-producing the delivery cap = backlog grows with no stall (#511 trigger 2) |
| `frameGapMax` | < 20ms | 100ms+ | Main-thread stall (#488 trigger 1); splits app stalls from OS pacing |
| `synth` / `staleDrop` | 0 / 0 | large | Catch-up carried the stroke; how much of the stream was replay |
| `liftForced=1` | absent | present | #511 ended the stroke from the live poll, not a delivered Up |

Full per-field reference in the `js/src/node-graph/hooks/paintStrokeDiag.ts` header (`MAGERIE_STROKE_STALL_MS` is also read there). Deliberate
repro: `MAGERIE_STROKE_STALL_MS=300` injects one mid-stroke stall per
stroke (with catch-up working the stroke stays glued; lift mid-motion
and keep the cursor moving to see what #511 prevents).

## Platform notes

Windows: `livePointerPosition` returns null, so catch-up AND force-end
are inert there. If a delivery-pacing pathology ever appears on Windows,
wire `GetCursorPos` + button state into the same `{x, y, buttons}`
shape - the JS module needs zero changes (#492 item 4).

With no live-pointer source, the Windows backstop for an Up that never
comes is NodeGraph's `onLostPointerCapture` (WM_CAPTURECHANGED and
WM_KILLFOCUS both raise it). WinMain keeps its own side of that honest
(#767):

- a pen Up always reaches the app, built from the last dispatched pen
  sample when `GetPointerPenInfo` fails at the lift;
- a capture or focus loss cancels the stroke spike filter, so a hover jump
  right after it is not held back as an unconfirmed stroke sample;
- the pen-contact flag (the #564 mouse swallow) follows the pen's own
  pointer id, so a palm or touch contact lifting mid-stroke does not
  switch the swallow off;
- a hovering pen dispatches only its newest sample; the coalesced history
  is replayed only in contact, and only under `setLowLatencyInput` (a
  stroke): a pen dragging a slider gets each message's newest sample, as
  the mouse and the Mac do (#965, a 256-sample message was 256 slider
  moves and froze the app).

All four are pinned through the real WindowProc by
`js/tests/win32-pointer-messages.test.tsx`, which drives a test-only fake
pen (`WM_MAGERIE_TEST_INPUT` in WinMain.cpp) because a WM_POINTER message
carries only an id and a real injected pen moves the cursor of whoever is
at the machine.

Windows sample DENSITY is covered separately: WM_MOUSEMOVE is
queue-coalesced (one message per pump visit carrying only the newest
position), so during paint strokes `DispatchMouseMoveWithTrail` replays
the OS's 64-deep mouse trail (`GetMouseMovePointsEx`) with historical
timestamps - the Win32 analogue of the Mac coalescing-off defense, and
the mouse twin of the pen path's `GetPointerPenInfoHistory` harvest.
The fence resets at WM_LBUTTONDOWN so strokes never ingest pre-press
hover trail. Verify on hardware with `MAGERIE_STROKE_DIAG=1`: mouse
`evHz` should read the device rate (125-1000), not the pump-visit rate.
Field-verified 2026-08-16 on a 1 kHz mouse + 60 Hz panel: `evHz=961-998`,
`dropped=0`, `staleDrop=0`, `dispGapMax=6-8ms`, `maxQ<=64` (the per-frame
sample queue absorbing ~16 samples/frame), user-confirmed smoother feel.

**Both harvests carry a PLAUSIBILITY GATE** (field report 2026-08-19:
intermittent one-sample spikes painting a straight line across the canvas
and back, Windows-only, while scrubbing). `GetMouseMovePointsEx`'s global
trail buffer can hold entries from absolute-coordinate devices (pen
tablets in mouse-emulation mode, SendInput injectors) recorded in
0..65535 virtual-desktop space, returned RAW with no per-entry encoding
flag - the pathology that drove Chromium and Firefox off the API. A
harvested sample is only dispatched if it lies within `3 x segment + 96px`
of the fence or the current message position (the segment the pump
actually observed); the pen-history harvest applies the same contract
against its own last-dispatched fence. A rejection just degrades that one
message to pump-rate sampling. Rejections log under
`MAGERIE_STROKE_DIAG=1` as `trail spike rejected` / `pen history spike
rejected` - if a field spike ever survives the gate, capture that log
first to learn which path leaked.

## Post-lift taper settle (#552)

On a fast flick, the lift used to resolve the whole width catch-up in ONE
frame (`freezeCatchup` teleporting every unconverged dab to its final
envelope): a visible pop. With `strokeSettle` (opt-in NodeGraph prop; the
app enables it, tests/replay stay instant), `endStroke` instead captures
each unconverged dab's final target and lets the catch-up KEEP AGING
NATURALLY over the following frames (`settleTick`, capped per dab at its
target): the brush's own taper timing is the settle speed, and the final
ink is pinned byte-identical to the instant freeze
(`stroke-coordinator-settle.test`). Grow-only under max-alpha, so every
intermediate frame is safe.

While settling, the ENTIRE endStroke commit tail is deferred: sessions stay
uncommitted (stroke layers keep compositing), the undo action isn't built,
`activePaintingNodeIds` stays populated (autosave keeps deferring), and
`brushSettingsRef` stays set. `finishPendingSettle` fast-forwards to final +
commits synchronously; it runs before a new stroke, before undo/redo (via
the command bridge in `GraphContentArea.tsx`), and on unmount. Invariant-compatible: the
settle is FRAME-driven (rAF), never event-driven, and a #511 force-end
simply starts it like a normal lift. Dots/taps, QuickShape-snapped strokes,
and timeExplicit replays never settle (instant, as before). Lifecycle pins:
`stroke-settle-lifecycle.test` (deferred-commit ordering, exactly-once,
new-stroke fast-forward, taper-less instant path).

## Final-fire invariant (#552 buildup)

The width catch-up (and its settle continuation) re-stamps a growing dab
several times. Any per-dab-ONCE effect must therefore key on the dab's
LAST fire, not on "a fire happened". `StrokeCoordinator.fireDab` carries a
`final` flag (`Dab.final`, default true): false on the birth under-render
and every growth re-stamp; true exactly once per dab: the tickCatchup
convergence fire, the freezeCatchup ramp fire, the settleTick
target-crossing fire, or finishSettle. `usePainting` forwards it as
`session.dab(..., final)` → `DabOpts::finalFire`, which gates the
stroke's grain-buildup deposit (`StrokeOpts::buildup`, see archive/WATERCOLOR.md).
Pinned by the "exactly one final fire per dab" tests in
`brush-buildup.test.tsx`: any new fire site must decide its flag
explicitly.

Apple feedback on the missing opt-out API is #492 item 6.
