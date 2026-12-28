// node-graph/hooks types: pointer gestures on the board (drag, move, resize,
// rotate, select, connect) and the viewport (#926 A8).

import type { ConnectionDragState, NodeGraphAction, PortIdentifier, PortType, SelectModifiers, ContextMenuItem, ToolMode } from "../../types"
import type { KeyboardEvent, LayoutEvent, MagnifyEvent, PointerEvent, ScrollEvent } from "../../../styles"
import type { Command, CommandResult, ExecuteOptions } from "../../../commands"
import type { SelectionContext } from "../../commands"
import type { NodeInteractionStore, NodeLiveRect } from "../../interactionStore"
import type { Dispatch, MutableRefObject, SetStateAction } from "react"
import type { ViewTransitionPacing } from "../../viewTransition"
import type { SharedValue } from "../../../animation"
import type { Connection, GraphNode, PenStroke, TextObject, VectorPath, Connection as ConnectionData } from "../../../graph-model"
import type { ActionLog, Scope } from "../../../actions"
import type { Selection, CommitChange } from "../../../lasso"
import type { UsePaintingResult } from "./painting"
import type { PlaybackStore } from "../../../pipeline"
import type { BoardView, PortSlot } from "../../../document"
import type { CursorClaim } from "../../../utils"
import type { DesignTool } from "../../../components"
import type { UseFloatingPixelDragResult } from "./index"
import type { RingPointerStore } from "../../ringPointer"
import type { GlideBounds, NodeRectOf } from "../../boardGlide"
import type { FrameBoundsOptions } from "../useGraphFraming"
import type { GlideFit, GlideStyle } from "../../../settings"

export interface UseConnectionDragOptions {
    nodes: GraphNode[]
    connections: Connection[]
    getPortScreenPosition: (
        nodeId: string,
        portId: string,
        isOutput: boolean
    ) => { x: number; y: number } | null
    onConnectionCreate: (connection: Omit<Connection, "id">) => void
    /** The board's DropRefusalNotice registers its show function here: the
     *  drag shows why a drop made nothing, the board what a drop unplugged. */
    dropRefusalRef: MutableRefObject<((refusal: DropRefusal | null) => void) | null>
}

export interface UseConnectionDragResult {
    // Changes only at promote and end; the per-move cursor lives in
    // dragStateLiveRef, so a drag does not re-render the host per frame.
    dragState: ConnectionDragState | null
    // The same object, cursor mutated in place; preview layers read it.
    dragStateLiveRef: React.MutableRefObject<ConnectionDragState | null>
    // Once per drag, not per move.
    validDropTargets: PortIdentifier[]
    hoveredPort: PortIdentifier | null

    startDrag: (
        nodeId: string,
        portId: string,
        isOutput: boolean,
        portType: PortType,
        e: PointerEvent
    ) => void

    // container coords render; window coords test the threshold, as startDrag.
    updateCursor: (containerX: number, containerY: number, windowX: number, windowY: number) => void

    setHoveredPort: (port: PortIdentifier | null) => void

    endDrag: () => void

    cancelDrag: () => void

    // Ends the drag over `nodeId`, which takes none of its ports, making
    // nothing; the notice says why at (x, y), container coords (#1060).
    refuseDrop: (nodeId: string, x: number, y: number) => void

    // DropRefusalNotice registers its show function here; null hides it.
    dropRefusalRef: MutableRefObject<((refusal: DropRefusal | null) => void) | null>
}

/** Why a wire drop made nothing, and where (container coords). */
export interface DropRefusal {
    text: string
    x: number
    y: number
}

export interface UseNodeSelectionOptions {
    onSelectionChange?: (selectedIds: Set<string>) => void

    /** If given, selection changes are recorded as commands. */
    execute?: (command: Command<SelectionContext>, options?: ExecuteOptions) => CommandResult

    /** Store-backed mode. */
    store?: NodeInteractionStore
}

export interface UseNodeSelectionResult {
    /** Reactive standalone; the live set in store mode. */
    selectedNodeIds: ReadonlySet<string>

    handleNodeSelect: (nodeId: string, modifiers: SelectModifiers) => void

    /** Pointer-up without drag: narrows a multi-selection to the node. */
    handleNodeClickEnd: (nodeId: string) => void

    clearSelection: () => void

    selectNodes: (nodeIds: string[]) => void

    selectAll: (allNodeIds: string[]) => void

    isSelected: (nodeId: string) => boolean

    /** For undo/redo. */
    setSelectedNodeIds: (ids: Set<string>) => void
}

export interface DragState {
    isDragging: boolean
    startX: number
    startY: number
}

export interface UseDragOptions {
    onDragStart?: (e: PointerEvent) => void
    onDrag: (delta: { dx: number; dy: number }, e: PointerEvent) => void
    /** unseenUp: the button came up where this window never saw it (a move
     *  arrived with none held); the drag ends there and the press is no click. */
    onDragEnd?: (e: PointerEvent, info: { hasMoved: boolean; unseenUp: boolean }) => void
    /** The OS took the capture (alt-tab, modal): onDragEnd will NOT fire. */
    onCaptureLost?: () => void
    /** Captures by testID: more reliable under test injection than
     *  currentTarget. */
    captureTestId?: string
}

