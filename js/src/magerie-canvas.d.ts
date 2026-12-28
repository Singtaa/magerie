// TypeScript declarations for the native canvas model — per-Image-node
// brush engines, layer textures, paint history, timelapse recording, and
// selection-mask binding.
//
// Split out of magerie.d.ts per the #315 ratchet's "split per-domain"
// guidance (#491). The `magerie.canvas.*` member surface merges into
// MagerieGlobal via module augmentation; the handle + option types are
// re-exported from ./magerie so existing imports keep working.
// Native side: src/core/canvas/Canvas.h + src/core/canvas/README.md.

import type { BorrowedTexture } from "./magerie-handles"
import type { BlobStoreHandle } from "./magerie-blobstore"

/** BrushRenderingMode — intra-stroke compositing taxonomy. Mirrors the
 *  type in `js/src/brush/types.ts`. Glaze family: overlap doesn't
 *  accumulate. Blending family: overlap accumulates (pigment-pooling). */
export type CanvasBrushRenderingMode =
    | "lightGlaze"
    | "uniformGlaze"
    | "intenseGlaze"
    | "heavyGlaze"
    | "uniformBlending"
    | "intenseBlending";

/** Grain coordinate mode. `"moving"` follows each dab; `"texturized"`
 *  pins UV to canvas coordinates (paper-texture feel). */
export type CanvasGrainMode = "moving" | "texturized";

/** Blend modes. Mirrors `BlendMode` in `js/src/node-types/types/index.ts` and
 *  `enum class BlendMode` in `src/core/canvas/Canvas.h`. `erase` and
 *  `smudge` are brush-only (they don't appear on layer pickers but a
 *  stroke can target them). */
export type CanvasBlendMode =
    | "normal"
    | "multiply" | "screen" | "overlay" | "add" | "subtract"
    | "softLight" | "hardLight" | "colorDodge" | "colorBurn"
    | "darken" | "lighten" | "difference" | "exclusion"
    | "hue" | "saturation" | "color" | "luminosity"
    | "vividLight" | "linearLight" | "pinLight" | "linearBurn"
    | "erase" | "smudge" | "clone" | "heal";

/** `burntEdges` composite mode. Three multiplicative darkening curves. */
export type CanvasBurntEdgesBlendMode = "multiply" | "colorBurn" | "linearBurn";

/** Per-layer state. Mirrors the JS `Layer` interface in
 *  `js/src/node-types/types/index.ts` 1:1 (modulo `id` which is the handle). */
export interface CanvasLayerProps {
    name: string;
    visible: boolean;
    opacity: number;
    blendMode: CanvasBlendMode;
    locked: boolean;
    alphaLock: boolean;
    clippingMask: boolean;
    /** A guide: shown on the board, left out of outputTextureId (mirrors `Layer.guide`). */
    guide?: boolean;
    /** Subgraph node used as a per-layer filter (mirrors `Layer.filterNodeId`). */
    filterNodeId?: string;
}

/** Brush settings handed to `beginStroke`. Immutable for the stroke's
 *  lifetime. Per-dab values (radius, opacity, rotation) are RESOLVED
 *  JS-side from these settings + raw pressure by `StrokeCoordinator`
 *  before each `dab()` call.
 *
 *  `size`, `opacity`, `flow`, `spacing` are informational at the
 *  native level — JS folds them into each dab's resolved values. */
export interface CanvasStrokeOpts {
    /** Texture id of the brush shape, or undefined for the default round brush. */
    brushShapeTextureId?: string;
    size: number;
    opacity: number;
    flow: number;
    spacing: number;
    /** Edge softness, 0..1. Default 0.5. */
    hardness?: number;
    blendMode: CanvasBlendMode;
    /** Clone stamp source offset in canvas pixels. For `blendMode: "clone"`,
     *  each pixel's source is sampled from the pre-stroke snapshot at
     *  `pos - cloneOffset`. Ignored by every other mode. */
    cloneOffsetX?: number;
    cloneOffsetY?: number;
    /** Healing brush: Poisson (gradient-domain) seamless blend at commit (Tier B, #340). */
    healSeamless?: boolean;
    /** Intra-stroke compositing taxonomy. Default `"lightGlaze"`. */
    renderingMode?: CanvasBrushRenderingMode;
    /** Dab roundness, 0..1. 1 = circle (default). Lower squashes the dab's
     *  minor axis (in its rotated local frame) into an ellipse. Honored only
     *  by the textured-stamp path; the round brush ignores it. */
    roundness?: number;
    /** Mirror the shape texture on its local X axis. Default false. */
    flipX?: boolean;
    /** Mirror the shape texture on its local Y axis. Default false. */
    flipY?: boolean;
    /** The Pixel brush (docs/brush-pixel.md): hard whole-pixel marks on the
     *  round stamp. Each dab snaps to the canvas grid at a whole-pixel
     *  diameter (max(1, round(2 * radius))), consecutive dabs join with one
     *  pixel per step, and coverage is binary: the pixel centres inside the
     *  disc, or the whole d x d box for `"square"`. Ignores hardness, grain
     *  and the brush shape. Absent = the antialiased stamp. */
    pixelShape?: "round" | "square";
    /** Linear RGBA, 0..1. */
    color: { r: number; g: number; b: number; a: number };

