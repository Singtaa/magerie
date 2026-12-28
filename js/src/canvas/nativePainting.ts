// nativePainting — thin wrapper over the native Canvas API. This is
// the production painting surface: `usePainting` holds one
// `NativeStrokeSession` per paintable node and drives every stroke
// through it.
//
// Ownership (#820): the session owns its native canvas, and the canvas
// owns its layer textures, composite and paint history. The paint-session
// directory (paintSessionDirectory.ts) owns the session in every state (a
// board paints with it, its node is deleted, its board unmounted, it is
// being evicted) and releases it exactly once, through releasePaintEntry;
// a board's map is a view, and paintSessionRegistry only indexes it.
//
// The boundary stays clean: `StrokeCoordinator` (JS) resolves
// pressure dynamics, jitter, scatter, falloff, flow into per-dab
// `(x, y, radius, opacity, rotation)`; `NativeStrokeSession` forwards
// to the native canvas, which stamps. No dynamics math crosses the
// boundary.

// #488 P2a test hook: running count of beginDabBatch() calls across all
// sessions. The frame-batching regression test asserts this does NOT grow
// with pointer-move count (moves only queue samples; batches happen once
// per display frame / at endStroke).
let dabBatchDebugCount = 0
export function getDabBatchDebugCount(): number { return dabBatchDebugCount }
//
// Image-node and brush-node strokes dispatch through `NativeStrokeSession`
// (which wraps `magerie.canvas`), and live display binds to
// `session.compositeTextureId`. Brush-preview utilities (brushAutoPreview,
// timelapse replay) route their dabs into native sessions too.
//
// Layer duplicate and the lasso float are native:
// `magerie.canvas.clonePixels(srcCanvas, srcLayer, dstCanvas, dstLayer)`
// pushes the undo entry itself.

import type { BlobStoreHandle, CanvasHandle, CanvasStrokeOpts, CanvasStrokeResult } from "../magerie"
import type { WetDabTerms } from "../magerie"

/**
 * Wrapper over a native `CanvasHandle` exposing its stroke lifecycle. Each session is bound to one canvas (one Image
 * node's worth of pixels); pairs with the existing per-(node, layer)
 * paint pattern.
 */
export class NativeStrokeSession {
    constructor(protected readonly canvas: CanvasHandle) {}

    private flushCatchUp: (() => void) | null = null

    /** Run before every flush of the recording to a save or a close (#766):
     *  the layer filter sync installs one that brings a filter output behind
     *  its pixels up to date first, so the timelapse does not end on the old
     *  output. Null removes it. */
    setFlushCatchUp(fn: (() => void) | null): void {
        this.flushCatchUp = fn
    }

    /**
     * Underlying canvas id. Persist in node params for cross-reload
     * resolution via `magerie.canvas.get(canvasId)`.
     */
    get canvasId(): string {
        return this.canvas.id
    }

    get width(): number {
        return this.canvas.width
    }

    get height(): number {
        return this.canvas.height
    }

    /** True iff a stroke is currently mid-flight on this canvas. */
    get isActive(): boolean {
        return this.canvas.isStrokeInProgress()
    }

    /**
     * Begin a stroke. Returns false when:
     *  - the canvas is already mid-stroke (must `commit` or `cancel` first)
     *  - the target layer doesn't exist
     *  - the target layer is locked
     *  - the GPU snapshot for undo failed
     */
    begin(layerId: string, opts: CanvasStrokeOpts): boolean {
        return this.canvas.beginStroke(layerId, opts)
    }

    /**
     * Apply a single fully-resolved dab: the stroke coordinator
     * upstream has already folded pressure
     * dynamics, jitter, falloff, and flow into `radius` and `opacity`.
     *
     * `rotation` is in radians; ignored for the round-brush path,
     * meaningful only when the stroke's `brushShapeTextureId` is set.
     */
    dab(x: number, y: number, radius: number, opacity: number, rotation: number = 0, final: boolean = true,
        wet?: WetDabTerms, roundness: number = 1): void {
        // Wet terms (pull / blur): the per-dab drag, fresh-paint fraction and
        // soften radius, already in this canvas's pixel units.
        this.canvas.dab(x, y, radius, opacity, rotation, final, wet?.pull, wet?.deposit, wet?.blurRadius, roundness)
    }

    /**
     * Commit the in-progress stroke. Returns the `CanvasStrokeResult`
     * the caller threads into the unified `ActionLog` (scope
     * `node:<canvasId>`). Null when no stroke is in progress.
     *
     * N2a/b/c release the pre-stroke snapshot here; N4 will retain it
     * in a per-canvas history stack so `undo()` can restore.
     */
    commit(): CanvasStrokeResult | null {
        return this.canvas.commitStroke()
    }

