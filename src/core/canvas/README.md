# Canvas (native)

Native canvas model: per-Image-node brush engines, layer textures, paint history, selection-mask binding. Composited output reaches renderer / pipeline as GPU texture ids.

**Status: N0–N6 shipped (#137 closed); native `NativeStrokeSession` is the production paint path.**

- Stroke-layer composite: dabs paint to a per-stroke transparent texture (Smudge: canvas copy); CommitStroke composites onto the active layer with the brush's blend mode + per-stroke opacity.
- End-to-end: AlphaLock restore, wet-blur, wetEdges/burntEdges, native wet path (Pull / Wet Mix Blur; see "Wet path" below), Smudge (BrushSmudge primitive, carried prevX/prevY), Erase blend mode.

## Why The Model Lives Native

**Canvas model (brush state, layer textures, paint history, lasso selection state) is gesture-rate, cross-canvas, on the path to real-time domains.**

- Cross-canvas: a lasso spans many Image nodes; V-drag moves pixels between them.
- Real-time domains: audio, video.
- Every comparable app keeps this layer in C++ (or equivalent AOT-compiled language), exposed to UI / scripting as a binding: Krita's `KisDocument`, Photoshop's C++ DOM, Blender's DNA/RNA, Houdini's HDK / `OP_Network`, Substance's runtime, Ableton's song model, Figma's C++/Wasm document.
- Pre-migration Magerie (model in JS, renderer in C++) was closest to Photopea: only app at comparable scope shipping the model in a scripting VM (its author writes intentionally non-idiomatic JS to fight GC).
- Three phases of a JS-side `CanvasContext` (original A/B/C in `js/src/canvas/`) showed empirically why that doesn't scale:
  - React's reactive model doesn't fit gesture-rate state.
  - Publish/relay code fought the framework every step.
  - Nothing in NodeGraph could be reduced: entanglement is structural, not extractable.
- C++ canvas model = proper architecture for the project's scope. Cost acknowledged; scope committed.

## Migration Plan

| Phase | Move | Status |
|-------|------|--------|
| **N0** | Design draft: `Canvas.h` + `magerie.canvas.*` binding shape | ✅ |
| **N1** | Native `Canvas` lifecycle + per-(node, layer) texture state; replaces per-(nodeId, layerId) entries in `brushEnginesRef`; JS-side `BrushEngine` becomes a thin proxy (eventually) | ✅ |
| **N2a** | Round-brush BeginStroke / Dab / CommitStroke / CancelStroke, snapshot-for-cancel | ✅ |
| **N2b** | Brush shape textures: `BrushStampTextured` path; rotation parameter | ✅ |
| **N2c-essentials** | Hardness, renderingMode, grain, alphaLock snapshot lifecycle plumbed through the dab call | ✅ |
| **N2c-advanced** | Stroke-layer composite, alphaLock proper restore, wet-blur, wetEdges, burntEdges, pull, Smudge, Erase blend mode | ✅ |
| **N2d-skeleton** | `js/src/canvas/nativePainting.ts`: `NativeStrokeSession` wrapper, `BrushEngine`-shaped surface; tests pin the swap path | ✅ |
| **N2d-full** | usePainting holds `Map<nodeId, NativeStrokeSession>`; per-dab `session.dab(...)`; ImageNode renders `session.compositeTextureId` | ✅ (#137 closed) |
| **N3** | Native layer state: `LayerProps`, addLayer / removeLayer / moveLayer / setLayerProps bindings | ✅ |
| **N4** | Native paint history: per-Canvas undo/redo stack + bindings | ✅ (#138) |
| **N5a** | Cross-canvas pixel ops: clone (layer duplicate), transfer (V-drag) | ✅ (#139, partial) |
| **N5b** | Native lasso state (`LassoState`), `magerie.lasso.state.*` bindings | ✅ (#139 + #140) |
| **N6** | Persistence pass-through into BlobStore (removed with no caller, #1101) | ✅ |

Phase notes:

- **N2c-advanced.**
  - pull: since 2026-09-04 the native `BrushStampWet` path; original CPU-buffer version gone.
  - Smudge: BrushSmudge primitive.
  - Wet-mix opacity math (dilution / charge / wetnessJitter) stays JS-side in `StrokeCoordinator` (dynamics-math boundary).
- **N2d-full.**
  - Dispose parks sessions in a zombie pool; undo-delete restores them intact. Now the paint-session directory, `js/src/canvas/paintSessionDirectory.ts`: `DELETED_NODE_UNDO_DEPTH` zombies per document (#820).
  - JS `BrushEngine` since deleted; `useNativeCanvasPaint*` flags retired under #147 R4, scrubbed from settings on load.
  - Lesson kept: double-stamping JS + native gave blotchy AA edges (premultiplied overlay pixels double-composited onto base pixels already mixing stroke+white).
- **N3.**
  - Production wiring: `syncNativeLayersForNode` in usePainting mirrors JS-side `node.params.layers` onto the native session whenever NodeGraph's `handleLayerAction` fires.
  - Lazy catch-up on first paint populates pre-existing layers.
- **N4.**
  - No step cap; the history tiers' shared budget bounds it (see "Paint history tiers", #766).
  - New commits clear redo stack. Mid-stroke undo refused.
  - Bindings: `handle.undo()` / `handle.redo()` / `handle.historyCursor()` / `handle.historySize()` / `handle.clearHistory()`.
- **N5a.** `magerie.canvas.clonePixels(srcCanvas, srcLayer, dstCanvas, dstLayer)`: layer duplicate; pushes the undo entry itself.
- **N5b.**
  - `LassoState`: ops list, version counter, clipPolygons, per-(canvas, version, transform) mask cache, one mask per canvas (#820).
  - Production wiring, flag-gated: two NodeGraph useEffects mirror `lassoSelection` (clear + applyOps; an inversion is ops, #244) AND `lassoClipPolygons` (`setClipPolygons`, native-side dedupe).
  - Consumer `usePainting.getOrBuildLassoMask`: flag on + no node rotation + native session exists -> `magerie.lasso.state.maskForCanvas` (native rasterizer + cached texture) instead of JS `buildBrushClipMask` + `createMaskTexture`. JS fallback for rotated nodes or pre-session calls.
- **N6.** Documents save layers as PNG assets; paint history is not saved (#1101).

After N6: NodeGraph.tsx owns graph topology, viewport, design tools, OmniMenu, event routing (view/orchestration). Canvas-shaped mass moves here.

## API Boundaries (locked in N2)

**Native↔JS contract, split by responsibility.**

- **JS owns input → Dab interpolation.** `StrokeCoordinator` turns pointer events into a stream of `Dab { x, y, radius, opacity, rotation }`, folding pressure dynamics, jitter, scatter, falloff, flow into per-dab values. No dynamics math crosses the boundary.
- **Native owns Dab → Pixels + state.** `Canvas::Dab(DabOpts)` = the unit of GPU work: one round (`BrushStamp`) or textured (`BrushStampTextured`) primitive per call. Also native: snapshot-for-cancel, selection-mask binding, eventual history retention (N4).
- **Per-stroke settings flow in once at `beginStroke`** as `StrokeOpts`, immutable for the stroke. Per-dab variation: `DabOpts`.
- **`brushShapeTextureId` empty = round brush, set = textured stamp.** No separate API; same `Dab()` picks the primitive from opts.
- **`BeginDabBatch()` / `EndDabBatch()` bracket a run of `Dab()` calls** (#248).
  - Common-path dabs accumulate, flush as ONE `BrushStampBatch` + ONE composite at `EndDabBatch()`.
  - Smudge and pull dabs still stamp at once.
  - Used by the catch-up restamp tick.
- **JS owns the per-layer pixel transform for a dimension change; native owns install + dimensions + undo.**
  - `Canvas::ResizeCanvas(newW, newH, replacements)` (bound as `canvasHandle.resizeCanvas`): replaces canvas dimensions + every layer's texture in one undoable step (#333).
  - Caller makes one new-size texture per layer with existing GPU primitives (`resizeTexture` resize, `cropExtendTexture` crop, `rotateTexture90` rotate), hands them in.
  - Canvas retains them, swaps each layer, records a compound resize history entry: `undo()` restores size and pixels.
  - Single source of truth for an Image node's size: `getImageNodeDisplaySize` reads native canvas dims first, ahead of the `canvasWidth`/`canvasHeight` params.
  - Limitation: resize history entries aren't serialized. Saving a `.mage` whose paint history has a resize drops the in-session undo history (canvas itself reloads at correct current dimensions). Cross-resize undo across reload: tracked follow-up.

5-arg `canvas.dab(x, y, radius, opacity, rotation)` deliberately matches `stampDabDirect` of the retired (now deleted) JS `BrushEngine`; `NativeStrokeSession` in `js/src/canvas/nativePainting.ts` keeps that shape.

## Module Shape

- **`Canvas.h`**: public class declaration + sub-types (`LayerProps`, `StrokeOpts`, `DabOpts`, `StrokeResult`, `BlendMode`). PIMPL'd implementation.
- **`Canvas.cpp`**: implementation. `CanvasImpl.h` holds `CanvasImpl` (per-layer texture state, current stroke state, history stack) and the composite input builder, for Canvas.cpp and the feature files beside it only.
- **`CanvasOutput.cpp`**: `LiveRevision` (moves on each change to the composite) and `OutputTextureId` (the visible layers without guides, built when asked), what a 3D view draws during a stroke.
- **`CanvasStrokeLayer.cpp`**: `SetStrokeLayer` / `StrokeLayerTextureId`, the in-flight stroke buffer taken whole from elsewhere (a stroke on a 3D model, projected from a screen canvas into the picture; `js/src/mesh-paint`).
  - Layer state (N3), stroke composite (N2c-advanced), undo/redo stack (N4) all inline here; planned `Layer.cpp` / `Stroke.cpp` / `History.cpp` split-outs never became necessary.
- **`StrokeModes.h`**: the stroke-mode predicates, header-only: which strokes are wet, which modes' dabs read their neighbours (one dispatch at a time, painted in place, never batched; `kModeDabAccess` declares it per `BlendMode`), and where the Pixel brush's tip applies (`PixelTip`).
- **`PixelStepper.h`**: the Pixel brush's dab path, header-only: snaps a stroke's dabs to whole pixels and walks the grid between them, for `Canvas::Dab` and `Canvas::RenderDabs` (docs/brush-pixel.md).
- **`CanvasRegistry.{h,cpp}`**: `CanvasRegistry` (its own header since #926 A14, so a file that uses one `Canvas` does not compile it), owned by `App`. Subgraph-instance redirect map (`instanceOf` semantics); `ClonePixels`; task-queue attach/detach.
- **`LassoState.{h,cpp}`** (N5): native lasso state (ops list, inverted flag, version counter, clip polygons, per-canvas mask cache); owned by App alongside `CanvasRegistry`. Rasterization: `src/core/lasso/LassoMask`.
- **`CanvasRecorder.{h,cpp}`** / **`CanvasTextureOps.{h,cpp}`**: timelapse log + shared capture/restore recipes (see "Timelapse recording"). `CanvasRecorderMirror.cpp`: the mirror (the recording's last frame on the CPU, written on the encode workers, #1141) and its tile hashes; `CanvasRecorderInternal.h`: what the two files share, for them only.
- **`HistoryStore.{h,cpp}`**: paint history tiers shared by every canvas, lossless codec, session spill file (see "Paint history tiers").
- **`TimelapseSegments.{h,cpp}`**: folder of sealed, content-addressed timelapse segments (see "Timelapse recording").
- **`TimelapseShed.{h,cpp}`**: regions of captures shed at the capture memory ceiling, which a later capture covers (#921).
  - One per `CanvasRegistry`, so per window (`TimelapseSegmentFolder()`): each macOS window has its own session instance; its recovery reads `<its instance>/timelapse`.
  - Why: a process-wide folder sent a window's segments to whichever window opened last (golden `--crash` D).
  - `Shared()`: default for a recorder no registry owns.
- **`ContentFolder.{h,cpp}`**: folder of immutable files named by the SHA-256 of their bytes, written atomically, readable across every folder the process has used.
  - Two instances: timelapse segments (inside `TimelapseSegments`); autosave layer files, `CanvasRegistry::LayerFiles()`, one per window since each window's session is its own instance (`<instance>/layers/<sha>.png`, #778, docs/archive/design/layer-references-design.md).
  - `CanvasRegistry::WriteLayerFile`: hashes + writes a layer PNG on the task queue.
  - `WriteLayerFileFromTexture`: from a texture, readback async (#317).
  - `EncodePngFromTexture`: same readback + encode, PNG handed back via `TakePngResult` (#843). For an evicted flipbook's frames and a clipboard copy past its GPU budget.
  - `WaitPngResult`: waits for one. Collects every PNG readback still on the GPU first, takes the worker's bytes from the job's slot, runs no completions (#894).
  - `NoteArchiveLayerFiles`: records which files each autosave archive names (the sweep's index).
  - `ImportLayerFiles`: recovery's half. Turns an archive's `canvasDataRef` assets (each a file's SHA-256) back into `canvasData`, bytes checked against the hash.
  - `ImportTimelapseManifests`: same for `timelapseRef` (a parked manifest, `<instance>/timelapse/<sha>.tlman`) into `timelapse`. A missing or damaged file drops that recording, counted for the Restore's notice.
- **`DabTileBins.h`**: header-only tile binning for the fused dab-stamp batch (#767), both renderers. A dab batch = one dispatch; which brush modes may batch = per-mode `kModeDabAccess` declaration in `Canvas.cpp`. Spec: [docs/brush-stamp-batch.md](../../../docs/brush-stamp-batch.md).
- **`DabStreamTap.h`**: test-only tap on the stroke API for the dab-stream oracle (#770 P0).
  - While on, every `BeginStroke` / `Dab` / batch / commit / cancel / `RenderDabs` / selection-mask call appends to one ordered list (`magerie.canvas._dabTap`, `_dabTapMark`, `_dabTapTake`).
  - Off by default, one branch per entry point. Spec: docs/dab-oracle.md.
- **`bindings/CanvasBindings.cpp`** (in `src/core/scripting/bindings/`): exposes `magerie.canvas.*` to JS, `BlobStoreBindings.cpp` style.

## Cross-Cutting

- **Lasso runtime (N5).** `LassoState` lives here: lasso state is canvas-side, not graph-side. World-space selection shared across Canvases; per canvas a clipped, cached mask via `magerie.lasso.state.maskForCanvas` (rasterizer in `src/core/lasso/`).
- **Renderer / IRenderer.** Borrowed by reference. Canvas owns no renderer; issues GPU commands through the `TextureRegistry` wrapper around it.
- **BlobStore.** Borrowed for serialization. Canvas writes/reads asset records under a caller-provided prefix.
- **`magerie.canvas.*` binding.** Modeled on `BlobStoreBindings.cpp`: `create` returns an opaque handle; per-canvas operations are its methods.

## Design Decisions (resolved during N0 review)

1. **Cross-canvas state ownership: separate `LassoState` native object, owned by `App` alongside `CanvasRegistry`.**
   - Lasso state is genuinely cross-canvas (a `Selection` spans multiple Image nodes; mask is world-space), own lifecycle distinct from any one Canvas.
   - Inside `CanvasRegistry` couples two concerns; a global App member keeps both clean.
   - `Canvas` instances reference the active lasso state via a non-owning pointer set by `SetSelectionMask`.
2. **Canvas handles survive JS hot reload.**
   - Same invariant as the texture-id pattern: native registry outlives the QuickJS VM; handles from a saved document or persisted across reload stay valid until explicitly `release()`d.
   - JS bindings re-resolve handles by string id on each VM startup.
3. **Cross-canvas pixel transfer: native-orchestrated.**
   - V-drag (between Image nodes) and lasso transform commit hit both source and destination canvases: texture mutation, undo entry, layer-changed callback.
   - Caller-driven raw `gpu.blitTextureAffine` skips the model's bookkeeping: history and callbacks inconsistent.
   - Shape: `CanvasRegistry::ClonePixels(...)` issues the same GPU primitives internally. Identical performance; atomically records history on both sides, fires layer-changed events. GPU perf kept, model coherence added.
4. **Threading: main-thread dab dispatch for now.**
   - D2D strictly single-threaded; Metal allows concurrent command-buffer creation but submission still serializes.
   - Worker-thread dab loop forces a handoff back to main for submission; shared-mutable state (selection mask, layer texture, brush state) needs synchronization that doesn't pay off in stroke latency.
   - Matches Procreate / Photoshop / Krita: none use a worker thread for paint dispatch; their async paths are audio and async I/O (already main-thread-callbacked via TaskQueue).
   - `dab()` API doesn't preclude async later if profiling shows it helps. Today: N1–N4 in one threading model; revisit when audio tracks (#415) need it.
5. **Subgraph-instance canvases share state via `instanceOf` redirect.**
   - Matches existing JS semantics: every Image-node `instanceOf` reference resolves to the same underlying `Canvas`.
   - At `CanvasRegistry::Get(id)`: instance ids redirect to the source canvas before the registry returns a handle. No special per-instance state.

## N2c-advanced Composite Pattern

**Dabs paint to a per-stroke `strokeLayer` texture; CommitStroke composites it onto the active layer with the brush's actual blend mode + per-stroke opacity.**

- **Dab time**: `BrushStamp(strokeLayer, ..., blendMode=2 /* stroke-layer */, renderingMode)`. Stroke-layer kernel branches on `renderingMode`: Glaze (max-alpha) vs Blending (Porter-Duff). Brush BlendMode NOT applied here.
- **CommitStroke order**:
  1. Wet-blur (if `opts.wetBlur > 0`): `BlurTexture(layer, sigma=5+wetBlur*40)` before the composite. Skipped for Smudge.
  2. Edge effects on the strokeLayer: `ApplyWetEdges(strokeLayer, wetEdges)` (dried-wash outline, distance-to-boundary; see docs/archive/design/wet-mix-design.md), then `ApplyBurntEdges(strokeLayer, burntEdges, burntEdgesBlendMode)`.
     - Wet Edges renders LIVE over a dab-region window: BeginStroke allocates `edgesPreview` when `wetEdges > 0` on a composite stroke; `LivePreviewComposite` runs `ApplyWetEdgesRegion(strokeLayer -> edgesPreview)` over the dab footprint plus the outline's ~9 px reach (`LiveEdgesMargin`), compositing the outlined copy. Refresh + timelapse cover the same widened region.
     - Burnt Edges and Wash Blur stay LIFT-ONLY (applied at commit by ApplyStrokeEffects). Why: non-local, far-reaching; live versions produced display artifacts a readback harness could not reproduce (see docs/archive/design/wet-mix-design.md).
     - Accepted trade: a wet/burnt stroke darkens slightly at commit, for a stable live outline.
  3. Composite: `BlendTexturesRegion(layer, base, strokeLayer, BlendModeToCompositeInt(opts.blendMode), opts.opacity, rect)`. `base` = pre-stroke snapshot (wet path: the dragged copy; for wet-blur, mixed with the blurred base under the stroke's alpha). Smudge / Clone / Heal: the strokeLayer (modified canvas-copy) replaces the layer in place over the rect.
  4. AlphaLock restore (if `opts.alphaLock`): `BlendTexturesMasked(layer, ..., maskMode=1)` keeps the layer's colour with the snapshot's alpha, replacing the layer over the rect: painted alpha clamps to where the layer was originally opaque.
  - **The rect is the stroke's padded bounds**: pad 16 when the mode reads a neighbourhood or carries edge effects, else 4; same rect the undo crop keeps.
    - Cached composite refreshed over the same rect (a dirty cache stays dirty for the next full read).
    - Why safe: outside the bounds a write would only restore what is there. Every mode writes inside its dab footprints; `ClearStrokeLayer` wipes the live preview of removed ink.
    - Effects themselves (steps 1-2, the masks) still run over the whole canvas. `RenderDabs` (offscreen) commits the whole canvas.
    - `paint-commit-bounds.test.tsx` holds layer + composite byte-exact against the whole-canvas commit (`setFullCommitForTests`) for every mode.
- **CancelStroke** drops the strokeLayer; layer texture never touched.
- **Smudge**: `BrushSmudge` with carried `(prevX, prevY)` per CanvasImpl. First dab uses `(x, y)` itself (no-op kernel); later dabs read the carried position. Strength = `opts.opacity` (Strength slider).

### Wet path

**`IsWetStroke`: `opts.pull > 0 || opts.wetMixBlur > 0` on a painting blend mode.**

Buffers:

- One `WetStrokeBuffers` set: allocated whole by `AllocWetStrokeBuffers`, released whole by `ReleaseWetStrokeBuffers` from commit, cancel, the layer-removed path, the destructor. Why: four hand-kept lists had drifted (a cancelled wet stroke leaked its three tap snapshots; a canvas released mid-stroke, all of it).
- `strokeLayer`: the ordinary transparent 16F one; takes the DEPOSIT (alpha = coverage).
- `wetBase`: 16F COPY of the layer (`AllocLayerCopyF16`); drag and soften modify it in place (the dragged canvas).
- `wetPickup`: dab-sized 16F buffer travelling with the dab, holds the PICKED-UP paint. Cleared at stroke start, then loaded FULLY by the first dab (see #668 below).
- `pickupRef`: beside it, its opaque-reference load (#682).

Per dab: one `BrushStampWet` dispatch (`StampWetDab`):

1. Soften both.
2. Displace the buffer by the fresh-paint rate, stamp it onto `wetBase` (the drag; deposit thins by the same amount).
3. Deposit into `strokeLayer` under the coverage rules: brush colour taken up toward the buffer's average by how loaded it is, mixed wet-into-wet with the pixel under it.
4. Pick up the pre-dab composite into the buffer.

- Fresh paint reaches the canvas only via the deposit: brush Opacity and the Glaze cap still bound a wet stroke.
- Spacing-invariant: `StampWetDab` derives per-dab rates (`fresh` / `pickup` / `stampStrength`) from the distance to the previous dab (`smudgePrev*`). Why: a per-dab-offset drag (the Smudge kernel's model) decays within two dab spacings, invisible at Paint's 0.02 spacing.
- Live preview + commit = the ORDINARY composite with `wetBase` as base instead of `preStrokeSnapshot` (blend mode, opacity, edges, alpha lock all apply). Wash blur taken from `wetBase` at commit, since it changed during the stroke.
- Wet dabs are path-dependent (`PathDependent`): skip dab batching like the retouch modes.
- Per-dab terms (`DabOpts::wetPull / wetDeposit / wetBlurRadius`) come from JS (`resolveWetMix`). Legacy 6-arg `dab()` callers get the stroke's pull, full deposit, blur from `wetMixBlur`.

**#668, the drag and the buffer's alpha.**

- Buffer alpha = bristle LOAD of picked-up paint, not coverage under the brush. `fresh` scales the buffer down every dab: on a fully opaque layer it settles near 0.56, not 1.
- Bug: the drag lerped `wetBase` straight toward it, dragging that shortfall on as transparency: alpha thinned across a stroke's whole INTERIOR (about 210 of 255), not just edges, on a layer with no transparency to pull.
- Fix, two halves, both needed:
  - `StampWetDab` primes the buffer: first dab loads fully.
  - `BrushStampWet` rescales the value it reads by the load a fully opaque canvas would leave under that dab's own rates (`keep take / (1 - keep (1 - take))`, `keep = 1 - fresh`), recovering the coverage actually sampled.
- Dry brush: `fresh = 0`, scale exactly 1, drag unchanged. Pull still eats an edge wherever the transparency it drags is real.

**#682, the rates do not hold still.**

- #668's closed-form steady state holds only while `fresh` and `pickup` stay constant. They move every dab:
  - Wetness Jitter offsets each dab's pull, clamped at 0. Watercolor's 0.0875 pull hit 0 on 11-25% of dabs; a pull-0 dab took the not-pulling branch (`fresh = 1`), emptying the bristles mid-stroke.
  - Dab size moves `travel` and the falloff each buffer texel sees under pressure.
- Both left the buffer off the state it was divided by: measured 250/255 on an opaque layer.
- Two changes:
  - `StampWetDab` takes the buffer's rates from the STROKE's pull, only drag strength from the jittered per-dab one: a clamped dab drags nothing, bristles keep their load.
  - `BrushStampWet` divides by `pickupRef` instead of the closed form: same decay and take with sampled coverage fixed at 1, i.e. the load a fully opaque canvas would have left under the actual history of rates.
- Result: `pickup / pickupRef` = exactly the sampled paint, whatever the rates did; a texel that picked nothing up drags nothing.
- Priming stays, as the look it was tuned against. Design record: docs/archive/design/wet-mix-design.md.

### Wet-mix dynamics math stays JS-side

- `dilution`, `charge`, `wetnessJitter`, blur jitter: pure per-dab maths, owned JS-side by `StrokeCoordinator` + `resolveWetMix` (dynamics-math boundary).
- WET stroke: results go native as the three `DabOpts` wet terms. DRY stroke: `deposit` folds into dab opacity (`applyWetMix`).
- Native reads only the two stroke-level switches (`pull`, `wetMixBlur`) to pick the path. Boundary stays narrow.

## Paint history tiers (#766)

**Paint undo keeps every step of a session; no step count.**

- Entry = pre-edit pixels of what the edit touched: a bbox crop, or for a long stroke an atlas of the 128 px tiles its dabs reached.
- `CanvasRegistry` owns one `HistoryStore` for every canvas: one budget, three tiers, least recently used first across canvases (process-wide use stamp, set at push and whenever an entry is undone, redone or brought back).

| Tier | Holds | Undo from it |
|------|-------|--------------|
| GPU (256 MB) | the newest entries, as textures | a blit |
| memory (256 MB) | read back, lossless WebP (`exact`, so premultiplied RGBA round-trips byte for byte), encoded on history's own worker lane | decode + upload, ~1 ms for a typical 4096^2 stroke |
| disk (4 GB, at most 1/4 of the volume's space) | the encoded bytes in 256 MB segment files under `<temp>/magerie-history/<pid>` | read + decode, ~1 ms typical, ~160 ms for a whole-canvas entry |

- Past the disk budget the oldest undo steps drop (one always survives), counted in `HistoryDroppedForMemory`; JS ledger drops the same steps; History popover says so.
- Measured at 4096^2: 2.1 MB per typical stroke on the GPU, 0.4 MB encoded (5.5x); whole-canvas edit 64 MB / 9.5 MB.
- **How an entry leaves the GPU (#920).** Off the main thread.
  - Push (`HistoryStore::AfterPush`) queues a GPU copy of each entry past the GPU budget (`IRenderer::BeginReadback`). Entry keeps its texture until the copy lands: an undo meanwhile is still a blit, and the copy then lands for nobody.
  - Landed copy's staging memory = the entry's pixels until history's own worker lane (`App::_historyLane`, also writes the spill file) encodes them. Image loads on the shared `TaskQueue` never wait behind it.
  - Copies stop while 64 MB is on its way to an encode.
  - Push also lands what the lane finished: a burst with no frames between strokes keeps moving.
  - Hard bound: past twice the GPU budget (a script outrunning the lane's encoders) the push waits for the lane, counted.
  - Before #920: that push read every entry back and encoded on the main thread once the shared queue was 64 MB behind. 1.25 s in one commit at 4096^2 on the Mac, 2.4 s on Windows.
- **When it runs.** `App::Update` calls `DrainHistoryTiers` once a frame while no canvas has a stroke in flight: lands finished copies, then takes one step (copy, spill or drop). An entry the renderer cannot copy is read back there, never in a commit.
- **Use brings an entry back.**
  - Undo / redo pull a stored entry back to the GPU (`EnsureResident`); a seek over a stored entry steps serially.
  - `RenderHistoryFrame` uploads a transient copy, leaves the entry where it is.
  - Entry whose pixels can't be read back takes the older (undo) or newer (redo) side of its stack with it, counted: nothing restores onto the wrong state.
- **Files.** Ranges freed as entries go; closed segment with nothing live deleted; folder goes with the registry; a crashed process's folder pruned the next time any process spills (`ProcessCacheDir`).
- **Tests.**
  - `magerie.canvas.historyTiers()` / `setHistoryBudgets()` / `settleHistory()`; the test runner's suite globals (`js/tests/framework/suite-globals.ts`) restore the budgets.
  - `js/tests/paint-history-tiers.test.tsx`: byte-for-byte undo through every tier, drop order, file accounting, LRU.
  - `js/tests/paint-history-burst.test.tsx`: a burst reads back and encodes nothing on the main thread (`countHistoryWorkForTests`); undo around a copy in flight; image loads don't wait for history.

## History frames and the history walk (#458, #766 P2-3)

**`RenderHistoryFrame(k)` composites the canvas as at state `k` without moving anything.**

- Copies touched layers into scratch, replays every entry between cursor and `k` into them (the serial Undo / Redo restore, `RestoreEntryInto`).
- One state cheap; every state in order not: ~depth^2 / 2 restores, and an off-GPU entry is decoded + uploaded again on every replay (2048^2: depth 100 in 1.1 s, depth 300 in 60 s).
- Timelapse bake from undo history renders every state in order, so it uses the **history walk** instead:
  - `BeginHistoryWalk()` replays the undo stack ONCE, cursor down to state 0. Before each restore, captures what it overwrites as a patch in the entry's own shape (`CaptureEntryShapeAt`, the code Undo uses for its redo entry). A resize step keeps the whole reconstruction it leaves (moved, not copied).
  - `HistoryWalkFrame(k)` (k non-decreasing) climbs: one patch per state below the cursor, one redo entry per state above, then the same composite as `RenderHistoryFrame` (`CompositeHistoryScratch`) into a walk-owned texture. Same pixels byte for byte; O(depth) restores for the whole bake.
  - Patches are GPU textures, except (read back + encoded, lossless WebP, like a demoted entry): the patch of an entry the tiers moved off the GPU; every patch past the walk's 64 MB GPU cap (`kHistoryWalkGpuPatchBytes`). Why the cap: otherwise patches copy the whole GPU tier for the length of a bake.
  - Walk never moves an entry between tiers.
  - Freed by `EndHistoryWalk()`, any history mutation (push, undo, redo, seek, clear, discard, drop), the canvas's destructor.
  - A frame request after the stacks or a live layer changed returns "" (and ends the walk); so does an earlier target. Caller then renders that state with `RenderHistoryFrame`.
- **Tests.** `js/tests/history-walk.test.tsx` (every state byte for byte against `RenderHistoryFrame` over tiled / whole-layer / disk / memory / resize / redo entries; read-only via `historyFingerprintForTests`; a depth-ratio pin); bake test in `timelapse-bake-e2e.test.tsx`.

## Timelapse recording (#458 Phase 2 / #461)

**`CanvasRecorder.{h,cpp}`: append-only, composite-space event log covering the WHOLE session** (the undo stack drops its oldest steps past the history budget).

- Every pixel-visible mutation captures a bbox patch of the freshly-composited canvas, PNG-compressed to CPU bytes (`EncodeRGBAToPng`).
- Replay: one scratch texture receiving exact-replace patches (`RenderTimelapseFrame`).
- Encode on a `TaskQueue` worker (#492 item 2), one encode in flight at a time: log stays ordered by construction. Flush boundaries wait for it.
- Readback async too (#766): crop queues its GPU copy at once (`IRenderer::BeginReadback`), per-frame drain polls without waiting, worker encodes straight from staging memory. Frame after a stroke commit no longer waits for the GPU (21-37 ms at 4096^2 on Windows before).
- At most 64 MB of readbacks in flight; past that a crop waits, on the GPU, in the FIFO. A readback the GPU fails makes the next event a full-canvas Bridge.
- While any capture is on its way, `CanvasRegistry::HasPendingTimelapseWork()` is true: the app must keep ticking (the display link's wants-frames predicate reads it).
- `CanvasRegistry` borrows the queue from `App`, hands it back via `DetachTaskQueue()` before the queue is destroyed.
- Layer filters run in the pipeline; output reaches the canvas as a retained per-layer texture (`SetLayerFilterTexture`, #766), so the composite shows what the person sees.
  - Mutation on a layer whose filter output is behind its pixels is HELD (kind, rect, stamp, in log order); captured once the output lands, at the next mutation's entry, at a flush, or after `kMaxHoldMs`.
  - Filter add, edit or remove records one coalesced LayerOp.
- Recording opt-in per canvas (`StartTimelapseRecording`): JS paint-session layer arms Image-node sessions; scratch canvases never pay.

**Hook contract - every new pixel-mutating op MUST follow it** (the SeekHistory fast path missed it once, #461 review):

1. Call `EnsureTimelapseBase()` at the op's ENTRY (pre-mutation pixels). Also materializes a pending deferred layer-op patch: pass `materializePending=false` only from interim layer-prop ticks.
2. Call `RecordTimelapseMutation(kind, bbox)` after the mutation. Ops funneling through `PushPaintHistoryEntry` get it free; anything else (resize, seeks, prop changes) hooks explicitly.

- LayerOp captures DEFERRED + coalesced: a prop drag is dozens of ticks; one patch materializes at the next boundary.
- Byte-identical consecutive captures dedup (pipeline re-registration re-seeds).
- Stop/paint/Start never destroys the log: a full-canvas Bridge event jump-cuts the gap.
- `CanvasTextureOps.{h,cpp}`: capture/restore recipes shared with the undo system, so semantics cannot diverge.

**Segments (#766 P1-4, docs/archive/design/timelapse-segments-design.md).**

- Newest events keep their bytes in RAM (the tail).
- At `TimelapseSegments::SegmentBytes()` (8 MB) the tail is SEALED: bytes become one immutable segment, hashed (SHA-256), written on a worker to the segment folder under its hash, dropped from RAM.
- Event keeps only metadata + (segment, offset, length): RAM = one tail + segments still being written, whatever the session length.
- Replay reads a sealed event back through a one-segment cache. Failed write keeps the bytes in RAM.
- Folder: `<session dir>/timelapse` once the app's session is ready (`magerie.canvas.setTimelapseSegmentFolder`), else `<temp>/magerie-timelapse/<pid>`.
- Files never deleted while the process runs (an autosave manifest may still name them); reads look in every folder the process has used.
- Import lands in the CURRENT folder (`HasInCurrent`): an earlier one may be a crashed session's, about to go.
- Reopened document's recordings not imported at open (#766 P2-5):
  - each imported when first used;
  - first autosave of an edited board has `CanvasRegistry::CopyTimelapseSegments` import the rest on the task queue (read-only second connection to the `.mage`), deferring the archive until every copy is done;
  - a copy that lands whole also writes the manifest beside the segments (`<sha>.tlman`, `TimelapseSegments::WriteManifest`): the archive then names it (`timelapseRef`, `NameTimelapseManifest`) instead of rewriting MBs every backup;
  - until then the Timelapse node reads the log's shape (frames, bytes, stale, event times) with `PeekBytes` / `PeekIn` (#766 P2-7): event headers of any format, no segment touched.

**Source pictures (store-once).**

- `OfferSourcePicture(docPath, assetId, hash)` (`canvas.addTimelapseSource`, at first paint) puts a picture the canvas starts out showing (the import, a saved layer) in the folder under its document hash.
- Reads nothing on the main thread:
  - a task reads the picture from the file read-only (as the segment copy does), writes it only when its bytes hash to the name the open document gave;
  - an encode needing it first waits for that read on its own worker (`TimelapseSourcePicture::Ensure`);
  - a failed read leaves the frame encoded as before.
- `AddSourcePicture(store, assetId)` reads it inline, for the save's compaction below.
- Whole-canvas capture whose pixels equal that picture's decode exactly (checked on the encode worker, `TextureRegistry::DecodeImageFromData`) is appended as a segment that IS the picture's file (`AppendReference`, which seals the tail first so sealed events stay a prefix). `SaveTo` stores it with `BlobStore::AliasBlob`: the recording's first frame costs no bytes.
- Older recordings kept their first frame as a PNG in the tail:
  - `ReferenceLeadingSources` turns leading whole-canvas events that decode to exactly a source into such segments (`ReferenceStoredSources` for one parked in a store, a v3 manifest with no sealed segment);
  - `CanvasRegistry::AliasSamePicture` does the same for a layer file and its import;
  - the person's save runs both once per document (`meta.picturesStoredOnce`, docs/archive/design/timelapse-segments-design.md).

| Format | Written by | Holds |
|---|---|---|
| TLRC v4 manifest | `SerializeManifest()` | the event index, the segment list (hash, size) and the tail's bytes inline |
| TLRC v4, inline | `Serialize()` (`serializeTimelapse`) | the same manifest with every payload inline and no segment |
| TLRC v1/v2, v3 manifest | builds before masked patches | still load (a v1/v2 blob is sealed as it loads), never written |

**Persistence.**

- `SaveTo(store, nodeId)` (`canvas.saveTimelapseTo`): writes each segment the document lacks as `tlseg-<nodeId>-<sha256>`, then manifest `timelapse-<nodeId>` LAST, then deletes that node's segments the manifest no longer names.
- `SaveManifestTo`: the autosave archive's. Manifest only: index + tail (under the seal size).
- `ImportSegments(folder, store, nodeId, extraFolder)` copies a manifest's segments into the folder before `Load` (from the document, or a crashed session's folder on recovery).
- `Load` of a manifest whose segment is missing fails whole, never a half log.

**Resume: first paint on a canvas whose recording is parked in its document never reads the document.**

- `BeginResume` lets the recorder record at once.
- `CanvasRegistry::ResumeTimelapse` joins or starts the off-thread copy of that (path, node), which also reads + hashes the manifest.
- When it lands with every segment and the document's manifest hash, `FinishResume` puts the parked log ahead of the new part. First-frame Base dropped when the parked log is not stale and the Base's hash is the last frame the parked manifest names; kept as the Bridge otherwise.
- While resuming, log neither seals nor takes source pictures; `SaveTo` / `SaveManifestTo` / `Serialize` refuse it. A failed copy leaves it Waiting for the next save to settle inline.

## Rules

- Canvas does NOT serialize the node graph or anything graph-shaped: only one Image node's canvas state (layers, textures, history). The graph's `.mage` manifest tracks the asset refs.
- Cross-canvas operations live in `CanvasRegistry`, not on individual Canvas instances. A single Canvas = self-contained per-node concept.
- All callbacks to JS use `SafeJSCall` (see `src/core/scripting/JSCallSafe.h`).
- Per-dab `radius` / `opacity` / `rotation` are RESOLVED values from JS; native does no curve math, no jitter. Boundary stays narrow.
- New pixel-mutating ops follow the timelapse hook contract above.