    // Grain — paper texture modulating dab alpha.
    /** GPU texture id for the grain/paper texture. Empty / omitted = no grain. */
    grainTextureId?: string;
    /** Default `"texturized"` (UV pinned to canvas). */
    grainMode?: CanvasGrainMode;
    /** 0..1, default 0.5. */
    grainDepth?: number;
    /** UV scale, default 1. */
    grainScale?: number;
    /** Seeds a Moving grain stroke's offset (a uint32, the stroke id's
     *  hash): the same stroke lands on the same grain on any canvas. Absent:
     *  the canvas's own per-stroke sequence. */
    grainSeed?: number;
    /** Wet-mix grain contrast modulator, 0..1, default 0. */
    grade?: number;
    /** How the grain modulates the stamp. `"multiply"` (default): soft
     *  alpha modulation by `lerp(1, grain, grainDepth)` — wet media.
     *  `"height"`: dry-media stencil — the grain is a height field, the
     *  per-dab opacity is the cut depth into it, and paint that lands is
     *  FULL-strength (crossing strokes can't darken each other). */
    grainApply?: "multiply" | "height";
    /** Grain sharpness (0..1): mip bias below the Nyquist LOD (0 =
     *  exact-band soft, 1 = two mips sharper). Default 0.5. */
    grainDetail?: number;
    /** Pressure-crush floor for height mode (0..1): hard pressure slides
     *  the effective grain depth from grainDepth down to this, so a
     *  max-pressure press reaches solid. Absent = follow grainDepth. */
    grainDepthMin?: number;
    /** Moving grain only (0..1): 0 = pinned to the canvas (default), 1 =
     *  pinned to the dab, so the tooth smears along the stroke. */
    grainMovement?: number;
    /** Intra-stroke buildup rate (0..1, Glaze stroke-layer modes). 0
     *  (default) = classic flat Glaze; >0 lets repeated passes over the
     *  same spot fill grain / tip-texture holes toward the dab envelope
     *  (#552). Deposited only on a dab's FINAL fire (see `dab()`). */
    buildup?: number;

    /** Constrain painting to where the layer was non-transparent at
     *  stroke start. Default false. */
    alphaLock?: boolean;

    // Wet Mix (docs/archive/design/wet-mix-design.md). Dilution / charge / wetness jitter
    // are JS-side per-dab maths (StrokeCoordinator + resolveWetMix) and
    // travel on `dab()`; only the two WET-PATH switches live here. Either
    // above 0 makes the stroke paint in place on a copy of the layer
    // (BrushStampWet: soften, drag from the previous dab, deposit) and
    // commit by replace, like Smudge. Edge effects and wetBlur are not
    // applied on that path.
    /** Drag strength: how much of the paint under the previous dab
     *  travels into this one. 0..1, default 0. */
    pull?: number;
    /** Per-stamp soften of the paint under the footprint. 0..1, default 0. */
    wetMixBlur?: number;

    /** Wash blur: Gaussian-blur the layer pixels beneath the stroke at
     *  commit. Sigma = 5 + wetBlur*40. 0..1, default 0. */
    wetBlur?: number;

    /** Alpha redistribution to stroke perimeter at commit. 0..1, default 0. */
    wetEdges?: number;

    /** Darkening at stroke-overlap boundaries at commit. 0..1, default 0. */
    burntEdges?: number;
    /** Default "multiply". */
    burntEdgesBlendMode?: CanvasBurntEdgesBlendMode;
}

/** Result of `commitStroke`. Consumed by the JS-side `ActionLog` to
 *  push an entry with scope `node:<canvasId>`. */
export interface CanvasStrokeResult {
    layerId: string;
    /** Texture id of the layer immediately before the stroke (for undo restore). */
    preStrokeTextureId: string;
    /** Texture id of the layer after the stroke (== the layer's current id). */
    postStrokeTextureId: string;
    /** Bounding box of touched pixels (for redraw + history dirty-flag). */
    bounds: { x: number; y: number; w: number; h: number };
}

/** A parked recording's shape (#766 P2-7, magerie.canvas.peekTimelapse). */
export interface TimelapsePeek {
    frames: number
    byteSize: number
    stale: boolean
    timesMs: number[]
}

/** Handle into a native Canvas. Returned by `magerie.canvas.create` and
 *  resolved by `magerie.canvas.get`. Holds methods that operate on this
 *  specific canvas. Pattern mirrors the existing BlobStore handle. */
export interface CanvasHandle {
    readonly id: string;
    readonly width: number;
    readonly height: number;

    // Layers
    addLayer(props?: Partial<CanvasLayerProps>): string;
    removeLayer(layerId: string): boolean;
    /** Reorder: 0 = bottom, listLayers().length-1 = top. */
    moveLayer(layerId: string, toIndex: number): boolean;
    listLayers(): string[];
    getLayerProps(layerId: string): CanvasLayerProps | null;
    setLayerProps(layerId: string, props: Partial<CanvasLayerProps>): boolean;
    activeLayer(): string;
    setActiveLayer(layerId: string): void;

    // GPU handles (for renderer / pipeline integration)
    /** Per-layer texture. Stable across the layer's lifetime.
     *  @borrowed the canvas; stable while the layer lives */
    layerTextureId(layerId: string): BorrowedTexture;
    /** Composite of all visible layers. Recomputed on demand; the
     *  returned id changes whenever any layer is painted or has props
     *  affecting the composite changed.
     *  @borrowed the canvas; the id changes when the composite does */
    compositeTextureId(): BorrowedTexture;
    /** What the node outputs, live: the composite with guide layers left
     *  out (the same id as compositeTextureId while no guide shows). A 3D
     *  view of a mesh this picture is painted on draws it during a stroke.
     *  @borrowed the canvas; rebuilt in place once per liveRevision */
    outputTextureId(): BorrowedTexture;
    /** Moves on every change to what the composite shows (each dab as it
     *  lands, a commit, an undo, a layer op): compare it once a frame. */
    liveRevision(): number;

    /** Mark the cached multi-layer composite stale so the next
     *  `compositeTextureId()` rebuilds it (#217). Canvas methods
     *  (`addLayer`, `setLayerProps`, `commitStroke`, undo/redo, the
     *  cross-canvas ops on `magerie.canvas`) mark dirty themselves; this
     *  is for callers that mutate a layer texture out-of-band via raw
     *  `gpu.blitTexture` / `gpu.clearTexture` against `layerTextureId`. */
    markCompositeDirty(): void;

    /** A projected stroke (painting on a 3D model): the in-flight stroke
     *  buffer becomes a copy of `textureId` (a texture at this canvas's
     *  size, written by a projection pass), and the live preview refreshes
     *  over `rects`, a flat (x0, y0, x1, y1, ...) list in canvas pixels of
     *  the region the stroke has reached; each joins the stroke's bounds and
     *  undo tiles. False with no stroke in flight or one that paints in
     *  place (smudge, clone, heal, wet). */
    setStrokeLayer(textureId: string, rects: readonly number[]): boolean;
    /** The in-flight stroke buffer, "" with no stroke in flight.
     *  @borrowed the canvas; replaced as the stroke goes on */
    strokeLayerTextureId(): BorrowedTexture;
    /** The Pixel brush's held-back pixel (it lands at the commit) stamped
     *  now, for marks read before the commit: a projected stroke's last
     *  projection. A no-op for other brushes and with no stroke in flight. */
    flushHeldPixel(): void;

