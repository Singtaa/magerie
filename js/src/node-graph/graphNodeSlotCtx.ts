// The shape of everything a node slot's render body needs from NodeGraph.
//
// A shape file, per the repo convention (every system has one): this interface
// is the contract between NodeGraph, which builds the object, and
// GraphNodeSlot, which consumes it. It had grown to 185 lines inside the
// consumer, and splitting it out is what let the slot stay under its line cap
// without the cap moving.

import type React from "react"
import type { GraphNode, Connection as ConnectionData, PortType, NodeGraphAction, NodeChromeHandlers } from "./types"
import type { ActionLog } from "../actions"
import type { FilterDropTarget, TimelineWiring } from "./hooks"
import type { FedPosition } from "../video"
import type { PlaybackStore } from "../pipeline"
import type { ExportClassification } from "../board"
import type { SharedTransform, PointerEvent } from "../styles"
import type { NodeInteractionStore } from "./interactionStore"
import type { BoardSlots } from "./boardSlots"
import type { NativeSessionEntry } from "./hooks/usePainting"
import type { ImageNode } from "./ImageNode"
import type { BrushNodeProps } from "./brush"
import type { SelectOption } from "../components"
import type { AlignedParamWiring } from "./paramWiring"
import type { ChangePhase } from "../utils"

type ImageNodeProps = React.ComponentProps<typeof ImageNode>

/**
 * What the graph says about ONE node, as its slot renders it (#793). Built by
 * hooks/useSlotFacts once per graph change; a node whose facts did not change
 * gets the same object back, so its memoized slot skips. Graph-derived
 * per-node data goes HERE, never in GraphNodeSlotCtx: a ctx member that
 * changes re-renders every slot on the board.
 */
/** A fed filter's render: none yet, made from what feeds it now, or not. */
export type FedRenderState = "none" | "fresh" | "stale"

export interface SlotFacts {
    /** Any wire ends at this node. */
    hasInput: boolean
    /** This node's port ids that carry a wire, as the wires spell them. */
    connectedPorts: ReadonlySet<string>
    /** Those of them with a wire that is drawn: its other end is not hidden.
     *  What keeps an autoHidePorts node's port on show. */
    shownWirePorts: ReadonlySet<string>
    /** Its image ports that carry a video: it follows its input and is fed
     *  one (#1060). Empty for nearly every node. */
    videoPorts: ReadonlySet<string>
    /** Aligned-port drivers (#465 K0 / #467 K2). */
    paramWiring: AlignedParamWiring
    /** Crop-rect nodes (#508): the image input's source node. */
    cropSourceNodeId: string | undefined
    /** Image: an `in-image` wire feeds it (the composite is bypassed). */
    hasUpstreamImage: boolean
    /** Image: isImageUpstreamDriven (wired and not locked). */
    imageUpstreamDriven: boolean
    /** Instances of this node on the board (badge). */
    instanceCount: number
    exportClassification: ExportClassification | undefined
    /** Code nodes: the wired input names (wiredCodeInputs). */
    wiredCodeInputs: string | undefined
    /** Markdown: the wired Text node's text; null when none is wired. */
    upstreamText: string | null
    /** Brush: the shape / grain source nodes. */
    shapeSourceId: string | undefined
    grainSourceId: string | undefined
    /** Video Monitor: the in-video source node. */
    videoSourceId: string | undefined
    /** Video Monitor: that source, when it is a filter fed a video whose
     *  chain lowers (#1060): the Render the Monitor offers. */
    renderSourceId: string | undefined
    renderSourceType: string | undefined
    renderSourceState: FedRenderState
    /** Connection drag: this node's valid drop ports, and the hovered one. */
    validDropPorts: ReadonlySet<string>
    hoveredPortId: string | null
    /** Image: the Layers popover is open, and its memoized element. */
    layersOpen: boolean
    layersPopover: React.ReactNode | undefined
    /** Generate-button feedback (genStatus nodes only). */
    genStatus: string | undefined
    runtimeError: string | undefined
    /** This node's last run failed: the message, as a user reads it (#881). */
    nodeError: string | undefined
    /** A node before this one failed, so what it shows is out of date. */
    upstreamError: boolean
    /** A filter fed a video whose Render is out of date (#1060 P2c). */
    fedRenderStale: boolean
    /** A filter fed a video: the moment its preview shows (video/fedPosition.ts). */
    fedPosition: FedPosition
    /** The graph's identity, for kinds whose render reads beyond their own
     *  wires (they read ctx.getConnections / getNodeMap); null otherwise. */
    graphStamp: unknown
    /** What the node's kind stamps from the graph (UseSlotFactsOptions'
     *  kindStamps), so a change there re-renders the slot; "" for a kind with
     *  no stamp. The Frame's (frame/frameSlotStamp.ts): the upstream hash of
     *  its node-sourced images, for the stale cue (#869); its members render
     *  its body through the member store, not the slot. */
    kindStamp: string

