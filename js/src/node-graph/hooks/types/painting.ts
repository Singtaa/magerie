// node-graph/hooks types: painting on Image nodes, the lasso, text and Color
// Drop (#926 A8).

import type { Connection, ContextMenuItem, ImageAction } from "../../types"
import type { CommitChange, FloatingOverlay, GetActiveLayerTexture, GetNodeCanvasDims, LiftedSource, OpsBbox, PixelClipboardEntry, Selection, SelectionMask, SetActiveLayerTexture, Transformation } from "../../../lasso"
import type { NativeStrokeSession, PaintSessionEntry, StrokeProjector } from "../../../canvas"
import type { PlaybackStore } from "../../../pipeline"
import type { BrushSettings, BrushSettingsSource, Dab, StrokeCoordinatorLike } from "../../../brush"
import type { DocumentHandle } from "../../../document"
import type { Layer, LayerAction } from "../../../nodes"
import type { Action, ActionKind, ActionLog, Scope } from "../../../actions"
import type { NativeSessionEntry } from "../usePainting"
import type { ActiveStrokes } from "../activeStrokes"
import type { PickedColor } from "../pickColor"
import type React from "react"
import type { Dispatch, MutableRefObject, SetStateAction } from "react"
import type { LayerStack, PaintingBoard } from "../usePaintingLayerOps"
import type { ChangePhase } from "../../../utils"
import type { AppSettings } from "../../../settings"
import type { QuickShapeActions } from "../useQuickShape"
import type { GraphNode, TextObject } from "../../../graph-model"
import type { TryStartDragOpts } from "../useFloatingPixelDrag"
import type { CommitResult } from "../useLassoTransform"

export interface NodePaintSignal {
    /** Re-render the slot of `nodeId` (its paint session changed state). */
    notify: (nodeId: string) => void
    /** Note that `nodeId`'s session began; `flush` signals it. A dab begins
     *  a session mid-stroke, so the signal waits for the stroke's next flush
     *  point (end of beginStroke, the next move) instead of rendering inside
     *  the dab. */
    markBegun: (nodeId: string) => void
    /** Signal every node marked since the last flush. */
    flush: () => void
    /** The node's signal revision. */
    revision: (nodeId: string) => number
    subscribe: (nodeId: string, listener: () => void) => () => void
    /** Every node's signals, for a view that lists all sessions (the debug
     *  probe's canvas ids), with its own revision. */
    revisionAll: () => number
    subscribeAll: (listener: () => void) => () => void
    /** A stroke frame landed dabs on `nodeId` (once a display frame while
     *  it paints): for a view drawing that node's picture live, such as a
     *  Mesh node's preview of the picture its material wears. Imperative: a
     *  listener reads what it needs, nothing re-renders by itself. */
    painted: (nodeId: string) => void
    subscribePainted: (listener: (nodeId: string) => void) => () => void
}

export interface StrokeActiveChannel {
    /** True between a stroke's begin and its end. */
    get: () => boolean
    /** Set by the pointer handler at a stroke's begin and by the stroke-end
     *  hook; notifies the subscribers only when the value changes. */
    set: (active: boolean) => void
    subscribe: (listener: () => void) => () => void
}

export type ColorDropPhase =
    | "drag-noTarget"
    | "drag-hovering"
    | "drag-tuning"

export interface ColorDropColor { r: number; g: number; b: number }

export interface ColorDropTarget {
    nodeId: string
    layerId: string | null
    canvasW: number
    canvasH: number
    /** World-coord rect of the visible texture area on the node. */
    rectX: number
    rectY: number
    rectW: number
    rectH: number
    /** Seed point in texture-pixel coords. */
    seedTexX: number
    seedTexY: number
    /** Active threshold (0..1). */
    threshold: number
    slideAnchorX: number
    slideAnchorThreshold: number
    previewTextureId: string | null
    /** Owned; also the alpha mask when `alphaLock` is set. */
    layerSnapshotId: string | null
    /** The drop's map (owned), null until it lands from the worker: then the
     *  mask for any threshold is one shader pass. */
    bottleneckTextureId: string | null
    /** Cancels the map while it is on the worker; null once it landed. */
    cancelMap: (() => void) | null
    /** One per acquire: which drop a landing map belongs to. */
    dropId: number
    /** The layer filled, borrowed from the session, and its
     *  `contentRevisionForTexture` at the drop (-1: unknown, not checked). A
     *  fill lands only on the pixels it was computed from. */
    layerTextureId: string
    layerRevision: number
    /** At acquire time. Locks output alpha to the snapshot's so the fill can't
     *  grow the layer's coverage, like a brush stroke. */
    alphaLock: boolean
    /** At acquire time, canvas-texture coords (1 inside, 0 outside); null =
     *  no selection. Multiplied into the fill mask so the fill honours the
     *  selection like brush strokes. Borrowed from the lasso registry /
     *  rasterizer cache: do NOT release. */
    lassoMaskId: string | null
}

export interface ColorDropDragState {
    color: ColorDropColor
    cursorX: number
    cursorY: number
    /** Pre-dwell only; once acquired, `target` carries the node. */
    hoveredNodeId: string | null
    target: ColorDropTarget | null
    phase: ColorDropPhase
}

export interface ColorDropApi {
    begin: (color: ColorDropColor, containerX: number, containerY: number) => void
    move: (containerX: number, containerY: number) => void
    end: () => void
    cancel: () => void
    isActive: () => boolean
}

export interface UseColorDropDragOptions {
    nodes: GraphNode[]
    screenToWorld: (containerX: number, containerY: number) => { x: number; y: number }
    getColorDropTarget: UsePaintingResult["getColorDropTarget"]
    commitColorDropFill: UsePaintingResult["commitColorDropFill"]
    /** The brush path's helper, so the fill clips to the same selection. */
    getOrBuildLassoMask: UsePaintingResult["getOrBuildLassoMask"]
    /** null when no marquee is active. */
    lassoSelectionRef: React.MutableRefObject<Selection | null>
    /** The board's history: a fill released before its map lands is dropped
     *  when anything is done, undone or redone first. */
    history: Pick<ActionLog, "subscribe">
}

