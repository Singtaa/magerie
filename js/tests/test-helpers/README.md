# Test Helpers

Shared mock factories for node execution tests. Eliminates duplication of mock context, GPU, and image input helpers across test files.

## Usage

```typescript
import { createMockContext, createMockGPU, createGPUImageInput, createCPUImageInput } from "./test-helpers"

// Basic execution context with defaults
const ctx = createMockContext()

// Override specific fields
const ctx2 = createMockContext({
    getInput: (id: string) => id === "in-image" ? myInput : null,
    gpu,
    isCancelled: () => true,
})

// GPU mock that records all calls (stateless; hasTexture always false)
const { gpu, calls, releasedTextures } = createMockGPU()

// Override specific GPU methods (e.g. simulate failure)
const { gpu: failGpu } = createMockGPU({
    applyTile: () => "",
} as unknown as Partial<GPUContext>)

// Stateful GPU mock for paint/composite tests that need real texture lifecycle
// (hasTexture tracks created/released ids, copyTexture inherits size, etc.)
import { createMockTextureGPU } from "./test-helpers"
const gpuMock = createMockTextureGPU()
gpuMock.addTexture("seed-id", 64, 64)
// ... exercise code under test ...
expect(gpuMock.releaseCalls).toContain("seed-id")
gpuMock.reset() // clears instrumentation arrays; textures stay registered

// Image inputs
const gpuInput = createGPUImageInput("tex-1", 64, 64)
const cpuInput = createCPUImageInput(32, 32)

// External state maps for stateful tests
import { mockGetState, mockSetState } from "./test-helpers"
const stateMap = new Map<string, unknown>()
stateMap.set("myKey", "initialValue")
const ctx3 = createMockContext({
    getState: mockGetState(stateMap),
    setState: mockSetState(stateMap),
})
```

## Exports