    // Gesture state, projected onto the node it names (null / false / 0 for
    // every other node), so a gesture re-renders the node it touches and not
    // the board (#793: F2 re-rendered every slot through ctx.renameTarget).
    /** F2 rename target (its nonce re-fires the editor). */
    renameTarget: { nodeId: string; nonce: number } | null
    /** Alt-drag drop hover (filter / signal / junction / flipbook strip). */
    filterDropTarget: FilterDropTarget | null
    /** Video Timeline alt-drop: hovered target + committed requests. */
    timelineDropTarget: { nodeId: string } | null
    timelineDropRequest: import("./hooks").TimelineDropRequest | null
    signalBindRequest: import("./hooks").SignalBindRequest | null
    transitionDropRequest: import("./hooks").TransitionDropRequest | null
    /** #456 live junction-drag reveal; Video Timeline nodes only. */
    transitionDragActive: boolean
    /** Image: its History popover is open; the scrub preview's texture. */
    historyOpen: boolean
    historyPreviewTextureId: string | undefined
    /** Image / Flipbook: the lasso transform's or the V-drag's floating overlays. */
    floatingOverlays: ImageNodeProps["floatingOverlays"]
    /** Kinds that read native paint sessions at render (image, brush,
     *  flipbook, timelapse): the post-stroke re-render signal; 0 otherwise. */
    paintVersion: number
}

/**
 * Everything the per-node render body needs from NodeGraph that is NOT about
 * the graph, bundled into one object so the slot's prop surface stays
 * {node, facts, ctx}. NodeGraph memoizes it, and every member must stay
 * reference-stable across a graph change: a member change re-renders every
 * slot. Graph-derived data is per node, in SlotFacts; per-gesture state
 * (selection / dragging) is in the interaction store.
 */
export interface GraphNodeSlotCtx {
    /** Rename one I/O port on a Subgraph wrapper (writes through to the inner
     *  node it exports). Absent in harnesses that do not wire the bridge. */
    onPortRename?: (nodeId: string, slotNodeId: string, label: string) => void
    store: NodeInteractionStore
    /** Per-node hydration and patches (boardSlots.ts): each slot subscribes
     *  to its own id. */
    slots: BoardSlots

    // Mode flags
    hideBrushNodes: boolean
    isBrushMode: boolean
    showHiddenNodes: boolean
    isPlaying: boolean

    // The graph as of this render (stable getters). Read at render ONLY by
    // kinds whose facts carry `graphStamp`; anyone else reads it at event time.
    getConnections: () => ConnectionData[]
    getNodeMap: () => Map<string, GraphNode>
    /** Any Frame member or group selected: a node's own keys yield to the
     *  member level (Enter steps into a group, not play). Read at the press. */
    hasMemberSelection: () => boolean

    // Refs (stable identity; read at slot render time)
    nativeSessionsRef: React.MutableRefObject<Map<string, NativeSessionEntry>>
    resizingNodeIdRef: React.MutableRefObject<string | null>

    // Pills / popovers
    /** Per-node view-state scope: tests only (production leaves undefined -
     *  App documentKey bumps on subgraph nav and must not scope this). */
    viewStateScope?: number
    /** #419 V2x: each Video Timeline publishes its live drop-geometry resolver here so
     *  the drag-preview overlay can paint a ghost while the node is frozen mid-drag. */
    timelineDropPreviewRegistryRef: import("react").MutableRefObject<Map<string, import("./videoNodeShared").TimelineDropResolver>>
    actionLog: ActionLog
    /** Per-node paint-session signal (stable): the slot subscribes for its own
     *  id, so a stroke's begin re-renders only the painted node (#784). */
    paintSignal: import("./hooks").NodePaintSignal

    // Pipeline / playback
    playbackStore: PlaybackStore | undefined
    /** Engine instance-state reader (#508): feeds the histogram strip on
     *  capabilities.inputHistogram nodes. */
    getNodeInstanceState?: <T = unknown>(nodeId: string, key: string) => T | undefined
    codeFontSize: number
    /** NodeGraph's `codeEditClock`, for CodeNode's commit debounce. */
    codeEditClock?: () => number

    // Theme slices
    colors: { textSecondary: string; accent: string; surfaceHover: string; surfacePressed: string }
    typo: { fontSizeSm: number }
    libraryLinkColors: Record<string, string>

    // Drag visuals
    dragSharedTransform: SharedTransform | undefined

    // Floating-pixel drags (the overlays themselves are per node, in SlotFacts)
    shouldYieldOnPointerDown: ImageNodeProps["shouldYieldOnPointerDown"]