    /** Per-layer display-override texture (#388, live filter Option B). When
     *  set, the native composite blends `texId` in place of the layer's raw
     *  texture, so `compositeTextureId()` is filter-correct without a JS-side
     *  composeLayers + setTextureId push. Pass "" to clear (revert to the
     *  layer's `setLayerFilterTexture` output, else the raw layer texture).
     *  The id is BORROWED: the caller owns the texture's lifetime (the
     *  per-frame `runFilterGraph` output during a stroke). Marks the composite
     *  dirty and refreshes it in place so a live-filter frame shows at once. */
    setLayerDisplayTexture(layerId: string, texId: string): void;

    /** A layer filter's output (#766): the pipeline's filtered texture for a
     *  layer with a layer filter. The composite shows it in place of the raw
     *  layer from then on, so the canvas shows, and the timelapse records,
     *  what the person sees. RETAINED by the canvas; "" clears it. A live
     *  stroke override (`setLayerDisplayTexture`) wins while set; outside a
     *  stroke this drops it. `filterChanged`: a filter add, edit or remove,
     *  recorded as one coalesced layer op; otherwise the filter is catching
     *  up with the layer's pixels, and the timelapse captures held for it
     *  land. */
    setLayerFilterTexture(layerId: string, texId: string, filterChanged?: boolean): void;

    /** True while the layer's `setLayerFilterTexture` output is behind its
     *  pixels: they changed after the output was set (#766). Before a save
     *  or a close the flush catch-up runs the filter for such a layer. */
    layerFilterBehind(layerId: string): boolean;

    // Dimension change (resize / crop / rotate)
    /** Replace the canvas dimensions AND every layer's pixels in one
     *  undoable step (#333). `layerTexturePairs` is a FLAT array
     *  `[layerId0, texId0, layerId1, texId1, ...]`; each texId is a
     *  caller-produced texture sized `newWidth × newHeight` (a bilinear
     *  resample for resize, an anchored copy for crop, a 90° rotation for
     *  rotate). The canvas retains each texture — the caller keeps and
     *  releases its OWN ref after the call. Pushes a compound resize
     *  history entry so `undo()` restores both the size and the pixels.
     *  Returns false on mid-stroke, zero dimensions, or no layers. */
    resizeCanvas(newWidth: number, newHeight: number, layerTexturePairs: string[]): boolean;

    // Painting
    /** Begin a stroke on the specified layer. Returns false if the
     *  layer is locked, the canvas is already mid-stroke, or the
     *  layer doesn't exist. After beginStroke, the call MUST end
     *  with `commitStroke` or `cancelStroke`. */
    beginStroke(layerId: string, opts: CanvasStrokeOpts): boolean;
    /** Apply a dab. All values are RESOLVED — caller (typically
     *  `StrokeCoordinator`) folds pressure dynamics, jitter, scatter,
     *  falloff, flow into `radius` and `opacity`. `rotation` is in
     *  radians; only meaningful for textured stamps. Called at gesture
     *  rate. `final` (default true): pass false for a catch-up growth
     *  re-stamp (the dab will fire again) so the stroke's buildup
     *  deposit is withheld until the last fire.
     *
     *  The three wet terms only matter on the wet path (a stroke with
     *  `pull` or `wetMixBlur` > 0): `wetPull` 0..1 drag strength,
     *  `wetDeposit` 0..1 fraction of fresh paint (dilution x charge),
     *  `wetBlurRadius` soften radius in canvas px. Omitted = the stroke's
     *  pull, full deposit, blur derived from the stroke's wetMixBlur.
     *  `roundness` (default 1) multiplies the stroke's roundness: the tilt oval. */
    dab(worldX: number, worldY: number, radius: number, opacity: number, rotation?: number, final?: boolean,
        wetPull?: number, wetDeposit?: number, wetBlurRadius?: number, roundness?: number): void;
    commitStroke(): CanvasStrokeResult | null;
    cancelStroke(): void;
    /** Reset the in-flight stroke layer without ending the stroke: clears
     *  accumulated dabs + per-dab carry state + any pending dab batch,
     *  preserves stroke-start state (snapshots, pull buffer, opts). Refreshes
     *  the live preview over the removed ink, so a re-stamp landing elsewhere
     *  leaves nothing behind. No-op when not mid-stroke. */
    clearStrokeLayer(): void;
    /** Dab batch mode (#248). Between `beginDabBatch()` and `endDabBatch()`,
     *  `dab()` accumulates common-path (non-smudge, non-pull) dabs and
     *  `endDabBatch()` flushes them in one batched stamp + one composite -
     *  collapsing the catch-up restamp tick's per-dab GPU fan-out into one
     *  command-buffer submission + one composite. */
    beginDabBatch(): void;
    endDabBatch(): void;
    isStrokeInProgress(): boolean;

    /** Offscreen batch render. Equivalent to `beginStroke` + N × `dab` +
     *  `commitStroke`, but: no pre-stroke snapshot, no history entry, no
     *  per-dab live preview composite, and all dabs flow through the
     *  renderer's batched stamp primitive — one command-buffer
     *  submission instead of one per dab. Use for preview / thumbnail
     *  rendering, not interactive painting.
     *
     *  `dabs` is a flat Float32Array packed as 5 floats per dab:
     *    `[x0, y0, radius0, opacity0, rotation0, x1, y1, radius1, ...]`;
     *  8 adds wetPull, wetDeposit, wetBlurRadius, 9 then roundness.
     *  Plain `number[]` is also accepted (slower per-element marshal).
     *
     *  The caller seeds the layer first (e.g. via `gpu.blitTexture`);
     *  the stroke composites onto whatever pixels are there. Returns
     *  false on locked layer, mid-stroke, or GPU allocation failure. */
    renderDabs(layerId: string, dabs: Float32Array | number[], opts: CanvasStrokeOpts, floatsPerDab?: 5 | 8 | 9): boolean;