export interface UseColorDropDragResult {
    state: ColorDropDragState | null
    api: ColorDropApi
}

export interface ActiveStroke {
    nodeId: string
    session: NativeStrokeSession
}

export interface UsePaintingOptions {
    latestNodesRef: React.MutableRefObject<GraphNode[]>
    latestConnectionsRef: React.MutableRefObject<Connection[]>
    playbackStore?: PlaybackStore
    /** The committed brush settings, read when a stroke starts (#912): a
     *  settings change does not re-render the board. Absent: a basic
     *  procedural brush. */
    brushSettings?: BrushSettingsSource
    /** Millisecond clock for time-based painting (#667). See NodeGraph's `paintClock`. */
    paintClock?: () => number
    onPaintStroke?: (nodeId: string, paintVersion: number, brushPreviewStroke?: { points: Array<{ x: number; y: number; pressure: number; t?: number; tiltX?: number; tiltY?: number }>; sizeRatio: number; aspect: number; opacity: number; strokeId?: string }) => void
    onRegisterPaintCanvas?: (nodeId: string, textureId: string, stateKey?: string) => void
    onClearPaintCanvas?: (nodeId: string, stateKey?: string) => void
    getNodeInstanceState?: <T = unknown>(nodeId: string, key: string) => T | undefined
    docContext: {
        readAsset: (ref: string) => ArrayBuffer | null
        handle: DocumentHandle | null
    } | null
    screenToWorld: (screenX: number, screenY: number) => { x: number; y: number }
    handleParamChange: (nodeId: string, paramKey: string, value: unknown) => void
    /** #151 Phase 2: write a snapshot of layer state into the canonical
     *  graph (NodeGraph local `setNodes` + emit `layerOp` action so
     *  useGraphActions updates its own copy). Used by both forward
     *  layer ops (handleLayerAction) and by `buildLayerOpAction`'s
     *  apply/revert during undo/redo. The caller (NodeGraph) provides
     *  the implementation. */
    applyLayerSnapshot: (
        nodeId: string,
        layers: ReadonlyArray<Layer>,
        activeLayerId: string | undefined,
    ) => void
    /** A no-op kept for callers: native sessions persist through the C++
     *  canvas registry, so a subgraph transition has no JS state to keep. */
    // subgraphTransitioningRef removed (#154) — see `_documentKey`
    // stamping in NodeGraph.emitAction and the gate in App.handleAction.

    suspendTick?: () => void
    resumeTick?: () => void
    isPlayingRef?: React.MutableRefObject<boolean>
    lassoSelectionRef?: React.MutableRefObject<Selection | null>
    actionLog: ActionLog
    /** A finished stroke would truncate `discardCount` redo entries (at or
     *  over `scrubConfirmThreshold`): it is painted but held, its Action not
     *  appended, so the board asks. `commit` keeps it (truncates redo),
     *  `cancel` takes it back. A new stroke, undo/redo or unmount resolve
     *  it too (paintHeldStroke.ts). Undefined: every stroke commits. */
    onScrubConfirmRequested?: (info: ScrubConfirmInfo) => void
    /** The held stroke was resolved, by the dialog or by anything else (a new
     *  stroke, undo/redo, unmount): close the dialog (#767). */
    onScrubConfirmResolved?: () => void
    /** A stroke was refused on a node, and why: pixels it shows have not
     *  loaded (#935). Once per stroke per node. */
    onPaintRefused?: (message: string) => void
    /** Called when painting begins on a node (AGR P3.1 eval-thread deferral). */
    onPaintSessionBegin?: (nodeId: string) => void
    /** Called when painting ends on a node (AGR P3.1 eval-thread deferral). */
    onPaintSessionEnd?: (nodeId: string) => void
    /** Once per stroke end, however it ends (the Up, the #511 physical lift,
     *  a lost capture, unmount): the board's one cleanup home (#767). */
    onStrokeEnded?: () => void
    /** Post-lift taper settle (#552): the end taper converges over frames
     *  after pen-up instead of snapping in one, with the stroke commit
     *  deferred to settle end. Default OFF — the app's live path opts in
     *  explicitly; tests/replay keep instant resolves. */
    strokeSettleEnabled?: boolean
}

/** Payload for {@link UsePaintingOptions.onScrubConfirmRequested}. */
export interface ScrubConfirmInfo {
    /** Number of redo entries the new stroke will truncate when committed. */
    discardCount: number
    /** Finalize the stroke: append the Action, truncating the redo branch. */
    commit: () => void
    /** Revert the native stroke and discard the pending Action without
     *  appending — preserves the redo branch. */
    cancel: () => void
}

