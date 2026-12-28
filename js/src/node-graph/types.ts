import { isWindowsPlatform } from "../utils"
import type { PressTime } from "../utils"
import type { Affine } from "../pipeline-core"
import type { BoardView, NodePackage, NodeType } from "../document"
import type { Reexpression, MemberClip } from "./frame"
import type { SignalPresetId } from "./signalPresets"
import type { AssetRef } from "../assets"
import type React from "react"
import type { NodeBodyProps } from "./graphNodeSlotCtx"
import type { NodeDefinition } from "../nodes"

export type {
    Port,
    PortType,
    PortFamily,
    PortShape,
    PortSide,
    PortVisual,
    PortIdentifier,
    GraphNode,
    Connection,
    Graph,
    SelectionState,
} from "../graph-model"

export {
    arePortTypesCompatible,
    canConnect,
    wouldCreateCycle,
    isPortVisibleForParams,
    crossDocLibraryKind,
    isCrossDocRef,
    NODE_WIDTH,
    NODE_HEIGHT,
    MIN_NODE_WIDTH,
    MIN_NODE_HEIGHT,
    MAX_NODE_WIDTH,
    MAX_NODE_HEIGHT,
    PORT_SIZE,
    PARAM_PORT_SIZE,
    PORT_SPACING,
    HEADER_HEIGHT,
    EDITOR_HEADER_HEIGHT,
    PORT_ROW_HEIGHT,
    PORT_SECTION_PADDING,
    RESIZE_HANDLE_SIZE,
    PORT_COLORS,
    PORT_TYPE_VISUALS,
    PORT_FAMILY_COLORS,
    FILE_DROP_SPACING,
    FILE_DROP_JITTER_RATIO,
    createEmptySelection,
    isSelectionEmpty,
    getSelectionCount,
} from "../graph-model"

export const BRUSH_PREVIEW_HEIGHT = 200

/** 14 is illegible for thin Lucide strokes on 1x displays. */
export const PILL_ICON_SIZE = 16

/** One step under PILL_ICON_SIZE: the chain reads larger and sits beside a count. */
export const PILL_LINK_ICON_SIZE = 14

export interface ConnectionDragState {
    sourceNodeId: string
    sourcePortId: string
    sourceIsOutput: boolean
    sourcePortType: import("../graph-model").PortType
    sourcePortSide: import("../graph-model").PortSide
    sourceX: number  // Screen coords
    sourceY: number
    cursorX: number
    cursorY: number
}

export interface NodeDragStart {
    /** Window-space pointer position. */
    screenX: number
    screenY: number
    /** Cmd (Mac) / Ctrl (Windows) without Alt: move the content of the layer
     *  under the pointer instead of the node, when there is one. */
    layerMove: boolean
}

export interface SelectModifiers {
    metaKey: boolean
    ctrlKey: boolean
    shiftKey: boolean
    altKey: boolean // instance drag
    /** Select without toggling or clearing: drag-start must not trigger the
     *  Ctrl/Cmd toggle-deselect. */
    addOnly?: boolean
}

/**
 * Chrome callbacks every node body shares, keyed by node id. NodeGraph builds
 * ONE object; the slot narrows it per node (no hover while paint mode hides
 * the board, no rename on an instance) and memoizes it, so it never
 * re-renders a memoized body. A body reads only what its chrome has
 * (onCaptureLost: Image, Flipbook and the generic Node only).
 */
export interface NodeChromeHandlers {
    onSelect: (nodeId: string, modifiers: SelectModifiers) => void
    /** `snap`: Shift without Alt. The screen position and Shift ride the move
     *  for the drop hit-test (a node drag captures the pointer). */
    onMove: (nodeId: string, dx: number, dy: number, snap: boolean, screenX?: number, screenY?: number, shiftKey?: boolean) => void
    /** Fires at pointer-down, before any movement. */
    onDragStart?: (nodeId: string, start?: NodeDragStart) => void
    onDragEnd?: (nodeId: string) => void
    /** The OS took the capture (alt-tab, modal): onDragEnd will NOT fire. */
    onCaptureLost?: (nodeId: string) => void
    /** A plain click: narrows a multi-selection. `at`: when it was pressed
     *  (pressTime of the up), for double-click timing. */
    onClickEnd?: (nodeId: string, at?: PressTime) => void
    onContextMenu?: (nodeId: string, position: { x: number; y: number }) => void
    /** x / y: the new top-left, for a handle that moves it. */
    onResize?: (nodeId: string, width: number, height: number, x?: number, y?: number) => void
    onResizeEnd?: (nodeId: string, width: number, height: number, x?: number, y?: number) => void
    /** Drives auto-show-ports. */
    onHover?: (nodeId: string) => void
    onHoverEnd?: (nodeId: string) => void
    /** Makes the title pill editable (double-click or F2). */
    onRename?: (nodeId: string, label: string) => void
}

export interface Point {
    x: number
    y: number
}

/**
 * The style a newly placed TextObject inherits. The text tool keeps its OWN
 * color, apart from the paint color; each toolbar edit updates the object and
 * these, so the next placement continues the last style.
 */
export interface TextToolDefaults {
    fontFamily: string
    fontSize: number
    color: string
    fontWeight: number
    italic: boolean
}

/** Seed the App's state; NodeGraph falls back to them without an App
 *  (tests). Helvetica doesn't exist on Windows. */
export const DEFAULT_TEXT_TOOL_DEFAULTS: TextToolDefaults = {
    fontFamily: isWindowsPlatform() ? "Segoe UI" : "Helvetica",
    fontSize: 24,
    // eslint-disable-next-line magerie/no-raw-hex-colors -- near-white default text ink tuned for the dark board (data, not theme chrome); revisit #409
    color: "#f5f5f5",
    fontWeight: 400,
    italic: false,
}

export type GraphInteractionState =
    | { type: "idle" }
    | { type: "panning"; startX: number; startY: number }
    | { type: "boxSelecting"; startX: number; startY: number; currentX: number; currentY: number }
    | { type: "draggingNodes"; nodeIds: Set<string>; startPositions: Map<string, Point> }
    | { type: "draggingConnection"; state: ConnectionDragState }
    | { type: "resizing"; nodeId: string; startWidth: number; startHeight: number }
    | { type: "rotating"; nodeId: string; startRotation: number }
    | { type: "omniOpen"; spawnPosition: Point | null }
    | { type: "painting"; nodeId: string }