    /**
     * Cancel the in-progress stroke (Esc, pointer-cancel). Restores
     * the layer's pixels in place from the pre-stroke snapshot.
     */
    cancel(): void {
        this.canvas.cancelStroke()
    }

    /**
     * Dab batch mode (#248). Wrap a burst of dab() calls (the catch-up restamp
     * tick) in beginDabBatch()/endDabBatch() so the native canvas accumulates
     * them and flushes ONE batched stamp + ONE composite, instead of a
     * command-buffer commit + composite per dab. Smudge/pull dabs still stamp
     * immediately even inside a batch.
     */
    beginDabBatch(): void {
        dabBatchDebugCount++
        this.canvas.beginDabBatch()
    }
    endDabBatch(): void {
        this.canvas.endDabBatch()
    }

    /**
     * Bind a selection mask texture for the current and future
     * dabs. Empty string clears the binding. The mask is owned by
     * the lasso runtime (N5); this is a non-owning reference.
     */
    setSelectionMask(maskTextureId: string): void {
        if (maskTextureId === "") this.canvas.clearSelectionMask()
        else this.canvas.setSelectionMask(maskTextureId)
    }

    /** Release the underlying canvas. Idempotent. */
    release(): void {
        this.canvas.release()
    }

    // Stroke-lifecycle surface
    //
    // The native canvas owns layers + history, so most of these forward
    // to the underlying handle with light naming differences.

    /** Active layer id. Production callers usually set this once on
     *  session creation and read it whenever they need a render
     *  target. Default tracks the canvas's notion of "active layer". */
    get activeLayerId(): string {
        return this.canvas.activeLayer()
    }
    setActiveLayer(layerId: string): void {
        this.canvas.setActiveLayer(layerId)
    }

    /** GPU texture id of the currently-active layer. Use this for
     *  `<Image textureId>` in the rendering path. */
    get currentTextureId(): string {
        return this.canvas.layerTextureId(this.activeLayerId)
    }

    /** GPU texture id of an arbitrary layer by id. Used by the Layers
     *  popover thumbnail path (#137 Phase 4) — when display routes
     *  through native, JS engine canvases stay blank, so thumbnails
     *  must read directly from the native per-layer texture.
     *  Returns empty string when the layer doesn't exist. */
    layerTextureId(layerId: string): string {
        return this.canvas.layerTextureId(layerId)
    }

    /** GPU texture id of the full layered composite (#137 Phase 4
     *  display swap). Returns a recomputed composite-of-all-visible-
     *  layers texture; the id changes whenever any layer is painted or
     *  layer-props affecting the composite change. Caller should re-
     *  read after each paint tick (the ImageNode native binding does
     *  this through the playbackStore subscription). */
    get compositeTextureId(): string {
        return this.canvas.compositeTextureId()
    }

    /** Add / remove / list layers — forwarded for the painting hook
     *  whose API contract surfaces these directly. */
    addLayer(props?: Parameters<CanvasHandle["addLayer"]>[0]): string {
        return this.canvas.addLayer(props)
    }
    removeLayer(layerId: string): boolean {
        return this.canvas.removeLayer(layerId)
    }
    listLayers(): string[] {
        return this.canvas.listLayers()
    }

    /** Native paint history — wired through Canvas's per-canvas
     *  undo/redo stacks. */
    undo(): boolean {
        return this.canvas.undo()
    }
    redo(): boolean {
        return this.canvas.redo()
    }
    historyCursor(): number {
        return this.canvas.historyCursor()
    }
    historySize(): number {
        return this.canvas.historySize()
    }
    /** Entry identity (#766): see CanvasHandle.historyTopSerial. */
    historyTopSerial(): number {
        return this.canvas.historyTopSerial()
    }
    discardHistoryThrough(serial: number): number {
        return this.canvas.discardHistoryThrough(serial)
    }
    historyDroppedForMemory(): number {
        return this.canvas.historyDroppedForMemory()
    }
    clearHistory(): void {
        this.canvas.clearHistory()
    }