export interface UsePaintingResult extends Pick<UsePaintingLayerOpsResult, "setLayerTexture" | "getLayerStack"> {
    paintOverlayVersion: number
    paintSignal: NodePaintSignal   // per-node "your session began": only that slot re-renders (#784)
    /** Bump when pixels change outside stroke/layer-op paths (e.g. flipbook doc-load hydration) so slots re-resolve paintedTextureId. */
    setPaintOverlayVersion: React.Dispatch<React.SetStateAction<number>>
    /** Per-RAW-node NativeStrokeSession entries — one per paintable node
     *  (image OR brush). Single source of truth for canvas pixels,
     *  layers, composite, and undo/redo history. */
    nativeSessionsRef: React.MutableRefObject<Map<string, NativeSessionEntry>>
    /** usePaintSessionAdoption's: what an undo step walks (#823 S3). */
    resolveSession: (rawNodeId: string) => NativeSessionEntry | undefined
    /** Push the supplied layer state to the native session. Callers MUST
     *  pass the explicit `layers` + `activeId` they want native to reflect
     *  — there is NO fallback read from `latestNodesRef` to avoid the
     *  stale-ref bug class. Called from NodeGraph's `handleLayerAction`
     *  after every mutation, and from the `initialGraph` sync effect on
     *  undo/redo with the post-undo layer state. */
    syncNativeLayersForNode: (nodeId: string, layers: ReadonlyArray<Layer>, activeId?: string) => void
    /** The board's in-flight strokes, by tracking key (#820 item 4). */
    activeStrokes: ActiveStrokes
    brushSettings: BrushSettingsSource
    handleImageAction: (nodeId: string, action: ImageAction) => void
    /** `settingsOverride` (MCP agent strokes): explicit BrushSettings for
     *  THIS stroke, replacing the app-state `brushSettings`. App tool
     *  state does not flush synchronously inside an MCP handler, so a
     *  per-stroke override is the deterministic path; pointer-driven
     *  strokes never pass it and behave exactly as before. */
    beginStroke: (containerX: number, containerY: number, pressure: number, viewportScale: number, tiltX?: number, tiltY?: number, timestamp?: number, pointerType?: string, settingsOverride?: BrushSettings) => void
    /** Set the clone-stamp source anchor (world coords). */
    setCloneSource: (worldX: number, worldY: number) => void
    /** World-space clone source anchor, or null if unset. */
    cloneSourceAnchorRef: React.MutableRefObject<{ x: number; y: number } | null>
    spotHeal: (containerX: number, containerY: number, viewportScale: number) => void
    /** Alt-to-pick: the colour an Image node shows at container coords. */
    pickColorAt: (containerX: number, containerY: number) => PickedColor | null
    /** A pointer's sample; false (nothing queued) while the stroke is an
     *  agent's: a hover must not join it. */
    continueStroke: (containerX: number, containerY: number, pressure: number, modifiers?: { shift: boolean }, tiltX?: number, tiltY?: number, timestamp?: number, rawX?: number, rawY?: number, injected?: boolean) => boolean
    /** The agent's sample (paint bridge), only into a stroke it began. */
    continueAgentStroke: (containerX: number, containerY: number, pressure: number, tiltX?: number, tiltY?: number) => boolean
    /** True when the stroke touched a canvas (it commits one undo entry). */
    endStroke: () => boolean
    /** A stroke painted somewhere other than the board (on a 3D model): the
     *  board's brush, dynamics and stroke machinery, dabs on a screen canvas
     *  projected onto the Image node's active layer. Continue and end it with
     *  continueStroke / endStroke, window points as `rawX` / `rawY` too.
     *  An error says why it cannot start (and nothing started). */
    beginSurfaceStroke: (spec: SurfaceStrokeSpec, x: number, y: number, pressure: number, tiltX?: number, tiltY?: number, timestamp?: number, pointerType?: string) => { ok: true } | { error: string }
    /** Open a paint group: strokes until endPaintGroup fold into ONE undo
     *  entry (agent fills expand to many engine strokes; see #524). */
    beginPaintGroup: () => void
    /** Close the group, appending one composite Action. Returns how many
     *  strokes it folded (0 when none / no group open). */
    endPaintGroup: (label: string) => number
    isStroking: () => boolean
    /** #770 P1.4 test probe: [dabs the native router stamped itself, dabs it
     *  sent through the JS full paths]; null before a stroke made one. */
    nativeDabRouterStats: () => [number, number] | null
    /** Fast-forward an in-flight post-lift taper settle (#552): fire the
     *  remaining tail dabs at their final targets and run the held stroke
     *  commit synchronously. Idempotent; no-op when nothing is settling. */
    finishPendingSettle: () => void
    /** Take back a stroke held behind the scrub-confirm dialog (undo/redo
     *  call it first). True when one was held. */
    cancelHeldStroke: () => boolean
    /** Ensure a NativeStrokeSession exists for the given node id. Works
     *  for both image and brush nodes — both flavors store their
     *  session in `nativeSessionsRef`. Returns the entry so tests can
     *  inspect (production callsites use it for side-effects only). */
    getOrCreateBrushEngine: (nodeId: string, existingTextureId: string | undefined, texW: number, texH: number) => NativeSessionEntry | undefined
    getOrBuildLassoMask: (node: GraphNode, selection: Selection | null, canvasW: number, canvasH: number) => string | null | ""
    resolveNodeTexture: (node: GraphNode, layerId?: string) => { texId: string | undefined; texW: number; texH: number }
    disposeBrushEngines: (nodeIds: string[]) => void
    recompositeNode: (nodeId: string, layers: ReadonlyArray<Layer>) => void
    disposeLayerEngine: (nodeId: string, layerId: string) => void
    getLayerThumbnailTextureId: (nodeId: string, layerId: string) => string | undefined
    updateLayerThumbnail: (nodeId: string, layerId: string) => void
    buildPaintAction: (rawNodeId: string, keys: ReadonlyArray<string>, label: string, kind: ActionKind, nativeSteps?: number) => Action
    /** #151 Phase 2: build an Action whose apply/revert push a layer
     *  snapshot to native + emit a `layerOp` action through
     *  `applyLayerSnapshot`. Returned Action is appendable to the
     *  per-Image-node ActionLog scope (`node:<id>`). Two actions with
     *  the same `mergeKey` are mergeable via the ActionLog merge slot
     *  — used for opacity-slider drag coalescing. */
    buildLayerOpAction: (args: BuildLayerOpActionArgs) => Action
    clearBrushPreview: (nodeId: string) => void
    getRecordedStroke: (nodeId: string) => { points: Array<{ x: number; y: number; pressure: number; t?: number; tiltX?: number; tiltY?: number }>; sizeRatio: number; aspect: number; opacity: number; strokeId: string } | undefined
    setRecordedStroke: (nodeId: string, stroke: { points: Array<{ x: number; y: number; pressure: number; t?: number; tiltX?: number; tiltY?: number }>; sizeRatio: number; aspect: number; opacity: number; strokeId: string } | undefined) => void
    getActiveLayerTexture: (nodeId: string) => { textureId: string; layerId: string | null } | null
    setActiveLayerTexture: (nodeId: string, newTextureId: string, opts?: { markMutation?: boolean; history?: boolean }) => void
    revertLayerSwaps: (nodeId: string, count: number) => void
    redoLayerSwaps: (nodeId: string, count: number) => void
    discardOldestLayerSwaps: (nodeId: string, count: number, which: "undo" | "redo") => void
    clearLassoMaskCache: () => void
    getFilteredTexture: (nodeId: string, layerId: string) => string | undefined
    /** Resolve the active layer's native texture and canvas size for
     *  the Color Drop tool's read-side ops (seed-pixel sampling,
     *  bottleneck-map compute, preview compositing). Returns null if
     *  the node has no native session yet, is locked, or has no active
     *  layer. The returned `layerTextureId` is borrowed from the
     *  native canvas — DO NOT release it. `alphaLock` mirrors the
     *  active layer's flag so the caller can restrict the fill to
     *  existing-alpha pixels (matches brush-stroke behaviour). */
    getColorDropTarget: (nodeId: string) => {
        layerTextureId: string
        layerId: string | null
        canvasW: number
        canvasH: number
        alphaLock: boolean
    } | null
    /** Commit a Color Drop fill: blits `finalTextureId` (the composited
     *  layer-with-fill) into the active layer via the same path used
     *  by lasso V-tool / image actions, and appends a "Color Drop"
     *  entry to the per-Image-node ActionLog so Cmd+Z reverts it. */
    commitColorDropFill: (nodeId: string, finalTextureId: string) => void
}