    // History (per-canvas; scoped to `node:<canvasId>` JS-side)
    undo(): boolean;
    redo(): boolean;
    historyCursor(): number;
    historySize(): number;
    /** Total snapshot bytes across both history stacks, at their GPU size
     *  wherever the history tiers hold them (canvas.historyTiers() has
     *  the real per-tier bytes, #766). */
    historyByteSize(): number;
    /** Serial of the newest undo entry, 0 when the undo stack is empty
     *  (#766). Every entry keeps its serial through undo / redo / seek;
     *  read right after an edit pushes to name the entries it owns. */
    historyTopSerial(): number;
    /** Drop every undo entry with serial <= `serial` (the oldest, a
     *  prefix) and return how many. Entries already gone are skipped, so
     *  it never trims past what the caller owns. The undo log calls it
     *  when it evicts a paint action (#766). */
    discardHistoryThrough(serial: number): number;
    /** Undo entries the native byte budget trimmed over the canvas's
     *  life (not the undo log's own evictions). */
    historyDroppedForMemory(): number;
    clearHistory(): void;
    /** Random-access scrub. Same end state as looping undo/redo until
     *  historyCursor() === target, but does 2 GPU ops per unique
     *  layer touched (vs. 2 per entry for the loop). Returns false on
     *  out-of-range target [0..historySize()] or mid-stroke; true
     *  otherwise (no-op when target === cursor). */
    seekHistory(target: number): boolean;
    /** Read-only history-frame reconstruction (#458). Composites the
     *  canvas at history cursor `target` into a canvas-owned scratch
     *  texture (stable id while frame dims are unchanged) WITHOUT
     *  moving the cursor or mutating layers/stacks. "" when target is out of range, mid-stroke,
     *  or on GPU failure. Full contract: Canvas.h RenderHistoryFrame.
     *  @borrowed the canvas (a scratch texture) */
    renderHistoryFrame(target: number): BorrowedTexture;
    /** One-pass history walk (#766 P2-3): renderHistoryFrame for targets
     *  visited in non-decreasing order, in O(depth) restores in total
     *  instead of ~depth^2 / 2. beginHistoryWalk replays the undo stack
     *  once, keeping a patch per step; false mid-stroke or on GPU failure.
     *  historyWalkFrame(target) climbs to `target` and returns a walk-owned
     *  texture (same pixels as renderHistoryFrame(target); do NOT release;
     *  valid until the walk ends), or "" when the walk cannot serve it: no
     *  walk open, mid-stroke, target below the last one or out of range,
     *  or the history changed since begin (which ends the walk). Render
     *  that state with renderHistoryFrame instead. endHistoryWalk frees
     *  everything; any history mutation and release() do too. Read-only
     *  like renderHistoryFrame. Full contract: Canvas.h BeginHistoryWalk. */
    beginHistoryWalk(): boolean;
    /** @borrowed the history walk, until it ends */
    historyWalkFrame(target: number): BorrowedTexture;
    endHistoryWalk(): void;
    /** Tests: a hash of both history stacks, entry by entry (serial,
     *  layer, shape, tier, and the pixels wherever the tiers hold them).
     *  Reads only. */
    historyFingerprintForTests(): string;
    /** Tests: the rect the last commitStroke rewrote on the layer (the
     *  stroke's padded bounds), and how the cached composite caught up:
     *  "region" = that rect refreshed in place, "lazy" = left dirty for a
     *  full rebuild on the next read, "none" = no commit yet. */
    commitStatsForTests(): { x: number; y: number; w: number; h: number; composite: "region" | "lazy" | "none" } | null;
    /** Tests: true commits strokes over the whole canvas and leaves the
     *  composite dirty (the pre-bounds path), the byte-exact reference. */
    setFullCommitForTests(on: boolean): void;
    /** Tests (#1130): the in-flight stroke buffer's texels as floats (the
     *  16F buffer exactly, RGBA premultiplied), or null when no stroke is
     *  in progress. Reads only. */
    strokeBufferForTests(): { width: number; height: number; data: Float32Array } | null;

