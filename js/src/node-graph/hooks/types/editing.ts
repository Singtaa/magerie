// node-graph/hooks types: graph editing (history, clipboard, deletion,
// instances, spawning, menus, the Action Bar, the command bridge) (#926 A8).

import type { SignalChannelOption } from "../../../video"
import type { ActionLog, Scope } from "../../../actions"
import type { Connection as ConnectionData, ConnectionDragState, ContextMenuItem, Graph, GraphCommandBridge, BoardReplayResult, ImageAction, NodeDragStart, NodeGraphAction, NodeGraphConfig, SelectModifiers, ToolMode, OmniMenuAction } from "../../types"
import type { AssetCarryDestination, AssetCarrySource, BoardView, NodePackage } from "../../../document"
import type { Dispatch, MutableRefObject, SetStateAction } from "react"
import type { AddMalAssetAction } from "../../addMalAsset"
import type { AddAssetPlacement } from "../useGraphFileDrop"
import type { OmniMode } from "../../OmniMenu"
import type { InstantiateOptions } from "../useOmniInstantiate"
import type { PixelClipboardEntry, Selection } from "../../../lasso"
import type { ActionBarData, ActionBarSlot, BrushSlotSnapshot, CommandSlot, ReplayableCommand, ToolSlot, ToolSlotHost, ActionBarTrigger } from "../../../action-bar"
import type { DesignTool } from "../../../components"
import type { Annotations, Connection, FrameImageElement, FrameImageSource, GraphNode, PenStroke, VectorGroup, VectorPath } from "../../../graph-model"
import type { AssetRef } from "../../../assets"
import type { PasteIntentKind } from "../../../paste"
import type { useActionBar } from "../useActionBar"
import type { FilterDropTarget, InstanceDragState, SetViewOptions, TimelineDropTarget } from "./gestures"
import type { UseFloatingPixelDragResult, UseLassoSelectionOpsResult } from "./painting"
import type { AlignMode, DistributeAxis } from "../../../frame-snap"
import type { usePaintBridgeSurface } from "../usePaintBridgeSurface"
import type { SharedValue } from "../../../animation"
import type { PointerEvent } from "../../../styles"
import type { LibraryRegistry } from "../../../library"
import type { LayerAction } from "../../../nodes"
import type { ChangePhase, PressTime } from "../../../utils"
import type { TimelineDropResolver } from "../../videoNodeShared"
import type { PlaybackStore } from "../../../pipeline"
import type { NodeInteractionStore } from "../../interactionStore"
import type { useNodeSelection } from "../useNodeSelection"
import type { useDocumentOptional } from "../../../context"
import type { useGraphFraming } from "../useGraphFraming"
import type { ExportClassification } from "../../../board"
import type React from "react"
import type { SlotFacts } from "../../graphNodeSlotCtx"

export interface TimelineWiring {
    /** Downstream Monitors: scrub seeks them, a playing one drives the playhead. */
    monitors: string[]
    /** Top to bottom; the render and usePortPositions share it. */
    leftEdgePortIds: string[]
    /** Wired signal ports plus clip subgraph outputs (docs/signal-design.md),
     *  each with its contributor count so a merge is visible. */
    channels: SignalChannelOption[]
    /** clipId -> the channel its own subgraph publishes (the producer side). */
    clipSignalNames: Map<string, string>
}

export interface UseGraphHistoryOptions {
    /** The log's per-scope cap for `"graph"`. Default 100. */
    maxHistorySize?: number
    /** ms. Default 300. */
    mergeDebounceMs?: number
    actionLog?: ActionLog
    /** The subgraph path on screen, outermost first ([] = Main Board),
     *  recorded on every action. Read at each append. */
    getLevel?: () => readonly string[]
}

export interface UseGraphHistoryResult {
    graph: Graph

    /**
     * @param merge - merge with the previous entry inside the debounce window
     * @param scope - default `"graph"`; `node:<id>` puts the entry in that
     *   node's HistoryPopover scrubber
     * @returns false for a pure no-op (no change, no pending gesture), so
     *   callers can skip dirty-marking
     */
    updateGraph: (newGraph: Graph, label?: string, merge?: boolean, scope?: Scope) => boolean

    /** No history: a document switch or a level change. The save point is a
     *  history position, so it stays. */
    setGraph: (graph: Graph) => void

    /** No history, save point kept: transient changes consumers must see
     *  but Cmd+Z must not. `preserveSavePoint: false` for quiet writes that
     *  ARE content and must leave the doc dirty. */
    setGraphQuietly: (graph: Graph, opts?: { preserveSavePoint?: boolean }) => void

    /** True when the walk changed the graph; false for an entry that walks
     *  only its own subsystem (a paint stroke). */
    undo: () => boolean

    /** Returns as `undo` does. */
    redo: () => boolean

    /** Written synchronously by every edit and walk: after a walk returns,
     *  the graph it restored. */
    getGraph: () => Graph

    /** A fresh document: the current state is its save point. */
    clearHistory: () => void

    markSaved: () => void

    /** For siblings (paint, V-drag) to append their scoped actions. */
    actionLog: ActionLog
}

export interface UseClipboardOptions {
    /** Current nodes in the graph */
    nodes: GraphNode[]
    /** Current connections in the graph */
    connections: Connection[]
    /** Currently selected node IDs. A ref (#314): selection lives in the
     *  NodeInteractionStore, which does not re-render NodeGraph, so the hook
     *  reads it at copy time instead of capturing a render-time value. */
    selectedNodeIdsRef: { readonly current: ReadonlySet<string> }
    /**
     * The open document (its DocumentHandle). A copy reads the bytes of every
     * `assets/` ref the copied nodes carry from it; a paste into a different
     * document writes them there and rewrites the refs (#707). A ref so the
     * hook reads the document current at copy / paste time. Absent (tests
     * without a document): refs travel as they are, as before.
     */
    documentRef?: { readonly current: (AssetCarrySource & AssetCarryDestination) | null }
    /** A copy put `pkg` on the clipboard: the board tells the App, which
     *  keeps the copied paint until the next copy. */
    onCopied?: (pkg: NodePackage) => void
    /** The Frame port's clipboard: a node copy empties the member clip, so
     *  the board holds one clipboard (#1008). */
    frameClipboard: { nodesCopied: () => void }
}