    /** Replace the canvas dimensions + every layer's pixels in one
     *  undoable step (#333). `layerTexturePairs` is a FLAT array
     *  `[layerId0, texId0, ...]`; each texId is a caller-produced texture
     *  sized `newWidth × newHeight`. The canvas retains each texture; the
     *  caller releases its own refs after the call. Backs the image-node
     *  resize / crop / rotate actions. */
    resizeCanvas(newWidth: number, newHeight: number, layerTexturePairs: string[]): boolean {
        return this.canvas.resizeCanvas(newWidth, newHeight, layerTexturePairs)
    }
    /** Direct-jump scrub. Equivalent to looping undo/redo to `target`,
     *  but with O(unique layers) GPU ops instead of O(|delta|). Moves
     *  the REAL cursor — for a non-destructive look at a past state use
     *  `renderHistoryFrame` instead. */
    seekHistory(target: number): boolean {
        return this.canvas.seekHistory(target)
    }
    /** Read-only composite of the canvas as it looked at history cursor
     *  `target` (#458). Returns a canvas-owned texture id ("" on
     *  failure) without moving the cursor or touching layer pixels.
     *  Powers the scrubber's preview-while-dragging and the Timelapse
     *  bake. Do not release the returned texture. */
    renderHistoryFrame(target: number): string {
        return this.canvas.renderHistoryFrame(target)
    }
    /** One-pass history walk (#766 P2-3): renderHistoryFrame for targets
     *  visited in non-decreasing order, in O(depth) total instead of
     *  O(depth^2). historyWalkFrame returns "" when the walk cannot serve
     *  a target; render it with renderHistoryFrame then. Always pair
     *  beginHistoryWalk with endHistoryWalk (it frees the walk's patches).
     *  See CanvasHandle.beginHistoryWalk. */
    beginHistoryWalk(): boolean {
        return this.canvas.beginHistoryWalk()
    }
    historyWalkFrame(target: number): string {
        return this.canvas.historyWalkFrame(target)
    }
    endHistoryWalk(): void {
        this.canvas.endHistoryWalk()
    }

    /** Timelapse recording log (#461) — full-session, composite-space,
     *  CPU-compressed. Armed per Image-node session (ensureNativeSession)
     *  unless `params.timelapseRecording === false`. See magerie.d.ts. */
    startTimelapseRecording(): void { this.canvas.startTimelapseRecording() }
    stopTimelapseRecording(): void { this.canvas.stopTimelapseRecording() }
    isTimelapseRecording(): boolean { return this.canvas.isTimelapseRecording() }
    setTimelapseDabCapture(on: boolean): void { this.canvas.setTimelapseDabCapture(on) }
    isTimelapseDabCapture(): boolean { return this.canvas.isTimelapseDabCapture() }
    timelapseFrameCount(): number { return this.canvas.timelapseFrameCount() }
    renderTimelapseFrame(index: number): string { return this.canvas.renderTimelapseFrame(index) }
    endTimelapseReplay(): void { this.canvas.endTimelapseReplay() }
    timelapseEventTimesMs(): number[] { return this.canvas.timelapseEventTimesMs() }
    timelapseQueuedFrameCount(): number { return this.canvas.timelapseQueuedFrameCount() }
    timelapseQueuedEventTimesMs(): number[] { return this.canvas.timelapseQueuedEventTimesMs() }
    timelapseByteSize(): number { return this.canvas.timelapseByteSize() }
    timelapseStorage(): ReturnType<CanvasHandle["timelapseStorage"]> { return this.canvas.timelapseStorage() }
    timelapseIsStale(): boolean { return this.canvas.timelapseIsStale() }
    timelapseRevision(): number { return this.canvas.timelapseRevision() }
    purgeTimelapse(): void { this.canvas.purgeTimelapse() }
    /** A history scrub's walk records one event at its end (#766 P2-11). */
    beginTimelapseSeek(): void { this.canvas.beginTimelapseSeek() }
    endTimelapseSeek(): void { this.canvas.endTimelapseSeek() }
    serializeTimelapse(): Uint8Array | undefined {
        this.flushCatchUp?.()
        return this.canvas.serializeTimelapse()
    }
    /** See magerie-canvas.d.ts (CanvasHandle.addTimelapseSource). */
    addTimelapseSource(docPath: string, assetId: string, hash: string): boolean {
        return this.canvas.addTimelapseSource(docPath, assetId, hash)
    }
    /** See magerie-canvas.d.ts (CanvasHandle.referenceTimelapseSources). */
    referenceTimelapseSources(store: BlobStoreHandle, assetIds: string[]): number {
        this.flushCatchUp?.()
        return this.canvas.referenceTimelapseSources(store, assetIds)
    }
    /** Write the recording into a document store natively (#766 P1-4):
     *  new segments, then the manifest. `store` comes from
     *  DocumentHandle.withNativeStore. */
    saveTimelapseTo(store: BlobStoreHandle, nodeId: string): boolean {
        this.flushCatchUp?.()
        return this.canvas.saveTimelapseTo(store, nodeId)
    }
    sealTimelapseForBackup(): number { return this.canvas.sealTimelapseForBackup() }
    timelapseSegmentWritesInFlight(): number { return this.canvas.timelapseSegmentWritesInFlight() }
    saveTimelapseManifestTo(store: BlobStoreHandle, nodeId: string): boolean {
        this.flushCatchUp?.()
        return this.canvas.saveTimelapseManifestTo(store, nodeId)
    }
    loadTimelapse(bytes: ArrayBuffer | Uint8Array): boolean { return this.canvas.loadTimelapse(bytes) }
    /** See magerie-canvas.d.ts (CanvasHandle.resumeTimelapse). */
    resumeTimelapse(docPath: string, nodeId: string, extraFolder: string | undefined, manifestHash: string): ReturnType<CanvasHandle["resumeTimelapse"]> {
        return this.canvas.resumeTimelapse(docPath, nodeId, extraFolder, manifestHash)
    }
    timelapseResumeState(): ReturnType<CanvasHandle["timelapseResumeState"]> { return this.canvas.timelapseResumeState() }
    prependTimelapse(bytes: ArrayBuffer | Uint8Array): boolean { return this.canvas.prependTimelapse(bytes) }
    cancelTimelapseResume(): void { this.canvas.cancelTimelapseResume() }