export type { ToolMode } from "../document"

/** "blocked": a paint tool is active or a gesture is in flight
 *  (isGraphMutationBlocked, the UI commands' guard). "nothing": no
 *  convertible node / no open port among the ids. `unknownIds`: ids with no
 *  node at this level (an agent's typo); the edit runs on the rest. */
export type SubgraphEditResult =
    | { ok: true; ids: string[]; warnings: string[]; unknownIds: string[] }
    | { ok: false; reason: "blocked" }
    | { ok: false; reason: "nothing"; unknownIds: string[] }

/** A board command replay's outcome: not ok when it made no step, and
 *  then `refusal` says why in a line. */
export interface BoardReplayResult {
    ok: boolean
    refusal: string
}

/** What a board command replay acts through: the same functions the keys,
 *  menus and panels call, on the selection then. */
export interface BoardCommandTarget {
    log: import("../actions").ActionLog
    align(mode: import("../frame-snap").AlignMode): void
    distribute(axis: import("../frame-snap").DistributeAxis): void
    tidy(): void
    fitRatio(): void
    realSize(): void
    toSubgraph(): void
    /** The selected Image nodes, each with its active layer. */
    selectedImageNodes(): Array<{ id: string; activeLayerId?: string }>
    imageAction(nodeId: string, action: ImageAction): void
    layerAction(nodeId: string, action: import("../nodes").LayerAction): void
    /** A command the board does not run: the App's, or null. */
    other?(command: import("../action-bar").ReplayableCommand): BoardReplayResult | null
}