export interface PasteResult {
    nodes: GraphNode[]
    connections: Connection[]
    /** Old node ID → new node ID */
    idMap: Map<string, string>
    /** Every node renamed, inside Subgraphs too: the paint clone's map. */
    cloneIdMap: Map<string, string>
    /** Old node ID → (old layer ID → new layer ID) for nodes with layers */
    layerIdMaps: Map<string, Map<string, string>>
    /** Old Flipbook ID → its frame ids (the copy keeps them) */
    frameIds: Map<string, string[]>
    /** The clipboard package this paste came from (onCopied's). */
    source: NodePackage
    /** Set when a carried file (a video) is still being staged into this
     *  document on a worker: add the nodes once it resolves true. */
    ready?: Promise<boolean>
}

export interface UseClipboardResult {
    /** Copy the currently selected nodes (and their internal connections) to clipboard */
    copySelectedNodes: () => void
    /** Paste nodes from clipboard, returning the new nodes and connections (or null if clipboard empty) */
    pasteFromClipboard: () => PasteResult | null
}

export interface UseOmniInstantiateOptions {
    omniState: OmniMenuState | null
    closeOmni: () => void
    /** Read .current at event time. */
    selectedNodeIdsRef: MutableRefObject<Set<string>>
    latestNodesRef: MutableRefObject<GraphNode[]>
    measuredNodeHeights: MutableRefObject<Map<string, number>>
    containerSize: MutableRefObject<{ width: number; height: number }>
    containerBounds: MutableRefObject<{ x: number; y: number }>
    updateContainerBounds: () => void
    getViewport: () => { x: number; y: number; scale: number }
    screenToWorld: (screenX: number, screenY: number) => { x: number; y: number }
    /** Kept current each render: it closes over the registry and docContext,
     *  which change as the doc's assets do. */
    handleAddMalAssetRef: MutableRefObject<(action: AddMalAssetAction, worldX: number, worldY: number, opts?: AddAssetPlacement) => void>
    setNodes: Dispatch<SetStateAction<GraphNode[]>>
    bumpNodeZOrder: (ids: Iterable<string>) => void
    selectNodes: (nodeIds: string[]) => void
    emitAction: (action: NodeGraphAction) => void
    /** False when it can't wire; the add falls back to a plain one. */
    trySpawnNodeTypeForDrag: (drag: ConnectionDragState, nodeType: string) => boolean
}

export interface UseOmniInstantiateResult {
    handleOmniSelect: (action: OmniMenuAction) => void
    /** For callers that resolve their own world position. */
    instantiateOmniActionRef: MutableRefObject<(action: OmniMenuAction, worldX: number, worldY: number, opts?: InstantiateOptions) => void>
}

export interface UseBakedPosterOptions {
    /** Empty or undefined: no poster. */
    assetRef: string | undefined
    /** False skips the fetch (not baked, or no video engine). */
    enabled: boolean
    /** Seconds. */
    posterTime: number
    nodeLongEdge: number
    sourceLongEdge: number
}

export interface UseDefaultNodeSpawnOptions {
    latestNodesRef: MutableRefObject<GraphNode[]>
    latestConnectionsRef: MutableRefObject<ConnectionData[]>
    setNodes: Dispatch<SetStateAction<GraphNode[]>>
    setConnections: Dispatch<SetStateAction<ConnectionData[]>>
    screenToWorld: (screenX: number, screenY: number) => { x: number; y: number }
    bumpNodeZOrder: (ids: Iterable<string>) => void
    /** The made node becomes the selection, as an Omni menu add does. */
    selectNodes: (nodeIds: string[]) => void
    emitAction: (action: NodeGraphAction) => void
    /** For placing a made node clear of the others, on the view. */
    measuredNodeHeights: MutableRefObject<Map<string, number>>
    containerSize: MutableRefObject<{ width: number; height: number }>
    getViewport: () => { x: number; y: number; scale: number }
}

/** What a drag let go on empty board did: "done" (a node made and wired, or
 *  a held input's wire let go), "none" (no default fits: the caller offers
 *  the nodes that do) or "refused" (a system-owned wire: nothing at all). */
export type DragSpawn = "done" | "none" | "refused"

export interface UseDefaultNodeSpawnResult {
    tryCreateDefaultNodeForDrag: (drag: ConnectionDragState) => DragSpawn
    /** The same, spawning `nodeType` instead of the port type's default. */
    trySpawnNodeTypeForDrag: (drag: ConnectionDragState, nodeType: string) => boolean
}

export interface UsePackageImportOptions {
    latestNodesRef: MutableRefObject<GraphNode[]>
    latestConnectionsRef: MutableRefObject<Connection[]>
    containerSize: MutableRefObject<{ width: number; height: number }>
    containerBounds: MutableRefObject<{ x: number; y: number }>
    updateContainerBounds: () => void
    screenToWorld: (screenX: number, screenY: number) => { x: number; y: number }
    setNodes: Dispatch<SetStateAction<GraphNode[]>>
    setConnections: Dispatch<SetStateAction<Connection[]>>
    bumpNodeZOrder: (ids: Iterable<string>) => void
    selectNodes: (nodeIds: string[]) => void
    emitAction: (action: NodeGraphAction) => void
    /** Not the quiet path: the pipeline re-executes on the "paramChange"
     *  action once a fetched asset lands. */
    handleParamChange: (nodeId: string, paramKey: string, value: unknown) => void
    /** See bootstrapCacheKeys. */
    setNodeInstanceState?: (nodeId: string, key: string, value: unknown) => void
}

export interface UsePackageImportResult {
    isScreenPosOverCanvas: (screenX: number, screenY: number) => boolean
    importPackageAtScreenPosition: (pkg: NodePackage, screenX: number, screenY: number) => boolean
}