    // Timelapse recording (#458 Phase 2 / #461)
    // Append-only composite-space event log covering the WHOLE session
    // (the undo stack is byte/depth-capped). Opt-in: the paint-session
    // layer arms it for Image nodes. Full contract: CanvasRecorder.h.
    startTimelapseRecording(): void;
    stopTimelapseRecording(): void;
    isTimelapseRecording(): boolean;
    /** "Record brush motion" (#554 Phase C): frame-paced intra-stroke
     *  DabDelta capture at up to 30 events/sec. Opt-in (default off);
     *  only active while recording itself is on. Costs roughly
     *  0.1-1 MB per pen-down second of log growth. */
    setTimelapseDabCapture(on: boolean): void;
    isTimelapseDabCapture(): boolean;
    /** Recorded frames; frame 0 is the Base state. 0 = no recording. */
    timelapseFrameCount(): number;
    /** Replay frame `index` into a recorder-owned scratch texture
     *  ("" on failure). Monotonic access is O(1 patch) per step.
     *  @borrowed the timelapse recorder, until purgeTimelapse */
    renderTimelapseFrame(index: number): BorrowedTexture;
    /** A replay walk is done (#845): frees the scratch texture
     *  renderTimelapseFrame returned; the next call rebuilds from the Base. */
    endTimelapseReplay(): void;
    /** Capture timestamps in ms since the log started (#554 Phase A),
     *  index-aligned with timelapseFrameCount/renderTimelapseFrame.
     *  All zeros for a log loaded from a pre-timestamp v1 blob ("no
     *  timing data" - keep As-drawn pacing off). Read once per bake/UI
     *  refresh, never per frame. */
    timelapseEventTimesMs(): number[];
    /** timelapseFrameCount WITHOUT its flush (#766 P1-5): counts captures
     *  still on their way, so it never reads back or encodes on the calling
     *  frame. For UI that reads on every render; an upper bound (a queued
     *  patch can still be dropped as a repeat still). Bake and save keep
     *  the flushing read. */
    timelapseQueuedFrameCount(): number;
    /** timelapseEventTimesMs WITHOUT its flush, index-aligned with
     *  timelapseQueuedFrameCount. */
    timelapseQueuedEventTimesMs(): number[];
    /** Stored (compressed) patch bytes across the whole log. */
    timelapseByteSize(): number;
    /** Where the recording lives (#766 P1-4). `bytes` = timelapseByteSize;
     *  `residentBytes` = what of it is in RAM (the tail, plus sealed
     *  segments whose file is not written yet); `pendingCropBytes` = GPU
     *  crops still queued for capture; `segments` sealed, of which
     *  `writtenSegments` are on disk and out of RAM; `mirrorBytes` = the
     *  recording's last frame, kept to mask the next patch (RGBA8). */
    timelapseStorage(): {
        bytes: number; residentBytes: number; pendingCropBytes: number
        segments: number; writtenSegments: number; mirrorBytes: number
    };
    /** Block until every sealed segment's file is written. */
    finishTimelapseWrites(): void;
    /** A crash backup names segments, not the tail's bytes: seals a tail of
     *  1/32 segment or more (256 KB at the shipped size). The segment writes
     *  still in flight, which the backup waits for. */
    sealTimelapseForBackup(): number;
    /** Segment writes still in flight (lands the finished ones). */
    timelapseSegmentWritesInFlight(): number;
    /** Write the recording into a document store for Image node
     *  `nodeId` (#766 P1-4): each sealed segment the store lacks as
     *  `tlseg-<nodeId>-<sha256>`, then the manifest `timelapse-<nodeId>`
     *  last, then drops this node's segments the manifest no longer names.
     *  Nothing crosses the JS heap. False when there is no recording, the
     *  store is read-only, or a write failed (the old manifest stays). */
    saveTimelapseTo(store: BlobStoreHandle, nodeId: string): boolean;
    /** Offer a picture this canvas may show exactly as it is (an import, a
     *  saved layer) by its asset id and its hash as the open document lists
     *  it: a whole-canvas capture whose pixels decode to exactly that
     *  picture is recorded as a reference to it, which the save stores as
     *  one more name for the same blob. Reads nothing here: the picture
     *  comes from the file at `docPath` on a worker, and only bytes that
     *  hash to `hash` count. False before recording is
     *  armed, while a parked recording resumes, or on a malformed argument. */
    addTimelapseSource(docPath: string, assetId: string, hash: string): boolean;
    /** A recording saved before store-once kept its first frame as a fresh
     *  PNG of the picture it started from. Offer it these pictures (asset
     *  ids in `store`): its leading whole-canvas frames that decode to
     *  exactly one of them become references to it, which the next
     *  saveTimelapseTo stores as one more name for that blob. Decodes on
     *  the main thread; the save that compacts the document calls it once.
     *  Returns how many frames did. */
    referenceTimelapseSources(store: BlobStoreHandle, assetIds: string[]): number;
    /** The manifest only, for an autosave archive: the segments stay in the
     *  session's segment folder and recovery imports them from there. */
    saveTimelapseManifestTo(store: BlobStoreHandle, nodeId: string): boolean;
    /** True while mutations made since recording stopped are missing from
     *  the log (bake + UI fall back to the undo stack; the next start
     *  bridges the gap with a jump-cut instead of purging). */
    timelapseIsStale(): boolean;
    /** Monotonic content revision (append/purge/load) — the save flow's
     *  dirty gate and the UI's refresh key. */
    timelapseRevision(): number;
    purgeTimelapse(): void;
    /** A history scrub's walk (#766 P2-11): between begin and end, undo and
     *  redo steps record nothing each; end records one Bridge over their
     *  union. Pair every begin with an end. */
    beginTimelapseSeek(): void;
    endTimelapseSeek(): void;
    /** Self-contained blob for the .mage; persist via handle.writeAsset.
     *  undefined when there is nothing to persist. */
    serializeTimelapse(): Uint8Array | undefined;
    loadTimelapse(bytes: ArrayBuffer | Uint8Array): boolean;
    /** Resume the recording parked in the document at `docPath` without
     *  reading it here: the canvas records at once, the
     *  recording is copied off the main thread, and when it lands with a
     *  manifest hashing to `manifestHash` it goes ahead of what was recorded
     *  meanwhile. "running" while it is on its way, "waiting" when the copy
     *  failed (the next save settles it inline with prependTimelapse),
     *  "done" when it landed already, "failed" when it could not begin (the
     *  log has content): load it instead. Until it lands the recording
     *  refuses to be saved or serialized. */
    resumeTimelapse(docPath: string, nodeId: string, extraFolder: string | undefined, manifestHash: string): "running" | "waiting" | "done" | "failed";
    /** Where a resume stands; undefined for a released canvas. */
    timelapseResumeState(): "none" | "running" | "waiting" | "done" | undefined;
    /** Settle a resume inline: the parked recording's bytes (any format
     *  loadTimelapse takes, its segments in the folder) ahead of the new
     *  log. False, still resuming, when they do not load. */
    prependTimelapse(bytes: ArrayBuffer | Uint8Array): boolean;
    /** Give a resume up: the new log stands alone. */
    cancelTimelapseResume(): void;

    // Selection mask binding (lasso integration)
    /** Sampled by every dab while bound. Mask texture is owned by the
     *  native lasso runtime; this is a non-owning reference. */
    setSelectionMask(maskTextureId: string): void;
    clearSelectionMask(): void;

    /** Release the canvas. Equivalent to `magerie.canvas.release(this.id)`. */
    release(): void;
}