/** Handed to the parent via `onBridgeReady`. */
export interface GraphCommandBridge {
    deleteSelected: () => void
    selectAll: () => void
    copy: () => void
    cut: () => void
    paste: () => void
    /** Cmd+Shift+V: the clipboard's text as a Text node, whatever else it holds. */
    pasteAsText: () => void
    /** F: the selection, or every node when none. Animated per the Animate
     *  Transitions setting unless `animate` says otherwise. */
    zoomToFit: (options?: { animate?: boolean }) => void
    /**
     * For the MCP server: an agent that builds and frames in one batch sees
     * React node state lag its mutations, so it passes bounds from the
     * authoritative graph instead of node ids.
     */
    frameBounds: (bounds: { minX: number; minY: number; maxX: number; maxY: number }, options?: { animate?: boolean }) => void
    openOmniNodes: () => void
    /** The Library panel: the Omni menu's Library grid. */
    openLibrary: () => void
    hasSelection: () => boolean
    /** Frame members or groups selected: Cmd+C / X take them (#1008). */
    hasMemberSelection: () => boolean
    /** Nodes, wires or strokes selected: what deleteSelected removes. */
    hasDeletableSelection: () => boolean
    /** Escape on the board: put back a V-drag, close Omni, or drop a drag in
     *  flight. False when there was nothing to cancel, so Escape passes on to
     *  the focused element (a node's popover, a field). */
    cancel: () => boolean
    /** Any image node. Cmd+Z is swallowed while true, so undo can't pull an
     *  action from under the live composite. */
    isStroking: () => boolean
    /** Commit a post-lift taper settle NOW. Call before undo/redo so history
     *  order holds, and before a read of a node's output. */
    finishPendingSettle?: () => void
    /** Take back a stroke held behind the scrub-confirm dialog; undo and redo
     *  call it first. True when one was held. */
    cancelHeldStroke?: () => boolean
    /** Resize selected image nodes to match their texture aspect ratio */
    imageFitRatio: () => void
    /** Resize selected image nodes to their texture pixel dimensions */
    imageRealSize: () => void
    /** The selected Frame members (useMemberAlign): one to its container,
     *  several to their joint box. */
    alignMembers: (mode: import("../frame-snap").AlignMode) => void
    /** Equal gaps between 3+ selected Frame members. */
    distributeMembers: (axis: import("../frame-snap").DistributeAxis) => void
    /** Tidy up the selected Frame members (row, column or grid). */
    tidyMembers: () => void
    toggleShowHidden: () => void
    toggleMinimalSelected: () => void
    /** Single selection only. Bumps a per-node trigger EditableLabel watches. */
    renameSelected: () => void
    hideSelected: () => void
    unhideSelected: () => void
    /** Connections across the new boundary go through typed proxy primitives
     *  inside the wrapper. */
    convertSelectionToSubgraph: () => void
    /** A wired, exported interface primitive per open primary port of the
     *  selection; inside a subgraph interior they become wrapper slots on commit. */
    exportOpenPorts: () => void
    /** Cmd+G over explicit ids (the agent's convertToSubgraph verb): the same
     *  wrapper, proxies, annotations and single undo step; the wrapper ends
     *  selected. `ids` = [wrapperId]. */
    convertNodesToSubgraph: (nodeIds: string[]) => SubgraphEditResult
    /** Cmd+Shift+G over explicit ids; `ids` are the primitives created. Leaves
     *  the selection alone. */
    exportOpenPortsOf: (nodeIds: string[]) => SubgraphEditResult
    /** A layer op on an Image node, as its Layers panel runs it: one undo
     *  step on the board (the 3D editor's Add Layout to Picture). */
    imageLayerAction: (nodeId: string, action: import("../nodes").LayerAction) => void
    /** Runs an Action Bar board command on the selection now, as one step
     *  (boardCommands.ts). */
    replayBoardCommand: (command: import("../action-bar").ReplayableCommand) => BoardReplayResult
    /** Bypasses undo history. */
    updateNodeParam: (nodeId: string, key: string, value: unknown) => void
    getViewport: () => { x: number; y: number; scale: number; width: number; height: number }
    /** Jump the view (pan in screen px of the world origin, and zoom), no
     *  transition: a replay setting the take's view. */
    setViewport: (view: { x: number; y: number; scale: number }) => void
    /** The saved-view form (centre + zoom, see workspace.view) of `viewport`,
     *  default the current one, on this board's container and top inset.
     *  Save reads the Main Board's view through it. */
    getBoardView: (viewport?: { x: number; y: number; scale: number }) => BoardView
    getSelectedNodeIds: () => string[]
    /** Unknown ids are dropped; [] clears. */
    setSelection: (nodeIds: string[]) => void
    /** 1:1 about the current centre. */
    resetZoom: () => void
    /** For drags from outside the graph (chat link pills). False when the point
     *  is outside the graph's container (nothing imported). */
    importPackageAtScreenPosition: (pkg: import("../document").NodePackage, screenX: number, screenY: number) => boolean
    isScreenPosOverCanvas: (screenX: number, screenY: number) => boolean
    /** Bare digit, here so the key is in the command registry (rebindable).
     *  Same as clicking the slot. */
    recallActionBarSlot: (index: number) => void
    /** Cmd+digit. No-op when nothing assignable is selected. */
    assignActionBarSlot: (index: number) => void
    /** Shift+digit (StarCraft's add-to-group): a node group merges, a lasso
     *  unions, anything else is replaced. */
    addToActionBarSlot: (index: number) => void
    /** Cmd+Alt+digit: the last board command, with its parameters. No-op
     *  when none is applied. */
    bindCommandSlot: (index: number) => void
    /** Cmd+Shift+I. No-op mid Transform / V-drag, without a live lasso, or
     *  when the shape isn't wholly inside Image node(s). */
    invertLassoSelection: () => void
    /** Cmd+Shift+T: the history popover of the one selected Image node. */
    toggleNodeHistory: () => void
    /**
     * Agent strokes through the SAME usePainting path pointer input uses
     * (routing, lasso masks, layer locks, undo). endStroke drains queued samples
     * in one dab batch, so a synchronous begin, continue×N, end lands every dab.
     */
    beginPaintStroke: (containerX: number, containerY: number, pressure: number, viewportScale: number, tiltX?: number, tiltY?: number, timestamp?: number, settingsOverride?: import("../brush").BrushSettings) => void
    continuePaintStroke: (containerX: number, containerY: number, pressure: number, tiltX?: number, tiltY?: number) => boolean
    /** A paced agent paint call (mcp/paint.ts) registers its stop; the board
     *  calls it on a user pointer-down BEFORE handling it, so the agent's stroke
     *  ends instead of running into the user's. null clears. */
    setAgentPaintInterrupt?: (interrupt: (() => void) | null) => void
    /** True while the board is panning (middle drag, Space+drag). A pan
     *  holds the pointer, so a paced paint call's capture poll would read it
     *  as a user edit; it is a view change and must not stop the call. */
    isViewGestureActive?: () => boolean
    /** True when the stroke touched a canvas (it commits one undo entry). */
    endPaintStroke: () => boolean
    /** A stroke on a 3D model, the person's pen (UsePaintingResult
     *  .beginSurfaceStroke): window points throughout. The error says why it
     *  cannot start. */
    beginSurfaceStroke: (spec: import("./hooks/types").SurfaceStrokeSpec, x: number, y: number, pressure: number, tiltX?: number, tiltY?: number, timestamp?: number, pointerType?: string) => { ok: true } | { error: string }
    continueSurfaceStroke: (x: number, y: number, pressure: number, tiltX?: number, tiltY?: number, timestamp?: number, injected?: boolean) => boolean
    endSurfaceStroke: () => void
    /** The brush a stroke would paint with now (its size in screen points;
     *  the Pixel brush's in picture pixels). */
    getBrushSettings: () => import("../brush").BrushSettings
    /** Called on each change of those settings (a [ / ] press, a new brush):
     *  with getBrushSettings, a BrushSettingsSource for a brush ring drawn
     *  off the board (the 3D editor's Paint tool). */
    subscribeBrushSettings?: (listener: () => void) => () => void
    /** Fold the strokes between these into ONE undo entry (a fill is many
     *  engine strokes). Returns the fold count. */
    beginPaintGroup: () => void
    endPaintGroup: (label: string) => number
    /** Texture dims and contain transform (local = offset + tex·scale), from
     *  the helpers the stamp plan uses. Null for non-paintable nodes. */
    getPaintTarget: (nodeId: string) => { texId?: string; texW: number; texH: number; scale: number; offsetX: number; offsetY: number } | null
    /** Headless Color Drop: the gesture's kernels, composite and undo entry
     *  (colorDropFill.ts). `threshold` is its barrier slider, 0-1. */
    floodFillPaint: (nodeId: string, seedX: number, seedY: number, color: { r: number; g: number; b: number }, threshold: number) => { ok: boolean; error?: string }
    /** Flipbook: the frame strokes land on, or "new" for a blank frame after
     *  the active one (one undo entry; a switch is none). */
    selectPaintFrame?: (nodeId: string, frame: number | "new") =>
        | { ok: true; index: number; count: number; added: boolean }
        | { ok: false; error: string }
}

export interface ConnectionValidationResult {
    valid: boolean
    message?: string
}

export type ContextMenuItem =
    | {
        id: string
        label: string
        /** Optional keyboard shortcut hint. Author platform-neutral word
         *  form ("Cmd+X", "Backspace") — the ContextMenu renders it via
         *  formatShortcutForDisplay (⌘X on Mac, Ctrl+X on Windows). */
        shortcut?: string
        disabled?: boolean
        icon?: string
        checked?: boolean
        onSelect: () => void
    }
    | { separator: true }
    | {
        /** A row that opens a list of action rows beside it. */
        id: string
        label: string
        submenu: { id: string; label: string; checked?: boolean; onSelect: () => void }[]
        disabled?: boolean
    }
    | {
        /** Inline stepper control (e.g., font size [ − ] 14 [ + ]) */
        stepper: true
        id: string
        label: string
        value: number
        min?: number
        max?: number
        step?: number
        onChange: (newValue: number) => void
    }

export type ShortcutName =
    | "tab" // Omni menu
    | "escape" // close menu / cancel drag
    | "delete"
    | "backspace"
    | "selectAll"
    | "copy"
    | "cut"
    | "paste"
    | "undo"
    | "redo"
    | "zoomToFit"