export interface UsePaintingLassoMaskOptions {
    /** Owned by usePainting — read for the native maskForCanvas path. */
    nativeSessionsRef: MutableRefObject<Map<string, NativeSessionEntry>>
}

export interface UsePaintingLassoMaskResult {
    getOrBuildLassoMask: (
        node: GraphNode,
        selection: Selection | null,
        canvasW: number,
        canvasH: number,
    ) => string | null | ""
    clearLassoMaskCache: () => void
}

export interface BuildLayerOpActionArgs {
    rawNodeId: string
    label: string
    beforeLayers: ReadonlyArray<Layer>
    beforeActiveId: string | undefined
    afterLayers: ReadonlyArray<Layer>
    afterActiveId: string | undefined
    /** Runs at apply time, `revertSideEffect` at revert. Both must be
     *  idempotent: they run on undo and redo. */
    forwardSideEffect?: () => void
    revertSideEffect?: () => void
    /** Same key and scope merge into one entry (one slider drag, one undo). */
    mergeKey?: string
    /** Canvas history entries the side effects CONSUME: 1 when revert walks
     *  `handle.undo()` and redo `handle.redo()` (mergeDown, compositeImage);
     *  0 for prop snapshots and duplicate (whose redo re-pushes a clone). */
    canvasHistoryCost?: number
    /** Default: the node's paint scope. `setFilter` passes "graph". */
    scope?: Scope
}

export interface UsePaintingLayerOpsOptions {
    latestNodesRef: MutableRefObject<GraphNode[]>
    nativeSessionsRef: MutableRefObject<Map<string, NativeSessionEntry>>
    /** Late-bound by usePainting. */
    ensureNativeSessionRef: MutableRefObject<(
        rawNodeId: string,
        canvasW: number,
        canvasH: number,
        activeLayerId: string,
    ) => NativeSessionEntry | undefined>
    syncNativeLayersForNodeRef: MutableRefObject<(nodeId: string, layers: ReadonlyArray<Layer>, activeId?: string) => void>
    applyLayerSnapshotRef: MutableRefObject<(nodeId: string, layers: ReadonlyArray<Layer>, activeId?: string) => void>
    onRegisterPaintCanvasRef: MutableRefObject<UsePaintingOptions["onRegisterPaintCanvas"]>
    onPaintStrokeRef: MutableRefObject<UsePaintingOptions["onPaintStroke"]>
    getPipelineRegistrationTextureId: (nodeId: string, layerId: string | null) => string | undefined
    updateLayerThumbnail: (nodeId: string, layerId: string) => void
    setPaintOverlayVersion: Dispatch<SetStateAction<number>>
    actionLog: ActionLog
    resolveSession: PaintingBoard["resolveSession"]
    handleParamChange: PaintingBoard["handleParamChange"]
}

export interface UsePaintingLayerOpsResult {
    buildPaintAction: (rawNodeId: string, keys: ReadonlyArray<string>, label: string, kind: ActionKind, nativeSteps?: number) => Action
    buildLayerOpAction: (args: BuildLayerOpActionArgs) => Action
    getActiveLayerTexture: (nodeId: string) => { textureId: string; layerId: string | null } | null
    setActiveLayerTexture: (nodeId: string, newTextureId: string, opts?: { markMutation?: boolean; history?: boolean }) => void
    /** Top first, with live textures; creates the session if needed. Null for
     *  anything but a plain image node. */
    getLayerStack: (nodeId: string) => LayerStack | null
    /** setActiveLayerTexture for a named layer (null: the unnamed one). */
    setLayerTexture: (nodeId: string, layerId: string | null, newTextureId: string, opts?: { markMutation?: boolean; history?: boolean }) => void
    revertLayerSwaps: (nodeId: string, count: number) => void
    redoLayerSwaps: (nodeId: string, count: number) => void
    discardOldestLayerSwaps: (nodeId: string, count: number, which: "undo" | "redo") => void
    board: () => PaintingBoard
}