| Export | Purpose |
|--------|---------|
| `createMockContext` | Mock `ExecutionContext` with sensible defaults and overrides |
| `createMockGPU` | Stateless `GPUContext` mock that records all calls; `hasTexture` always returns false. Use when you only need to assert on method args |
| `createMockTextureGPU` | Stateful `GPUContext` mock with real texture-id lifecycle tracking; exposes typed instrumentation arrays (`retainCalls`, `releaseCalls`, `copyCalls`, `blendCalls`, `blankCalls`, `exportCalls`, `loadCalls`). Use when assertions depend on consistent create/use/release flows |
| `createGPUImageInput` | GPU-backed image `NodeOutput` |
| `createCPUImageInput` | CPU-backed image `NodeOutput` with zeroed pixel data |
| `mp4FrameCount` | How many frames an mp4's first track holds, from its sample table (no decode) |
| `delayPictureStart` | Rewrites a silent test clip so its picture starts a moment after the file does, as ffmpeg cuts do (#1514) |
| `mockGetState` | State getter backed by external `Map` |
| `mockSetState` | State setter backed by external `Map`; undefined or null deletes the key, as the engine does (also `createMockContext`'s `setState` / `setNodeState`) |
| `GPUCall` | Type for recorded GPU method calls |
| `MockTextureGPU`, `BlendCall`, `BlankCall`, `ExportCall` | Types for `createMockTextureGPU` |
| `testGraph()` | Board graph: `.node(id, type, { params, x, y, ... })` via `createGraphNode` (registry ports, defaults), `.connect("img.out-image", "blur.in-image")` (prefixed ids; throws on a missing port), `.build()`. Replaces local `makeNode` / `makeImageNode` / `makeGraph` / `connect` |
| `pipelineSyncTestOptions({ graphRef, pipe, dispatchGraphActionRef, docHandleRef, ...overrides })` | `useGraphPipelineSync` options: pipeline wired, app handlers no-ops |
| `requestRunsInParams(nodeId, params)` / `requestRunsInGraph(nodes)` | The person's Run for a JavaScript node whose test params mark `_runNonce`: the node arms only on a Run request, never on params (#1383) |
| `videoExportSource(compositions)` (`videoExportSource.ts`) | `useVideoExport`'s `getNodeOutput` and `pipeline` for a rig without one: each exporter's composition JSON, by node id, as its own `out-video` |
| `asGPUHandle(handle, what?)` / `asCPUHandle(handle, what?)` | Narrow an `ImageHandle`, or throw naming its kind |
| `actionLog<A>()` | `onAction` recorder: `push` (bound callback), `ofType("close")` (narrowed; unknown type = compile error), `all`, `clear()` |
| `writeTestVideo(path, rgba, { width, height, fps, frames })`, `solidFrame(w, h, rgb)` | Clip via the frame exporter: `frames` samples of one image; resolves to the path, throws naming the refusing step. Replaces local `writeSolidRed` / `writeVideo` |
| `execNode`, `wire`, `proxyNode`, `redVideo`, `redGreenVideo`, `newEngine`, `videoOut`, `pixelOf`, `FED_W` / `FED_H` / `FED_FPS` (`fedVideo.ts`) | A filter fed a video (#1060) on a real engine: a registry node with default params, a wire with prefixed ids, a Video Proxy over a written 2 s clip (solid red, or red and green halves), a node's video output (throws naming what it got), a frame's probe pixel as RGBA (a Mac session texture is BGRA) |
| `DragBoard`, `dragBoardState`, `buildPaintChain`, `recordChanges`, `dragParam`, `depth`, `shownBytes`, `freshBytes` (`dragBoard.tsx`) | A board dragged by the hand as the app wires it (usePipeline, the gesture fast lane, NodeGraph): each node's output changes timed, a param track dragged at 240 moves a second and let go as `DragEnd` says (over the track, outside the window, or no up), `dragBoardState.showGraph` to remount the board on another graph (a node gone under the hand), and the shown picture against a fresh engine's at the final parameters, byte for byte (#1314) |
| `withRepoClips`, `SHOWCASE_TEST_CLIP` (`showcaseClips.ts`) | fixtures/steam-showcase.mage with its Video Proxy nodes reading a repo clip, not the capture clips in a person's ~/Movies (#897) |
| `isWaiting(output)` (`waiting.ts`) | A node with nothing on an input it needs answers empty with the inputs it waits for, not an error (#1402, `js/src/nodes/_waiting.ts`) |
| `folderLink(target, at)` (`folderLink.ts`) | A link to a folder that every machine can make: a symbolic link, on Windows a junction (no Developer Mode) |
| `previewPixel` (`nodePreview.ts`) | A node preview's centre pixel, only once its Image draws: undefined while it shows its empty background (66,66,66), which a brightness check would take for a frame |
| `pillInk`, `isBalanced`, `differsFrom`, `PillInk` | Pill label-ink measurement (see "Pill ink" below) |
| `readMark`, `readCross`, `readTips`, `matchDarkness`, `markGap`, `markImageFromRGBA`, `GAP`, `TEXTURE_FLOOR`, `TOLERANCE` | The brush mark instrument (see "Mark instrument" below) |
| `probeScript`, `scriptJson`, `scriptEvents`, `readScript`, `guardRows`, `SCRIPT_FORMAT`, `CROSSING_TOLERANCE` | Stroke scripts for the Procreate rig, and reading both apps' marks of one (see "Stroke scripts" below) |
| `switchEdge`, `contrastRatio`, `SwitchEdge` | OFF Switch pill-edge contrast (see "Switch edge" below) |
| `nativeWheel`, `canSendNativeWheel` | One Windows mouse wheel notch (Shift optional) through the window procedure, so WindowsPointer's own wheel routing runs (Windows only) |
| `BAND_CLIP`, `BAND_BLACK`, `bandClip`, `bandDescriptor`, `bandFrameIn`, `bandScrubFrame` | Band-clip video fixture (see "Band clip" below) |
| `parkRecordingsFromDocument`, `ParkedRecordings` | Park timelapse recordings the way a document open does: each becomes its node's `timelapse-<nodeId>` asset in a fresh document, then `restoreTimelapseRecordings`. The app parks a recording only on an open/recovery or a #804 eviction (#821) |
| `roundTripDocument`, `documentRoundTripAvailable`, `RoundTripNode` | Save nodes through the real `.mage` path and reopen them (`createDocument`, save, `openDocument` with the registry, so `openDocumentCore` runs): what a node carries must come back the way the app reopens it. Gate with `describeIf(documentRoundTripAvailable(), ...)` |
| `freshGrainPath`, `failImageLoads`, `grainLoaded` | A brush grain that fails to load (#901): a path no other test has resolved (the resolver caches by path for the app's life), the next N loads of it failing as an unreadable file does, and a `settle` until it resolves again |
| `writeTestWav(path, seconds, { rate, amplitudeAt })` | A mono PCM16 WAV of a 300 Hz tone at a level per 50 ms, built from precomputed blocks (minutes of audio cost no per-sample loop); returns the path, throws naming it on a refused write. A test's own audio, never a person's file (#944) |
| `nativeEnvelope`, `nativePeaks`, `envelopeSamples` | The native audio reads, bounded by `settle`: the samples, `[]` for no audio track, `null` for a failed decode (#901). `envelopeSamples` throws on a failed decode, for tests that need the samples |
| `trackStillEncodes`, `StillEncodes`, `STILLS_CACHE` | Watch the Timeline stills hook's own exports (only those into its cache folder): `settled(n)` finishes, `failures()` names every encode that finished with no file, `unrecovered()` those no whole encode came after (what a test on the real encoder checks: Windows' H.264 encoder can drop a still's only frame under load and the hook encodes again), `describe()` for a settle's `diagnose`. Stubs `createFrameExport` / `finishFrameExport` until the test ends (#783, #895) |
| `mountProductionApp({ document?, windowSize?, settings? })`, `ProductionAppOptions`, `addNoiseNode()` | The real App as the binary boots it (`AppRoot`, no stand-ins, #922 H9): the launch file the test names or none, a window size, settings written to the sandboxed store first. `addNoiseNode` adds a Noise node through the Omni menu on the mounted App, as a person does, and resolves to its id |
| `fakeStillEncoder(n)` | The stills hook's encoder faked until the test ends, for tests that pin what the hook does with a finish: its first `n` colour finishes report no file, the rest write a placeholder, and none reaches the native encoder, so a real empty finish cannot land beside the planted ones (#895). Install before `trackStillEncodes` |

## Band clip (`bandClip.ts`)

`bandClip()` writes, once per process, a 2 s, 10 fps clip whose frame i is a
white band at x = 8i; `bandDescriptor(path, start?)` wraps it in a one-clip
composition, and `bandFrameIn(textureId)` names the frame a session texture
holds by where its band is (`BAND_BLACK` for none). For video tests that must
not trust a time the engine reports: on Apple the output echoes the time it
was asked for, whatever the buffer holds (#723). `bandScrubFrame(desc, t)` is
the expected frame for a time: what a paused scrub to t settles on in a warm
session on the same engine. Between two frames Mac shows at-or-before t and
Windows at-or-after (#687), so compare with it, never with a hardcoded index.
Used by `video-fresh-session.test.tsx`, `video-playback-clock.test.tsx` and `video-recorder-clock.test.tsx`.

## Pill ink (`pillInk.ts`)

`pillInk(testID)` measures where a pill's label ink sits inside its box, in
DEVICE pixels (`magerie.readDevicePixel`): `readPixel`'s whole logical points
see one device pixel in four at 2x and cannot resolve a 1-point offset.
`isBalanced(m)` is the keycap rule: room above and below within 1.5 device px
per point; `differsFrom(bg)` is the ink predicate. Used by `keycap-ink.test.tsx` and `keycap-ink-app.test.tsx`.

## Switch edge (`switchEdge.ts`)

`switchEdge(pillId)` samples an OFF Switch pill's outer ring against the ground
above it in device pixels and returns the WCAG `ratio` (1.4.11 asks 3:1);
`contrastRatio(a, b)` is the raw WCAG ratio. Used by `switch-off-track.test.tsx`,
`settings-page.test.tsx`, `flipbook-node.test.tsx`, `sl-uniform-controls.test.tsx`.

## ICC profiles (`iccProfile.ts`, not re-exported)

An ICC v2 / v4 matrix-TRC profile built byte by byte from published colorimetry
(`iccProfile(space)`), with the spaces the tests use (`SRGB`, `DISPLAY_P3`,
`ADOBE_RGB`, ROMM) and the sRGB / curve maths that read them back. No vendor
profile bytes are committed. Import from `./test-helpers/iccProfile`; used by
`import-wide-gamut.test.tsx` and `script-file-pixels.test.tsx`.

## Kernel parity (`kernelParity.ts`, not re-exported)

Old-vs-new harness for the single-source node-shader sweep: a kernel converted
to `defineFilterKernel` (`js/src/nodes/_kernel.ts`) must render byte-identical
pixels to the retired hand-written MSL / HLSL kept verbatim in the test.
`runKernelParityCases(dialect, cases)` (liveness-gated), plus `expectByteIdentical`,
`gradientInput`, `stripeInput`, `PARITY_W` / `PARITY_H`. Import from
`./test-helpers/kernelParity`; used by `kernel-sweep-{a,b,c}.test.tsx`.

## Dab-stream oracle (`dabOracle.ts`)

The file side of the #770 P0 oracle (`dab-oracle.test.tsx`): the native tap's record layout (`tapOn` / `tapOff` / `tapMark`, `TapOp`), the `.dabo` golden format (`encodeGolden` / `decodeGolden`), the byte-exact compare that names the event, batch, dab and field (`firstDivergence`), `withoutFrames` for the tick-rate comparison, and the record / verify / sentinel rules (`checkGolden`, `checkSentinel`, `DAB_ORACLE_FORMAT_VERSION`). Spec: docs/dab-oracle.md.

## Stroke player (`strokePlayer.tsx`)

The #770 P0 oracle's player, shared since the brush response probe became its second user. An `OracleCase` (nodes from `imageNode`, a brush, events from `stroke` / `withTicks` over a `bez` path with `hump` pressure or `penTimes` jitter) is played by `playCase` through a real usePainting on the case's own clock, stroke ids and frame queue: no machine read and no real frame, so a run is deterministic and works behind a locked screen. `playCase(c, { readback: true })` also reads back each Image node's active layer (`CaseRun.canvases`); the oracle leaves it off.

## Mark instrument (`markInstrument.ts`)

Reads one painted mark the same way whatever painted it (#962), so Magerie and Procreate compare at matched darkness rather than matched pressure. `readMark(image, region)` straightens the mark (each column shifted onto the lane's line, so a hand's wobble drops out) and returns darkness, fill (share of the core where ink covers the paper, darker than `GAP`), grain contrast and grain size (speckle size, 0 under `TEXTURE_FLOOR`), edge softness (80-20% fade on an edge-aligned profile) and edge roughness (the half-darkness edge's wander below the mark's width). `markImageFromRGBA` turns pixels into darkness (alpha on a clear layer, else 1 - luma). `matchDarkness(d, ladder)` interpolates a ladder of labelled readings to darkness `d`; `markGap(reference, other)` flags the measures past `TOLERANCE`. `readCross` reads an X's crossing against its arms and against two layers of them; `readTips` reads the body's ink missing at each end of a stroke, summed over two widths (a square end about 0.06 widths, a round cap 0.1, a taper of length L up to two widths about 0.41 L). Calibration and proofs: `mark-instrument.test.tsx`.

## Stroke scripts (`strokeScript.ts`)

One description of a set of strokes that two apps draw (#962): the v1 format agreed with the Procreate rig. `probeScript({ brush, size })` builds the brush probe's scenes (staircases of 1-5 strokes, scrubs, a pressure ladder, X's, ends), `scriptJson` writes it one stroke per line, `scriptEvents` plays it into the stroke player (with the rig's dwell), and `readScript(image, script)` reads every lane of either app's PNG, skipping reads within `FINGER_TAIL_PX` of a stroke's end, where a finger stroke may lay no ink. `guardRows(readings, reference?)` checks four complaints about #552's pencils against Procreate's own readings when given, else against stated thresholds (docs/brush-probe/README.md).


## Stroke engines (`strokeEngines.ts`)

#770 P3b-pre: every stroke coordinator behaviour test runs once per engine while the JS coordinator still ships as the `MAGERIE_STROKE_ENGINE=js` fallback. `forEachStrokeEngine(name, engine => ...)` is `describe("name [engine]", ...)` for each of `STROKE_ENGINES` (`js`, `native`), and `coordinatorOn(engine, onDab, onBeforeRestamp?, clock?)` builds the coordinator with the app's own `createStrokeCoordinator`, puts the switch back at once, and throws if the build gave the other engine. A case green on one engine and red on the other is a finding about the port. P3b drops the `js` row (docs/native-stroke-engine.md).

`madeDummy.ts`: `madeDummy()` is a made target dummy for the Scene editor's cast test, our own design from mesh ops (`buildDummy(id)` builds it into a mesh you hold): a padded cloth torso, head and stubby arms on a wooden post and base, 1.8 m tall on y = 0, facing +z, two slots (Wood, Cloth) in mid values; root, spine, chest (the impact socket, `DUMMY_CHEST`, 1.3 m) and head, weighted; clips "Idle" (still, 1 s, looping) and "Hit" (12 frames at 30 fps, rocks back and settles, an "impact" mark at 0). Pinned by `scene-dummy.test.tsx`.

`foreignGlb.ts`: `foreignGlb(bytes)` is our own .glb as another tool hands it over, the `magerie` extras (faces and welds) dropped, so a test of an imported, triangulated model starts from triangles.

`scriptWorld.ts`: `world()` is a run_script world for a build script's tests (a real pipeline engine behind the MCP server, the app's graph edits and undo, embedded assets in memory); `w.run(source, { dir })` runs a script and `ok(reply)` is its value, the test failing on its error; `within(world(), w => ...)` disposes the engine after. Used by `script-texture-ops.test.tsx` and `script-picture-checks.test.tsx`.

`voiceEngine.ts`: `voiceEngine()` is the speech engine as a test speaks through it, with no mic and a clock of its own that runs only as it is told: `say(words, quiet)` is a whole hold of the talk key, `down()` / `speak()` / `up()` its parts. Used by the `voice-talk*` suites.

`realSpeech.ts`: `REAL_SPEECH` says whether this machine can hear a wav: the Mac's engine, or Windows' with its model in `MAGERIE_SPEECH_CHECK`; `useRealSpeech()` comes first in each such test.