export interface NodeGraphConfig {
    /** Call defaultRender() to wrap the default content. */
    renderNode?: (
        node: import("../graph-model").GraphNode,
        defaultRender: () => React.ReactNode
    ) => React.ReactNode

    renderPort?: (
        port: import("../graph-model").Port,
        isInput: boolean,
        defaultRender: () => React.ReactNode
    ) => React.ReactNode

    /** Runs after the built-in type checks. */
    validateConnection?: (
        from: import("../graph-model").PortIdentifier,
        to: import("../graph-model").PortIdentifier,
        graph: import("../graph-model").Graph
    ) => ConnectionValidationResult

    /** null: no custom menu. */
    getNodeContextMenu?: (
        node: import("../graph-model").GraphNode,
        selection: import("../graph-model").SelectionState
    ) => ContextMenuItem[] | null

    getConnectionContextMenu?: (
        connection: import("../graph-model").Connection
    ) => ContextMenuItem[] | null

    getBackgroundContextMenu?: (
        worldPosition: { x: number; y: number }
    ) => ContextMenuItem[] | null

    /** Return true when handled; otherwise the default runs. */
    shortcuts?: Partial<Record<ShortcutName, () => boolean | void>>

    renderOverlay?: (
        graph: import("../graph-model").Graph,
        selection: import("../graph-model").SelectionState,
        viewport: { x: number; y: number; scale: number }
    ) => React.ReactNode

    /** Return true when handled. */
    onNodeDoubleClick?: (node: import("../graph-model").GraphNode) => boolean | void

    /** Return true when handled; the default opens the Omni menu. */
    onBackgroundDoubleClick?: (worldPosition: { x: number; y: number }) => boolean | void
}

/**
 * `interim: true` is a live update mid-gesture (preview, not recorded);
 * `interim: false` ends the gesture and is its one undo entry.
 */
/** What a button press did by the time it returned, told to the agent that
 *  pressed it (MCP triggerButton): a file written; a dialog opened that waits
 *  on a person (nothing written until they answer); or an alert that refused
 *  it. A press that reports more than once means its last report. */
export type ButtonPressOutcome =
    | { kind: "wrote"; path: string }
    | { kind: "asks"; dialog: string }
    | { kind: "refused"; message: string }