export interface UseDragResult {
    isDragging: boolean
    handlers: {
        onPointerDown: (e: PointerEvent) => void
        onPointerMove: (e: PointerEvent) => void
        onPointerUp: (e: PointerEvent) => void
        /** Attach to the same element that holds the pointer capture. */
        onLostPointerCapture: (e: PointerEvent) => void
    }
    /** For children: no hover interference mid-drag. */
    dragChildStyle: { pointerEvents: "none" | "auto" }
}

export type ResizeCorner = "tl" | "tr" | "bl" | "br"

export interface UseResizeOptions {
    /** World space. */
    initialX: number
    initialY: number
    initialWidth: number
    initialHeight: number
    /** Radians about the centre. */
    rotation?: number
    /** Default "br". */
    corner?: ResizeCorner
    /** Shift inverts it, as drag snap does. */
    gridSnapEnabled?: boolean
    /** World units. Default GRID_SIZE. */
    gridSize?: number
    /** A getter, so zoom does not re-render. */
    getScale: () => number
    minWidth?: number
    minHeight?: number
    onResizeStart?: () => void
    /** World space. */
    onResize: (x: number, y: number, width: number, height: number) => void
    onResizeEnd?: (x: number, y: number, width: number, height: number) => void
}

export interface UseResizeResult {
    isResizing: boolean
    currentWidth: number
    currentHeight: number
    currentX: number
    currentY: number
    handlers: {
        onPointerDown: (e: PointerEvent) => void
        onPointerMove: (e: PointerEvent) => void
        onPointerUp: (e: PointerEvent) => void
        /** Wire it too: a revoked capture still ends the gesture. */
        onLostPointerCapture: () => void
    }
}

export interface ViewportState {
    /** Screen space. */
    x: number
    y: number
    scale: number
}

export interface UseViewportOptions {
    initialX?: number
    initialY?: number
    initialScale?: number
    /** Default MIN_SCALE. */
    minScale?: number
    /** Default MAX_SCALE. */
    maxScale?: number
    /** The Animate Transitions setting. Off by default, as tests and embedders
     *  expect. */
    animateTransitions?: boolean
    /** Per frame of a moving view, beyond the native transform (NodeGraph
     *  re-renders an open dropdown or ticks scale-anchored chrome). Pinch
     *  calls it too. Unset: notifyScale. */
    viewTickRef?: MutableRefObject<(() => void) | null>
}

export interface SetViewOptions extends ViewTransitionPacing {
    /** Default: the hook's animateTransitions. */
    animate?: boolean
}

export interface UseViewportResult {
    viewportX: SharedValue<number>
    viewportY: SharedValue<number>
    viewportScale: SharedValue<number>

    getViewport: () => ViewportState

    worldToScreen: (worldX: number, worldY: number) => { x: number; y: number }

    screenToWorld: (screenX: number, screenY: number) => { x: number; y: number }

    handleScroll: (e: ScrollEvent) => void

    handleMagnify: (e: MagnifyEvent) => void

    handleLayout: (e: LayoutEvent) => void

    /** With no nodes, resets to the default view. */
    zoomToFit: (nodes: GraphNode[], selectedIds?: Set<string>) => void

    /** Scale defaults to 1. */
    centerOnWorldPoint: (worldX: number, worldY: number, scale?: number) => void

    triggerRender: () => void

    /** THE way to jump the view. Animated or not, it lands exactly on `target`
     *  and settles like an instant jump. While animating only the transform
     *  moves (no NodeGraph render per frame); any other view write takes over
     *  from where it is. */
    setView: (target: ViewportState, options?: SetViewOptions) => void

    isViewTransitioning: () => boolean

    /** Fires on every zoom tick and fit, so a memoized overlay re-reads the
     *  scale without NodeGraph re-rendering. Consumers use `useWorldScale`. */
    subscribeScale: (listener: () => void) => () => void

    /** Instead of `triggerRender` when only scale-anchored chrome moves. */
    notifyScale: () => void

    containerSize: React.MutableRefObject<{ width: number; height: number }>
}

export interface BoxSelectState {
    startX: number
    startY: number
    currentX: number
    currentY: number
}

export interface UseBoxSelectOptions {
    /** px. Default 3. */
    threshold?: number
}

export interface UseBoxSelectResult {
    /** Null when not selecting. Changes only at gesture START/END; per-move
     *  coords live in `boxSelectRectRef` so a marquee doesn't re-render the
     *  host per frame. */
    boxSelect: BoxSelectState | null
    /** Mutated per move; render through a self-bumping layer. */
    boxSelectRectRef: React.MutableRefObject<BoxSelectState | null>
    /** For threshold detection. */
    boxSelectStartPos: React.MutableRefObject<{ x: number; y: number } | null>
    /** Ref-only. */
    updateBoxSelect: (containerX: number, containerY: number) => void
    /** True if started. */
    tryStartBoxSelect: (containerX: number, containerY: number) => boolean
    /** Null if not active. */
    endBoxSelect: () => { minX: number; maxX: number; minY: number; maxY: number } | null
    clearBoxSelect: () => void
}