export interface UsePasteNodesOptions {
    latestNodesRef: MutableRefObject<GraphNode[]>
    latestConnectionsRef: MutableRefObject<Connection[]>
    containerSize: MutableRefObject<{ width: number; height: number }>
    containerBounds: MutableRefObject<{ x: number; y: number }>
    updateContainerBounds: () => void
    getViewport: () => { x: number; y: number; scale: number }
    /** For a package on the system clipboard. A ref, as for file drop. */
    importPackageAtScreenPositionRef?: MutableRefObject<
        ((pkg: NodePackage, screenX: number, screenY: number) => boolean) | null
    >
    pasteFromClipboard: () => PasteResult | null
    setNodes: Dispatch<SetStateAction<GraphNode[]>>
    setConnections: Dispatch<SetStateAction<Connection[]>>
    bumpNodeZOrder: (ids: Iterable<string>) => void
    selectNodes: (nodeIds: string[]) => void
    emitAction: (action: NodeGraphAction) => void
    /** A ref: the pixel-clipboard hook needs `pasteEntryAsNewImageNode` from
     *  this hook, so a prop would be a cycle. */
    tryPastePixelsRef?: MutableRefObject<(() => boolean) | null>
    /** Pasted files that are not images go where dropping them goes
     *  (useGraphFileDrop), at these screen coordinates (#1090). */
    dropFiles?: (paths: string[], screenX: number, screenY: number) => void
    /** Pasted SVG markup and Lottie JSON and their members, as the file
     *  drop's (UseGraphFileDropOptions.frameDrops). */
    frameDrops?: {
        appendMembers: (paths: VectorPath[], groups: VectorGroup[]) => void
        vectorText: (kind: "svg" | "lottie", text: string, dropX: number, dropY: number, nodes: readonly GraphNode[], intoPaths: VectorPath[], intoGroups: VectorGroup[]) => GraphNode | null
    }
    /** Node heights as laid out, for a node whose height the graph does not
     *  hold: a paste steps clear of the node as drawn (#1138). */
    measuredNodeHeights?: MutableRefObject<Map<string, number>>
}

export interface UsePasteNodesResult {
    /** Cmd+V: the whole ladder, the pixel and node clipboards first. */
    pasteNodes: () => void
    /** The system clipboard as one intent kind ("Paste as", Cmd+Shift+V for
     *  text). Nothing when the clipboard holds no such intent. */
    pasteAs: (kind: PasteIntentKind) => void
    /** What the system clipboard could become, each kind once, best first:
     *  the "Paste as" menu's rows. */
    pasteChoices: () => { kind: PasteIntentKind; label: string }[]
    /** At the viewport centre: a pixel paste with no unambiguous target.
     *  False when the buffer cannot be encoded or embedded. */
    pasteEntryAsNewImageNode: (entry: PixelClipboardEntry) => boolean
}

export interface UseActionBarSessionOptions {
    initialActionBarProp: ActionBarData | undefined
    onActionBarChangeProp: ((next: ActionBarData) => void) | undefined
    onWorkspaceDirty: (() => void) | undefined
    selectedNodeIdsRef: MutableRefObject<Set<string>>
    selectedConnectionIdsRef: MutableRefObject<Set<string>>
    selectedStrokeIdsRef: MutableRefObject<Set<string>>
    lassoSelectionRef: MutableRefObject<Selection | null>
    activeDesignToolRef: MutableRefObject<DesignTool | null>
    latestNodesRef: MutableRefObject<GraphNode[]>
    latestConnectionsRef: MutableRefObject<Connection[]>
    penStrokesRef: MutableRefObject<PenStroke[]>
    /** Late-bound: defined after this hook's call site. */
    zoomToFitRef: MutableRefObject<(options?: { animate?: boolean }) => void>
    recordLassoChangeRef: MutableRefObject<(before: Selection | null, after: Selection | null, label: string) => void>
    setLassoSelection: (sel: Selection | null) => void
    frameWorldBounds: (minX: number, minY: number, maxX: number, maxY: number) => void
    selectNodes: (nodeIds: string[]) => void
    setSelectedConnectionIds: Dispatch<SetStateAction<Set<string>>>
    setSelectedStrokeIds: Dispatch<SetStateAction<Set<string>>>
    onRecallColor: ((color: { r: number; g: number; b: number }) => void) | undefined
    onRecallBrush: ((presetId: string) => void) | undefined
    /** `snapshot`: the slot's own copy of a User Library brush, preferred. */
    onRecallBrushAsset: ((assetRef: AssetRef, snapshot?: BrushSlotSnapshot) => void) | undefined
    /** A command slot replays its command, a tool slot picks its tool
     *  (Action Bar 2). Absent: the press does nothing. */
    onRecallReplay?: (slot: CommandSlot | ToolSlot) => void
    /** The App's paint tools: a tool slot's capture and recall. */
    toolSlots?: ToolSlotHost
    onActivatePointerTool: (() => void) | undefined
    onActivateLassoTool: (() => void) | undefined
    /** One undo step per slot edit. */
    actionLog: ActionLog
    /** Set: Cmd+# / Shift+# store that brush. */
    activeBrushPresetIdRef: MutableRefObject<string | undefined>
}

export interface UseActionBarSessionResult {
    actionBarData: ActionBarData
    setActionBarSlot: ReturnType<typeof useActionBar>["setSlot"]
    /** The token bumps every recall, so repeat presses re-flash. */
    triggeredSlot: ActionBarTrigger | null
    /** The token bumps on every assign, add or drop: the assign pulse. */
    assignedSlot: { index: number; token: number } | null
    assignActionBarSlot: (slot: number) => void
    /** Shift+#. */
    addToActionBarSlot: (slot: number) => void
    dropOnActionBarSlot: (slot: number, value: ActionBarSlot) => void
    recallActionBarSlot: (slot: number) => void
    clearActionBarSlot: (slot: number) => void
    /** The cached GraphCommandBridge reads the latest callbacks here. */
    recallActionBarSlotRef: MutableRefObject<(slot: number) => void>
    assignActionBarSlotRef: MutableRefObject<(slot: number) => void>
    addToActionBarSlotRef: MutableRefObject<(slot: number) => void>
    /** Cmd+Alt+#: bind the last board command to the slot. */
    bindCommandSlotRef: MutableRefObject<(slot: number) => void>
    /** A recalled board command slot runs here; the bridge fills it in. */
    replayBoardCommandRef: MutableRefObject<(command: ReplayableCommand) => BoardReplayResult>
}

export interface UseNodeArrangeOptions {
    selectedNodeIdsRef: MutableRefObject<Set<string>>
    latestNodesRef: MutableRefObject<GraphNode[]>
    /** The heights the board measured (the marquee's), over node.height. */
    measuredNodeHeightsRef: MutableRefObject<Map<string, number>>
    setNodes: Dispatch<SetStateAction<GraphNode[]>>
    emitAction: (action: NodeGraphAction) => void
    /** The moved Frames' members, each Frame by its delta (the Frame port). */
    moveFrameMembers: (byFrame: ReadonlyMap<string, { dx: number; dy: number }>) => void
    /** The board's log: align and distribute are noted on it as Action Bar
     *  commands. */
    actionLog?: ActionLog
}