export interface UsePaintingImageActionsOptions {
    /** The board a resize / crop / rotate step acts on when applied; see
     *  usePaintingLayerOps. */
    board: () => PaintingBoard
    latestNodesRef: MutableRefObject<GraphNode[]>
    activeStrokes: ActiveStrokes
    /** Resize re-acquires its session here on each undo / redo: it may have
     *  been recreated. */
    nativeSessionsRef: MutableRefObject<Map<string, NativeSessionEntry>>
    /** Late-bound: defined after this hook's call site. */
    ensureNativeSessionRef: MutableRefObject<(
        rawNodeId: string,
        canvasW: number,
        canvasH: number,
        jsLayerKey: string,
    ) => NativeSessionEntry | undefined>
    onRegisterPaintCanvasRef: MutableRefObject<UsePaintingOptions["onRegisterPaintCanvas"]>
    onPaintStrokeRef: MutableRefObject<UsePaintingOptions["onPaintStroke"]>
    handleParamChange: (nodeId: string, paramKey: string, value: unknown, phase?: ChangePhase, transient?: boolean) => void
    getPipelineRegistrationTextureId: (nodeId: string, layerId: string | null) => string | undefined
    updateLayerThumbnail: (nodeId: string, layerId: string) => void
    buildPaintAction: (rawNodeId: string, keys: ReadonlyArray<string>, label: string, kind: ActionKind, nativeSteps?: number) => Action
    actionLog: ActionLog
    setPaintOverlayVersion: Dispatch<SetStateAction<number>>
    /** The Content-Aware Fill region. */
    lassoSelectionRef?: MutableRefObject<Selection | null>
}

export interface UsePaintingImageActionsResult {
    handleImageAction: (nodeId: string, action: ImageAction) => void
}

export interface UsePaintingQuickShapeOptions {
    /** Enable, dwell, confidence. */
    userSettingsRef: MutableRefObject<AppSettings | undefined>
    /** Null outside a stroke, which also gates it. */
    brushSettingsRef: MutableRefObject<BrushSettings | null>
    strokeCoordinatorRef: MutableRefObject<StrokeCoordinatorLike | null>
    activeStrokes: ActiveStrokes
    /** Late-bound: defined after this hook runs. */
    handleWorldDabRef: MutableRefObject<(dab: Dab) => void>
    flushPaintDisplayRef: MutableRefObject<() => void>
    /** The DWELL clock, ms, default Date.now. A virtual-clock host must pass
     *  its own: a wall-clock dwell rewrites a recorded stroke (NodeGraph's
     *  `paintClock`). */
    nowRef?: MutableRefObject<(() => number) | undefined>
    /** Seeds the snapped shape's random rotations. */
    strokeIdRef?: MutableRefObject<string>
}

export interface UsePaintingQuickShapeResult {
    actions: QuickShapeActions
    /** True when consumed, so the caller skips its freehand path. A stale
     *  replay is consumed and ignored. */
    handleSnappedPointer: (
        worldX: number, worldY: number,
        containerX: number, containerY: number,
        pressure: number, shift: boolean, isStaleReplay: boolean,
    ) => boolean
    /** A synthesized sample: while snapped, the shape's live cursor;
     *  otherwise a no-op. */
    routeLiveSample: (
        worldX: number, worldY: number,
        containerX: number, containerY: number,
        pressure: number,
    ) => void
}

export interface UseTextToolResult {
    /** Committed + in-flight text objects (rendered by the overlay). */
    texts: TextObject[]
    textsRef: React.MutableRefObject<TextObject[]>
    /** Raw batch setter - for the frame joint-drag's move-follows-children
     *  live translate + cancel restore ONLY (no history; the caller owns the
     *  action). Everything else goes through the handle* mutators. */
    setTexts: React.Dispatch<React.SetStateAction<TextObject[]>>
    /** The text selection and the object in inline-edit mode (its static
     *  <Text> is hidden), as the member store's refs: read at event time.
     *  Readers that render from them subscribe to the store. */
    selectedTextObjectIdsRef: { readonly current: Set<string> }
    editingTextIdRef: { readonly current: string | null }

    /** Placement: hold a fresh object locally + enter edit (no history yet). */
    handleTextCreate: (obj: TextObject) => void
    /** Enter inline-edit on an existing object (double-click). */
    handleTextBeginEdit: (id: string) => void
    /** Inline edit finished. New object: add (empty => discard). Existing:
     *  update text (empty => delete). */
    handleTextCommit: (id: string, text: string) => void
    /** One-motion move: preview locally; record one entry on release. */
    handleTextMove: (id: string, x: number, y: number, phase: ChangePhase) => void
    /** Box resize (x/y/maxWidth/boxHeight): preview locally; record on release. */
    handleTextResize: (id: string, patch: { x?: number; y?: number; maxWidth?: number; boxHeight?: number; rotation?: number; fontSize?: number }, phase: ChangePhase) => void
    /** Patch a text object's format style; "live" previews, "commit" records. */
    handleTextStyle: (id: string, style: TextStylePatch, phase: ChangePhase) => void
    /** Delete an object (Delete/Backspace under the Pointer tool). */
    handleTextDelete: (id: string) => void
    /** Frame membership: patch frameId / parentId / order locally. The CALLER
     *  owns the undo entry (capture folds into the move action, hierarchy DnD
     *  emits its own reparentVectorItem), so this never emits. */
    setTextMembership: (id: string, m: { frameId?: string; parentId?: string; order?: number }) => void

    /** A document handed down (undo/redo/open): drops any in-flight edit +
     *  pending-new bookkeeping (the texts follow it in the store's mirror). */
    resyncTexts: () => void
}

/** The subset of TextObject format fields the toolbar can patch. */
export type TextStylePatch = {
    fontFamily?: string
    fontSize?: number
    color?: string
    fontWeight?: number
    italic?: boolean
    align?: "left" | "center" | "right"
    maxWidth?: number
}