export interface UsePortPositionsOptions {
    nodeMapRef: MutableRefObject<Map<string, GraphNode>>
    /** onLayout-measured parameter-row Y positions per node. */
    paramPortWorldYRef: MutableRefObject<Map<string, Map<string, number>>>
    draggingNodeIdsRef: MutableRefObject<Set<string>>
    dragOffsetRef: MutableRefObject<{ x: number; y: number }>
    worldToScreen: (worldX: number, worldY: number) => { x: number; y: number }
    /** Every wire: a Video Timeline's free signal slot is one none ends at. */
    connections: Connection[]
    /** The wires the board draws: a Video Timeline places only the in-video
     *  ports these end at, a Mesh its Materials they end at above the rest. */
    shownConnections: Connection[]
    /** The rect an animated fit shows a node at (NodeInteractionStore.getLiveRect).
     *  The slot renders at it (useNodeSlot), so the ports must too: read from
     *  the same place, they cannot fall behind it whatever renders first. */
    liveRectOf?: (nodeId: string) => NodeLiveRect | undefined
}

export interface UsePortPositionsResult {
    /** Before any onLayout measurement. */
    calculateParameterPortY: (node: GraphNode, paramKey: string) => number
    getPortWorldPosition: (nodeId: string, portId: string, isOutput: boolean, includeDragOffset?: boolean) => { x: number; y: number } | null
    getPortScreenPosition: (nodeId: string, portId: string, isOutput: boolean) => { x: number; y: number } | null
    getPortContainerPosition: (nodeId: string, portId: string, isOutput: boolean, includeDragOffset?: boolean) => { x: number; y: number } | null
}

export interface UseNodeFitTransitionOptions {
    enabled: boolean
    latestNodesRef: MutableRefObject<GraphNode[]>
    nodeMapRef: MutableRefObject<Map<string, GraphNode>>
    dragLayerBumpRef: MutableRefObject<(() => void) | null>
    wireGestureNodeIdsRef: MutableRefObject<ReadonlySet<string> | null>
    setWireGestureNodeIds: Dispatch<SetStateAction<ReadonlySet<string> | null>>
    store: NodeInteractionStore
}

export interface UseNodeFitTransitionResult {
    /** Call right BEFORE committing a fit. A no-op when disabled. */
    beginNodeFitTransition: (fits: ReadonlyArray<NodeFitTrack>) => void
    isNodeFitTransitioning: () => boolean
}

export interface NodeFitTrack {
    nodeId: string
    from: NodeLiveRect
    to: NodeLiveRect
    scaleContent?: boolean
}

export interface UseNodeResizeRotateOptions {
    interimGestureActiveRef: MutableRefObject<boolean>
    resizingNodeIdRef: MutableRefObject<string | null>
    wireGestureNodeIdsRef: MutableRefObject<ReadonlySet<string> | null>
    setWireGestureNodeIds: Dispatch<SetStateAction<ReadonlySet<string> | null>>
    nodeMapRef: MutableRefObject<Map<string, GraphNode>>
    dragLayerBumpRef: MutableRefObject<(() => void) | null>
    latestNodesRef: MutableRefObject<GraphNode[]>
    setNodes: Dispatch<SetStateAction<GraphNode[]>>
    emitAction: (action: NodeGraphAction) => void
    /** Nudged per resize frame: ports and the image pill re-read nodeMapRef. */
    store: NodeInteractionStore
}

export interface UseNodeResizeRotateResult {
    handleNodeResize: (nodeId: string, width: number, height: number, x?: number, y?: number) => void
    handleNodeResizeEnd: (nodeId: string, width: number, height: number, x?: number, y?: number) => void
    handleNodeRotate: (nodeId: string, rotation: number) => void
    handleNodeRotateEnd: (nodeId: string, rotation: number) => void
}

export interface UseRotateOptions {
    /** Radians. */
    initialRotation: number
    /** From node center, screen space, unrotated. */
    handleOffset: { x: number; y: number }
    onRotate: (rotation: number) => void
    onRotateEnd?: (rotation: number) => void
}

export interface UseRotateResult {
    isRotating: boolean
    handlers: {
        onPointerDown: (e: PointerEvent) => void
        onPointerMove: (e: PointerEvent) => void
        onPointerUp: (e: PointerEvent) => void
        /** Wire alongside the other three: no pointer-up follows a revoked
         *  capture. */
        onLostPointerCapture: () => void
    }
}

/** Structural, so the consumer needn't import it from here. */
export interface InstanceDragState {
    sourceNode: GraphNode
    worldX: number
    worldY: number
    /** The drop ghost and drop request key off the cursor, not the dragged
     *  node's top-left, so the ghost matches the landing spot. */
    cursorWorldX?: number
    cursorWorldY?: number
    isValidFilter: boolean
    /** 2 image inputs + progress number + 1 image output: alt-drop onto a
     *  timeline junction installs it. Exclusive with isValidFilter (a filter
     *  takes at most one image in). */
    isValidTransition?: boolean
    /** Video in, signal out: alt-drop onto a timeline clip applies it to the
     *  clip, onto empty lane area to the whole track. */
    isValidSignalGraph?: boolean
    /** Alt-drop composites it onto the target image's active layer (centred,
     *  natural size). */
    isImageSource: boolean
    /** "video" (Video Proxy / Audio Source: a clip), "image" (an Image node:
     *  a still), or null (doesn't drop on a Timeline). The timeline
     *  auto-connects the source. */
    timelineDropPortType: "video" | "image" | null
    /** `imageOp` nodes (on-device addon models) drop onto a FRAME Baker only:
     *  its bake loop awaits them, while runFilterGraph can't await real async. */
    isImageOpSource?: boolean
}