export type NodeGraphAction =
    | {
        type: "addNode"
        node: import("../graph-model").GraphNode
    }

    /**
    /** One gesture, one Cmd+Z (file drop, paste, wrap as subgraph), partial
     *  results of a cancelled gesture included. */
    | {
        type: "addNodes"
        nodes: import("../graph-model").GraphNode[]
        /** Same undo entry (MAL asset drop wiring shape/grain into a brush). */
        connections?: import("../graph-model").Connection[]
        /** Frame members in the same entry (SVG drop), membership pre-tagged by
         *  the caller; the reducer only appends. `nodes` may be EMPTY (import
         *  into an existing frame). */
        paths?: import("../graph-model").VectorPath[]
        groups?: import("../graph-model").VectorGroup[]
        label?: string
    }

    /**
    /**
     * A Flipbook frame dragged out as an Image node, ONE undo step. The
     * dispatcher (useFlipbookFrames) precomputes `frames`/`activeFrame` and parks
     * the frame's canvas session; undo restores params and the sync path revives
     * it. Copy (alt-drag) omits `frames`.
     */
    | {
        type: "extractFlipbookFrame"
        node: import("../graph-model").GraphNode
        flipbookNodeId: string
        /** Post-removal frame list (move). Absent = copy, flipbook untouched. */
        frames?: import("../video").FlipbookFrame[]
        activeFrame?: number
    }

    /**
    /**
     * Frames and, when adopted, canvas dims in ONE action: sequential
     * paramChanges let the session store rebuild mid-sequence at stale dims
     * (content pinned to the top). One Cmd+Z.
     */
    | {
        type: "importFlipbookFrames"
        nodeId: string
        frames: import("../video").FlipbookFrame[]
        width: number
        height: number
        /** Source-content marker (the producer's descriptor revision, e.g.
         *  the baker's lastBakeAt). The on-node Import cue hides while the
         *  wired source still matches this. */
        importedSourceRevision: number
    }

    /** Their connections go too. */
    | {
        type: "removeNodes"
        nodeIds: string[]
    }

    | {
        type: "moveNodes"
        nodeIds: string[]
        dx: number
        dy: number
        interim: boolean
    }

    /** x, y: the new top-left, for a resize anchored at TL/TR/BL. */
    | {
        type: "resizeNode"
        nodeId: string
        width: number
        height: number
        x?: number
        y?: number
        interim: boolean
    }

    /**
     * The fit chords (Alt+F / Shift+Alt+F) over a selection as ONE edit: one
     * history entry, one board render (each append re-renders the board
     * synchronously). Always final. `scales`: Frames in the press, scaled with
     * their members as scaleVectorFrame does, after the resizes.
     */
    | {
        type: "resizeNodes"
        resizes: Array<{ nodeId: string; width: number; height: number; x?: number; y?: number }>
        scales?: Array<{ nodeId: string; scale: number; anchor?: "topLeft" | "center" }>
    }

    /**
     * Align / distribute over selected board nodes (#852) as ONE edit: each
     * node by its own delta. A moved Frame carries its members (paths,
     * images, texts, mask anchors), as a Frame drag does. Always final.
     */
    | {
        type: "arrangeNodes"
        moves: Array<{ nodeId: string; dx: number; dy: number }>
    }

    | {
        type: "rotateNode"
        nodeId: string
        rotation: number
        interim: boolean
    }

    /** Discrete controls (checkbox, dropdown) always send interim false. */
    | {
        type: "paramChange"
        nodeId: string
        paramKey: string
        value: unknown
        /** For undo. */
        previousValue?: unknown
        interim: boolean
        /** No history entry, for selection-like params (`activeLayerId`) Cmd+Z
         *  shouldn't walk. Save and replay still see the value. */
        transient?: boolean
        /** With `transient`: the quiet write is CONTENT, not selection —
         *  it must not preserve the save point (or a later edit + Cmd+Z
         *  lands back "at saved" and un-dirties the doc, silently losing
         *  the write on close). Flipbook bake bookkeeping sets this. */
        dirties?: boolean
    }

    // Layer state on Image nodes changes through `layerOp`, never
    // `paramChange("layers")`. History is the buildLayerOpAction that
    // handleLayerAction appends to the node's ActionLog scope, so
    // useGraphActions applies `layerOp` without an undo entry.

    /** Callers already ran the native primitives; this only updates graph
     *  state. Also buildLayerOpAction's apply/revert. */
    | {
        type: "layerOp"
        nodeId: string
        layers: import("../node-types").Layer[]
        activeLayerId: string | undefined
        /** Debug only: the history label comes from the ActionLog entry. */
        label?: string
    }

    /**
    /** The layerOp shape for Flipbook frames: no graph-snapshot entry; history
     *  is the flipbook-op Action in the node's ActionLog scope
     *  (useFlipbookFrames), and the native side effects already ran. */
    | {
        type: "flipbookOp"
        nodeId: string
        frames: import("../video").FlipbookFrame[]
        activeFrame: number
        /** Debug only: the history label comes from the ActionLog entry. */
        label?: string
    }

    | {
        type: "addConnection"
        connection: import("../graph-model").Connection
    }

    | {
        type: "removeConnections"
        connectionIds: string[]
    }

    /**
    /** One step, so the target never executes with a missing input: a
     *  pass-through result would share upstream texture ownership
     *  (use-after-free). */
    | {
        type: "replaceConnection"
        removeConnectionId: string
        connection: import("../graph-model").Connection
    }

    /**
    /** A port dragged into empty space: node and wire are one drag, so one
     *  Cmd+Z. */
    | {
        type: "addNodeWithConnection"
        node: import("../graph-model").GraphNode
        connection: import("../graph-model").Connection
        /**
        /** Input-port drag from an occupied input: the spawned source replaces
         *  it (inputs take one). Undo restores it from the graph snapshot. */
        removeConnectionId?: string
    }

    | {
        type: "reorderNodes"
        nodeIds: string[]
        direction: "front" | "back"
    }

    | {
        type: "selectNodes"
        nodeIds: string[]
        additive: boolean
    }

    | {
        type: "selectConnections"
        connectionIds: string[]
        additive: boolean
    }

    | { type: "clearSelection" }

    | {
        type: "paintStroke"
        nodeId: string
        paintVersion: number
    }

    /** Paste: copy painted textures to the new nodes. */
    | {
        type: "clonePaintedTextures"
        /** Source node ID → destination node ID */
        idMap: Map<string, string>
        /** Source node ID → (source layer ID → destination layer ID) */
        layerIdMaps: Map<string, Map<string, string>>
        /** Source Flipbook ID → its frame ids, which the copy keeps. */
        frameIds?: Map<string, string[]>
        /** The clipboard package pasted: the pixels come from what the App
         *  kept at its copy (clipboardCopy), so a paste into another document
         *  still has them. Absent (duplicate, a drop): the sources' live state. */
        source?: NodePackage
        /** A layer dragged out of the Layers panel: its copy is a new node's
         *  Layer 1, which starts white, so a source layer with no pixels gives
         *  it a transparent layer of this size instead (#972). */
        emptyLayerSize?: { width: number; height: number }
    }

    /** Cmd+C / Cut put `package` on the clipboard: the App keeps its paint. */
    | {
        type: "clipboardCopy"
        package: NodePackage
    }

    | {
        type: "nodeButtonPress"
        nodeId: string
        nodeType: string
        buttonKey: string
        /** The chain of Subgraph ids from the level the press came from down
         *  to the node, when it lives inside one (a Timeline drop renders a
         *  holder where it lives, #874). Absent: the node is on that level. */
        graphPath?: string[]
        /** Arguments an AGENT passed with the press (MCP triggerButton
         *  `args`), e.g. the Frame's Lottie export `{ path }`. A person's
         *  press never carries any, so a handler that honours args cannot be
         *  steered by anything stored in the document. */
        args?: Record<string, unknown>
        /** What the press did, for the agent waiting on its answer. Only
         *  MCP sets it; a handler that knows calls it (the Image Exporter). */
        report?: (outcome: ButtonPressOutcome) => void
    }

    | {
        type: "setNodeHidden"
        nodeIds: string[]
        hidden: boolean
    }

    | {
        type: "setNodeExported"
        nodeIds: string[]
        exported: boolean
    }

    /** Minimal: square image-only preview. */
    | {
        type: "setNodeMinimal"
        nodeIds: string[]
        minimal: boolean
    }

    /** `node.label`, the one display name (title pill, .mage, MAL, Omni
     *  Assets, PaintToolbar, subgraph port slots). `previousLabel` lets undo
     *  restore without a lookup. */
    | {
        type: "renameNode"
        nodeId: string
        label: string
        previousLabel?: string
    }

    /** Renames a wrapper's I/O port and the inner node it exports: one name.
     *  `nodeId` is the clicked wrapper (an instance resolves to its source);
     *  `slotNodeId` the inner node. Why not paramChange("portSlots"):
     *  applyGraphAction's case for it. */
    | {
        type: "renameSubgraphPort"
        nodeId: string
        slotNodeId: string
        label: string
    }

    /** One clip's own copy of the signal subgraph it shares
     *  (docs/signal-design.md). Sharing is the feature; this is the escape
     *  hatch, like node instancing's. One action, so one undo step. */
    | {
        type: "makeClipSignalGraphUnique"
        /** The Video Timeline the clip lives on. */
        nodeId: string
        clipId: string
    }

    | {
        type: "addStroke"
        stroke: import("../graph-model").PenStroke
    }

    | {
        type: "removeStroke"
        strokeId: string
    }

    /** One undo entry. */
    | {
        type: "removeStrokes"
        strokeIds: string[]
    }

    | {
        type: "moveStrokes"
        strokeIds: string[]
        dx: number
        dy: number
        interim: boolean
    }

    | { type: "clearStrokes" }

    | {
        type: "addVectorPath"
        path: import("../graph-model").VectorPath
    }

    /** Sent once on release; the drag previews locally. */
    | {
        type: "updateVectorPath"
        pathId: string
        anchors: import("../graph-model").VectorAnchor[]
        /** The rest rotation in the same entry (the path box): a number sets
         *  it, null clears it, undefined leaves it. */
        rotation?: number | null
        /** Membership change in the same entry (drag into/out of a frame).
         *  undefined = unchanged; null = release to the board; string = capture.
         *  Either way the path leaves its group: top level where it lands. */
        setFrameId?: string | null
        /** With setFrameId: what keeps it where it was dropped (#997), as
         *  reparentVectorItem's. */
        reexpressed?: Reexpression
    }

    | {
        type: "removeVectorPath"
        pathId: string
    }

    /** One undo entry. */
    | {
        type: "removeVectorPaths"
        pathIds: string[]
    }

    | {
        type: "addFrameImage"
        element: import("../graph-model").FrameImageElement
    }

    /** Sent once on release. `rotation` (radians about the rect centre) only
     *  overwrites when present: a translate-only move omits it. */
    | {
        type: "updateFrameImage"
        elementId: string
        x: number
        y: number
        width: number
        height: number
        rotation?: number
        /** True mirrors, false clears, absent keeps. */
        flipX?: boolean
    }

    | {
        type: "removeFrameImage"
        elementId: string
    }

    /** Sent once on release; width/colour drags preview through
     *  setVectorPaths. */
    | {
        type: "setVectorPathStyle"
        pathId: string
        style: import("../graph-model").VectorPathStyle
    }

    /** A PATCH: a mixed selection has no single style, so one field changes
     *  and the rest stay per path. One undo entry. */
    | {
        type: "setVectorPathStyles"
        pathIds: string[]
        patch: Partial<import("../graph-model").VectorPathStyle>
    }

    /** Stacking order among siblings, from the keyboard (Cmd+] / [ and to
     *  front / back, node-graph/frame/frameMemberOrder.ts): each item's new
     *  order, one entry. No parent changes, so nothing is reexpressed. */
    | {
        type: "reorderVectorItems"
        items: { kind: "path" | "image" | "text" | "group"; id: string; order: number }[]
    }

    /** One eye or lock press (a Contents eye or lock, Cmd+Shift+H / L), one
     *  entry: every item takes `visible` and / or `locked` (#1009). A group
     *  and a still Frame's member store them; in an animated Frame a member's
     *  eye writes its state or key (THE RULE). frameMemberFlags.applyHideLock
     *  is the one reading, for the reducer and the board. */
    | {
        type: "hideLockVectorItems"
        items: { kind: "path" | "image" | "text" | "group"; id: string }[]
        visible?: boolean
        locked?: boolean
    }

    /** The joint box (frameJointTransform.ts): one world affine for two or
     *  more members of any kinds, each taking it its own way, one undo entry.
     *  An item's own `m` beats the shared one. */
    | {
        type: "transformFrameMembers"
        items: { kind: "path" | "image" | "text" | "group"; id: string; m?: Affine }[]
        m: Affine
        /** A field's drag in progress, on the board only. */
        live?: boolean
    }
    /** W and H typed in Contents: each member's new design geometry about
     *  its centre (frameMemberSize), one entry for the whole selection. */
    | {
        type: "setVectorMemberSizes"
        writes: MemberSizeWrite[]
        /** A field's drag in progress, on the board only. */
        live?: boolean
    }

    /** Not a style patch: blend is not paint, so it stays out of the paint
     *  keyframe channels (Lottie doesn't animate it either). Any member kind. */
    | {
        type: "setVectorMemberBlend"
        memberIds: string[]
        blendMode: import("../graph-model").VectorBlendMode
    }

    /** Members' rest opacity (#998), 0..1 by id; 1 is stored as absent. Any
     *  member kind. A state's or a key's opacity is a paramChange. */
    | {
        type: "setVectorMemberOpacity"
        opacities: Record<string, number>
        /** A field's drag in progress, on the board only. */
        live?: boolean
    }

    /** A path's, an image's or a text's name, as Contents' inline rename sets
     *  it. A group's is setVectorGroupProps. */
    | {
        type: "setVectorMemberName"
        memberId: string
        name: string
    }

    /** An ellipse's arc (vector/arc.ts): its anchors made again from it, in
     *  one entry (node-graph/frame/pathArc.ts, on the board and in the graph
     *  alike). `live`: a handle drag in progress, on the board only. */
    | {
        type: "setVectorPathArc"
        pathId: string
        arc: import("../graph-model").EllipseArc
        live?: boolean
    }

    /** null releases to the board. One entry covers drag in, out and between
     *  frames. */
    | {
        type: "setVectorPathFrame"
        pathId: string
        frameId: string | null
    }

    /** Node rect and Size params together, so the board frame and the raster
     *  output stay in step, in one entry. */
    | {
        type: "setVectorFrameSize"
        nodeId: string
        width: number
        height: number
    }

    /** Frame and members, uniformly about the top-left (corner handle).
     *  Output resolution is kept: a DISPLAY-size change. One entry: rect, Size
     *  params, members, state overrides. */
    | {
        type: "scaleVectorFrame"
        nodeId: string
        scale: number
        /** Scale origin: top-left (corner handle, default) or the centre
         *  (Alt+Shift+F real-size toggle). */
        anchor?: "topLeft" | "center"
    }

    /** Set a Frame's OUTPUT resolution (pixels) without touching the board
     *  size or members (the Options panel's Output rows). */
    | {
        type: "setVectorFrameOutputSize"
        nodeId: string
        outputWidth: number
        outputHeight: number
    }

    /** Hierarchy drag: parent (group id, or null = top level), frame (null =
     *  wild board) and order. A group changing frame carries frameId to its
     *  subtree. One entry. */
    | {
        type: "reparentVectorItem"
        kind: "path" | "image" | "text" | "group"
        id: string
        parentId: string | null
        frameId: string | null
        order: number
        /** What keeps every element where it is (#993): computed by the
         *  board and applied as given; absent (an agent's action), the
         *  reducer computes it the same way. */
        reexpressed?: Reexpression
    }

    /** A board drop that changes Frame (#997): an image, a group or a
     *  multi-selection released over another Frame, each item to the top
     *  level of its `frameId` (null = the board, paths and texts only), with
     *  its group's subtree. `reexpressed` places every top item where it was
     *  dropped, so the drag and the membership are one entry; absent, the
     *  reducer re-expresses from the document. */
    | {
        type: "moveVectorItemsToFrames"
        items: { kind: "path" | "image" | "text" | "group"; id: string; frameId: string | null }[]
        reexpressed?: Reexpression
    }

    | {
        type: "createVectorGroup"
        group: import("../graph-model").VectorGroup
        childPathIds: string[]
        childGroupIds: string[]
        /** Images and texts join too (Cmd+G on a picture and its caption);
         *  absent in older actions. Children keep their stacking. */
        childImageIds?: string[]
        childTextIds?: string[]
        /** What keeps every element where it is (#993): computed by the
         *  board and applied as given; absent (an agent's action), the
         *  reducer computes it the same way. */
        reexpressed?: Reexpression
    }

    /** Dissolve a group: its children move up to the group's parent, the
     *  group's step at the playhead baked into them, its own keys dropped. */
    | {
        type: "ungroupVectorGroup"
        groupId: string
        /** What keeps every element where it is (#993): computed by the
         *  board and applied as given; absent (an agent's action), the
         *  reducer computes it the same way. */
        reexpressed?: Reexpression
    }

    /** Delete a group with everything in it, one undo entry (#987).
     *  `groupIds`: every group, when Delete takes several (`groupId` first). */
    | {
        type: "removeVectorGroup"
        groupId: string
        groupIds?: string[]
    }

    /** Cut's half of #1008, one undo entry: these members and groups leave
     *  their Frames, keys and state overrides with them. `ids` is every id
     *  (vectorClipboard.copiedIds), subtrees included. */
    | {
        type: "removeFrameMembers"
        ids: string[]
    }

    /** A paste of copied Frame members and groups (#1008): duplicated out of
     *  the clip, then moved into `frameId` (null: the board, as loose board
     *  shapes) at their drawn place plus `offset` (world units), the chain
     *  folded in and keys carried or dropped as a move between Frames does
     *  (vectorClipboard.applyPasteMembers). `newIds` names every copy. */
    | {
        type: "pasteFrameMembers"
        clip: MemberClip
        newIds: Record<string, string>
        frameId: string | null
        offset?: { dx: number; dy: number }
    }

    /** Copies of Frame members or groups beside their originals, subtrees and
     *  keys included, moved by `offset` (world units; vectorDuplicate.ts).
     *  `newIds` names every copy. `interim`: an Alt-drag's, closed by its
     *  move's commit (one entry). */
    | {
        type: "duplicateFrameMembers"
        ids: string[]
        newIds: Record<string, string>
        place: "above" | "below"
        offset?: { dx: number; dy: number }
        interim?: boolean
    }

    /** `transient` (collapse) skips history. */
    | {
        type: "setVectorGroupProps"
        groupId: string
        name?: string
        visible?: boolean
        locked?: boolean
        collapsed?: boolean
        transient?: boolean
        /** A field's drag in progress, on the board only. */
        live?: boolean
        /** The rest transform (#993); null clears it to identity. */
        transform?: import("../graph-model").VectorGroupTransform | null
    }

    /** The whole MASK list: one action for every mask edit, since a mask is
     *  not a selectable member. */
    | {
        type: "setVectorMasks"
        groupId: string
        masks: import("../graph-model").VectorMask[]
        /** A field's drag in progress, on the board only. */
        live?: boolean
    }

    /** A member PATH becomes a mask on its parent group, in one entry. */
    | {
        type: "convertPathToMask"
        pathId: string
        groupId: string
        /** Id for the new mask (the caller owns id policy). */
        maskId: string
        mode: import("../graph-model").VectorMaskMode
    }

    /** The inverse; `pathId` is the restored member's id. */
    | {
        type: "releaseMaskToPath"
        groupId: string
        maskId: string
        pathId: string
    }

    | {
        type: "addTextObject"
        text: import("../graph-model").TextObject
    }

    /** Only provided fields change (move: x/y; edit: text; resize:
     *  x/y/maxWidth/boxHeight). Sent once on commit. */
    | {
        type: "updateTextObject"
        textId: string
        x?: number
        y?: number
        text?: string
        maxWidth?: number
        boxHeight?: number
        /** DEGREES about the top-left origin, usually with an x/y that
         *  re-anchors so the block pivots about its centre. Only overwrites when
         *  present. */
        rotation?: number
        /** Corner-handle glyph scale, with maxWidth/boxHeight scaled alike so
         *  line breaks stay put. Only overwrites when present. */
        fontSize?: number
        /** True mirrors, false clears, absent keeps. */
        flipX?: boolean
        /** As updateVectorPath's setFrameId. */
        setFrameId?: string | null
        /** As updateVectorPath's reexpressed. */
        reexpressed?: Reexpression
    }

    /** Only provided fields change. Sent once on commit. */
    | {
        type: "setTextObjectStyle"
        textId: string
        style: {
            fontFamily?: string
            fontSize?: number
            color?: string
            fontWeight?: number
            italic?: boolean
            align?: "left" | "center" | "right"
            maxWidth?: number
        }
    }

    | {
        type: "removeTextObject"
        textId: string
    }

    /** One undo entry. */
    | {
        type: "removeTextObjects"
        textIds: string[]
    }

    /** Nodes and annotations moved together, sent once at drag end as one
     *  undo entry. */
    | {
        type: "moveSelection"
        nodeIds: string[]
        strokeIds: string[]
        /** A Frame move carries its member paths, so node and members undo
         *  together. */
        pathIds?: string[]
        textIds?: string[]
        imageIds?: string[]
        /** Groups whose MASK geometry moves too: mask anchors are world space
         *  and a group can't be selected, so a Frame move carries its groups'
         *  masks or they clip the wrong region. */
        groupIds?: string[]
        dx: number
        dy: number
        interim: boolean
    }

    /** A set, not a delta (undo/redo, load). */
    | {
        type: "setGraph"
        graph: import("../graph-model").Graph
        label?: string
        /** Derived state (Text directive manifest, Renderer2D probe error): no
         *  history entry, doesn't dirty. Redoing the real edit re-derives it. */
        nonUndoable?: boolean
        /** As a paramChange's: no history entry; with `dirties`, still
         *  content. A Render's quiet bake written into a stored inside
         *  (#874). */
        transient?: boolean
        dirties?: boolean
    }