export interface UseLayerContentDragOptions {
    latestNodesRef: MutableRefObject<GraphNode[]>
    latestConnectionsRef: MutableRefObject<ReadonlyArray<{ toNodeId: string; toPortId: string }>>
    screenToWorld: (screenX: number, screenY: number) => { x: number; y: number }
    getLayerStack: (nodeId: string) => LayerStack | null
    setLayerTexture: (nodeId: string, layerId: string | null, textureId: string, opts?: { markMutation?: boolean; history?: boolean }) => void
    buildPaintAction: (rawNodeId: string, keys: ReadonlyArray<string>, label: string, kind: ActionKind) => Action
    actionLog: ActionLog
    selectLayer: (nodeId: string, layerId: string) => void
}

export interface LayerContentDrag {
    /** True when a layer has a visible pixel there: the caller must then
     *  route move/end here instead of moving the node. */
    begin: (nodeId: string, screenX: number, screenY: number) => boolean
    move: (screenX: number, screenY: number) => void
    /** True when a layer gesture was in flight. */
    end: () => boolean
    isActive: () => boolean
}

export interface UseFloatingPixelDragDeps {
    getSelection: () => Selection | null
    /** For the pointer-down inside test. */
    getSelectionMask: () => SelectionMask | null
    /** Painter's-algorithm order. */
    getNodes: () => ReadonlyArray<GraphNode>
    getNodeCanvasDims: GetNodeCanvasDims
    getActiveLayerTexture: GetActiveLayerTexture
    setActiveLayerTexture: SetActiveLayerTexture
}

export interface FloatingPixelDragState {
    sources: LiftedSource[]
    startWorld: { x: number; y: number }
    dragWorldDelta: { x: number; y: number }
    /** The sources were NOT cut: cancel has nothing to restore. */
    cloneMode: boolean
}

/** `swapCountsByNodeId`: HISTORY-CARRYING swaps per node, which is how many
 *  `engine.undo()` calls revert the drag (always 1 per touched node; the cut
 *  is history-free). */
export interface FloatingPixelDragCommitResult {
    changes: CommitChange[]
    swapCountsByNodeId: ReadonlyMap<string, number>
}

export interface UseFloatingPixelDragResult {
    isDragging: boolean
    /** World units, snapped to the first source's canvas grid: moves the ants
     *  during the drag and the selection on commit. */
    dragWorldDelta: { x: number; y: number }
    /** Empty when idle. */
    floatingOverlaysByNodeId: ReadonlyMap<string, FloatingOverlay[]>
    /** True: a drag began and the caller consumes the event. */
    tryStartDrag: (worldX: number, worldY: number, opts?: TryStartDragOpts) => boolean
    updateDrag: (worldX: number, worldY: number) => void
    /** Null with no drag in progress. */
    endDrag: (worldX: number, worldY: number) => FloatingPixelDragCommitResult | null
    cancelDrag: () => void
    /** For the hidden test debug element. */
    debugState: { isDragging: boolean; sourceCount: number; dragDeltaX: number; dragDeltaY: number; cloneMode: boolean }
}

export interface UseLassoTransformDeps {
    /** enter() no-ops without one. */
    getSelection: () => Selection | null
    /** Painter's-algorithm order. */
    getNodes: () => ReadonlyArray<GraphNode>
    getNodeCanvasDims: GetNodeCanvasDims
    getActiveLayerTexture: GetActiveLayerTexture
    /** The hook passes markMutation: false on the cut and the cancel restore. */
    setActiveLayerTexture: SetActiveLayerTexture
}

export interface UseLassoTransformResult {
    /** Between enter() and cancel()/commit(). */
    isActive: boolean
    /** The transformation is baked into each overlay's userScale +
     *  dragWorldDelta, so the lifted pixels follow non-uniform handle drags. */
    floatingOverlaysByNodeId: ReadonlyMap<string, FloatingOverlay[]>
    /** The selection's world bbox at lift: the TransformOverlay's local space.
     *  NEVER re-derived from a live polygon (the pivot would drift). */
    localRect: OpsBbox | null
    /** Identity at lift. */
    transformation: Transformation | null
    /** setState-shaped. No-op when idle. */
    setTransformation: (next: Transformation | ((prev: Transformation) => Transformation)) => void
    /** False when there is no selection, nothing overlaps it, the GPU lift
     *  failed, or already active. */
    enter: () => boolean
    /** Pixels NOT lifted from the board: the clipboard-paste path.
     *  `sources` are synthetic pieces (`lasso/pixelClipboard.ts`), so nothing is
     *  cut and cancel has nothing to restore; `bbox` is their world extent.
     *
     *  Call BEFORE the App sets `lassoTransformActive`: the rising-edge
     *  `enter()` then finds state installed and no-ops, so the paste is what
     *  gets transformed, not a fresh lift. */
    enterWithSources: (sources: LiftedSource[], bbox: OpsBbox) => boolean
    /** Safe when idle. */
    cancel: () => void
    /** Returns the changes for the caller's undo stack and the applied
     *  transformation (for the selection polygon). Null when idle. */
    commit: () => CommitResult | null
    /** `before` is the transformation at the START of the finished handle
     *  gesture. TransformOverlay calls it on pointer-up when the gesture changed
     *  something. */
    commitGesture: (before: Transformation) => void
    /** Cmd+Z while transforming; the transform stays active. */
    undoTransform: () => boolean
    redoTransform: () => boolean
    debugState: { isActive: boolean; sourceCount: number; undoDepth: number; redoDepth: number }
}