export interface TimelineDropTarget {
    nodeId: string
}

/** Several Layers popovers can be open at once; this discriminates. */
export interface FilterDropTarget {
    nodeId: string
    layerId: string
    /** "layer" (default): an Image node layer (setFilter).
     *  "baker": a Frame Baker's filters list; layerId unused.
     *  "junction": a junction diamond/wedge (custom transition); clipId is the
     *  OUTGOING clip.
     *  "flipbookStrip": a Flipbook strip, an IMAGE dropped becomes a frame at
     *  `insertIndex`.
     *  "signalClip": a clip pill under a SIGNAL subgraph drag.
     *  "signalTrack": empty lane area under that drag (every clip on the track,
     *  or with Shift only those carrying none). */
    kind?: "layer" | "baker" | "junction" | "flipbookStrip" | "signalClip" | "signalTrack"
    trackIndex?: number
    /** Signal kinds: the clips the drop WOULD touch, for the hover preview. */
    affectedClipIds?: string[]
    /** signalTrack, Alt+Shift: leaves clips that carry a subgraph alone.
     *  Explicit, because inferring it from affectedClipIds is wrong on a track
     *  where every clip is unset. */
    onlyUnset?: boolean
    insertIndex?: number
    /** flipbookStrip: the dragged source (canonical id), so the gap
     *  placeholder can preview its pixels. */
    sourceNodeId?: string
    /** timelineClip: the hovered pill; junction: the OUTGOING clip. */
    clipId?: string
}

export interface UseNodeMoveHandlerOptions {
    /** Pointer-downed but not past the threshold. Promoted on the first
     *  real move, so a click without a move keeps popovers open. */
    pendingDragIdsRef: MutableRefObject<Set<string> | null>
    /** Set at promotion: the gesture is interim, not yet committed. */
    interimGestureActiveRef: MutableRefObject<boolean>

    selectedStrokeIdsRef: MutableRefObject<Set<string>>
    /** Drag-start snapshot: each frame translates from the originals, not
     *  accumulated. */
    jointDragStrokesRef: MutableRefObject<Map<string, PenStroke> | null>
    penStrokesRef: MutableRefObject<PenStroke[]>

    /** A dragged Frame carries its members (the Frame port's nodeDrag): the
     *  dragged nodes at the first move, the drag's delta each move.
     *  NodeGraph's drag end and cancel land or revert it. */
    frameCarry: { begin: (nodeIds: Iterable<string>, nodes: readonly GraphNode[]) => void; move: (dx: number, dy: number) => void }

    /** Unsnapped: snap derives from it each frame, so toggling the snap
     *  modifier mid-drag doesn't accumulate rounding. */
    rawDragOffsetRef: MutableRefObject<{ x: number; y: number }>
    /** Snap applies to the total position, not the delta. */
    dragBasePositionRef: MutableRefObject<{ x: number; y: number }>
    /** Sync mirror of the SharedValues for React renders. */
    dragOffsetRef: MutableRefObject<{ x: number; y: number }>

    /** True: snap on, Shift turns it off. False: Shift turns it on. */
    gridSnapEnabledRef: MutableRefObject<boolean>
    gridSizeRef: MutableRefObject<number | undefined>

    instanceDragRef: MutableRefObject<InstanceDragState | null>
    /** Searched for filter drop targets during a filter drag. */
    layersPopoverNodeIdsRef: MutableRefObject<Set<string>>
    latestNodesRef: MutableRefObject<GraphNode[]>
    /** Kept in sync with the state setter here; the caller renders from
     *  the state. */
    filterDropTargetRef: MutableRefObject<FilterDropTarget | null>
    timelineDropTargetRef: MutableRefObject<TimelineDropTarget | null>
    timelineDropPreviewBumpRef: MutableRefObject<(() => void) | null>
    screenToWorld: (x: number, y: number) => { x: number; y: number }

    /** Installed by DragConnectionsLayer: re-renders only the connections
     *  touching the dragged nodes. */
    dragLayerBumpRef: MutableRefObject<(() => void) | null>

    /** Synchronous; only per-node slots + connection layers re-render. */
    setDraggingNodeIds: (ids: Set<string>) => void
    /** The bumped slots apply zOrder as native zIndex, so dragged nodes
     *  rise at promotion. */
    bumpNodeZOrder: (ids: Iterable<string>) => void
    setPenStrokes: (updater: (prev: PenStroke[]) => PenStroke[]) => void
    setFilterDropTarget: (target: FilterDropTarget | null) => void
    setTimelineDropTarget: (target: TimelineDropTarget | null) => void
    setDragRenderTick: (updater: (t: number) => number) => void

    viewportScale: SharedValue
    nodeDragOffsetX: SharedValue
    nodeDragOffsetY: SharedValue
}

export type NodeMoveHandler = (
    nodeId: string,
    dx: number,
    dy: number,
    snapHeld: boolean,
    screenX?: number,
    screenY?: number,
    /** Carried through the MOVE: a node drag captures the pointer, so the
     *  graph's own onPointerMove never fires and its modifiersRef stays
     *  stale (Alt+Shift narrows a track drop). */
    shiftHeld?: boolean,
) => void