    // Stable handlers
    getScale: () => number
    /** Emit a graph action. Used where a node body needs a GRAPH-level edit
     *  rather than a param write - Make Unique on a clip's signal subgraph
     *  clones a board node and repoints the clip, and has to land as one
     *  undoable action. */
    emitAction: (action: NodeGraphAction) => void
    /** Un-narrowed (onRename undefined only where the host wires none); the
     *  slot narrows it per node. */
    chrome: NodeChromeHandlers
    /** Right-click on a Brush node PREVIEW area (its own stroke menu). */
    onPreviewContextMenu: (nodeId: string, position: { x: number; y: number }) => void
    onRotate: (nodeId: string, rotation: number) => void
    onRotateEnd: (nodeId: string, rotation: number) => void
    onParamChange: (nodeId: string, paramId: string, value: unknown, phase?: ChangePhase, transient?: boolean, dirties?: boolean) => void
    /** Multi-key commit: all keys land in one state pass + ONE history entry (#445).
     *  `size`: the node's new size, in the same entry. */
    onParamsChange: (nodeId: string, entries: Array<{ paramKey: string; value: unknown }>, size?: { width: number; height: number }) => void
    /** Alt-click on an aligned-port param control (#467 K2): create a Curve
     *  node seeded at the playhead and wire it, or focus the existing one. */
    onParamAltClick?: (nodeId: string, paramKey: string) => void
    onButtonPress: (nodeId: string, nodeType: string, buttonKey: string) => void
    /** Flipbook frame ops + flips (#469; useFlipbookFrames dispatch). */
    onFlipbookAction: (nodeId: string, action: import("./types").FlipbookAction) => void
    /** The graph-level DropdownOverlay (screen space). `onSelect` replaces
     *  the paramKey write: a body's own commit (the Mesh primitive pick). */
    openDropdown: (
        nodeId: string,
        paramKey: string,
        screenPosition: { x: number; y: number },
        width: number,
        options: SelectOption[],
        currentValue: string,
        parseValue?: (value: string) => unknown,
        onSelect?: (value: string) => void,
    ) => void
    onToggleExport: (nodeId: string) => void
    onToggleMinimal: (nodeId: string) => void
    onMeasuredHeight: (nodeId: string, height: number) => void
    onParamPositions: (nodeId: string, positions: Map<string, number>) => void
    onNavigateToSource: (sourceId: string) => void
    clearBrushPreview: NonNullable<BrushNodeProps["onClearPreview"]>
    getRecordedStroke: BrushNodeProps["getRecordedStroke"]
    setCodeNodeOverlay: ((overlay: React.ReactElement | null) => void) | undefined
    handleTogglePillLayers: (nodeId: string) => void
    handleTogglePillTimelapse: (nodeId: string) => void
    handleHistoryScrub: (nodeId: string, cursor: number) => void
    /** Scrub preview (#458 Phase 0): render a read-only history frame at
     *  `cursor` (null ends the preview). Commits stay handleHistoryScrub. */
    handleHistoryPreview: (nodeId: string, cursor: number | null) => void
    /** Why the node's history starts where it does (#766), shown by the
     *  History popover at the start; null when nothing was dropped. */
    getHistoryLimitNote: (nodeId: string) => string | null
    /** Ask over the board (the kit ConfirmDialog, screen space) before a
     *  node body's change: a History popover Purge (#766 P2-9), the Mesh
     *  node's replace prompt. */
    confirm: (request: BoardConfirmRequest) => void
    /** NodeGraph's `previewClock` (#670), for the node-local players: the
     *  history popover's Play and the Flipbook's preview (#686). Undefined =
     *  they step once per timer fire. */
    previewClock: (() => number) | undefined
    /** One-click Timelapse (#458 W1): spawn a wired Timelapse node for this
     *  Image node (or focus the existing one) and auto-bake at defaults. */
    handleMakeTimelapse: (imageNodeId: string) => void
    getImageNodeDisplaySize: (node: GraphNode) => { width: number; height: number }
    getPortContainerPosition: (nodeId: string, portId: string, isOutput: boolean, includeDragOffset?: boolean) => { x: number; y: number } | null
    startDragWithCapture: (nodeId: string, portId: string, isOutput: boolean, portType: PortType, e: PointerEvent) => void
    /** Live node dimensions during resize (reads nodeMapRef, updated by
     *  handleNodeResize each frame). Used by the image pill so it tracks
     *  the resize handle without waiting for setNodes at gesture end. */
    getLiveNodeSize: (nodeId: string) => { width: number; height: number } | null
}

/** A node body's question for the board's ConfirmDialog. */
export interface BoardConfirmRequest {
    title: string
    message: string
    confirmLabel: string
    destructive?: boolean
    /** False: Enter cancels (a destructive prompt that must not be a reflex). */
    enterConfirms?: boolean
    onConfirm: () => void
}

/** Props of a registered node body (nodeBodyRegistry). */
export interface NodeBodyProps {
    node: GraphNode
    facts: SlotFacts
    ctx: GraphNodeSlotCtx
    isSelected: boolean
    isDragging: boolean
    soleSelected: boolean
    /** The sole selection, and not just made by a paste or a drop: a node
     *  that takes the keyboard (Spreadsheet, Terminal) focuses on this. */
    takesKeys: boolean
    /** Hidden, drawn because Show Hidden is on. */
    isHidden: boolean
    /** Read at render: only kinds whose facts carry graphStamp re-render on graph changes. */
    connections: ConnectionData[]
    nodeMap: Map<string, GraphNode>
    /** Video Timeline only. */
    timelineWiring: TimelineWiring | undefined
    sharedTransform: SharedTransform | undefined
    /** Narrowed per node and memoized by the slot: pass through, never rebuild. */
    chrome: NodeChromeHandlers
    renameTrigger: number | undefined
}