export interface UseNodeArrangeResult {
    alignNodes: (mode: AlignMode) => void
    distributeNodes: (axis: DistributeAxis) => void
}

export interface UseGraphCommandBridgeOptions {
    onBridgeReady: ((bridge: GraphCommandBridge | null) => void) | undefined
    /** The Layers panel's handler (useImageLayerSession), late-bound. */
    handleLayerActionRef: { readonly current: (nodeId: string, action: import("../../../nodes").LayerAction) => void }
    /** The Image node ops' handler (NodeGraph's), late-bound: a board
     *  command replay runs through it. */
    handleImageActionRef: { readonly current: (nodeId: string, action: import("../../types").ImageAction) => void }
    /** The board's log: its commands are noted on it. */
    actionLog: ActionLog
    /** useActionBarSession's: the bridge sets it to its board command replay. */
    replayBoardCommandRef: MutableRefObject<(command: ReplayableCommand) => BoardReplayResult>
    // Read fresh each render by the ref-mirror wrappers.
    nodes: GraphNode[]
    selectedConnectionIds: Set<string>
    selectedStrokeIds: Set<string>
    dragState: ConnectionDragState | null
    toolModeRef: MutableRefObject<ToolMode>
    interimGestureActiveRef: MutableRefObject<boolean>
    showHiddenNodesRef: MutableRefObject<boolean>
    selectedNodeIdsRef: MutableRefObject<Set<string>>
    selectedStrokeIdsRef: MutableRefObject<Set<string>>
    latestNodesRef: MutableRefObject<GraphNode[]>
    latestConnectionsRef: MutableRefObject<Connection[]>
    /** The level's whole annotations as the board holds them now: a setGraph
     *  edit hands the App a new level, and the App saves what it is handed. */
    getAnnotations: () => Annotations
    omniOpenRef: MutableRefObject<boolean>
    instanceDragRef: MutableRefObject<InstanceDragState | null>
    /** An instance drag is up: with a V-drag or a wire drag, the edit:drag scope. */
    instanceDragActive: boolean
    floatingPixelDragRef: MutableRefObject<UseFloatingPixelDragResult>
    vDragSelectionBeforeRef: MutableRefObject<import("../../../lasso").Selection | null>
    /** Owned by NodeGraph (useActionBarSession captures it first); the
     *  selection-aware wrapper is synced here each render. */
    zoomToFitRef: MutableRefObject<(options?: SetViewOptions) => void>
    // Declared before usePackageImport and filled the same render; every read
    // here comes from a user command, long after.
    importPackageAtScreenPositionRef: MutableRefObject<((pkg: NodePackage, x: number, y: number) => boolean) | null>
    isScreenPosOverCanvasRef: MutableRefObject<(x: number, y: number) => boolean>
    recallActionBarSlotRef: MutableRefObject<(slot: number) => void>
    assignActionBarSlotRef: MutableRefObject<(slot: number) => void>
    addToActionBarSlotRef: MutableRefObject<(slot: number) => void>
    bindCommandSlotRef: MutableRefObject<(slot: number) => void>
    containerSize: MutableRefObject<{ width: number; height: number }>
    deleteSelectedNodes: () => void
    deleteSelectedConnections: () => void
    deleteSelectedStrokes: () => void
    copySelectedNodes: () => void
    pasteNodes: () => void
    pasteAs: (kind: PasteIntentKind) => void
    /** True when handled: an active lasso selection claims Cmd+C/Cmd+X ahead
     *  of node copy (a selection is explicit pixel intent). */
    copyLassoPixels: () => boolean
    cutLassoPixels: () => boolean
    /** The selected Frame members' clipboard (#1008), ahead of the node one
     *  as Delete is: each call true when it took the key. Filled after this
     *  hook runs (useFrameMemberCommands). */
    /** The Frame members' clipboard (#1008), through useFrameMemberCommands. */
    memberClipboard: () => { hasSelection(): boolean; copy(): boolean; cut(): boolean; paste(): boolean } | null | undefined
    zoomToFit: (nodeIds?: string[], connectionIds?: string[], strokeIds?: string[], options?: SetViewOptions) => void
    frameToBounds: (minX: number, minY: number, maxX: number, maxY: number, mode: "center" | "fit", options?: SetViewOptions) => void
    resetZoom: () => void
    imageFitRatio: () => void
    imageRealSize: () => void
    alignMembers: (mode: AlignMode) => void
    distributeMembers: (axis: DistributeAxis) => void
    /** The Arrange commands' node half (#852), taken when no Frame member is
     *  selected (useNodeArrange). */
    alignNodes: (mode: AlignMode) => void
    distributeNodes: (axis: DistributeAxis) => void
    tidyMembers: () => void
    /** Select All at a Frame selection's level (Figma); false: no Frame
     *  selection, so Select All takes every node. */
    selectFrameLevel?: () => boolean
    getViewport: () => { x: number; y: number; scale: number }
    getBoardView: (viewport?: { x: number; y: number; scale: number }) => BoardView
    isStroking: () => boolean
    /** Fast-forwards a post-lift taper settle so undo/redo see committed
     *  history. */
    finishPendingSettle: () => void
    /** A stroke held behind the scrub-confirm dialog. */
    cancelHeldStroke: () => boolean
    /** For MCP agent strokes: the usePainting trio + texture resolver. */
    paintSurfaceArgs: Parameters<typeof usePaintBridgeSurface>[0]
    /** A paced agent paint call parks its interrupt here; board
     *  pointer-down fires it. */
    agentPaintInterruptRef: MutableRefObject<(() => void) | null>
    /** A pan is a view gesture, not an edit. */
    isPanningRef: MutableRefObject<boolean>
    openOmni: (spawnPosition: { x: number; y: number } | null, tab: OmniMode) => void
    /** Null when the pointer is off the board. Tab / Cmd+P spawn there;
     *  null keeps the viewport centre. */
    getPointerSpawn: () => { x: number; y: number } | null
    closeOmni: () => void
    cancelInstanceDrag: () => void
    cancelDrag: () => void
    handleInvertLassoKey: () => void
    handleToggleHistoryPopover: () => void
    selectNodes: (nodeIds: string[]) => void
    setNodes: Dispatch<SetStateAction<GraphNode[]>>
    setConnections: Dispatch<SetStateAction<Connection[]>>
    setShowHiddenNodes: Dispatch<SetStateAction<boolean>>
    setRenameTarget: Dispatch<SetStateAction<{ nodeId: string; nonce: number } | null>>
    emitAction: (action: NodeGraphAction) => void
    triggerRender: () => void
    /** The one way to jump the view. */
    setView: (target: { x: number; y: number; scale: number }, options?: SetViewOptions) => void
    viewportX: SharedValue
    viewportY: SharedValue
    viewportScale: SharedValue
}