export interface UseVDragUndoOptions {
    actionLog: ActionLog
    /** Read at append time: the post-commit selection redo restores. */
    lassoSelectionRef: MutableRefObject<Selection | null>
    revertLayerSwaps: (nodeId: string, count: number) => void
    redoLayerSwaps: (nodeId: string, count: number) => void
    discardOldestLayerSwaps: (
        nodeId: string,
        count: number,
        which: "undo" | "redo",
    ) => void
    setLassoSelection: Dispatch<SetStateAction<Selection | null>>
    /** Epoch-aware paint scope (`imagePaintScope`): after a disconnect-bake
     *  (epoch > 0) a V-drag must land in `node:<id>:<epoch>`, not the bare
     *  scope, or the scrubber and Cmd+Z diverge. */
    paintScopeForNode: (nodeId: string) => Scope
}

export interface UseVDragUndoResult {
    /** Set at pointer-down before tryStartDrag, read at pointer-up, nulled on
     *  cancel. */
    vDragSelectionBeforeRef: MutableRefObject<Selection | null>
    /** No-op without layer swaps to revert. */
    recordVDragUndo: (
        swapCountsByNodeId: ReadonlyMap<string, number>,
        selectionBefore: Selection | null,
    ) => void
}

export interface UseGraphFramingOptions {
    nodes: GraphNode[]
    /** Selection changes don't re-render NodeGraph, so the frame-mode reset
     *  subscribes here. */
    store: NodeInteractionStore
    /** The store replaces its set on every change: read `.current` at event
     *  time. */
    selectedNodeIdsRef: MutableRefObject<Set<string>>
    selectedConnectionIds: Set<string>
    selectedStrokeIds: Set<string>
    measuredNodeHeights: MutableRefObject<Map<string, number>>
    latestNodesRef: MutableRefObject<GraphNode[]>
    latestConnectionsRef: MutableRefObject<Connection[]>
    nodeMapRef: MutableRefObject<Map<string, GraphNode>>
    penStrokesRef: MutableRefObject<PenStroke[]>
    /** Everything on the board, loose drawings included (#848): what F frames
     *  with nothing selected, and a document opens on. */
    boardBoundsRef?: MutableRefObject<{ boardBounds: () => { minX: number; minY: number; maxX: number; maxY: number } | null }>
    nativeSessionsRef: UsePaintingResult["nativeSessionsRef"]
    playbackStore: PlaybackStore | undefined
    containerSize: MutableRefObject<{ width: number; height: number }>
    viewportX: SharedValue
    viewportY: SharedValue
    viewportScale: SharedValue
    /** Every jump of the view goes through it. */
    setView: (target: { x: number; y: number; scale: number }, options?: SetViewOptions) => void
    topInset: number
    /** Auto-frame runs once per defined key (document open/new/recover). */
    autoFrameKey: string | number | undefined
    /** Restored instead of fitting; undefined (new board, older file) fits. */
    initialView?: BoardView
    /** Code-node fit sizes derive from it. */
    codeFontSize: number
    setNodes: Dispatch<SetStateAction<GraphNode[]>>
    emitAction: (action: NodeGraphAction) => void
    beginNodeFitTransition?: UseNodeFitTransitionResult["beginNodeFitTransition"]
    /** Alt+Shift+F on a Frame: scale about the centre to the output size (1:1)
     *  or half. Local state only; the press sends one resizeNodes for all it
     *  fits. Null: nothing to scale. */
    scaleVectorFrameLocal?: (nodeId: string, scale: number, anchor: "topLeft" | "center") => NodeLiveRect | null
}

export interface UseGraphFramingResult {
    zoomToFit: (nodeIds?: string[], connectionIds?: string[], strokeIds?: string[], options?: SetViewOptions) => void
    frameToBounds: (minX: number, minY: number, maxX: number, maxY: number, mode: "center" | "fit", options?: SetViewOptions) => void
    resetZoom: () => void
    /** From onLayout: before first paint, so no flash. */
    maybeAutoFrame: () => void
    /** `viewport` defaults to the current one. */
    getBoardView: (viewport?: { x: number; y: number; scale: number }) => BoardView
    /** Render-safe (never loads a texture): session, then pipeline output,
     *  then params. */
    getImageNodeDisplaySize: (node: GraphNode) => { width: number; height: number }
    imageFitRatio: () => void
    imageRealSize: () => void
}

export interface PortReorderPreview {
    /** The other side never displaces. */
    direction: PortSlot["direction"]
    /** Inner-node id. */
    nodeId: string
    /** At drag start, among its direction's slots. */
    fromIndex: number
    /** If released now. */
    toIndex: number
    offsetY: number
}

export interface SubgraphPortReorder {
    preview: PortReorderPreview | null
    /**
     * Layout px; 0 when idle, on the other side, or not displaced.
     */
    displacementFor: (direction: PortSlot["direction"], index: number) => number
    /**
     * Down, move and up sit on the SAME element, which captures the pointer
     * itself. A `View`, never a `Pressable`: a Pressable takes the pointer and
     * the moves never arrive.
     */
    getHandleProps: (direction: PortSlot["direction"], nodeId: string) => {
        onPointerDown: (e: PointerEvent) => void
        onPointerMove: (e: PointerEvent) => void
        onPointerUp: (e: PointerEvent) => void
        onKeyDown: (e: KeyboardEvent) => void
    }
    /** `delta` is -1 (up) or +1 (down). */
    moveByKeyboard: (direction: PortSlot["direction"], nodeId: string, delta: number) => void
    isDragging: boolean
}