export interface UseLassoSelectionOpsOptions {
    lassoSelectionRef: MutableRefObject<Selection | null>
    /** For the context menu's point-inside test. */
    lassoSelectionMaskRef: MutableRefObject<SelectionMask | null>
    /** Both own lifted-pixel state tied to the selection: selection ops
     *  mid-flight would desync the pieces or race the commit. */
    lassoTransformRef: MutableRefObject<{
        isActive: boolean
        transformation: Transformation | null
        setTransformation: (next: Transformation) => void
        commitGesture: (before: Transformation) => void
    }>
    floatingPixelDragRef: MutableRefObject<{ isDragging: boolean }>
    latestNodesRef: MutableRefObject<GraphNode[]>
    getNodeCanvasDims: GetNodeCanvasDims
    setLassoSelection: (selection: Selection | null) => void
    /** So the []-deps handlers reach the latest recordLassoChange. */
    recordLassoChangeRef: MutableRefObject<(
        before: Selection | null,
        after: Selection | null,
        label: string,
    ) => void>
    recordVDragUndo: (
        swapCountsByNodeId: ReadonlyMap<string, number>,
        selectionBefore: Selection | null,
    ) => void
    getActiveLayerTexture: GetActiveLayerTexture
    setActiveLayerTexture: SetActiveLayerTexture
    screenToWorld: (containerX: number, containerY: number) => { x: number; y: number }
    /** The Content-Aware Fill entry point. */
    handleImageAction: (nodeId: string, action: ImageAction) => void
    /** Surfaced in the selection menu beside their shortcuts. */
    copyLassoPixels: () => boolean
    cutLassoPixels: () => boolean
    pastePixels: () => boolean
}

export interface UseLassoSelectionOpsResult {
    /** No-op without a live lasso, mid-Transform/V-drag, or with a shape not
     *  fully inside Image node(s). */
    handleInvertLassoKey: () => void
    /** Erases the selected pixels from each touched node's active layer; the
     *  selection stays. True iff anything was deleted (for tests; shortcuts
     *  consume the key regardless). */
    deleteLassoSelection: () => boolean
    /** `screenPos` in window coords. Null outside the selection, so callers
     *  fall back to the background / node menus. */
    getSelectionMenuItems: (screenPos: { x: number; y: number }) => ContextMenuItem[] | null
}

export interface UseLassoTransformLifecycleOptions {
    lassoTransformActive: boolean
    getLassoTransformExitIntent?: () => "cancel" | "commit"
    /** The App flips the flag with the matching intent. */
    onLassoTransformCancel?: () => void
    onLassoTransformCommit?: () => void
    lassoTransformRef: MutableRefObject<UseLassoTransformResult>
    lassoSelectionRef: MutableRefObject<Selection | null>
    setLassoSelection: (selection: Selection | null) => void
    recordVDragUndo: (
        swapCountsByNodeId: ReadonlyMap<string, number>,
        selectionBefore: Selection | null,
    ) => void
    recordLassoChangeRef: MutableRefObject<(
        before: Selection | null,
        after: Selection | null,
        label: string,
    ) => void>
    /** Read-and-clear; `pending: false` for a plain Cmd+T. */
    consumePendingPaste: () => { pending: boolean; selectionBefore: Selection | null }
}

export interface UseLassoPixelClipboardOptions {
    lassoSelectionRef: MutableRefObject<Selection | null>
    /** Mid-Transform even a copy would read the vacated layer, so this gates
     *  every op. */
    lassoTransformRef: MutableRefObject<{
        isActive: boolean
        enterWithSources: (sources: LiftedSource[], bbox: OpsBbox) => boolean
        cancel: () => void
    }>
    floatingPixelDragRef: MutableRefObject<{ isDragging: boolean }>
    latestNodesRef: MutableRefObject<GraphNode[]>
    selectedNodeIdsRef: { readonly current: ReadonlySet<string> }
    getNodeCanvasDims: GetNodeCanvasDims
    getActiveLayerTexture: GetActiveLayerTexture
    setActiveLayerTexture: SetActiveLayerTexture
    setLassoSelection: (selection: Selection | null) => void
    recordVDragUndo: (
        swapCountsByNodeId: ReadonlyMap<string, number>,
        selectionBefore: Selection | null,
    ) => void
    /** Turns Transform on (and the lasso tool, which its auto-exit needs),
     *  after the sources are installed. False with no App listening: the
     *  paste rolls back to `pasteAsNewImageNode` rather than strand lifted
     *  pixels with no handles. */
    requestFloatingPaste: () => boolean
    /** True if it handled the paste. */
    pasteAsNewImageNode: (entry: PixelClipboardEntry) => boolean
}

export interface UseLassoPixelClipboardResult {
    /** False: fall through to node copy. */
    copyLassoPixels: () => boolean
    cutLassoPixels: () => boolean
    /** False: fall through to the node / file / OS-image ladder.
     *  `targetNodeId`: the node-menu Paste's node. */
    pastePixels: (targetNodeId?: string) => boolean
    canPastePixels: () => boolean
    /** Read-and-clear: whether the ending transform was a paste, and the
     *  selection before it, so cancel restores it and commit records undo
     *  against it. */
    consumePendingPaste: () => { pending: boolean; selectionBefore: Selection | null }
}

/** Rendered by NodeGraph at the container layer. */
export interface ThumbnailDragState {
    sourceNodeId: string
    sourceLayerId: string
    sourceLayerName: string
    thumbnailTextureId: string | undefined
    containerX: number
    containerY: number
}

export interface UseImageLayerSessionOptions {
    nodes: GraphNode[]
    latestNodesRef: MutableRefObject<GraphNode[]>
    actionLog: ActionLog
    selectedNodeIdsRef: MutableRefObject<Set<string>>
    playbackStore?: PlaybackStore