export interface UseGraphCommandBridgeResult {
    bridgeRef: MutableRefObject<GraphCommandBridge | null>
    isGraphMutationBlocked: () => boolean
    handleToggleExport: (nodeId: string) => void
    handleRenameNode: (nodeId: string, label: string) => void
    handleRenameSubgraphPort: (nodeId: string, slotNodeId: string, label: string) => void
    handleToggleMinimal: (nodeIds: string[]) => void
    handleToggleMinimalSingle: (nodeId: string) => void
    handleNavigateToSource: (sourceId: string) => void
    convertSelectionToSubgraphRef: MutableRefObject<() => void>
    /** Tab opens the Omni menu through NodeGraph's raw key handler. */
    openOmniRef: MutableRefObject<(tab?: OmniMode) => void>
    /** For the context menu's Show Hidden / Hide / Unhide entries. */
    toggleShowHiddenRef: MutableRefObject<() => void>
    hideSelectedRef: MutableRefObject<() => void>
    unhideSelectedRef: MutableRefObject<() => void>
}

export interface UseGraphDeletionOptions {
    /** Read .current at event time. */
    selectedNodeIdsRef: MutableRefObject<Set<string>>
    selectedConnectionIds: Set<string>
    selectedStrokeIdsRef: MutableRefObject<Set<string>>
    latestNodesRef: MutableRefObject<GraphNode[]>
    latestConnectionsRef: MutableRefObject<Connection[]>
    measuredNodeHeights: MutableRefObject<Map<string, number>>
    disposeBrushEngines: (nodeIds: string[]) => void
    releaseHistoryPlayer: (nodeId: string) => void
    /** True (dialog shown) when sources have surviving instances. */
    maybeConfirmInstanceDelete: (nodeIdsToDelete: string[]) => boolean
    setNodes: Dispatch<SetStateAction<GraphNode[]>>
    setConnections: Dispatch<SetStateAction<Connection[]>>
    bumpNodeZOrder: (ids: Iterable<string>) => void
    removeNodeZOrder: (ids: Iterable<string>) => void
    setPenStrokes: Dispatch<SetStateAction<PenStroke[]>>
    setSelectedConnectionIds: Dispatch<SetStateAction<Set<string>>>
    setSelectedStrokeIds: Dispatch<SetStateAction<Set<string>>>
    clearSelection: () => void
    emitAction: (action: NodeGraphAction) => void
}

export interface UseGraphDeletionResult {
    performDeleteNodes: (nodeIdsToDelete: string[]) => void
    deleteSelectedNodes: () => void
    deleteSelectedConnections: () => void
    deleteSelectedStrokes: () => void
    reorderNodes: (nodeIds: string[], direction: "front" | "back") => void
}

export interface UseNodeShellOptions {
    nodeId: string
    /** Defers the Ctrl/Cmd toggle. */
    isSelected?: boolean
    onSelect: (nodeId: string, modifiers: SelectModifiers) => void
    /** `snap`: Shift without Alt. */
    onMove: (nodeId: string, dx: number, dy: number, snap: boolean, screenX: number, screenY: number, shiftKey: boolean) => void
    /** Fires at pointer-down, before any movement. */
    onDragStart?: (nodeId: string, start: NodeDragStart) => void
    onDragEnd?: (nodeId: string) => void
    /** A plain click: narrows a multi-selection. `at`: when it was pressed
     *  (pressTime of the up), for double-click timing. */
    onClickEnd?: (nodeId: string, at?: PressTime) => void
    onContextMenu?: (nodeId: string, position: { x: number; y: number }) => void
    /** The OS took the capture (alt-tab, modal): onDragEnd will NOT fire. */
    onCaptureLost?: (nodeId: string) => void
    isDragging?: boolean  // z-order
    /** True: the shell yields (no select, drag or stopPropagation), so the
     *  event reaches e.g. NodeGraph's lasso V-drag. */
    shouldYieldOnPointerDown?: (e: PointerEvent) => boolean
    /** Default `node-${nodeId}`. The image title pill, a sibling of the body,
     *  captures on itself. */
    captureTestId?: string
}

export interface UseNodeShellResult {
    isDragging: boolean
    dragHandlers: {
        onPointerDown: (e: PointerEvent) => void
        onPointerMove: (e: PointerEvent) => void
        onPointerUp: (e: PointerEvent) => void
        onLostPointerCapture: (e: PointerEvent) => void
    }
    /** True while a paint tool is active: the node's body stands down (#912). */
    bodyStandsDown: boolean
    /** For the node's BODY View, in place of dragHandlers: the same handlers,
     *  or none at all while a paint tool is active (#912). A body that takes
     *  no press lets the stroke reach what is under it, and the brush ring
     *  over it tells the truth; the title pill, ports and controls keep their
     *  own. Image, Flipbook, Frame and Brush nodes stand down through their
     *  disableInteraction prop instead. */
    bodyHandlers: Partial<UseNodeShellResult["dragHandlers"]>
    nodeTestId: string
}

export interface UseNodeGraphContextMenuOptions {
    nodesRef: React.MutableRefObject<GraphNode[]>
    connectionsRef: React.MutableRefObject<Connection[]>
    selectedNodeIdsRef: React.MutableRefObject<Set<string>>
    selectedConnectionIdsRef: React.MutableRefObject<Set<string>>