declare module "./magerie" {
  interface MagerieGlobal {
    canvas?: {
      /** null on a non-positive size or without a renderer.
       *  @owns release(); dropping the handle frees nothing */
      create(width: number, height: number): CanvasHandle | null;

      /** Resolve a CanvasId (e.g. recovered from a saved document) to a
       *  live handle. Returns null if the id is unknown.
       *  @borrowed the canvas the id names; release() here destroys it for every holder */
      get(canvasId: string): CanvasHandle | null;

      /** List every live canvas in the registry. */
      list(): string[];

      /** Paint history tiers shared by every canvas (#766): bytes on the
       *  GPU, encoded in memory and in the session spill file, with the
       *  budgets (`diskBudget` is the one in force: never more than a
       *  quarter of the spill volume's space). Past the disk budget the oldest undo steps drop (each
       *  canvas counts them in historyDroppedForMemory). */
      historyTiers(): {
          gpuBytes: number; memoryBytes: number; diskBytes: number
          /** Of gpuBytes: entries whose copy off the GPU is queued (#920). */
          copyingBytes: number
          /** Of memoryBytes: landed pixels the history lane has not encoded. */
          pendingEncodeBytes: number
          gpuBudget: number; memoryBudget: number; diskBudget: number
          /** Bytes the spill file still holds for live entries (freed
           *  as entries go; a closed segment with none is deleted). */
          spillFolder: string; spillLiveBytes: number
      } | null;
      /** Tests: override the tier budgets in bytes; null restores the
       *  shipped defaults (the test runner's suite globals do). */
      setHistoryBudgets(budgets: { gpu?: number; memory?: number; disk?: number } | null): void;
      /** The timelapse segment folder (#766 P1-4), the seal threshold in
       *  bytes, and how many segment files this process has written. */
      timelapseSegments(): { folder: string; segmentBytes: number; filesWritten: number };
      /** Before a segmented recording (a v3 manifest) can load, copy each
       *  of its segments the segment folder lacks out of `store` (or out of
       *  `extraFolder`, a crashed session's folder). Returns how many are
       *  still missing (0 = it will load; -1 = bad arguments). */
      importTimelapseSegments(store: BlobStoreHandle, nodeId: string, extraFolder?: string): number;
      /** Copy a parked recording's segments from the saved document at
       *  `docPath` into the segment folder off the main thread (#766 P2-5;
       *  `extraFolder` as importTimelapseSegments). Starts the copy the
       *  first time a (path, node) is asked for, or again after a failure,
       *  and returns where it stands; "done" once every segment is in the
       *  folder. The copy lands through a frame's task completions.
       *  `manifestHash` (the open document's): a copy whose manifest hashes
       *  otherwise read a file that changed under the document, and is
       *  "failed", not "done". Omitted: not checked. */
      copyTimelapseSegments(docPath: string, nodeId: string, extraFolder?: string, manifestHash?: string): "running" | "done" | "failed";
      /** Forget every copy's state (a document opened). */
      resetTimelapseSegmentCopies(): void;
      /** A parked recording's shape without loading it (#766 P2-7): what a
       *  load of node `nodeId`'s manifest in `store` would report as its
       *  frame count, byte size, stale flag and event times. Reads the
       *  event headers only. Any format a load takes (a v3 manifest, a
       *  v1/v2 blob); null for none or a malformed one. */
      peekTimelapse(store: BlobStoreHandle, nodeId: string): TimelapsePeek | null;
      /** The same, from parked bytes (an unmount's serializeTimelapse). */
      peekTimelapseBytes(bytes: ArrayBuffer): TimelapsePeek | null;
      /** peekTimelapse on a worker: the manifest read from
       *  the document file read-only, and peeked only when it hashes to
       *  `manifestHash`. `callback` gets null for none, a malformed one, or
       *  one that no longer hashes to it (a save wrote under the read). */
      peekTimelapseAsync(docPath: string, nodeId: string, manifestHash: string,
                         callback: (peek: TimelapsePeek | null) => void): void;
      /** The manifest a "done" copyTimelapseSegments of (docPath, nodeId)
       *  read, when it hashes to `manifestHash`; null otherwise. With the
       *  segments the copy put in the folder, nothing of the recording is
       *  read from the document. */
      copiedTimelapseManifest(docPath: string, nodeId: string, manifestHash: string): ArrayBuffer | null;
      /** Save a parked recording (no session yet; `manifest` is its v3
       *  manifest bytes) into `store` (#766 P1-4): the segments it lacks
       *  from the segment folder unless `manifestOnly`, then the manifest.
       *  False if a segment is unreadable or a write fails. */
      saveParkedTimelapseTo(store: BlobStoreHandle, nodeId: string, manifest: ArrayBuffer, manifestOnly?: boolean): boolean;
      /** A document saved before store-once (once, at the save that
       *  compacts it). Asset `id` (an Image layer's file) becomes one more
       *  name for the blob `fromId` names (its import) when the two decode
       *  to exactly the same pixels; one channel of one pixel off keeps its
       *  own file. True when `id` names that blob afterwards. */
      aliasSamePicture(store: BlobStoreHandle, id: string, fromId: string): boolean;
      /** The same for a parked recording in `store`: its leading frames
       *  that ARE one of these pictures become references to them, the
       *  manifest written back (a v3 manifest with no sealed segment only).
       *  How many did, or -1 when the write failed. */
      referenceStoredTimelapseSources(store: BlobStoreHandle, nodeId: string, assetIds: string[]): number;
      /** Where this window's new timelapse segments go (#766 P1-4). One
       *  folder per window (each window's session is its own instance): the
       *  app points it at <session dir>/timelapse once the session is ready;
       *  null restores <temp>/magerie-timelapse/<pid>. Segments already
       *  written stay readable where they are. */
      setTimelapseSegmentFolder(folder: string | null): void;
      /** The autosave's layer files (#778): the folder each painted layer's
       *  PNG lives in once, named by its SHA-256. One per window (each
       *  window's session is its own instance): the app points it at
       *  `<instance>/layers`; null restores the temp default. */
      setLayerFileFolder(folder: string | null): void;
      layerFileFolder(): string;
      /** Hash and write a layer PNG into the layer folder on the task
       *  queue (inline without one). Returns a job id for
       *  takeLayerFileResult (0: nothing to write). */
      writeLayerFile(png: ArrayBuffer): number;
      /** writeLayerFile from a layer texture, with nothing on the main
       *  thread but starting the copy (#317): the readback is queued behind
       *  the GPU work (no stall), collected on a later frame, and the PNG
       *  encode, hash and write run on the task queue. The PNG is the one
       *  gpu.encodeTextureToPng gives. Returns a job id for
       *  takeLayerFileResult, or 0 when it cannot (no task queue, unknown
       *  texture, a format with no async readback): encode as before. */
      writeLayerFileFromTexture(textureId: string): number;
      /** Tests: readbacks writeLayerFileFromTexture and
       *  encodePngFromTexture started. */
      layerFileReadbacks(): number;
      /** A texture's PNG encoded off the main thread (#843): the readback
       *  is queued behind the GPU work (no stall) and the encode runs on the
       *  task queue; the PNG is the one gpu.encodeTextureToPng gives.
       *  Returns a job id for takePngResult, or 0 when it cannot (no task
       *  queue, unknown texture, a format with no async readback): encode
       *  on the main thread instead. */
      encodePngFromTexture(textureId: string): number;
      /** Where a PNG job stands; a finished one is handed out once (with
       *  `png` when "done"), then "unknown". */
      takePngResult(job: number): { state: "running" | "done" | "failed" | "unknown"; png?: ArrayBuffer };
      /** takePngResult once the job has finished, waiting up to `timeoutMs`
       *  (default 10000; "running" past it). It collects every PNG readback
       *  still on the GPU first, so the encodes run side by side, and runs no
       *  completions: a paste of a clipboard copy still encoding (#894). */
      waitPngResult(job: number, timeoutMs?: number): { state: "running" | "done" | "failed" | "unknown"; png?: ArrayBuffer };
      /** Where a layer file job stands; a finished one is handed out once,
       *  then "unknown". `hash` is set when "done". */
      takeLayerFileResult(job: number): { state: "running" | "done" | "failed" | "unknown"; hash?: string };
      /** The current layer folder holds `<hash>.png`. */
      hasLayerFile(hash: string): boolean;
      /** A person's save (#317): write layer file `hash` into `store` (a
       *  document handle's native store) as the `canvasData` asset
       *  `assetId`, natively: the bytes never cross into JS and are not
       *  hashed again (the file's name is their SHA-256). False when no
       *  layer folder has the file. Use DocumentHandle.importLayerFile. */
      importLayerFileAsset(store: BlobStoreHandle, assetId: string, hash: string): boolean;
      /** Files this window wrote into its layer folder (not counting ones
       *  that already existed). */
      layerFilesWritten(): number;
      /** The archives that name layer files (#778): `archivePath` names
       *  `hashes` (a later note for the same path replaces it). */
      noteArchiveLayerFiles(archivePath: string, hashes: string[]): void;
      /** The sweep (#778): delete every file in this window's layer folder
       *  that no archive still on disk names and `keep` (the live layers'
       *  current files) does not hold; drop archives no longer on disk from
       *  the index. Never while a layer file write is in flight. Returns the
       *  number of files deleted. */
      sweepLayerFiles(keep: string[]): number;
      /** Tests: every noted archive and the hashes it names. */
      archiveLayerFiles(): Record<string, string[]>;
      /** Recovery (#778): turn each `canvasDataRef` asset of `store` (a
       *  document handle's native store) into `canvasData` from
       *  `<layersFolder>/<hash>.png`, and each `timelapseRef` into
       *  `timelapse` from `<timelapseFolder>/<hash>.tlman`, same ids, the
       *  bytes checked against the hash. A missing or damaged file drops
       *  its reference; the counts say how many. */
      importArchiveFiles(store: BlobStoreHandle, layersFolder: string, timelapseFolder: string): { layersMissing: number; recordingsMissing: number };
      /** Asset `assetId` (`timelapseRef`) names parked manifest `<hash>.tlman`
       *  in this window's timelapse folder (the segment copy writes it).
       *  False when the folder lacks it. Use DocumentHandle.nameTimelapseManifest. */
      nameTimelapseManifest(store: BlobStoreHandle, assetId: string, hash: string): boolean;
      /** Tests: lower the seal threshold so a small canvas seals; null or
       *  0 restores the shipped 8 MB (the test runner's suite globals do). */
      setTimelapseSegmentBytes(bytes: number | null): void;
      /** Tests: one step of the app's per-frame drain: land the copies
       *  that are done, then queue a copy off the GPU, spill or drop (the
       *  encodes and spills go to the history lane). True when it did
       *  something. */
      stepHistory(): boolean;
      /** Tests: run the tiering inline until every tier is within budget
       *  (the app does one step a frame while no stroke is in flight). */
      settleHistory(): void;
      /** Tests (#920): count the history work run on this thread (the main
       *  thread) from now on, as blobstore.countThreadIoForTests counts
       *  I/O; turning it on resets the counts. */
      countHistoryWorkForTests(on: boolean): void;
      /** Tests: what was counted. An encode or a synchronous readback on
       *  the main thread stalls whatever called it (a stroke commit). */
      countedHistoryWorkForTests(): { encodes: number; syncReadbacks: number; waits: number };
      /** Tests (#920), process-wide: copies queued off the GPU, and the
       *  most history held on the GPU (copies on their way included) and
       *  in landed pixels waiting for an encode, since the last reset
       *  (`reset` resets after reading). */
      historyStatsForTests(reset?: boolean): { copies: number; peakGpuBytes: number; peakPendingEncodeBytes: number };
      /** Tests: every history encode on the lane first sleeps this long
       *  (0 = none, and lets the held ones go; the suite globals restore 0). */
      setHistoryEncodeDelayForTests(ms: number): void;

      /** Tests (#766): how timelapse patches were read back since the last
       *  reset, process-wide. `pendingWork` = a capture is still on its way
       *  into some canvas's log (the app must keep ticking). */
      timelapseCaptureStats(): {
          syncReadbacks: number
          asyncReadbacks: number
          failedReadbacks: number
          waitedReadbacks: number
          /** Captures that waited for the encoders at the memory ceiling (a Base or a founding). */
          ceilingWaits: number
          /** Captures shed at the memory ceiling (#921): their regions ride on a later capture. */
          ceilingSheds: number
          /** Most capture memory held (queued crops, staging, encoder pixels). */
          peakCaptureBytes: number
          /** PNG encodes run on the main thread (only without a TaskQueue). */
          inlineEncodes: number
          /** Mirror tiles hashed on the main thread for a frame hash. */
          mainTileHashes: number
          /** Worker tile digests refused: a later capture wrote the tile. */
          refusedTileSeeds: number
          /** Mirror tiles copied for encode workers, and bytes (by the
           *  capture's mirror write: off the main thread with a TaskQueue, #1141). */
          tileCopies: number
          tileCopyBytes: number
          /** Mirror writes run on the main thread, and their patch bytes
           *  (#1141: none with off-main on). */
          mainMirrorWrites: number
          mainMirrorBytes: number
          captureCeiling: number
          /** The renderer's async-readback staging (ReadbackStagingPool.h),
           *  every caller's (history copies too): allocated for a request,
           *  served from the pool (and of those, by a bigger item than the
           *  request's bucket), handed back by its reader, freed from the
           *  pool to make room, and freed
           *  on return instead of pooled (over the pool's keep size alone,
           *  or the legacy policy's refusal). */
          stagingCreated: number
          stagingReused: number
          stagingReusedLarger: number
          stagingReturned: number
          stagingEvicted: number
          stagingRefused: number
          pendingWork: boolean
          asyncReadback: boolean
      };
      /** Tests: zero the timelapseCaptureStats counters. */
      resetTimelapseCaptureStats(): void;
      /** Tests: false reads every timelapse patch back synchronously, the
       *  pre-#766 path. Process-wide; the suite globals restore true. */
      setTimelapseAsyncReadback(on: boolean): void;
      /** Tests: the timelapse capture-memory ceiling in bytes (null = the
       *  default, 256 MB). Process-wide; the suite globals restore it. */
      setTimelapseCaptureCeiling(bytes: number | null): void;
      /** Tests: the next `n` async readbacks report failure (the lost-
       *  capture path: the next event bridges). 0 clears it. */
      failTimelapseReadbacks(n: number): void;
      /** Tests: false records every timelapse patch whole, the twin a masked
       *  recording is compared with. Process-wide; the suite globals
       *  restores true. */
      setTimelapseMaskedPatches(on: boolean): void;
      /** Tests: false writes each capture into the timelapse mirror on the
       *  main thread as it lands, the pre-#1141 path an off-main recording is
       *  compared with. Process-wide; the suite globals restore true. */
      setTimelapseMirrorOffMain(on: boolean): void;
      /** Tests and the bench: true runs the readback staging pool on its
       *  pre-#1141 policy (an exact size class only; a return that would
       *  pass the keep size refused), the twin the current one is measured
       *  against. Process-wide; the suite globals restore false. */
      setReadbackStagingLegacy(on: boolean): void;
      /** Tests and the bench: free every idle item in the readback staging
       *  pool, the state a fresh process starts from (the pool is
       *  process-wide, so an earlier file's leftovers change what a policy
       *  does). Leased items come back as usual. */
      drainReadbackStaging(): void;
      /** Tests: false writes manifests that name no last frame, as a build
       *  before the hash did (a resume cannot prove its Base). Process-wide;
       *  the suite globals restore true. */
      setTimelapseLastFrameHash(on: boolean): void;
      /** Tests (#770 P0, the dab-stream oracle): turn the native stroke-API
       *  tap on or off. Either way its record list and its canvas / layer
       *  numbering restart. See src/core/canvas/DabStreamTap.h. */
      _dabTap(on: boolean): void;
      /** Tests: stamp the tick the harness is about to run into the tap. */
      _dabTapMark(tick: number): void;
      /** Tests: the tap's records so far, 48 bytes each (op, canvas, aux,
       *  aux2 as uint32, then eight float32), in call order; the list
       *  restarts empty. Decode with js/tests/test-helpers/dabOracle.ts. */
      _dabTapTake(): ArrayBuffer;
      /** Tests and benches (#770): count the fused stamp kernels' work
       *  (src/core/canvas/DabTileBins.h FusedDabWork), on or off; either way
       *  the counts restart at zero. */
      _fusedDabWork(on: boolean): void;
      /** Tests and benches: the fused batches since the last take (or since
       *  `_fusedDabWork(true)`), and the counts restart. `iterations` is the
       *  kernels' thread-dab loop trips (per bin: its pixels in the region x
       *  its dabs), a clock-independent measure of the stamp's GPU work. */
      _fusedDabWorkTake(): { batches: number; dabs: number; iterations: number; regionPixels: number; maxBinTile: number };

      /** Monotonic PIXEL-content revision of the live canvas layer that owns
       *  `textureId`, or **-1** when no layer does (#493).
       *
       *  A stroke paints IN PLACE: a layer's texture id is only reassigned on
       *  layer creation, resize, and resize-undo, so texture identity is NOT a
       *  change signal. Anything caching per-layer work across mutations (the
       *  save + autosave PNG bakes) must key on this instead - keying on the id
       *  alone silently persisted pre-repaint pixels.
       *
       *  Treat -1 as "assume dirty". It is a sentinel, not a revision: two
       *  unknown textures both read -1 without being equal in any useful
       *  sense, so comparing it would resurrect the bug. */
      contentRevisionForTexture(textureId: string): number;

      /** Release a canvas explicitly. The handle becomes invalid. */
      release(canvasId: string): void;

      /** N5 cross-canvas op: full-layer copy from one (canvas, layer) to
       *  another. Pushes an undo entry on the destination canvas. Both
       *  canvases must be the same dimensions and neither can be mid-
       *  stroke. Returns false on validation failure.
       *
       *  `pushHistory: false` copies WITHOUT recording a history entry
       *  (and without clearing the destination's redo stack) — for
       *  transient writes that a gesture's commit/cancel balances out
       *  (lasso float cut + cancel-restore). Never use it for a write
       *  the user should be able to undo. */
      clonePixels(srcCanvasId: string, srcLayerId: string,
                  dstCanvasId: string, dstLayerId: string,
                  pushHistory?: boolean): boolean;
    };
  }
}

export {}
