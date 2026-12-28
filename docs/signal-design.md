# Signal Channels: Design

> **Status (2026-09-16): v2, clip channels.** The first try hit v1's documented wart: Audio Level read the narration on the FILE's clock, so trimming, splitting, moving or deleting the clip left the signal firing where the words were in the file. The Offset knob corrected it by hand; v2 removes the problem. **[What changed from v1, and why](#what-changed-from-v1)** lists it; everything not listed still holds.

<details>
<summary>Earlier status lines</summary>

> **Status (2026-09-16): first slice, second pass.** Three findings, answered by the port layout, the spawn default and the direct bind gesture.

> **Status (2026-09-15): first slice.** The `signal` port type, `js/src/signal/`, Audio Level, Gate, Sample Signal, the Curve node's signal output, signal overloads on Smooth and Remap, the Video Timeline's per-clip binding.

</details>

Signal-driven params: Houdini's CHOP, TouchDesigner's channel, After Effects' audio-to-keyframes. Motivating case: a screencast graphic that appears whenever the narrator speaks.

Nothing new at the bottom of the stack: executors get `context.time`, params are drivable through `in-param-*` ports (#465 K0), both native engines interpolate per-clip `transformKeys` every frame. Missing: *a function of time* on a wire, computed once, agreed on by preview, scrub and export.

## What stops the obvious approach

"Make the number vary with time" fails three ways:

- A `number` port carries **one scalar per evaluation**, and `time` is not in the cache key (`Pipeline.h`, "CacheKey"). Time-driven nodes self-evict per tick: fine live, broken for a bake, which steps a *different* clock (the clip clock).
- `videoTimeline` has `parameters: {}` and six video inputs, and its descriptor plays in a native session on its own clock: nothing in the graph can move a clip's opacity.
- `smooth` is a stateful EMA over `context.getState("prevOutput")`: a backwards scrub answers differently. Not a function of time.

So the missing piece is a **value**, not a stream.

## The model

A **signal** is a baked, sampled channel:

```ts
interface SignalChannel {
    hz: number          // samples per second
    start: number       // time of values[0], seconds, in the producing composition's clock
    duration: number    // span covered, seconds
    values: number[]    // the samples
}
```

- Pure JSON, hashed through `valueJson` like `video` and `imageArray` descriptors.
- Linear between samples, HOLD outside the span: the rule of `sampleEnvelope` (curves) and `transformAtTime` (transform keys), one interpolation story, not three.
- A value is the point: it hashes (the pipeline cache works unchanged), it reads the same on any clock (a scrub and a frame-by-frame export get the same numbers), and it lowers ahead of time into something a native engine already understands.

### Clocks

- Channel time is **timeline time**: a clip subgraph's channel is decoded over the clip's source window and placed at its `timelineStart` ([Clip channels](#clip-channels)).
- A channel through a wired signal port keeps its producer's time base (an Animation Curve, or an Audio Level reading a board file, starts at 0). Audio Level's `offset` param exists for that path; on the clip-subgraph path it is dead and hidden.

## The port type

`signal`: own family, own colour, not `numeric` (a shared colour promises a connection this wire refuses). Connects to `signal` and `any` only; `coerceOutput` has no case for it and returns null.

**A signal wired straight into an `in-param-*` port is refused at connection time.**

- Free: synthesized param-driving ports are `type: "number"`, and the families don't overlap.
- Wanted: the native merge seam parses numbers only (`MergeParamDrivingInputs`, `PipelineDrivenParams.cpp`), so a coercion there would invent a sampling time in C++ and silently disagree with the consumer's clock.
- `sampleSignal` is the explicit bridge: one node, naming the time it sampled at.

## Sources

| Node | In | Out | Notes |
|---|---|---|---|
| **Audio Level** | `video` | `signal` | The one with native work: resolves the composition's audible clips, asks native for a windowed envelope per clip, places each in its timeline window, combines by max. In a clip subgraph the composition IS that clip, which puts the channel on the timeline's clock. |
| **Animation Curve** | (existing) | `+ out-signal` | Bakes its points over `[0, duration]` at a fixed rate: a deterministic source with no audio file. |

`lfo` (analytic sine / triangle / saw / square): designed, not built; a leaf over `js/src/signal/`, no native surface, for when something needs it.

### Audio Level and the native envelope

`magerie.video.audioEnvelope(path, startSec, durationSec, hz, mode, cb)`, mode `peak` or `rms`, async. `cb` gets `number[]` of length `ceil(durationSec * hz)`, each 0..1; `[]` for no audio track; `null` for a failed decode (file missing or unreadable, reader error).

- A failure is never cached; the engine logs the failing step. `js/src/video/audioReads.ts` asks again after 250 ms, 1 s and 4 s (re-running the consumers), then on the next lookup after 4 s, and never stores a failure as "no audio" (#901).
- `GetAudioPeaks` plus a window and RMS, same decoders (`DecodeAudioPeaks` on Apple, `DecodeAudioPeaksWin` on Windows), one answer type (`IVideoEngine::AudioRead`), one engine-side cached read, one JS cache policy: a failure means the same for the waveform and the signal.
- The low-priority background queue (never the shared TaskQueue: a long source's full-file PCM decode runs for minutes, and once starved thumbnails and autosave, #419 V1d), the alive-guarded main-thread callback, the content-addressed cache (answers only, window and mode in the key).
- One decode per `(path, window, hz, mode)`, never per frame, and no `await`: a JS cache in front, a miss returns an empty channel, the landing marks the consumer dirty ([The async decode](#the-async-decode-and-why-the-first-slices-approach-does-not-survive)).

**`peak` is the NODE default; the Speech Gate preset asks for `rms`.** Peak keeps the transients that make speech read as speech (right for shaping by hand), but its NOISE FLOOR is high, and a gate must get under the floor to close. On a real narration (`Oakhaven.mp3`, 3 minutes):

| | peak | rms |
|---|---|---|
| 10th percentile | **0.133** | 0.052 |
| median | 0.482 | 0.175 |
| 95th percentile | 0.935 | 0.341 |

- In peak only 26 of 450 windows fall below the stock gate's close point of 0.10: the gate opened in the first second and never shut. The reported symptom (the video still showing where the audio has a gap) was this, never a gap in the timeline.

### The threshold comes from the material

- An absolute threshold works only where the recording's noise floor happens to sit below it.
- `autoGateThreshold` (`js/src/signal/`) opens a quarter of the way from the channel's own 10th to its 90th percentile, hysteresis half of that. Oakhaven in RMS: threshold 0.114, close point 0.083; pauses at 0.006, speech at 0.12 and up.
- Spread under 0.05 (not separable): the absolute 0.15/0.05, which answers the degenerate cases on its own: silence and room tone stay shut, constant speech stays open.
- ON by default (`auto`); manual Threshold and Hysteresis hide behind it.
- Pins: `js/tests/signal-auto-gate.test.tsx`, including `fixtures/video/speech-room-tone.wav` (`scripts/make-speech-gate-fixture.mjs`). Its room crackles above the old close point and its speech never reaches 0.15, so only RMS plus the derived threshold gate it. The real file is an opt-in local check: `MAGERIE_OAKHAVEN=<path>`.

## Shaping

Array ops in `js/src/signal/`, a leaf module importing nothing; the nodes are thin wrappers, testable without a pipeline.

| Node | What |
|---|---|
| **Gate** | Threshold with hysteresis, attack, release, hold. Signal in, signal out in 0..1. |
| **Smooth** | Gains a `signal` overload: a one-pole forward pass over the array. |
| **Remap** | Gains a `signal` overload: the existing scalar remap mapped over the values. |

Smooth on a number is a stateful EMA, nondeterministic under scrub; on a signal it is a pure function of the array, the same answer from either direction. The number path is unchanged. An argument for putting per-time work on channels generally.

### Gate

```
open  when v > threshold
close when v < threshold - hysteresis      (hysteresis stops chatter at the edge)
hold  keeps it open holdMs past the last sample above the close point
attack / release ramp the output 0<->1 rather than switching it
```

- Ramped, not switched: the consumer is usually an opacity, and a hard switch reads as a glitch. Attack 30 ms, release 250 ms, hold 200 ms.
- The open LEVEL comes from the material ([The threshold comes from the material](#the-threshold-comes-from-the-material)), manual numbers behind a toggle.
- One forward pass, no instance state, deterministic.

## What changed from v1

v1's one wart, written down at the time: **a channel carried the clock of its file, not of the clip that plays it.** Audio Level decoded the whole narration into a channel starting at 0, right only for a narration at 0 and never cut; `offset`, redone at every clip move, was a bug with a knob on it. Feeding Audio Level from the timeline's own output would align for free, and is refused as a cycle.

| | v1 | v2 |
|---|---|---|
| Where the audio is read | the whole file, on the file's clock | **per clip, over that clip's own source window** |
| Where the shaping lives | board nodes wired into the timeline's signal ports | **a subgraph carried by the clip**, plus the wired ports for outside signals |
| How a binding names its driver | a port id (`in-signal-1`) | **a channel name** |
| Several sources, one driver | not possible | **same-named channels merge (max)** |
| Alignment after a trim / split / move | manual `offset` | **automatic** |
| Reaching a driver from a clip | right-click, port x field menu | **Inspector "driven by" picker, one list** |

Unchanged: the `SignalChannel` shape, `js/src/signal/`, the port type and its isolation, the shaping ops, the lowering to `transformKeys`. The sink is still keyframes on the descriptor; the engines are untouched.

## Clip channels

An audio clip on the timeline can carry a **subgraph**: in, that clip's audio; out, a signal.

```
  [narration clip 0..12s]  --carries-->  Speech Gate (subgraph)
                                            in-audio  -> Audio Level -> Gate -> Smooth -> out "Narration"
```

It runs on the **clip's** clock over its own source window (`sourceIn`, `duration * speed`), and the channel is placed at the clip's `timelineStart`, so alignment answers itself, with no offset to maintain:

- **Trim the front**: `sourceIn` moves the decoded window.
- **Split**: each half has its own window; both keep the subgraph.
- **Move** a piece: its channel moves (placement is `timelineStart`).
- **Delete** a piece: its contribution is gone.
- **Speed** changes `duration * speed`: the window still covers exactly what plays.

### Named channels

- The subgraph's signal **output port name** is the channel name: naming a channel is renaming a port, which the Subgraph node already does, so no second naming UI.
- Same-named outputs across clips are **one channel**, the **max** of the contributors at each time: narration split in three still feeds `Narration`. Not sum (levels are 0..1; two people talking at once shouldn't read twice as loud), not first-wins (a gap in one contributor mustn't silence the channel).
- Gaps between contributors, and everything **outside** the span, read as **zero**, not "hold the last value": the narrator isn't speaking, and a graphic outliving its narration goes away instead of holding the last syllable forever.
- That is `sampleChannelInSpan`, for the two places that need exactly it: the merge and the timeline lowering. `sampleChannel`'s hold-outside stays the general op: right for a curve at one instant (Sample Signal), wrong across a timeline.

### Renaming a channel is a document-wide transaction

A binding names a channel by **string**, and that is the feature: three pieces of one narration, or two different subgraphs, feed one driver by publishing one name. Two ids are two channels, nothing to merge.

- So a rename would strand every binding on the old name; the first cut showed `Narration (missing)`, still wrong, since the user didn't ask to unbind. **A rename of a Signal node's label, from either side, rewrites every clip binding on the old name, in one undo step**.
  - Both sides fold through `commitSubgraph` (the wrapper's port label writes through to the inner node and re-commits; a rename inside commits on the way out): the rewrite lives once, in that commit.
  - Matched by inner **node id**: deleting the Signal node and adding another isn't a rename; its bindings stay.
- **One exception, which is the merge semantics:** a timeline still publishing the old name (another clip's subgraph, or a wired port of that name) keeps its bindings: renaming one of two same-named subgraphs narrows what feeds a channel, not who reads it. Checked per timeline: a channel belongs to one.
- `Narration (missing)` stays for its real case: the subgraph is **gone** and nothing publishes the name.

**Migration cost, recorded so nobody reopens this after Early Access unknowingly**: a document from before this rule can bind a name its subgraph no longer publishes (renamed in an older build). Only the current name is in the document, so nothing migrates those: they show `(missing)` and are re-bound by hand, as the old build required. Ids later would be a real migration (every `.mage` with a signal binding) **and** would cost the merge: names are the only handle that can say "these three are one channel".

### A merged channel says how many things feed it

- Two contributors under one name are one channel taking the max: the point for three pieces of one narration, a surprise when a Signal node renamed to `Signal 1` lands on the wired port already called that. One mechanism, so wired names are **not** reserved: reserving would ban a legitimate merge to prevent an accidental one, and the rename would have to fail silently or invent a name.
- Instead the picker prints the count: `Narration (3 sources)`, `Signal 1 (2 sources)`. One contributor prints the bare name, so the suffix appears exactly when there is something to know.

### Nothing here is audio-specific

The clip's subgraph takes the clip's media and emits a signal. A video clip's can do the same once something analyses frames (brightness, motion), through the identical channel path; merge, naming and picker never learn what produced the numbers.

## Sinks, v2

### The Inspector "driven by" picker

Every drivable clip field (`opacity`, `scale`, `x`, `y`, `rotation`) gets a **driven by** control in the Inspector, listing this timeline's channels from two sources it doesn't tell apart:

1. **Clip subgraphs** on this timeline, by output port name.
2. **Wired signal ports** (`in-signal-1..3`), by port name: how an outside signal gets in (an Animation Curve, an LFO, an Audio Level reading a board file, anything).

A binding on a channel with no contributors is **inert, not zero**: the field falls back to its static value (or manual keyframes), so deleting the last narration clip doesn't black out the graphic following it.

### The lowering is unchanged

- Bindings lower to `transformKeys` in the timeline executor at `min(comp fps, channel hz)`, collinear keys pruned.
- Both native engines interpolate keys per frame in preview and export: preview equals export by construction, and the descriptor schema doesn't change.
- **An audit item, not an assumption:** a test checks the same clip arrangement gives the same descriptor through both paths.

## How a clip subgraph is evaluated

- A clip's subgraph is **not wired into the graph** but referenced by id, like a filter ref: wired, the timeline would feed it its own clip audio and read a signal back, a cycle.
- Out-of-band evaluation of a referenced subgraph exists twice already, for filter subgraphs and custom transitions (`RunFilterChildGraph`, `RunTransitionChildGraph`); a signal sibling joins them.

**New native entry point: `runSignalChildGraph(childGraphId, inNodeId, inValueJson, outNodeId) -> valueJson`.** Inject a `valueJson` into an interior node's first input, run the interior, read a `valueJson` off the exported output; the transition one already injects a plain-number `valueJson` for its progress binding.

### The async decode, and why the first slice's approach does not survive

- v1's Audio Level `await`ed the decode, parking the node through suspend/resume. A child-graph interior can't park: `RunChildGraphInterior` runs it synchronously and reads its outputs, so a parked interior produces nothing.
- Back to what the original design review recommended and v1 overrode: **a JS-side cache in front of the native call.** A miss starts the decode and returns an empty channel; on landing the owning timeline is marked dirty and the pass reruns with the cache warm.
- A synchronous-lookup layer over the native cache's `(path, window, hz, mode)` key, so steady state has no async at all; the waveform pill's peaks cache has the same shape (#415 A3).
- Honest cost: a clip subgraph's first evaluation shows the graphic as if the narrator were silent, for the decode's duration. Blocking the interior instead would freeze the board; the second pass is correct and stays correct.

### The landing has to EVICT, not just mark dirty

**General rule: a write that changes what a node produces without changing its cache key must invalidate.** Four instances:

1. **The envelope landing.** The cache is **content-addressed** and a landing changes no input or param, so `markNodeDirty` alone cache-hits back to the stale empty channel forever. The landing calls `invalidateNodeOutput` (`cacheEvictByNode` + the dirty mark), as anything landing asynchronously must: out-of-band means "the answer changed without the inputs changing".
2. **The resolved-graph map (`SIGNAL_GRAPHS_STATE_KEY`).** `setNodeInstanceState` writes it without dirtying the node, yet it changes the output. On load the first resolve is EMPTY by design (the child-graph mirror isn't armed on the first pipeline push; `resolveSignalGraphs`: "not mirrored yet; the next sync picks it up"), and the next sync wrote the right map into a node that never ran again: every binding inert at every time. The symptom: the playhead at an audio gap, and the Video Monitor still showing the video clip. The push now invalidates when the map changes: instance state looks like a write and behaves like an input.
3. **The resolve has to RUN, not just invalidate when it does.** It ran only in `setPipelineGraph`, on a TOPOLOGY change, but applying a Speech Gate and binding a field are `tracks` param changes: on a fresh board the map stayed empty through the whole workflow. The symptom: the signals workflow worked once, then not until the video clip was disconnected and dragged back in: a disconnect IS a topology change. Deterministic, not a race: 0 out of 10 before, 10 out of 10 after. A `tracks` change now re-resolves, as a `layers` change already synced an image node's filter graph "without a full setPipelineGraph" in the same switch.
4. **The map has to carry CONTENT, not just ids.** `childGraphId`, `inNodeId`, `outNodeId` and `name` survive an interior edit, so a retuned Gate left the map byte-identical. It now carries the interior's content hash (`token`, `computeFilterChainHash`, written for #440: a bake's stale cue keyed on `filters.join(",")` missed exactly this).

Found by a test driving the real seam: every unit pin around the cache and channel was green while the feature was dead end to end.

### What the landing costs

The second lap is the feature's only cost to a graph at rest, and it runs while the editor watches the timeline. macOS, 2026-09-16, one 3 minute narration clip driving a graphic across the whole composition:

| What | Number |
|---|---|
| First pass (envelope not yet decoded) | ~1 ms, no keys |
| Native envelope decode, 180 s at 30 Hz | ~75 ms, off this thread |
| **Envelope landing -> descriptor carrying its keys** | **~32 ms** |
| Keys produced | 414 (from 5,400 samples, after collinear pruning) |

Pinned by `js/tests/signal-redirty-cost.test.tsx`, WORK first:

- The lap's heap blocks (`magerie.jsAllocationCount`, #684): 82,398 on every lap, 15.26 per composition step, budget 15.75; the mildest lowering injury (one more object per step, #656) is 16.26. A count doesn't move with load, so it can sit tight.
- Time: a loose 600 ms backstop for a slowdown that allocates nothing. The reported figure is the best of several identical laps, but the assertion shares a 10,000-test parallel suite, and a tight one flakes (red once at 250 ms while measuring 32 ms in isolation). It catches a return to re-running the timeline the expensive way, measured below at about a second.

## Applying a subgraph

### Drop targets

Alt-drag a subgraph node from the board onto the timeline:

| Gesture | Target | Effect |
|---|---|---|
| Alt-drop | a clip | that clip carries the subgraph |
| Alt-drop | empty part of a track | **every** clip on that track carries it |
| Alt+Shift-drop | empty part of a track | only the clips on that track that carry **none** |

- **Plain Alt-drop-to-track REPLACES** a different subgraph a clip carries, so the track ends consistent; Shift is the one-modifier escape hatch for "leave what's set up", not a dialog. The same subgraph re-dropped on a clip that has it is a no-op.
- Video and audio tracks alike; a video clip with no signal-producing subgraph contributes nothing.
- **Hover feedback names the target before release** (the one clip, the whole track's lane, or under Shift the eligible clips), and follows a modifier change mid-drag: "apply to a whole track" isn't a gesture to discover by doing it.
- **Undo is one step for the whole track:** one commit through the timeline's funnel, one history entry, one clip or nine.

### Dropping onto an EMPTY timeline: whose zoom wins

An empty composition has no duration, so the fit divides by one second and the view rests at `MAX_PX_PER_SEC`: three minutes of audio landing there is ~72,000 px of clip (#647). So a clip landing on an empty timeline fits the view, but only when there's no zoom to lose:

| What was there | What happens when a clip lands |
|---|---|
| A fresh, untouched timeline | **Fit.** Nothing to preserve: the case the rule exists for. |
| A zoom the user set while it was empty | **Keep it.** Setting a zoom and then dropping into it is intent. |
| It had clips, they were all deleted | **Restore the zoom from before the delete.** An undo of a delete-all must not also lose the view. |
| A saved document that opens with clips | **Nothing.** It never makes the empty -> non-empty transition. |

- `userZoomed` persists with the view state, not the document: a zoom restored at mount is still the user's, with no change event to observe.
- The second row is a deliberate **one-way door**: a pan or zoom while empty opts that timeline out of auto-fit for good. Expiring the opt-out would be a rule the user can't see; its failure (one clip at the wrong zoom) is one keystroke from fixed: **Fit is the out**, on the timeline's toolbar.

### Every gesture needs its inverse, and every state needs to be visible

The first try stopped at the subgraph: it has to follow the existing subgraph workflow, where its inputs and outputs have their Export toggled on. Three faults, one fault: **a capability reachable in code but not by hand.**

1. **No Export badge on Clip Media or Signal.** The badge gate was a hardcoded type list (`number, color, boolean, subgraph`) while the rest of the export path (classifier, port-manifest builder, subgraph executor) reads the capability (`getExportablePortInfo`); the Speech Gate preset worked only because `signalPresets.ts` sets `exported` in code. Now `isExportablePrimitive(type) || type === "subgraph"`, so a future domain's primitive gets its toggle with no node-graph change.
2. **An applied subgraph couldn't be removed** (no inverse for the Alt-drop, no `clear` twin for `setClipSignalGraph`), as a binding (Clear) can. Now `clearClipSignalGraph` and a **Remove Signal Subgraph** clip-menu row after the signal bindings (keeping the menu indexes the timeline tests pin), absent when the clip carries none.
3. **A clip carrying a subgraph looked like one that didn't**, so an Alt-drop across a track looked like nothing. `ClipSignalSourceChip` names the channel the clip publishes, outlined so it doesn't read as the binding chip.

General rule: **if a flag makes a node behave differently, a user has to be able to set it, unset it, and see that it is set.** A preset that reaches a capability by assignment is otherwise the only door, not a shortcut.

### Shared, not copied

- A subgraph applied to N clips is **one shared reference to the board node**: edit the Speech Gate's threshold once, every clip using it changes.
- Not a new decision: a custom transition stores its graph as a board node ref, resolved at execute time, so the clip carries `signalGraph?: { ref: string }` likewise. Copies would have been the novelty.
- **Make Unique** on the clip duplicates the board node and repoints that clip at the copy, as node instancing offers.

## Presets

One stock subgraph: **Speech Gate**: Audio Level, Gate with a hold that bridges the gaps between words, Smooth; output port `Narration`. Nobody needs to know what a gate is to make a graphic follow a voice, and its nodes are ordinary nodes, so a different threshold is one open away.

## UX, v2

### The first-use story

**Drop your narration on the timeline, then alt-drag a Speech Gate onto that clip.** **On the graphic you want to appear, set Opacity's "driven by" to Narration.**

**Six actions in the built UI** (the target of five counted opening a menu and choosing from it as one):

| # | Action | |
|---|---|---|
| 1 | Omni menu -> "Speech Gate" | counted from the design |
| 2 | Alt-drag it onto the narration clip | counted from the design |
| 3 | Click the graphic clip | measured |
| 4 | Open the Inspector | measured |
| 5 | Click Opacity's value (opens the picker) | measured |
| 6 | Pick "Narration" | measured |

- `js/tests/signal-first-use.test.tsx` walks 3-6 through the real Inspector and asserts the count; 1 and 2 are gestures a headless test can't drive.
- **None of the six requires knowing what a gate, a channel or a keyframe is**, the real bar: the preset's output port is already `Narration`, so there is no naming step.

### What the wired path is still for

A signal that isn't a clip's own audio: an Animation Curve, an LFO, an Audio Level reading a file not on this timeline. The drag-a-wire-onto-a-clip gesture stays, now setting the clip's opacity driven by *that port's channel*.

### The chip and the read-only row

As in v1, for the same reasons: a driven clip wears a chip naming the driven field (now the channel, not the port), and a driven field's Inspector row shows its driver instead of accepting a drag the next execute would overwrite.

## Determinism

Preview, scrub and export agree, because:

0. A clip's channel is decoded over its own window and placed at its `timelineStart`: the same answer about a moment however the clip was trimmed, split or moved.
1. A channel is a value: it hashes, so the cache can't serve a stale one.
2. Every shaping op is a pure array function; the one stateful node (Smooth) is pure on the signal path.
3. The lowering is a pure function of `(clip, channel, fps)`, in the executor, before anything native runs.
4. Preview and export consume the same `transformKeys` from the same descriptor.

Not free: the FIRST Audio Level run emits an unusable channel while the decode is in flight (it never parks: [The async decode](#the-async-decode-and-why-the-first-slices-approach-does-not-survive)); the landing re-dirties the consumer and the next pass answers. Latency, not correctness.

### Proving it in pixels needs a liveness gate

- Point 4's pixel tests nearly couldn't fail: `previewRedAt` reads back until two consecutive samples agree, and an undecoded session holds a black frame, so black equals black and a confident 0 comes back. Every "graphic hidden" assertion passed for free; every "graphic visible" one flaked in a full-suite run.
- `composeCount` (#475) is the gate: it counts frames that LANDED in the session texture, so passing its pre-seek value proves the sampled frame was composed for `t`. Windows reported it; **Mac didn't**, and skipped the gate. Mac does now (`AppleVideoEngine.Tick`, where the pixels land), which also un-skipped the half of `video-compose-quantization.test.tsx` that had been Windows-only since #475.
- The `docs/verification-playbook.md` rule again: a value can be read *too early* as well as *too late*, and when the early reading equals the expected one, the test is decoration.

## What this needs that does not exist yet

Built for this, all landed (the Subgraph node and its port UI are separate work):

1. **A `video`-typed exportable primitive** (`js/src/nodes/io/clipMedia/`): a subgraph's audio input. Beside `color`, `image`, `boolean`, `number`, `text` (those with `getExportablePortInfo` in `js/src/nodes/io/`): an addition in `nodes/io/`, not a subgraph change, since the mechanism "lets future node domains (video, audio) register their own primitives without touching core board code" (`exportedPrimitives.ts`).
2. **A `signal`-typed exportable primitive** (`js/src/nodes/io/signal/`): a signal output, and a home for the channel NAME. Both get the capability-driven Export badge ([Every gesture needs its inverse](#every-gesture-needs-its-inverse-and-every-state-needs-to-be-visible)).
3. **Output port rename**, the naming UI (main `2bf595ba`): a port's label derives from the inner node's on every commit, and a rename on the wrapper writes through. Before, the slot copied the name once at creation, so "naming a channel is renaming the node" was two strings that happened to start equal: renaming Clip Audio and Narration inside a Speech Gate did nothing to the wrapper.

Pinned by `js/tests/signal-channel-rename.test.tsx`:

- Renaming the **Signal** node renames the channel, out to the picker and the producer chip; renaming **Clip Media** doesn't: only the signal OUTPUT's label is the channel name.
- The binding comes with the rename ([the transaction above](#renaming-a-channel-is-a-document-wide-transaction)); a clip whose subgraph is gone shows **`<old> (missing)`**, selected but inert, visible and clearable, not silently dead.
- **Every instance of a subgraph shows the same channel name** (one shared interior): clips that should publish *different* channels need Make Unique, not a rename, which per instance would quietly merge them.

## What is deliberately not here

- **No signal-typed native executor twins:** every new node is pure JS over arrays of seconds times tens, not pixels; the native work is the decode alone.
- **No streaming:** a channel is baked at its source; a live microphone is a different feature with a different shape.
- **No multi-channel bundles:** one channel per wire. Houdini's multi-channel CHOPs are a real convenience and a real complication: wire two (a subgraph with two signal outputs is two channels, most of what a bundle would give).
- **No signal output from a video clip yet:** nothing analyses a frame into a level.
- **`volume` is still not a bindable field:** it needs `volumeRamps`, a different lowering than `transformKeys`.
- **No per-frame audio decode, ever:** one decode per `(path, window, hz, mode)`.

## Known cost (not this feature)

Dropping a long audio source on a timeline was very slow, and looked like a signal problem; measured on this branch and on `main` at the same commit, identically:

| What | Number |
|---|---|
| Resting zoom of an EMPTY timeline | 400 px/s (the fit divides by `max(compDuration, 1)` and clamps to `MAX_PX_PER_SEC`) |
| A 3:00 clip landing into that zoom | 72,000 px wide |
| `WaveformBars` at that width | 36,000 Views, ~1.0 s per render |
| The same at 18,000 px | 9,000 Views, ~215 ms |

**Both halves FIXED on this branch** (`7aa7c60a`; it blocked any use of the feature):

- `WaveformBars` is culled to the visible window (as the filmstrip beside it always was), and the empty -> non-empty transition fits the view.
- After: 4 px/s, a 720 px clip, ~260 bars; the waveform layer's build with Oakhaven.mp3's real peaks: 20 ms -> 6 ms.
- #647 carries the numbers (closed when this branch merged, ae17a955).