    copySelectedNodes: () => void
    deleteSelectedNodes: () => void
    /** The full Cmd+V ladder, so right-click and the key agree. The four
     *  paste options are optional for standalone mounts: Paste then shows
     *  disabled and paste-into-node is absent. */
    pasteNodes?: () => void
    /** Any paste source has content. */
    canPasteAnything?: () => boolean
    /** What the system clipboard could become, and pasting it as one: two
     *  or more choices add a "Paste as" submenu under Paste (#1090). */
    pasteChoices?: () => { kind: PasteIntentKind; label: string }[]
    pasteAs?: (kind: PasteIntentKind) => void
    canPastePixels?: () => boolean
    isPixelPasteTarget?: (node: GraphNode) => boolean
    /** By id, not the selection: selecting first would collapse a
     *  multi-selection. */
    pastePixelsInto?: (nodeId: string) => void
    zoomToFit: (nodeIds?: string[]) => void
    resetZoom: () => void
    reorderNodes: (nodeIds: string[], direction: "front" | "back") => void
    convertSelectionToSubgraph: () => void
    /** On the selection, like Delete. Show Hidden Nodes (ghosts) is the only
     *  way back to a hidden node. Omitted: no entries. */
    hideSelected?: () => void
    unhideSelected?: () => void
    toggleShowHidden?: () => void
    isShowingHidden?: () => boolean
    /** #848: Hide UI / Show UI, the way back when the chrome is off. */
    toggleHideUI?: () => void
    uiHidden?: boolean
    /** Several params of one node in one undo step (handleParamsChange):
     *  Reset to Defaults on a node that offers it (resetDefaults.ts).
     *  Omitted: no entry. */
    commitParams?: (nodeId: string, entries: Array<{ paramKey: string; value: unknown }>) => void
    /** Copy into Board on a Video Proxy (useCopyVideoIntoBoard): greyed when
     *  `canCopyVideoIntoBoard` says the file is gone or too large. Omitted: no entry. */
    copyVideoIntoBoard?: (nodeId: string) => void
    canCopyVideoIntoBoard?: (node: GraphNode) => boolean
    emitAction: (action: NodeGraphAction) => void

    config?: NodeGraphConfig
}

export interface UseNodeGraphContextMenuResult {
    getBackgroundMenuItems: (screenPos: { x: number; y: number }) => ContextMenuItem[]
    getNodeMenuItems: (nodeId: string) => ContextMenuItem[]
    getConnectionMenuItems: (connectionId: string) => ContextMenuItem[]
}

export interface UseActionBarOptions {
    /** Initial slots for the active graph. */
    initial?: ActionBarData
    /** Called with the new full ActionBarData whenever a slot changes. The
     *  caller routes persistence (root -> workspace, subgraph -> sidecar). */
    onChange?: (data: ActionBarData) => void
}

export interface UseActionBarResult {
    /** Current bar (slots length always ACTION_BAR_SLOT_COUNT, sparse). */
    data: ActionBarData
    slots: (ActionBarSlot | null)[]
    /** Replace slot N (0-based, 0..9). null clears it. Out-of-range is a no-op. */
    setSlot(index: number, slot: ActionBarSlot | null): void
    /** Read slot N (latest, ref-backed so it is safe inside key handlers). */
    getSlot(index: number): ActionBarSlot | null
}

export interface OmniMenuState {
    isOpen: boolean
    /** Null centres on the viewport at open time. `chosen`: the user picked
     *  this point (a double-click), so an add lands on it, as a drop does,
     *  instead of stepping clear of nodes (F17). */
    spawnPosition: { x: number; y: number; chosen?: boolean } | null
    /** The search (nodes, commands, Library items), or the Library panel. */
    mode: OmniMode
    /** An Alt-released wire opened it: the list shows only nodes the wire can
     *  connect to, and the choice is wired to it. */
    wire?: ConnectionDragState
}

export interface UseNodeGraphOmniMenuResult {
    omniState: OmniMenuState | null
    /** For handlers that can't wait for a render. */
    omniOpenRef: React.MutableRefObject<boolean>
    openOmni: (spawnPosition: OmniMenuState["spawnPosition"], mode?: OmniMode, wire?: ConnectionDragState) => void
    closeOmni: () => void
}

export interface UseGraphFileDropOptions {
    latestNodesRef: MutableRefObject<GraphNode[]>
    latestConnectionsRef: MutableRefObject<Connection[]>
    /** Snapshotted at drop start to detect mid-ingest user selection. */
    selectedNodeIdsRef: MutableRefObject<Set<string>>
    /** The chunked ingest aborts between chunks once false. */
    isMountedRef: MutableRefObject<boolean>
    containerBounds: MutableRefObject<{ x: number; y: number }>
    updateContainerBounds: () => void
    screenToWorld: (screenX: number, screenY: number) => { x: number; y: number }
    documentRegistry: LibraryRegistry
    setNodes: Dispatch<SetStateAction<GraphNode[]>>
    setConnections: Dispatch<SetStateAction<Connection[]>>
    /** One shared z per call. */
    bumpNodeZOrder: (ids: Iterable<string>) => void
    emitAction: (action: NodeGraphAction) => void
    selectNodes: (ids: string[]) => void
    setNodeInstanceState?: (nodeId: string, key: string, value: unknown) => void
    onAction?: (action: NodeGraphAction) => void
    /** The Frame port's drops: an SVG or Lottie lands in the Frame under
     *  the drop, or in a new Frame (the returned node, for the addNodes
     *  batch); its members go into the accumulators. Null: it failed, toasted.
     *  An image dropped ONTO a Frame becomes a member element, not a board
     *  node (false: no Frame there). */
    frameDrops: {
        /** The LOCAL half of a dropped file's members (vectorPaths /
         *  vectorGroups + frame membership); history and pipeline ride the
         *  composite addNodes action. */
        appendMembers: (paths: VectorPath[], groups: VectorGroup[]) => void
        vector: (kind: "svg" | "lottie", path: string, dropX: number, dropY: number, nodes: readonly GraphNode[], intoPaths: VectorPath[], intoGroups: VectorGroup[]) => GraphNode | null
        image: (source: FrameImageSource, dims: { width: number; height: number } | undefined, dropX: number, dropY: number, nodes: readonly GraphNode[]) => boolean
    }
}

export interface UseGraphFileDropResult {
    handleAddMalAsset: (action: AddMalAssetAction, worldX: number, worldY: number, opts?: AddAssetPlacement) => void
    /** Identity never changes, for native drop registration. */
    stableHandleFileDrop: (files: string[], x: number, y: number) => void
}

/** The drop handler connects the wire; the TIMELINE resolves the point to a
 *  clip and commits through its own funnel, so undo is a normal clip edit. */
export interface SignalBindRequest {
    nodeId: string
    worldX: number
    worldY: number
    /** E.g. "vt1-in-signal-1". */
    port: string
    /** Connects `port` when the drop makes the wire: run in the binding's
     *  undo step. */
    wire?: () => void
    nonce: number
}