    isStroking: UsePaintingResult["isStroking"]
    applyLayerSnapshot: (
        nodeId: string,
        layers: ReadonlyArray<Layer>,
        activeLayerId: string | undefined,
    ) => void
    buildLayerOpAction: UsePaintingResult["buildLayerOpAction"]
    updateLayerThumbnail: UsePaintingResult["updateLayerThumbnail"]
    disposeLayerEngine: UsePaintingResult["disposeLayerEngine"]
    recompositeNode: UsePaintingResult["recompositeNode"]
    getLayerThumbnailTextureId: UsePaintingResult["getLayerThumbnailTextureId"]
    paintOverlayVersion: number
    paintSignal: NodePaintSignal
    nativeSessionsRef: UsePaintingResult["nativeSessionsRef"]
    /** The session on the board mounted now, adopting a handed-over one. */
    resolveSession: UsePaintingResult["resolveSession"]
    /** Materializes the session before an op that clones native pixels, which
     *  would otherwise be a no-op on a node nobody has painted yet. */
    getOrCreateBrushEngine: UsePaintingResult["getOrCreateBrushEngine"]
    /** A filtered layer's output, which Merge Down bakes in. */
    getFilteredTexture: UsePaintingResult["getFilteredTexture"]

    onRegisterPaintCanvas?: (nodeId: string, textureId: string, stateKey?: string) => void
    onClearPaintCanvas?: (nodeId: string, stateKey?: string) => void

    setFillPicker: (v: { nodeId: string; layerId: string } | null) => void
    setLassoSelection: (sel: Selection | null) => void
    /** Gates the Content-Aware Fill menu item. */
    lassoSelectionRef: MutableRefObject<Selection | null>
    onOpenContextMenuRef: MutableRefObject<((items: ContextMenuItem[], position: { x: number; y: number }) => void) | undefined>
    /** NodeGraph's openDropdown, defined after this hook runs: the Layers
     *  blend list opens through it. */
    openDropdownRef: MutableRefObject<((
        nodeId: string,
        paramKey: string,
        position: { x: number; y: number },
        width: number,
        options: Array<{ label: string; value: string }>,
        currentValue: string,
        parseValue: undefined,
        onSelect: (value: string) => void,
    ) => void) | undefined>
    /** Filter-node drag-over target, shared with useNodeMoveHandler. */
    filterDropTarget: { nodeId: string; layerId: string } | null
    /** Declared in NodeGraph before useNodeMoveHandler needs it; kept in sync here. */
    layersPopoverNodeIdsRef: MutableRefObject<Set<string>>
    /** Read by handleNodeDragEnd (filter / composite drop); kept pointing at
     *  handleLayerAction. */
    handleLayerActionRef: MutableRefObject<(nodeId: string, action: LayerAction) => void>
    /** The title-pill Layers badge takes the node-body button's path. */
    dispatchImageAction: (nodeId: string, action: ImageAction) => void

    /** Late-bound: commitThumbnailDrop is defined after this hook runs; only
     *  called on pointer-up. */
    commitThumbnailDropRef: MutableRefObject<(drag: ThumbnailDragState, screenX: number, screenY: number) => void>
    containerBounds: MutableRefObject<{ x: number; y: number }>
    updateContainerBounds: () => void
}

export interface UseImageLayerSessionResult {
    layersPopoverNodeIds: Set<string>
    historyPopoverNodeId: string | null
    handleLayerAction: (nodeId: string, action: LayerAction) => void
    handleLayerRowContextMenu: (nodeId: string, layerId: string, position: { x: number; y: number }) => void
    handleHistoryScrub: (nodeId: string, target: number) => void
    /** Renders a read-only history frame at the ledger cursor (null ends the
     *  preview). Never moves the cursor. */
    handleHistoryPreview: (nodeId: string, target: number | null) => void
    /** Overrides ImageNode's timelapseDisplayTextureId, one node at a time;
     *  textureId is the native scratch composite. */
    historyPreview: { nodeId: string; textureId: string } | null
    /** Null when nothing was dropped. */
    getHistoryLimitNote: (nodeId: string) => string | null
    handleToggleHistoryPopover: () => void
    /** The `toggleLayers` image action lands here. */
    toggleLayersPopover: (nodeId: string) => void
    handleTogglePillLayers: (nodeId: string) => void
    handleTogglePillTimelapse: (nodeId: string) => void
    handleThumbnailDrag: (
        sourceNodeId: string,
        phase: "begin" | "move" | "end" | "cancel",
        layerId: string,
        screenX: number,
        screenY: number,
    ) => void
    thumbnailDrag: ThumbnailDragState | null
    memoizedLayersPopovers: Map<string, React.ReactElement>
}

export interface UsePaintSessionAdoptionOptions {
    nativeSessionsRef: MutableRefObject<Map<string, PaintSessionEntry>>
    latestNodesRef: MutableRefObject<GraphNode[]>
    readCurrentLayers: (nodeId: string) => { layers: ReadonlyArray<Layer>; activeId?: string }
    syncNativeLayersForNodeRef: MutableRefObject<(nodeId: string, layers: ReadonlyArray<Layer>, activeId?: string) => void>
}

export interface UsePaintSessionAdoptionResult {
    /** Take the node's session from the directory into this board, its
     *  native layers synced to the node's. Undefined when it has none. */
    adoptParkedSession: (rawNodeId: string) => PaintSessionEntry | undefined
    /** The node's session on this board, adopting one it does not hold.
     *  Never creates one; undefined for a flipbook (its frame store owns
     *  its canvases). */
    resolveSession: (rawNodeId: string) => PaintSessionEntry | undefined
}

/** Where a surface stroke paints (UsePaintingResult.beginSurfaceStroke). */
export interface SurfaceStrokeSpec {
    /** The Image node whose active layer takes the stroke. */
    imageNodeId: string
    /** A window point on the screen canvas, its pixels. */
    toCanvas(x: number, y: number): { x: number; y: number }
    /** Screen canvas pixels a brush point (a board brush's size is points on screen). */
    pixelsPerPoint: number
    /** Screen canvas pixels a picture pixel spans under the pen at
     *  pen-down: the Pixel brush's size counts picture pixels. */
    pixelsPerTexel(pictureWidth: number, pictureHeight: number): number
    /** The projector for a picture of that size. */
    projector(pictureWidth: number, pictureHeight: number, pixel: boolean): StrokeProjector | { error: string }
}