/**
 * A Frame's group / mask / member edits. One callback, `onVectorMemberAction`,
 * same name at every layer (slot ctx, VectorFrameNode, VectorFramePopover,
 * VectorFrameTree); the members are the graph actions useFrameVectorEditing
 * applies and emits, so no layer reshapes them.
 */
export type VectorMemberAction = Extract<NodeGraphAction, {
    type: "reparentVectorItem" | "createVectorGroup" | "ungroupVectorGroup" | "removeVectorGroup"
        | "setVectorGroupProps" | "setVectorMasks" | "setVectorMemberBlend" | "setVectorMemberOpacity" | "setVectorMemberName" | "setVectorPathArc" | "reorderVectorItems"
        | "hideLockVectorItems" | "transformFrameMembers" | "setVectorMemberSizes"
}>

/** One member's design geometry for a new W / H (frameMemberSize). */
export type MemberSizeWrite =
    | { kind: "path"; id: string; anchors: import("../graph-model").VectorAnchor[] }
    | { kind: "image"; id: string; x: number; y: number; width: number; height: number }
    | { kind: "text"; id: string; x: number; y: number; maxWidth: number; boxHeight: number }


/** A Flipbook body's frame op, handled by the flipbook domain's
 *  useFlipbookFrames (NodeGraph mounts it; the slot ctx and the paint bridge
 *  forward to it). */