/** Consumed by the target VideoTimelineNode, which maps worldX/Y to lane +
 *  time. */
export interface TimelineDropRequest {
    nodeId: string
    worldX: number
    worldY: number
    /** "" while `awaitRenderOf` or `fedOutputOf` is set. */
    guid: string
    /** One image, speed 0. */
    still?: boolean
    /** Not rendered yet: the drop pressed its Render, and the timeline places
     *  the clip when this node gains its guid. */
    awaitRenderOf?: { nodeId: string; label: string }
    /** A video a filter makes on the way (#1060): its guid is the filtered one
     *  this node's published video names, read there, now or once the new
     *  wire has it play. */
    fedOutputOf?: { nodeId: string; label: string }
    /** Set with either wait: wires the source in as its clip lands; false
     *  when every input of the type is taken by then. */
    wireClip?: () => boolean
    durationSec: number
    /** "audio" for an audio-only source (width 0). */
    kind: "video" | "audio"
    /** Absent = has audio. Carried on the request so the linked-pair decision
     *  doesn't race the connection-driven sources[] recompute. */
    hasAudio?: boolean
    /** Bumped per drop so a repeat drop still fires the consumer's effect. */
    nonce: number
}

/** Consumed by the VideoTimelineNode: it owns the duration resolver,
 *  refusal toast and commit funnel, so the clamp matches the diamond click. */
export interface TransitionDropRequest {
    nodeId: string
    /** Owns transitionOut. */
    outgoingClipId: string
    /** instanceOf ?? id. */
    graphRef: string
    nonce: number
}

export interface DeleteConfirmDialogState {
    sourceIds: string[]
    survivingInstanceIds: string[]
    otherIds: string[]
}

export interface UseInstanceLifecycleOptions {
    latestNodesRef: MutableRefObject<GraphNode[]>
    latestConnectionsRef: MutableRefObject<Connection[]>
    /** Node-sourced Frame members feed the engine as phantom wires; a
     *  Timeline drop's time walk follows them too (#863). */
    frameImagesRef?: MutableRefObject<FrameImageElement[]>
    measuredNodeHeights: MutableRefObject<Map<string, number>>
    /** Suppresses the external graph sync mid-gesture. */
    interimGestureActiveRef: MutableRefObject<boolean>
    rawDragOffsetRef: MutableRefObject<{ x: number; y: number }>
    dragOffsetRef: MutableRefObject<{ x: number; y: number }>
    dragBasePositionRef: MutableRefObject<{ x: number; y: number }>
    handleLayerActionRef: MutableRefObject<(nodeId: string, action: LayerAction) => void>
    /** Late-bound: useFlipbookFrames mounts after this hook. */
    handleFlipbookActionRef?: MutableRefObject<((nodeId: string, action: import("../../types").FlipbookAction) => void) | null>
    /** The Frame port's drops: an image node alt-dropped ONTO a Frame
     *  becomes a member copied from its pixels (COPY semantics: baked to an
     *  embedded asset, so the member doesn't depend on the source node).
     *  False: no Frame there. */
    frameDrops: { nodeImage: (sourceNode: GraphNode, dropX: number, dropY: number, nodes: readonly GraphNode[]) => boolean }
    /** Appends an alt-dropped filter subgraph to a baker's `filters`. */
    handleParamChangeRef: MutableRefObject<(nodeId: string, paramKey: string, value: unknown, phase?: ChangePhase) => void>
    /** Defined after the hook call site; NodeGraph fills each ref. Only
     *  invoked on user events, so the no-op initial value is unreachable. */
    performDeleteNodesRef: MutableRefObject<(nodeIds: string[]) => void>
    disposeBrushEnginesRef: MutableRefObject<(nodeIds: string[]) => void>
    releaseHistoryPlayerRef: MutableRefObject<(nodeId: string) => void>
    setNodes: Dispatch<SetStateAction<GraphNode[]>>
    setConnections: Dispatch<SetStateAction<Connection[]>>
    bumpNodeZOrder: (ids: Iterable<string>) => void
    removeNodeZOrder: (ids: Iterable<string>) => void
    emitAction: (action: NodeGraphAction) => void
    selectNodes: (nodeIds: string[]) => void
    clearSelection: () => void
}

export interface UseInstanceLifecycleResult {
    /** Null when no instance drag is active. */
    instanceDragRef: MutableRefObject<InstanceDragState | null>
    instanceDragActive: boolean
    filterDropTargetRef: MutableRefObject<FilterDropTarget | null>
    filterDropTarget: FilterDropTarget | null
    setFilterDropTarget: (target: FilterDropTarget | null) => void
    timelineDropTargetRef: MutableRefObject<TimelineDropTarget | null>
    timelineDropTarget: TimelineDropTarget | null
    setTimelineDropTarget: (target: TimelineDropTarget | null) => void
    timelineDropRequest: TimelineDropRequest | null
    signalBindRequest: SignalBindRequest | null
    dropSignalWireOnTimeline: (sourceNodeId: string, sourcePortId: string, timelineId: string, worldX: number, worldY: number) => boolean
    transitionDropRequest: TransitionDropRequest | null
    /** The wire-drag drop preview: per-timeline resolvers + the overlay
     *  layer's bump (called per move). */
    timelineDropPreviewRegistryRef: MutableRefObject<Map<string, TimelineDropResolver>>
    timelineDropPreviewBumpRef: MutableRefObject<(() => void) | null>
    /** Auto-connects and places the clip (or still) at the pointed
     *  lane/time. */
    dropMediaWireOnTimeline: (sourceNodeId: string, sourcePortId: string, sourcePortType: string, timelineId: string, worldX: number, worldY: number) => boolean
    /** Set on pointer-down; consumed at drag start. */
    altKeyOnSelectRef: MutableRefObject<boolean>
    /** True when an instance gesture began: skip the normal drag start. Also
     *  cleans up a stranded gesture, so call it unconditionally first. */
    beginInstanceDrag: (nodeId: string) => boolean
    /** True when the instance gesture consumed the drag end (instance created,
     *  filter/composite applied, or cancelled): skip the normal move commit. */
    finishInstanceDrag: () => boolean
    /** Pointer capture lost: reset the ghost only. */
    resetInstanceDragForCaptureLoss: () => void
    /** Escape: reset, and flag the trailing pointer-up's drag end so it
     *  doesn't dirty the document. */
    cancelInstanceDrag: () => void
    deleteConfirmDialog: DeleteConfirmDialogState | null
    setDeleteConfirmDialog: Dispatch<SetStateAction<DeleteConfirmDialogState | null>>
    /** True (dialog shown) when the set includes sources with surviving
     *  instances: the caller defers the delete to the dialog. */
    maybeConfirmInstanceDelete: (nodeIdsToDelete: string[]) => boolean
    handleReleaseInstances: () => void
    handleDeleteAllInstances: () => void
    /** Removes managed in-video wires whose source guid is in no clip. */
    pruneTimelineWires: (timelineId: string, tracksValue: unknown, nodes: GraphNode[]) => void
}