// Spawn position carries a world-space point or null. Mirrors NodeGraph's
// `openOmni` signature so callers don't have to import internal types.
export type OmniSpawnPosition = { x: number; y: number; chosen?: boolean } | null

export interface UseNodeGraphPointerHandlersOptions {
    // ── Pan / gesture-state refs ──────────────────────────────────
    /** True while a middle-mouse or space+drag pan is in progress.
     *  Kept in NodeGraph (and not internal to this hook) because the
     *  keyboard-up handler also needs to clear it on Space-release. */
    isPanningRef: MutableRefObject<boolean>
    /** Each step of a space+drag or middle-mouse pan, after the view moved. */
    onPan?: () => void
    /** The pan's "grabbing" claim on the cursor, held from its press to its
     *  end (docs/cursor-states.md). NodeGraph's, as the Space-release that
     *  ends a pan is the key handlers'. */
    panCursor: CursorClaim
    /** True while the user holds Space — primes pan-on-left-click.
     *  Owned by NodeGraph's keyboard handlers. */
    spaceHeldRef: MutableRefObject<boolean>
    /** Set true the moment a space-pan starts (#632 Space TAP detection). */
    spacePannedRef?: MutableRefObject<boolean>
    /** Snapshot of modifier keys at click-time for downstream handlers.
     *  Owned by NodeGraph's keyboard handlers. */
    modifiersRef: MutableRefObject<SelectModifiers>

    // ── Pre-track refs owned by sibling hooks ─────────────────────
    /** Owned by useBoxSelect. Set on pointer-down (background-only) and
     *  cleared on up; flags the pre-drag tracking window. */
    boxSelectStartPosRef: MutableRefObject<{ x: number; y: number } | null>

    // ── Tool mode + design overlay refs ───────────────────────────
    activeDesignToolRef: MutableRefObject<DesignTool | null>
    toolModeRef: MutableRefObject<ToolMode>

    // ── Lasso / V-drag refs ───────────────────────────────────────
    lassoSelectionRef: MutableRefObject<Selection | null>
    /** Snapshot of the pre-V-drag selection so the commit can attach it
     *  to the undo entry. Set when V-drag starts; cleared on up. */
    vDragSelectionBeforeRef: MutableRefObject<Selection | null>
    floatingPixelDragRef: MutableRefObject<UseFloatingPixelDragResult>

    // ── Connection drag + port hover refs ─────────────────────────
    /** Current connection-drag state (null when not dragging). */
    dragStateRef: MutableRefObject<ConnectionDragState | null>
    /** Currently-hovered drop target during a connection drag. */
    hoveredPortRef: MutableRefObject<PortIdentifier | null>
    /** Ports that would accept the active drag. */
    validDropTargetsRef: MutableRefObject<PortIdentifier[]>
    /** Compute a port's screen-space center. Held via ref so the move
     *  handler stays stable while connection layout shifts. */
    getPortScreenPositionRef: MutableRefObject<
        (nodeId: string, portId: string, isOutput: boolean) => { x: number; y: number } | null
    >

    // ── Mouse position tracking ───────────────────────────────────
    /** Container-coords mirror of the last move position, read by the
     *  OmniMenu positioning logic. */
    mousePosRef: MutableRefObject<{ x: number; y: number }>

    // ── Box-select up-path refs (latest nodes/connections/etc.) ──
    /** Node-by-id lookup for connection box-select port-side reads. */
    nodeMapRef: MutableRefObject<Map<string, GraphNode>>
    /** Per-node measured pixel height — preferred over node.height when
     *  available (auto-sized nodes update this on layout). */
    measuredNodeHeightsRef: MutableRefObject<Map<string, number>>
    /** When false, hidden nodes are excluded from box-select hits. */
    showHiddenNodesRef: MutableRefObject<boolean>
    /** Pen strokes snapshot, ref-mirrored for the box-select pass. */
    penStrokesRef: MutableRefObject<PenStroke[]>
    /** The box-select's Frame half (the Frame port's marquee): the topmost
     *  shown Frame under a press (a box from there picks its members only),
     *  and the box's member pick, true when it picked. */
    frameMarquee: {
        frameAt: (nodes: ReadonlyMap<string, GraphNode>, p: { x: number; y: number }, showHidden: boolean) => string | null
        selectMembersInBox: (rect: { minX: number; minY: number; maxX: number; maxY: number }, additive: boolean, deep: boolean) => boolean
    }
    /** Currently-selected node ids — read at pointer-up to merge with a
     *  cmd/ctrl-held box-select instead of replacing the selection. */
    selectedNodeIdsRef: MutableRefObject<Set<string>>
    /** Currently-selected connection ids (same merge semantics). */
    selectedConnectionIdsRef: MutableRefObject<Set<string>>
    /** Currently-selected pen-stroke ids (same merge semantics). */
    selectedStrokeIdsRef: MutableRefObject<Set<string>>

    // ── External NodeGraph prop refs ──────────────────────────────
    /** Latest value of the `onOpenContextMenu` prop. Held via ref so the
     *  handler stays stable across prop changes. */
    onOpenContextMenuRef: MutableRefObject<
        ((items: ContextMenuItem[], pos: { x: number; y: number }) => void) | undefined
    >