    /** Clear the active layer to a fully-transparent blank. Pushes an
     *  undo entry so the clear is reversible; history is kept across
     *  clears. */
    clear(): void {
        const layer = this.activeLayerId
        if (!layer) return
        const layerTex = this.canvas.layerTextureId(layer)
        if (!layerTex) return
        // Use the native cross-canvas helper to capture a snapshot,
        // clear, and record undo in one shot. We use clonePixels with
        // a fresh transparent canvas as source — that path already
        // pushes the destination undo entry for us.
        if (typeof magerie === "undefined" || !magerie.canvas || !magerie.gpu) return
        const blankCanvas = magerie.canvas.create(this.canvas.width, this.canvas.height)
        if (!blankCanvas) return
        const blankLayer = blankCanvas.addLayer()
        magerie.canvas.clonePixels(blankCanvas.id, blankLayer, this.canvasId, layer)
        blankCanvas.release()
    }

    /** Replace the active layer's pixels with the contents of an
     *  external GPU texture. Used by image-action handlers (flip /
     *  rotate / crop / resize). Pushes an undo entry via the
     *  cross-canvas clonePixels path — a temp canvas holds the
     *  source pixels long enough for clonePixels to snapshot the
     *  current layer and overwrite it. */
    replaceCanvas(sourceTextureId: string): void {
        const layer = this.activeLayerId
        if (!layer) return
        if (typeof magerie === "undefined" || !magerie.canvas || !magerie.gpu) return
        const w = this.canvas.width
        const h = this.canvas.height
        const temp = magerie.canvas.create(w, h)
        if (!temp) return
        const tempLayer = temp.addLayer()
        const tempTex = temp.layerTextureId(tempLayer)
        // Move the source pixels into the temp layer via Normal blit.
        magerie.gpu.blitTexture(tempTex, sourceTextureId, 0, 0, 0, 0, w, h, 0, 1.0)
        // clonePixels handles the history snapshot + replace atomically.
        magerie.canvas.clonePixels(temp.id, tempLayer, this.canvasId, layer)
        temp.release()
    }

    /** Reset the in-flight stroke layer without ending the stroke: clears
     *  the accumulated dabs (and per-dab carry state, plus any dab batch
     *  still pending) while keeping the stroke open. The live preview is
     *  refreshed over the removed ink's bounds, so a re-stamp that lands
     *  somewhere else does not leave the old one on screen. Used by
     *  end-taper (re-stamp the buffered stroke with the trailing envelope
     *  on lift) and QuickShape (swap freehand for the snapped shape). */
    clearStrokeLayer(): void {
        this.canvas.clearStrokeLayer()
    }

}

/**
 * Construct a session against a fresh native canvas of the given
 * pixel dimensions. Convenience for callers that don't already have
 * a handle. Returns null if `magerie.canvas` isn't available.
 */
export function createNativeStrokeSession(width: number, height: number): NativeStrokeSession | null {
    if (typeof magerie === "undefined" || !magerie.canvas) return null
    const handle = magerie.canvas.create(width, height)
    if (!handle) return null
    return new NativeStrokeSession(handle)
}