export interface UseHoistedNodeLookupsOptions {
    nodes: GraphNode[]
}

export interface UseNodeMenuHandlersOptions {
    playbackStore: PlaybackStore | undefined
    setNodes: Dispatch<SetStateAction<GraphNode[]>>
    latestNodesRef: MutableRefObject<GraphNode[]>
    latestConnectionsRef: MutableRefObject<ConnectionData[]>
    emitAction: (action: NodeGraphAction) => void
    interactionStore: NodeInteractionStore
    selectedNodeIdsRef: MutableRefObject<Set<string>>
    selectNodes: ReturnType<typeof useNodeSelection>["selectNodes"]
    setResizeDialog: Dispatch<SetStateAction<{ nodeId: string; width: number; height: number } | null>>
    setSplitSheetDialog: Dispatch<SetStateAction<{ nodeId: string } | null>>
    setFillPicker: Dispatch<SetStateAction<{ nodeId: string; layerId: string; target?: "flipbookBackground" } | null>>
    fillPickerRef: MutableRefObject<{ nodeId: string; layerId: string; target?: "flipbookBackground" } | null>
    handleParamChange: (nodeId: string, paramKey: string, value: unknown, phase?: ChangePhase, transient?: boolean, dirties?: boolean) => void
    docContextRef: MutableRefObject<ReturnType<typeof useDocumentOptional>>
    stableHandleImageAction: (nodeId: string, action: ImageAction) => void
    onOpenContextMenuRef: MutableRefObject<((items: ContextMenuItem[], position: { x: number; y: number }) => void) | undefined>
    getSelectionMenuItems: UseLassoSelectionOpsResult["getSelectionMenuItems"]
    getImageNodeDisplaySize: ReturnType<typeof useGraphFraming>["getImageNodeDisplaySize"]
    contextMenu: UseNodeGraphContextMenuResult
    /** The board's latest slot facts: whether a node's Render can run. */
    slotFactsRef: MutableRefObject<ReadonlyMap<string, SlotFacts>>
}

/** A kind's stamp from the graph (SlotFacts.kindStamp). */
export type KindStamp = (nodeId: string, nodes: GraphNode[], connections: readonly ConnectionData[]) => string

export interface UseSlotFactsOptions {
    nodes: GraphNode[]
    connections: ConnectionData[]
    /** The wires the board draws (`connections` itself with no node hidden). */
    shownConnections: ConnectionData[]
    nodeMap: Map<string, GraphNode>
    exportClassifications: Map<string, ExportClassification>
    instanceCountByNode: Map<string, number>
    validDropTargetsByNode: Map<string, Set<string>>
    hoveredPort: { nodeId: string; portId: string } | null
    layersPopoverNodeIds: Set<string>
    memoizedLayersPopovers: Map<string, React.ReactNode>
    historyPopoverNodeId: string | null
    generationStatuses: ReadonlyMap<string, string> | undefined
    codeRuntimeErrors: ReadonlyMap<string, string> | undefined
    /** Raw pipeline messages per failing node (usePipeline().nodeErrors). */
    nodeErrors: ReadonlyMap<string, string> | undefined
    /** Per node type, a domain's stamp (the Frame's from its port); a new map
     *  when a stamp's inputs change. */
    kindStamps: ReadonlyMap<string, KindStamp>
    // Gesture state, projected onto the node it names.
    renameTarget: { nodeId: string; nonce: number } | null
    filterDropTarget: FilterDropTarget | null
    timelineDropTarget: { nodeId: string } | null
    timelineDropRequest: TimelineDropRequest | null
    signalBindRequest: SignalBindRequest | null
    transitionDropRequest: TransitionDropRequest | null
    transitionDragActive: boolean
    historyPreview: { nodeId: string; textureId: string } | null
    lassoTransformActive: boolean
    lassoOverlaysByNodeId: ReadonlyMap<string, SlotFacts["floatingOverlays"]>
    floatingOverlaysByNodeId: ReadonlyMap<string, SlotFacts["floatingOverlays"]>
    paintOverlayVersion: number
}

export interface UseGraphActionsResult {
    graph: Graph

    /** Records for undo/redo; NodeGraph applies the change itself. */
    handleAction: (action: NodeGraphAction) => void

    /** True when the walk changed the graph. */
    undo: () => boolean

    /** True when the walk changed the graph. */
    redo: () => boolean

    getGraph: () => Graph

    clearHistory: () => void

    /** Without history (loading files, etc.). */
    setGraph: (graph: Graph) => void

    /** For dirty tracking. */
    markSaved: () => void

    /** Pass to siblings (paint, V-drag) so their scoped actions interleave
     *  with graph entries in one undo timeline. */
    actionLog: ActionLog
}

/**
 * A local copy of a prop that the next prop replaces with no second render,
 * outside React so a store can hold one (hooks/propMirror.ts).
 */
export interface PropMirror<T> {
    /** At render: the prop handed down (a new `propKey` object is a new
     *  arrival) and the gesture hold. Returns what to show. */
    sync: (propKey: object, prop: T, hold: () => boolean) => T
    /** A local write; it wins until a newer prop arrives. */
    set: Dispatch<SetStateAction<T>>
    /** The hold let go: a prop handed down while it held shows now, with a
     *  render (no newer prop may follow: a gesture's final write is often the
     *  value its last interim one had). A local write made under that prop
     *  still wins. */
    released: () => void
    /** What the last sync showed, as a ref copied at render holds it (a
     *  write shows from the render after it); undefined before the first. */
    shown: () => T | undefined
    /** A new object on every write: a useSyncExternalStore snapshot. */
    getState: () => object | null
    /** No local write holds it: it shows the last prop handed down (#960:
     *  only then may the board patch that prop in place). */
    showsProp: () => boolean
    subscribe: (listener: () => void) => () => void
}