    // ── Reactive state ────────────────────────────────────────────
    /** Active box-selection state (rectangle, anchor, etc.) or null. */
    boxSelect: BoxSelectState | null
    /** Active connection-drag state (reactive copy of dragStateRef). */
    dragState: ConnectionDragState | null
    /** Currently-hovered port during a connection drag (reactive). */
    hoveredPort: PortIdentifier | null
    /** Current node list — feeds box-select intersection + drag-end
     *  "is cursor over a node" lookup. */
    nodes: GraphNode[]
    /** Visible connections (post hidden-node filtering), used for
     *  box-select bezier intersection. */
    visibleConnections: ConnectionData[]
    /** Per-node valid drop targets index for connection drag-end. */
    validDropTargetsByNode: Map<string, Set<string>>
    /** Flat list of valid drop targets, queried for `isOutput` flag at
     *  connection-create time. */
    validDropTargets: PortIdentifier[]

    // ── State setters ─────────────────────────────────────────────
    setBrushStroking: (v: boolean) => void
    setHoveredPort: (port: PortIdentifier | null) => void
    /** Bumps after a pan ends so debug-viewport readouts re-render. */
    setPanVersion: (updater: (v: number) => number) => void
    /** Applies a translated/baked lasso selection after V-drag commits. */
    setLassoSelection: (updater: (prev: Selection | null) => Selection | null) => void
    setSelectedConnectionIds: (s: Set<string>) => void
    setSelectedStrokeIds: (s: Set<string>) => void

    // ── Reactive callbacks ────────────────────────────────────────
    /** Open the OmniMenu at the given world-space position. */
    openOmni: (pos: OmniSpawnPosition) => void
    /** Close the OmniMenu and restore focus to the node graph. */
    closeOmni: () => void
    screenToWorld: (sx: number, sy: number) => { x: number; y: number }
    /** A paced agent paint call in flight parks its interrupt here; any user
     *  pointer-down on the board fires it first, so the user always wins
     *  (a press on a node fires it from NodeGraph's handleNodeDragStart). */
    agentPaintInterruptRef?: MutableRefObject<(() => void) | null>
    /** Begin a paint/erase/smudge stroke at container coords. */
    beginStroke: (containerX: number, containerY: number, pressure: number, viewportScale: number, tiltX?: number, tiltY?: number, timestamp?: number, pointerType?: string) => void
    /** World-space clone source anchor (set by alt-click in clone mode). */
    cloneSourceAnchorRef: MutableRefObject<{ x: number; y: number } | null>
    /** Set the clone source anchor (world coords). */
    setCloneSource: (worldX: number, worldY: number) => void
    /** Spot/blemish removal: one-click auto-source heal at container coords. */
    spotHeal: (containerX: number, containerY: number, viewportScale: number) => void
    /** Alt-to-pick: the colour an Image node shows at container coords. */
    pickColorAt: (containerX: number, containerY: number) => { r: number; g: number; b: number } | null
    /** Takes a picked colour into the brush colour (NodeGraph's onPickColor). */
    onPickColorRef: MutableRefObject<((color: { r: number; g: number; b: number }) => void) | undefined>
    /** Append a sample to the active paint stroke. Returns true when the
     *  stroke is in progress and the move was consumed. */
    continueStroke: (containerX: number, containerY: number, pressure: number, modifiers?: { shift: boolean }, tiltX?: number, tiltY?: number, timestamp?: number, rawX?: number, rawY?: number, injected?: boolean) => boolean
    /** Update the connection-drag cursor target. */
    updateCursor: (containerX: number, containerY: number, windowX: number, windowY: number) => void
    /** Update an in-progress box selection rect to the current pointer. */
    updateBoxSelect: (containerX: number, containerY: number) => void
    /** Promote the pre-track click into a box-select gesture if the
     *  pointer has moved past threshold. Returns true on promotion. */
    tryStartBoxSelect: (containerX: number, containerY: number) => boolean
    /** Finalize a box-select gesture and return the captured bounds. */
    endBoxSelectGesture: () => { minX: number; minY: number; maxX: number; maxY: number } | null
    /** End an active paint stroke. */
    endPaintStroke: () => void
    /** True if a paint stroke is currently in progress. */
    isStroking: () => boolean
    /** World-space to screen-space transform (inverse of screenToWorld). */
    worldToScreen: (wx: number, wy: number) => { x: number; y: number }
    /** Compute a port's screen position (reactive variant). */
    getPortScreenPosition: (nodeId: string, portId: string, isOutput: boolean) => { x: number; y: number } | null
    /** End a connection drag (no connection created). */
    endDrag: () => void
    /** Cancel a connection drag (preserves drop-target focus state). */
    cancelDrag: () => void
    /** End a connection drag released over a node that takes none of its
     *  ports: nothing made, the reason shown at (x, y). */
    refuseDrop: (nodeId: string, x: number, y: number) => void
    /** Create a connection from a drag completion. */
    handleConnectionCreate: (conn: Omit<ConnectionData, "id">) => void
    /** Wire-drop a video source's out-video onto a timeline body (#419 V2v/V2x):
     *  auto-connect + place a clip at the pointed lane/time. */
    dropMediaWireOnTimeline: (sourceNodeId: string, sourcePortId: string, sourcePortType: string, timelineId: string, worldX: number, worldY: number) => boolean
    dropSignalWireOnTimeline: (sourceNodeId: string, sourcePortId: string, timelineId: string, worldX: number, worldY: number) => boolean
    /** Bump the Video Timeline drop-preview overlay per move so its ghost + highlight
     *  track the cursor while the board stays frozen (#419 V2x). */
    timelineDropPreviewBumpRef: MutableRefObject<(() => void) | null>
    /** Clear all selections (nodes + connections + strokes). */
    clearSelection: () => void
    /** Clear just the node selection. */
    clearNodeSelection: () => void
    /** Replace the selected node set with the given ids. */
    selectNodes: (ids: string[]) => void
    /** Drag-end fallback: spawn the default node for the dragged port's
     *  type (`DragSpawn`: "none" asks for the Omni menu). */
    tryCreateDefaultNodeForDrag: (drag: ConnectionDragState) => import("./editing").DragSpawn
    /** Alt+release on empty board: open the Omni menu filtered to nodes the
     *  wire can connect to, instead of spawning the default (F1). */
    openOmniForWire: (drag: ConnectionDragState) => void
    /** Push a V-drag undo entry after a successful commit. */
    recordVDragUndo: (counts: ReadonlyMap<string, number>, selectionBefore: Selection | null) => void
    /** Stable ref to recordLassoChange — used to make a marquee-only V-move
     *  (selection dragged with no pixels under it) undoable as a graph-scope
     *  lasso-change. */
    recordLassoChangeRef: MutableRefObject<(before: Selection | null, after: Selection | null, label: string) => void>
    /** Release the per-CommitChange textureId retains taken inside
     *  commitFloatingBuffer (V-drag undo uses engine.undo() so the
     *  extra retain is unused — dropping without release leaks). */
    releaseCommitChanges: (changes: CommitChange[]) => void
    /** Build a background-context-menu item list at the given screen pos. */
    getBackgroundMenuItems: (pos: { x: number; y: number }) => ContextMenuItem[]
    /** Build the dedicated lasso-selection menu when the (window-coord)
     *  right-click lands inside the active selection; null → fall back to
     *  the background menu. From useLassoSelectionOps. */
    getSelectionMenuItems: (pos: { x: number; y: number }) => ContextMenuItem[] | null
    /** Brush-node preview stroke menu when the point is over one. Needed here
     *  because a brush node's body is `pointerEvents: none` in brush mode (so
     *  strokes reach the paint layer), which also routes its right-clicks
     *  straight past the node to this graph handler. */
    getBrushPreviewMenuItems: (pos: { x: number; y: number }) => ContextMenuItem[] | null
    // ── SharedValues (Reanimated-style) ───────────────────────────
    viewportX: SharedValue
    viewportY: SharedValue
    viewportScale: SharedValue
    brushCursorX: SharedValue
    brushCursorY: SharedValue
    /** Which pointer kind last moved over the board (#911): BrushCursor
     *  draws the ring in the frame under a pen on Windows. */
    ringPointer: RingPointerStore
    /** A Pixel brush is up: its ring counts the canvas pixels under the
     *  pointer (`canvasPixelAt`, noted on `ringPointer`). Read per move. */
    pixelBrushActive: () => boolean
    canvasPixelAt: (containerX: number, containerY: number) => number | null
}