export type FlipbookAction =
    | { type: "selectFrame"; index: number }
    /** `mode` absent: `newFrameDuplicates` decides. `implicit` (`.` past the
     *  last frame) is suppressed while redo is non-empty: flipping with `.` is
     *  how users inspect a run of undos, and an add would wipe the redo. */
    | { type: "addFrame"; afterFrameId?: string; mode?: "duplicate" | "blank"; implicit?: boolean }
    | { type: "deleteFrame"; frameId: string }
    | { type: "reorderFrame"; from: number; to: number }
    | { type: "setHold"; frameId: string; hold: number }
    /** A frame thumb dragged out becomes an Image node, MOVED unless
     *  `keepOriginal` (alt). The LAST frame always copies. */
    | { type: "extractFrame"; frameId: string; worldX: number; worldY: number; keepOriginal: boolean }
    /** Alt-drop an Image node on the strip: contain-fit as a new frame. */
    | { type: "insertImageFrame"; sourceNodeId: string; index?: number }

export type OmniMenuAction =
    | { type: "addNode"; nodeType: NodeType }
    /** A stock subgraph (docs/signal-design.md): an ordinary Subgraph wrapper
     *  with a prebuilt interior, not a node type. */
    | { type: "addPreset"; presetId: SignalPresetId }
    | {
        type: "addAsset"
        assetType: "brush" | "image" | "subgraph"
        /** Dispatched via `resolveLibraryRef`. */
        ref: AssetRef
    }

export type NodeBodyComponent = React.ComponentType<NodeBodyProps>

/** The floor of a node whose sizing kind is "body": a pure function of its
 *  params, as every sizer in nodeSizing.ts is. */
export type NodeBodySizer = (definition: NodeDefinition, params: Record<string, unknown> | undefined) => { width: number; height: number }

export interface NodeBodyRegistration {
    body: NodeBodyComponent
    size?: NodeBodySizer
}

export interface NodeCreationOptions {
    /** A raw string; an unknown type gets the "no definition" fallback. */
    type: string
    x: number
    y: number
    id?: string
    label?: string
    width?: number
    height?: number
    params?: Record<string, unknown>
    /** Floors at the minimal rect, so a saved minimal node reloads minimal. */
    minimal?: boolean
    /** `params` are a saved node's: missing keys take the neutral
     *  `getMigrationDefaults`, not the fresh-node recipe. */
    restoring?: boolean
}

/** Destructive, undoable operations on ONE Image node's pixels: the node's
 *  vocabulary, not the graph's. */
export type ImageAction =
    | { type: "flipH" }
    | { type: "flipV" }
    | { type: "rotate90" }
    | { type: "fill"; color: { r: number; g: number; b: number }; layerId?: string }
    // On-device inpaint of the selection on the active layer.
    | { type: "contentAwareFill" }
    | { type: "resize"; width: number; height: number }
    | { type: "crop"; width: number; height: number; anchorX: -1 | 0 | 1; anchorY: -1 | 0 | 1 }
    | { type: "toggleLock" }
    | { type: "toggleLayers" }
    | { type: "openCrop" }

// Where the brush ring's pointer rests (ringPointer.ts): the pointer kind,
// whether a press there reaches the board, a Pixel brush's canvas pixel.
export type RingPointerKind = "mouse" | "pen"

export interface RingPointerStore {
    /** Record a move's PointerEvent.pointerType. */
    note(pointerType: string | undefined): void
    get(): RingPointerKind
    /** Record a move's PointerEvent.isPressTarget, as the board's own handler
     *  sees it. */
    notePress(isPressTarget: boolean): void
    /** A press where the pointer rests reaches the board: the ring may show. */
    pressReachesBoard(): boolean
    /** Record how many board units one canvas pixel spans under the pointer
     *  (null: no canvas there), for a Pixel brush's ring, whose size counts
     *  canvas pixels. */
    noteCanvasPixel(boardUnits: number | null): void
    canvasPixel(): number | null
    subscribe(listener: () => void): () => void
}

/** How a video or a sound reaches the board: the copy-in, the node's
 *  landing and a failure, from the paste, the drop or an agent's import. */
export interface MediaImportIO {
    /** Copies the file into the document: its `assets/<id>`, or null
     *  (embedFileAsync on the document's handle). */
    embed: (path: string) => Promise<string | null>
    /** Puts the node on the board (a paste: at the view centre, selected),
     *  one undo step. The node arrives at the origin. */
    place: (node: import("../graph-model").GraphNode) => void
    fail: (title: string, reason: string) => void
}