export interface UseNodeGraphPointerHandlersResult {
    onPointerDown: (e: PointerEvent) => void
    /** A press over the board, in the capture phase: a Space-held press pans,
     *  whatever is under it, and nothing below sees it. */
    onPointerDownCapture: (e: PointerEvent) => void
    /** Every move over the board, in the capture phase: where the pointer
     *  is and what a press there reaches (#912). */
    onPointerMoveCapture: (e: PointerEvent) => void
    onPointerMove: (e: PointerEvent) => void
    onPointerUp: (e: PointerEvent) => void
    /** Ends a stroke whose pointer capture was lost (no Up will come). */
    onLostPointerCapture: () => void
}

export interface UseFrameGlideOptions {
    nodesRef: MutableRefObject<GraphNode[]>
    vectorPathsRef: MutableRefObject<VectorPath[]>
    penStrokesRef: MutableRefObject<PenStroke[]>
    textsRef: MutableRefObject<TextObject[]>
    textRectsRef: MutableRefObject<Map<string, { x: number; y: number; width: number; height: number }>>
    /** A node's world rect with its measured height, as F frames it. */
    nodeRect: NodeRectOf
    frameToBounds: (minX: number, minY: number, maxX: number, maxY: number, mode: "center" | "fit", options?: FrameBoundsOptions) => void
    /** The view's world centre (where the camera is in the glide order) and
     *  its scale. */
    viewCentre: () => { x: number; y: number; scale: number }
    isViewTransitioning: () => boolean
    /** Seconds per glide (Settings > Node Graph > Glide Length). */
    glideSeconds: number
    /** Settings > Node Graph > Glide: fly (F's path), slide (straight
     *  across) or cut. */
    glideStyle: GlideStyle
    /** Settings > Node Graph > Glide Fit: F's margin, or edge to edge (the
     *  whole window, under the title bar too). */
    glideFit: GlideFit
}

export interface FrameGlide {
    next: () => void
    previous: () => void
    /** Everything on the board, as F frames it with nothing selected. */
    boardBounds: () => GlideBounds | null
}
