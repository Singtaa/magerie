import type { Dispatch, MutableRefObject, SetStateAction } from "react"
import type { ClaudeRegistrationStatus, CodexConnectionStatus, MCPExtensions, OwnStepOutcome, RecoveryChoice } from "../mcp"
import type { ConfirmDialogProps } from "../components"
import type { FeedbackDesk } from "../feedback"
import type { Graph, NodeGraphAction, GraphCommandBridge, ButtonPressOutcome } from "../node-graph"
import type { Connection, GraphNode } from "../graph-model"
import type { CommandLineOutcome, NativeRegionBinding } from "../magerie"
import type { PlaybackStore, toExecutableNodes, SetGraphOptions, ExecutableNode, NativePipelineEngine, NodeOutput, UpToDateSource, UsePipelineResult, syncInstanceSharedState } from "../pipeline"
import type { ActionBarData, BrushSlotSnapshot, ToolSlotHost } from "../action-bar"
import type { BoardView, SavedSubgraphLevel, DocumentWorkspace, MagerieDocument, UseSessionResult, ActiveTool, BrushToolMode, DocumentHandle, MissingMediaReport, DocumentUpload } from "../document"
import type { AssetRef } from "../assets"
import type { VideoCompositionDesc } from "../video"
import type { NotificationTone } from "../notifications"
import type { AppSettings } from "../settings"
import type { ActionLog } from "../actions"
import type { SaveTarget } from "./useDocumentSave"

/** What useRemovedModels asks the app before it frees a removed node's model;
 *  one object for the app's life. */
export interface DocumentModels {
    /** The whole document (the root, rebuilt while you are inside a Subgraph). */
    getDocumentGraph: () => Graph
    /** The nodes open in the 3D, Scene and Effect editors. */
    getOpenNodes: () => ReadonlyArray<string | undefined>
    /** Drops the pipeline's cached outputs of a freed node: a Mesh's hold its mesh. */
    dropNodeOutputs: (nodeId: string) => void
}

export interface RecoveryPromptOptions {
    session: Pick<UseSessionResult, "crashInfo" | "crashStillLocked">
    recover: () => Promise<void>
    dismiss: () => Promise<void>
}

export interface RecoveryPrompt {
    show: boolean
    dialog: ConfirmDialogProps
    /** Answers at once, for the dialog's last button and for an agent (#1254). */
    answer: BlockingPrompt["answer"]
}

/** A dialog an agent's board edits wait on (#710): its title, and the
 *  answer recover_document gives on a headless board (#1254). */
export interface BlockingPrompt {
    title: string
    answer: (choice: RecoveryChoice) => Promise<void>
}

export interface UseImageExportOptions {
    /** Seeds the save dialog's file name. */
    documentName: string
    graphRef: MutableRefObject<Graph>
    /** Null until the graph mounts. */
    dispatchGraphActionRef: MutableRefObject<((action: NodeGraphAction) => void) | null>
    /** The pipeline's cached output of a node's port (usePipeline): the
     *  pictures wired into the Image Exporter, read at its press. */
    getNodeOutput: (nodeId: string, portId: string) => NodeOutput | null
    /** The board's pipeline (App's engine): the press brings the exporter
     *  up to date before it reads (bringUpToDate, #1362). */
    pipeline: UpToDateSource
    /** The board's file, null while untitled, read at the press: a
     *  confirmed path belongs to one board file (exportPathConfirm.ts). */
    documentPathRef: MutableRefObject<string | null>
}

/** Which exporter a confirmed path belongs to: the board's file (null while
 *  untitled) and the node (exportPathConfirm.ts). */
export interface ExporterPlace {
    documentPath: string | null
    nodeId: string
}

export interface UseVideoExportOptions {
    /** The pipeline's cached output of a node's port (usePipeline): the
     *  exporter's own composition, read at its press. */
    getNodeOutput: (nodeId: string, portId: string) => NodeOutput | null
    /** The board's pipeline (App's engine): the press brings the exporter
     *  up to date before it reads (bringUpToDate, #1362). */
    pipeline: UpToDateSource
    /** Seeds the save dialog's file name. */
    documentName: string
    graphRef: MutableRefObject<Graph>
    dispatchGraphActionRef: MutableRefObject<((action: NodeGraphAction) => void) | null>
    /** The board's file, null while untitled, read at the press
     *  (exportPathConfirm.ts). */
    documentPathRef: MutableRefObject<string | null>
}

export interface UseVideoExportResult {
    /** An agent's press carries `args.path` and reports into
     *  params.exportResult. */
    handleVideoExportFromNode: (nodeId: string, args?: Record<string, unknown>) => void
}

export interface UseVideoRenderOptions {
    pipelineEngine: import("../pipeline").NativePipelineEngine
    playbackStore: PlaybackStore
    graphRef: MutableRefObject<Graph>
    /** Persists the bake onto the node, undoably. */
    dispatchGraphActionRef: MutableRefObject<((action: NodeGraphAction) => void) | null>
    docHandleRef: MutableRefObject<import("../document").DocumentHandle | null>
    /** The bake drives the engine itself, and a live playback loop would race
     *  it on the pipeline (a preview bound to a texture the churn freed), so
     *  playback pauses for the bake. Optional for headless harnesses. */
    isPlayingRef?: MutableRefObject<boolean>
    pauseRef?: MutableRefObject<() => void>
    playRef?: MutableRefObject<() => void>
    /** The level the person is on (#874): a Render whose level they leave
     *  stops, flat or inside a Subgraph, since its frames and its bake are
     *  that level's. Optional for headless harnesses. */
    subgraphPathRef?: MutableRefObject<ReadonlyArray<{ nodeId: string }>>
}

export interface UseFedFilterRenderOptions {
    /** Its region runs, and each fed filter's live video (#1060 P2c). */
    pipelineEngine: Pick<import("../pipeline").NativePipelineEngine, "runRegion" | "fedFilterLiveVideo">
    graphRef: MutableRefObject<Graph>
    /** Persists the render onto the node, undoably. */
    dispatchGraphActionRef: MutableRefObject<((action: NodeGraphAction) => void) | null>
    docHandleRef: MutableRefObject<import("../document").DocumentHandle | null>
    /** The level the person is on: a Render whose level they leave stops
     *  (#874). Optional for headless harnesses. */
    subgraphPathRef?: MutableRefObject<ReadonlyArray<{ nodeId: string }>>
}

export interface UseFedFilterRenderResult {
    /** A filter fed a video: Render its live video into the document.
     *  `graphPath`: the chain of Subgraph ids down to the node (#874). */
    handleFedFilterRenderFromNode: (nodeId: string, graphPath?: string[]) => void
}

export interface UseTimelapseBakeOptions {
    graphRef: MutableRefObject<Graph>
    /** Persists the bake onto the node, undoably. */
    dispatchGraphActionRef: MutableRefObject<((action: NodeGraphAction) => void) | null>
    docHandleRef: MutableRefObject<import("../document").DocumentHandle | null>
    /** The person's level, so a Render stops when they leave it (#874). */
    subgraphPathRef?: MutableRefObject<ReadonlyArray<{ nodeId: string }>>
}

export interface UseTimelapseBakeResult {
    /** Walks the source Image node's paint history read-only; unlike
     *  useVideoRender it never touches the pipeline engine or playback time.
     *  `graphPath`: the chain of Subgraph ids down to the node, when it
     *  lives inside one (#874). */
    handleTimelapseBakeFromNode: (nodeId: string, graphPath?: string[]) => void
}

export type UseFlipbookBakeOptions = UseTimelapseBakeOptions

export interface UseFlipbookBakeResult {
    /** Each frame, times its hold, over the paper colour at the node's fps.
     *  `graphPath`: the chain of Subgraph ids down to the node, when it
     *  lives inside one (#874). */
    handleFlipbookBakeFromNode: (nodeId: string, graphPath?: string[]) => void
}

export interface UseVideoRenderResult {
    /** `graphPath`: the chain of Subgraph ids down to the node, when it
     *  lives inside one (#874). */
    handleVideoRenderFromNode: (nodeId: string, graphPath?: string[]) => void
}

export interface UseFrameBakeOptions {
    playbackStore: PlaybackStore
    graphRef: MutableRefObject<Graph>
    dispatchGraphActionRef: MutableRefObject<((action: NodeGraphAction) => void) | null>
    docHandleRef: MutableRefObject<import("../document").DocumentHandle | null>
    pipelineEngine?: Pick<import("../pipeline").NativePipelineEngine, "getNodeOutput">
    /** Defaults to getChildGraphId; injectable for tests. */
    resolveFilterGraphId?: (subgraphNodeId: string) => string | undefined
    /** Before the engine re-executes the baker (its output is still pre-bake,
     *  hence the descriptor). Fills pristine downstream flipbooks. */
    onBakeComplete?: (nodeId: string, result: import("../image-array").ImageArrayDesc) => void
}

export interface UseFrameBakeResult {
    handleFrameBakeFromNode: (nodeId: string) => void
}

export interface UseFlipbookImportOptions {
    graphRef: MutableRefObject<Graph>
    dispatchGraphActionRef: MutableRefObject<((action: NodeGraphAction) => void) | null>
    docHandleRef: MutableRefObject<import("../document").DocumentHandle | null>
    pipelineEngine?: Pick<import("../pipeline").NativePipelineEngine, "getNodeOutput">
}

export interface UseFlipbookImportResult {
    handleFlipbookImportFromNode: (nodeId: string) => void
    /** Fills the flipbook from `desc` (default: its Frames input) ONLY while
     *  it holds no user content, adopting the array's dims. */
    autoImportFlipbookIfPristine: (nodeId: string, desc?: import("../image-array").ImageArrayDesc) => void
    autoImportDownstreamFlipbooks: (bakerNodeId: string, desc: import("../image-array").ImageArrayDesc) => void
}

export interface UseFramesToVideoOptions {
    graphRef: MutableRefObject<Graph>
    dispatchGraphActionRef: MutableRefObject<((action: NodeGraphAction) => void) | null>
    docHandleRef: MutableRefObject<import("../document").DocumentHandle | null>
    pipelineEngine?: Pick<import("../pipeline").NativePipelineEngine, "getNodeOutput" | "getInteriorOutput">
    /** The person's level, so a Render stops when they leave it (#874). */
    subgraphPathRef?: MutableRefObject<ReadonlyArray<{ nodeId: string }>>
}

export interface UseFramesToVideoResult {
    /** `graphPath`: the chain of Subgraph ids down to the node, when it
     *  lives inside one (#874). */
    handleFramesToVideoFromNode: (nodeId: string, graphPath?: string[]) => void
}

export interface UseImageExportResult {
    /** Prompts with the save dialog when no fixedPath is given. */
    performTextureExport: (
        nodeId: string,
        format: string,
        quality: number,
        opts?: { fixedPath?: string; proposedPath?: string; onPathChosen?: (path: string) => void; missingTextureMessage?: string },
    ) => void
    handleExportFromNode: (nodeId: string, report?: (outcome: ButtonPressOutcome) => void) => void
    handleRequestExport: (nodeId: string) => void
    handleRequestCopyImage: (nodeId: string) => void
    /** "Copy as OJPlay Code": the selection and what feeds it, or the whole
     *  board (null), as OJPlay code on the clipboard. */
    handleRequestCopyOJPlayCode: (selection: readonly string[] | null) => void
    /** null = closed. */
    exportModalNodeId: string | null
    closeExportModal: () => void
    confirmExportModal: (format: string, quality: number) => void
}

/** Captured on entering a subgraph, so exit restores them. */
export interface SubgraphFrame {
    nodeId: string
    label: string
    graph: Graph
    viewport?: { x: number; y: number; scale: number }
    /** For a level restored from the file at open, which has no live
     *  viewport. */
    view?: BoardView
    /** Of THIS frame's level (the parent graph `graph`). */
    actionBar?: ActionBarData
}

export interface SessionTrackingOptions {
    session: UseSessionResult
    /** The whole document as it stands, the root graph from inside a
     *  subgraph too: a backup calls it as it runs. */
    buildDocument: () => MagerieDocument
    documentName: string
    filePath: string | null
    isDirty: boolean
}

export interface SessionTracking {
    /** The document's id in the session (stable for the App's life). */
    sessionId: string
}

export interface UseSubgraphNavigationOptions {
    graphRef: MutableRefObject<Graph>
    /** App-owned (earlier App closures read it); synced every render. */
    subgraphPathRef: MutableRefObject<SubgraphFrame[]>
    graphBridgeRef: MutableRefObject<GraphCommandBridge | null>
    /** See the Per-graph Action Bar comment in index.tsx. */
    currentActionBarRef: MutableRefObject<ActionBarData>
    setActionBarSeed: Dispatch<SetStateAction<ActionBarData | undefined>>
    isPlayingRef: MutableRefObject<boolean>
    pauseRef: MutableRefObject<() => void>
    /** Remounts the board on the level swapped in. */
    navigateBoard: () => void
    /** Called with `levelSwap`: the level left is not deleted. */
    setPipelineGraph: (nodes: ReturnType<typeof toExecutableNodes>, connections: Connection[], opts?: SetGraphOptions) => void
    setIsDirty: (dirty: boolean) => void
    /** Before the swap into a Subgraph's inside: seeds what its inputs keep
     *  from the board's last pass (#885, seedEnteredInputs.ts). A Subgraph
     *  fed a video seeds from a decoded frame, and the step in waits on the
     *  promise (#1060). Optional for headless harnesses. */
    seedEnteredInside?: (subgraphNodeId: string, inside: Graph, entry: EnteredSeedEntry) => Promise<void> | void
}

/** The level a Subgraph sits on, as the step in finds it (seedEnteredInputs). */
export interface EnteredBoard {
    connections: readonly Connection[]
    /** The moment a video entering the Subgraph shows: its fed position,
     *  read as its board preview reads it (enteredBoard). */
    timeOf: (desc: VideoCompositionDesc) => number
}

/** How a step in waits for its seed. `now`: it cannot (an undo walking
 *  levels), so a video's slot keeps no frame. `stillWanted`: false once the
 *  person went elsewhere while the frame decoded, and nothing is seeded. */
export interface EnteredSeedEntry {
    now: boolean
    stillWanted: () => boolean
}

export interface UseSubgraphNavigationResult {
    subgraphPath: SubgraphFrame[]
    /** One-shot. */
    restoredViewport: { x: number; y: number; scale: number } | undefined
    /** For a level restored from the file. */
    restoredView: BoardView | undefined
    showSubgraphPopover: boolean
    setShowSubgraphPopover: Dispatch<SetStateAction<boolean>>
    showMainBoardPopover: boolean
    setShowMainBoardPopover: Dispatch<SetStateAction<boolean>>
    enterSubgraph: (nodeId: string) => void
    /** 0 = main board. Commits the levels left into the target graph. */
    exitSubgraph: (targetDepth: number) => void
    /** Out to the deepest shared level, then in, a hop at a time, each
     *  rendered before the next. False when a node on the way is gone or not
     *  a subgraph; the board stays at the deepest level reached. */
    goToLevel: (level: readonly string[]) => boolean
    /** Document open. Never dirties the document. */
    openSubgraphPath: (levels: SavedSubgraphLevel[], rootView: BoardView | undefined) => void
    reconstructRootGraph: () => Graph
    renameSubgraph: (newName: string) => void
    toggleSubgraphExport: () => void
    /** Replace the stored graph of navigation frames by depth (a level above
     *  or aside the one on screen, edited in place, as a rename is: not on
     *  the level's undo stack). Dirties the document. */
    updateFrameGraphs: (graphs: ReadonlyMap<number, Graph>) => void
}

/** What the OS menu's own items do, the ones that are not app commands
 *  (routeMenuCommand). */
export interface MenuRoutes {
    /** File > Open Recent > a path. */
    openRecent: (path: string) => void
    /** File > Open Recent > Clear Menu. */
    clearRecent: () => void
    /** Magerie > About Magerie: the app's About dialog, where Check for
     *  Updates lives. */
    showAbout: () => void
}

/** Connect / Disconnect (app commands; on the Mac, the app menu's items too):
 *  a Settings > Integrations switch. */
export type AgentConnectAction = "connect" | "disconnect"

/** Whose switch: Claude Code's (its user config) or Codex's (config.toml). */
export type AgentConnectAgent = "claudeCode" | "codex"

/** What one of them did: the write's end state, or why nothing ran
 *  ("env-port": a MAGERIE_MCP_PORT launch changes nothing; "timeout": the
 *  agent server never started). `command`: the result of the command link
 *  or its PATH check (Mac). */
export type AgentConnectResult =
    | { agent: "claudeCode"; action: AgentConnectAction; outcome: ClaudeRegistrationStatus | "env-port" | "timeout"; command?: CommandLineOutcome }
    | { agent: "codex"; action: AgentConnectAction; outcome: CodexConnectionStatus | "env-port" | "timeout"; command?: CommandLineOutcome }

/** What a Connect needs of magerie.commandLine (absent on Windows, where the
 *  installer puts magerie on PATH). */
export interface CommandLineDoor {
    /** The magerie already in ~/.local/bin, or "". */
    installedAt: () => string
    install: (callback: (outcome: CommandLineOutcome) => void) => boolean
    checkPath: (callback: (outcome: CommandLineOutcome) => void) => boolean
}

/** One press of a Connect / Disconnect item (runAgentConnect). */
export interface AgentConnectRun {
    agent: AgentConnectAgent
    /** That agent's setting now (registerWithClaudeCode, registerWithCodex). */
    registerOn: boolean
    update: (partial: Partial<AppSettings>) => void
    done: (result: AgentConnectResult) => void
    /** How long to wait for the registration before saying so (30 s). */
    settleMs?: number
    /** MAGERIE_MCP_PORT; tests stage a dev launch with it. */
    envPort?: number
    /** The magerie command a Connect links when none is there. Default
     *  magerie.commandLine; null: none (Windows, or a test about the agent). */
    command?: CommandLineDoor | null
}

/** The card for an AgentConnectResult. */
export interface AgentConnectNotice {
    title: string
    body: string
    tone: NotificationTone
    /** Ms on screen; 0: until dismissed. */
    durationMs: number
}

export interface ApplyOpenedDocumentActions {
    updateGraphRef: (graph: Graph) => void
    setDocumentName: (name: string) => void
    setFilePath: (path: string | null) => void
    setIsDirty: (dirty: boolean) => void
    /** undefined: the board opens fitted. Set BEFORE bumpDocumentKey: the
     *  remount reads it. */
    setInitialView: (view: BoardView | undefined) => void
    /** Called once the root graph and its Action Bar are in place. */
    openSubgraphPath: (levels: SavedSubgraphLevel[], rootView: BoardView | undefined) => void
    bumpDocumentKey: () => void
    purgeRemovedInstanceStates: () => void
    setPipelineGraph: (nodes: ExecutableNode[], connections: Connection[]) => void
    restoreCanvasData: (mageDoc: MagerieDocument) => void
    addRecentDocument: (path: string) => void
    setInitialBrushSlotIds: (ids: (string | null)[] | undefined) => void
    /** The Main Board's bar; the caller normalizes and routes it. */
    seedActionBar: (data: ActionBarData | undefined) => void
    /** Called ONLY when something is missing. Each Video Proxy checks its own
     *  file too, but a node scrolled off-board has not rendered and so has
     *  not checked. */
    reportMissingMedia?: (report: MissingMediaReport) => void
    documentHandle?: DocumentHandle
}

export interface BoardKeys {
    /** Every swap, navigation included. */
    readonly documentKey: number
    /** Document switches only. */
    readonly documentSwitchKey: number
}

export type BoardKeysAction =
    | { type: "navigate" }
    | { type: "open" }
    | { type: "new" }
    | { type: "recovery" }

export interface BoardViewSource {
    getBoardView: (viewport?: { x: number; y: number; scale: number }) => BoardView
}

/** The frames a saved path rebuilds: what entering each level by hand would
 *  have pushed, with the saved views in place of live viewports. */
export interface RestoredSubgraphPath {
    frames: SubgraphFrame[]
    /** The deepest level's. */
    graph: Graph
    actionBar: ActionBarData
    view: BoardView | undefined
}

export interface ClipboardPaintStats {
    gpuBytes: number
    cpuBytes: number
    /** This copy's encodes not landed yet. */
    encoding: number
    /** A replaced copy's, taken as they land. */
    orphaned: number
    layers: number
    frames: number
}

export interface FilterGraphState {
    get<T = unknown>(nodeId: string, key: string): T | undefined
    set(nodeId: string, key: string, value: unknown): void
}

/** How a wait for the writer ended. */
export type FrameExportWait = "room" | "stopped" | "cancelled"

export interface LiveFrameRunner {
    /** A filtered video's region step (#1060), one frame. */
    runRegion(graphId: string, bindings: NativeRegionBinding[], exitNodeId: string, exitPortId: string,
        width: number, height: number, time: number): string | undefined
    runTransitionGraph(childGraphId: string,
        outTextureId: string, inTextureId: string,
        outNodeId: string, inNodeId: string, progressNodeId: string,
        progress: number, width: number, height: number,
        timeOverride?: number): string | undefined
}

export interface LiveFrameDeps {
    runner: () => LiveFrameRunner | null
    releaseTexture: (id: string) => void
    complete: (requestId: number, outputTextureId: string) => void
}

/** Plus the interior node ids for the outgoing/incoming/progress bindings,
 *  from the subgraph's portSlots manifest. */
export interface LiveTransitionDeps extends LiveFrameDeps {
    /** "" / null = not mirrored. */
    resolveChildGraphId: (graphNodeId: string) => string | null | undefined
    resolveTransitionInterface: (graphNodeId: string) =>
        { outNodeId: string; inNodeId: string; progressNodeId: string } | null
}

/**
 * What the bakes know of each Image layer's and flipbook frame's file in the
 * layer folder, keyed by asset path. The PNGs themselves live there, native,
 * and never stay in the JS heap (#922 M7): an unpainted layer is written from
 * its file instead of a readback + encode (~25 ms per 2048² layer).
 *
 * Keyed on the content REVISION, not the texture id: a stroke paints in place,
 * and `Canvas.cpp` reassigns `layer.textureId` only on creation, resize and
 * resize-undo, so an id key served stale pixels to the crash-recovery archive.
 */
export interface BakeLayerCache {
    /** assetPath -> the layer file holding its PNG, for the content key it
     *  was written at. `hash` null: the write failed, so the archive
     *  carries this content's bytes instead. */
    readonly layerFiles: Map<string, { contentKey: string; hash: string | null }>
    readonly layerFileJobs: Map<string, { contentKey: string; job: number }>
}

export interface BakeTexturesOptions {
    /** The target holds no canvas yet (an autosave archive): write clean
     *  layers too. */
    freshDocument?: boolean
    /** An autosave archive: a layer whose current PNG is in the layer folder
     *  is written as a `canvasDataRef` (its hash, pushed here) instead of its
     *  bytes. */
    layerRefs?: string[]
    /** A person's save: a dirty layer whose current PNG is in the layer
     *  folder is written from that file, not encoded again
     *  (`prepareSaveLayerFiles` makes the files current first). */
    fromLayerFiles?: boolean
    /** With fromLayerFiles: the cache's files are the board's, written as a
     *  snapshot (a take's board, at its press): each layer is written from
     *  its file even when the layer has been painted since. */
    pinnedLayerFiles?: boolean
    /** A fresh document: where an Image canvas whose saved pixels never
     *  loaded is read from (the open document; see keepUnloadedCanvas). */
    readSource?: (ref: string) => ArrayBuffer | null
}

export interface BakeTimelapseOptions {
    /** The user's save. The autosave only logs, so the notice tracks the
     *  document the user saves. */
    reportFailures?: boolean
    /** An autosave archive: manifests only. The segments stay in the
     *  session's segment folder, which outlives the archive; recovery
     *  imports them from there. */
    manifestOnly?: boolean
}

export interface PaintBakeInputs {
    getInstanceState: <T>(nodeId: string, key: string) => T | undefined
    getInstanceStateKeys: (nodeId: string) => string[]
    cache?: BakeLayerCache
    setInstanceState?: (nodeId: string, key: string, value: unknown) => void
    options?: BakeTexturesOptions
}

export interface RecoveryArchiveInputs {
    name: string
    /** The root graph, inside a subgraph too. */
    graph: Graph
    /** writeBackupBoardPosition's: the open document's workspace, and the
     *  board's own view and path when one is up. */
    position: { open?: DocumentWorkspace; view?: BoardView; subgraphPath?: SavedSubgraphLevel[] }
    paint: PaintBakeInputs
    /** The open document: the archive names what it staged since its last
     *  save (#1068, #1081), so a crash's recovery keeps them. */
    staged?: DocumentHandle | null
    /** A file that stands alone (a take's board), not a crash backup: the
     *  layers' bytes imported from their files, the open document's assets
     *  and staged ones copied in, recordings whole; what the graph does not
     *  use is dropped. */
    standalone?: boolean
}

export interface RecoveryArchiveTimes {
    graphMs: number
    bakeMs: number
    saveMs: number
}

export interface PenEndState {
    /** The tool to return to when the tip comes back; null when the flip
     *  switched nothing. */
    readonly restoreTool: ActiveTool | null
}

export interface BakeGPU {
    encodeTextureToPng(textureId: string): Uint8Array | ArrayBuffer | null | undefined
}

export interface BakeDeps {
    gpu: BakeGPU | undefined
    nodes: readonly GraphNode[]
    connections: readonly Connection[]
    getPipelineOutputTextureId: (nodeId: string, portId: string) => string | undefined
    /** Stays the caller's. Without it the cover is rendered as the Brush
     *  node renders its preview, and released once encoded. */
    resolveBrushThumbnailTexture?: (nodeId: string, node: GraphNode) => string | undefined
}

export type BakeResult =
    | { ok: true; cover: Uint8Array }
    | { ok: false; error: string }

/** What the person is about to do with a path someone else has open. */
export type OwnerAsk = "open" | "save"

/** A dialog the owner file needs: ConfirmDialog's props. */
export interface OwnerPrompt {
    title: string
    message: string
    confirmLabel: string
    /** Null: a notice, one button. */
    cancelLabel: string | null
    /** The confirm button takes over someone's file: red, and Enter cancels. */
    destructive: boolean
    onConfirm: () => void
    onCancel: () => void
}

/** `upload`: a document on a share, its copy-back: true once it lands.
 *  The local commit is done either way. */
export type SaveOutcome = { ok: true; upload?: Promise<boolean> } | { ok: false; error: string }

export interface MissingMediaPromptDeps {
    /** Commits each `sourcePath` and cleared `proxyKey` / `proxyRef`, at the node's path
     *  from the root (#894); returns how many found their node. */
    relinkNodes: (relinks: Array<{ path: string[]; nodeId: string; sourcePath: string }>) => number
}

export interface PaintRecall {
    onRecallColor: (color: { r: number; g: number; b: number }) => void
    onRecallBrush: (presetId: string) => void
    onRecallBrushAsset: (assetRef: AssetRef, snapshot?: BrushSlotSnapshot) => void
    /** The preset the Action Bar rings; undefined off the paint tools. */
    activeBrushPresetId: string | undefined
    /** What a tool slot captures (the paint tool in hand, its brush and
     *  colour) and what recalling one does. Stable. */
    toolSlots: ToolSlotHost
}

export interface UsePenEraserEndOptions {
    activeToolRef: MutableRefObject<ActiveTool>
    setActiveTool: (tool: ActiveTool) => void
    canEraseRef: MutableRefObject<boolean>
}

export interface UseBoardGraphSwapOptions {
    documentKey: number
    /** Only open, new and recovery; they bump documentKey too. */
    documentSwitchKey: number
    /** App's graphRef at the bump. */
    incomingGraph: Graph
    managedGraph: Graph
    setGraph: (graph: Graph) => void
    clearHistory: () => void
}

export interface UseDocumentNewOptions {
    /** A new, empty board's name ("Board 3", document/boardNames.ts). */
    nextName: () => string
    getDraftsDir: () => string | null
    createInitialGraph: () => Graph

    setDocHandle: (h: DocumentHandle | null) => void
    docHandleRef: MutableRefObject<DocumentHandle | null>
    closeDocHandle: () => void

    documentNameRef: MutableRefObject<string>
    setDocumentName: (name: string) => void
    setFilePath: (path: string | null) => void
    setIsDirty: (dirty: boolean) => void

    bumpDocumentKey: () => void
    purgeRemovedInstanceStates: () => void
    setPipelineGraph: (nodes: ExecutableNode[], connections: Connection[]) => void
    setInitialBrushSlotIds: (ids: (string | null)[] | undefined) => void
    seedActionBar: (data: ActionBarData | undefined) => void
    graphRef: MutableRefObject<Graph>

    isDirtyRef: MutableRefObject<boolean>
    setPendingAction: (action: (() => void) | null) => void
}

export interface UseDocumentNewResult {
    handleNewDocument: () => void
    /** The new board without the unsaved-changes gate (new_document). */
    newDocumentNow: () => void
}

export interface UseDocumentOpenOptions {
    applyActions: ApplyOpenedDocumentActions
    setDocHandle: (h: DocumentHandle | null) => void
    docHandleRef: MutableRefObject<DocumentHandle | null>
    /** Drafts get deleted. */
    closeDocHandle: () => void
    isDirtyRef: MutableRefObject<boolean>
    setPendingAction: (action: (() => void) | null) => void
    removeRecentDocument: (path: string) => void
    /** useDocumentOwner's: false when the person cancels the open. */
    claimDocument?: (path: string, ask: "open") => Promise<boolean>
    /** useDocumentOwner's: an open that failed lets its claim go. */
    abandonClaim?: (path: string) => void
    /** The open copy's progress, for the title (a document on a share). */
    setUpload?: (upload: DocumentUpload | null) => void
}

export interface UseDocumentOpenResult {
    handleOpenDocument: (options?: { defaultPath?: string; title?: string }) => void
    handleOpenRecent: (path: string) => void
    /** Open `path` with no gate and no alert; a failure comes back
     *  (open_document). */
    openDocumentNow: (path: string) => Promise<{ ok: true } | { ok: false; error: string }>
}

export interface UseDocumentOwnerResult {
    /** Before the app adopts `path`: claim its owner file, asking first when
     *  another window has it. False when the person cancels. */
    claimDocument: (path: string, ask: OwnerAsk) => Promise<boolean>
    /** A crashed window's document, claimed while its restore is still asked:
     *  another window that waited for the same crash then asks before it opens
     *  the old file. */
    claimForRestore: (path: string) => Promise<void>
    /** A claimed open or save that did not go through: its owner file goes,
     *  unless it was this window's before the claim. Done once it is gone. */
    abandonClaim: (path: string) => Promise<void>
    prompt: OwnerPrompt | null
}

export interface UseDocumentSaveOptions {
    graphRef: MutableRefObject<Graph>
    reconstructRootGraph: () => Graph
    /** Non-empty inside a subgraph. */
    subgraphPathRef: MutableRefObject<unknown[]>

    docHandleRef: MutableRefObject<DocumentHandle | null>
    setDocHandle: (h: DocumentHandle | null) => void

    documentNameRef: MutableRefObject<string>
    filePathRef: MutableRefObject<string | null>
    setFilePath: (path: string | null) => void
    setIsDirty: (dirty: boolean) => void
    /** Where the share copy stands (a document on a share). */
    setUpload?: (upload: DocumentUpload | null) => void
    addRecentDocument: (path: string) => void

    markGraphSavedRef: MutableRefObject<(() => void) | null>
    /** The save's asset GC keeps every asset a graph in this history still
     *  references, so an undo after the save finds its bytes. */
    historyLogRef?: MutableRefObject<ActionLog | null>

    getNodeInstanceState: <T = unknown>(nodeId: string, key: string) => T | undefined
    getNodeInstanceStateKeys: (nodeId: string) => string[]
    /** Stamps a written layer clean, so the next save skips it. */
    setNodeInstanceState: (nodeId: string, key: string, value: unknown) => void
    /** Written as workspace.view; undefined (no board mounted) keeps the
     *  file's. */
    getBoardView?: () => BoardView | undefined
    /** Written as workspace.subgraphPath, so the document reopens inside it.
     *  Empty clears it; undefined keeps the file's. */
    getSubgraphPath?: () => SavedSubgraphLevel[] | undefined
    /** The autosave's cache: its layer files are what a save writes instead
     *  of encoding. Omitted, every dirty layer encodes on the main thread. */
    bakeCache?: BakeLayerCache
    layerFilesReady?: () => boolean
    /** useDocumentOwner's: a save onto another path claims its owner file
     *  first; false when the person cancels (someone has it open). */
    claimDocument?: (path: string, ask: "save") => Promise<boolean>
    /** useDocumentOwner's: a save that failed lets its claim go. */
    abandonClaim?: (path: string) => void
    /** A large save's copy of its staged bytes, 0..1, for the title; null
     *  once it is done (#1084). */
    setSaveProgress?: (fraction: number | null) => void
}

export interface UseDocumentSaveResult {
    /** A new path (Save As) carries the assets and workspace over. Errors
     *  show as a dialog unless `quiet`, and always come back. */
    saveToPath: (savePath: string, graph: Graph, options?: { quiet?: boolean } & SaveTarget) => SaveOutcome
    handleSaveDocumentAs: () => void
    /** Save As when there is no path. */
    handleSaveDocument: () => void
    /** Native save-on-close. An untitled doc with no native path (Windows
     *  has no NSDocument panel) gets the OS Save dialog. completeSave's
     *  outcome lets the close proceed (true) or stay open (false). */
    handleNativeSaveRequest: (nativeSavePath?: string) => void
}

export interface UseDocumentTrustOptions {
    /** Moves when another document comes in, never on a level swap. */
    documentSwitchKey: number
    filePathRef: MutableRefObject<string | null>
    /** The whole document, whichever level is on the board. */
    getRootGraph: () => Graph
}

export interface UseDocumentTrustResult {
    showTrustPrompt: boolean
    trustDocument: () => void
    declineTrust: () => void
}

export interface UseGraphPipelineSyncOptions {
    graphRef: MutableRefObject<Graph>
    /** The NodeGraph mount key; actions stamped with another are dropped. */
    documentKey: number
    rawSetPipelineGraph: UsePipelineResult["setGraph"]
    updateNodeParams: UsePipelineResult["updateNodeParams"]
    pipelineAddNode: UsePipelineResult["addNode"]
    pipelineRemoveNode: UsePipelineResult["removeNode"]
    pipelineAddConnection: UsePipelineResult["addConnection"]
    pipelineRemoveConnection: UsePipelineResult["removeConnection"]
    pipelineReplaceConnection: UsePipelineResult["replaceConnection"]
    execute: UsePipelineResult["execute"]
    getNodeInstanceState: UsePipelineResult["getNodeInstanceState"]
    setNodeInstanceState: UsePipelineResult["setNodeInstanceState"]
    pipelineEngine: UsePipelineResult["engine"]
    setIsDirty: (dirty: boolean) => void
    handleExportFromNode: (nodeId: string, report?: (outcome: ButtonPressOutcome) => void) => void
    handlePublishFromNode: (nodeId: string) => void
    handlePublishParamChange: (nodeId: string, paramKey: string, value: unknown) => void
    handlePublishSignIn: () => void
    handlePublishManage: (nodeId: string) => void
    handleVideoExportFromNode: (nodeId: string, args?: Record<string, unknown>) => void
    handleVideoRenderFromNode: (nodeId: string, graphPath?: string[]) => void
    handleTimelapseBakeFromNode: (nodeId: string, graphPath?: string[]) => void
    handleFlipbookBakeFromNode: (nodeId: string, graphPath?: string[]) => void
    handleFrameBakeFromNode: (nodeId: string) => void
    handleFlipbookImportFromNode: (nodeId: string) => void
    /** Fired when a Frames (imageArray) wire lands. */
    autoImportFlipbookIfPristine?: (nodeId: string) => void
    handleFramesToVideoFromNode: (nodeId: string, graphPath?: string[]) => void
    /** Render on a filter fed a video, whatever its type (#1060 P2c). */
    handleFedFilterRenderFromNode?: (nodeId: string, graphPath?: string[]) => void
    handleFrameStatesBakeFromNode?: (nodeId: string) => void
    handleLottieExportFromNode?: (nodeId: string, args?: Record<string, unknown>) => void
    dispatchGraphActionRef: MutableRefObject<((action: NodeGraphAction) => void) | null>
    instanceSyncOptions: Parameters<typeof syncInstanceSharedState>[3]
    /** A ref, so a sink registered once always targets the current document. */
    docHandleRef: MutableRefObject<DocumentHandle | null>
    /** The whole document (the root, rebuilt while you are inside a
     *  Subgraph): a node's runtime state lasts while it is in it, not only
     *  while its level is pushed. Absent, the pushed level and its insides. */
    getDocumentGraph?: () => Graph
}

export interface UseGraphPipelineSyncResult {
    setPipelineGraph: (nodes: ReturnType<typeof toExecutableNodes>, connections: Parameters<UsePipelineResult["setGraph"]>[1]) => void
    handleAction: (action: NodeGraphAction) => void
}

export interface UseHistoryWalkOptions {
    log: ActionLog
    /** Outermost first. */
    getLevel: () => readonly string[]
    goToLevel: (level: readonly string[]) => boolean
    runUndoRedo: (walk: () => boolean) => void
    undo: () => boolean
    redo: () => boolean
}

export interface UseHistoryWalkResult {
    walk: (direction: "undo" | "redo") => void
}

export interface UseLassoTransformModeOptions {
    /** Transform auto-exits when it isn't "lasso". */
    activeTool: ActiveTool
    activeToolRef: MutableRefObject<ActiveTool>
    setActiveTool: (tool: ActiveTool) => void
}

export interface UseLassoTransformModeResult {
    lassoTransformActive: boolean
    lassoSelectionExists: boolean
    setLassoSelectionExists: (exists: boolean) => void
    lassoSelectionExistsRef: MutableRefObject<boolean>
    getLassoTransformExitIntent: () => "cancel" | "commit"
    handleLassoTransformToggle: () => void
    handleLassoTransformCancel: () => void
    handleLassoTransformCommit: () => void
    handleRequestFloatingPaste: () => void
}

/** Cmd+Z or Cmd+Shift+Z on the board: own-steps undo's outcome (mcp/ownSteps.ts). */
export type GraphStepWalk = () => OwnStepOutcome | void

/** The App's board as an agent's tools reach it (app/mcpAppRefs.ts). */
export interface AppBoardRefs {
    graphRef: MutableRefObject<Graph>
    subgraphPathRef: MutableRefObject<SubgraphFrame[]>
    reconstructRootGraph: () => Graph
    documentNameRef: MutableRefObject<string>
    filePathRef: MutableRefObject<string | null>
    isDirtyRef: MutableRefObject<boolean>
    dispatchGraphActionRef: MutableRefObject<((action: NodeGraphAction) => void) | null>
    graphBridgeRef: MutableRefObject<GraphCommandBridge | null>
    /** import_images embeds into it, like a drop. */
    docHandleRef?: MutableRefObject<DocumentHandle | null>
    /** The save_document tool: saveToPath, quiet. */
    saveDocumentRef?: MutableRefObject<((path: string) => SaveOutcome) | null>
    /** The new_document tool: useDocumentNew's newDocumentNow. */
    newDocumentRef?: MutableRefObject<(() => void) | null>
    /** The rename_board tool: the title bar pill's rename. */
    renameBoardRef?: MutableRefObject<((name: string) => void) | null>
    /** The working_size tool: the board popover's Working Size. */
    workingSizeRef?: MutableRefObject<{ get: () => import("../pipeline").WorkingScale; set: (scale: import("../pipeline").WorkingScale) => void } | null>
    /** The open_document tool: useDocumentOpen's openDocumentNow. */
    openDocumentRef?: MutableRefObject<((path: string) => Promise<{ ok: true } | { ok: false; error: string }>) | null>
    /** The dialog the user must answer before an agent may change the board
     *  (Recover Document), or null (#710), and its answer (#1254). */
    blockingPromptRef?: MutableRefObject<BlockingPrompt | null>
    /** The document's undo log: the mesh tool's edits are steps in it. */
    historyLogRef?: MutableRefObject<ActionLog | null>
    /** The extension_* tools' answerer, set by ExtensionsBridge. */
    extensionsRef?: MutableRefObject<MCPExtensions | null>
    /** The feedback card's desk, set by FeedbackBridge: the feedback tool and
     *  Send Feedback… both ask through it. */
    feedbackRef?: MutableRefObject<FeedbackDesk | null>
    /** Hide UI's state and its setter: a headless board picture hides the
     *  chrome while it frames (MCPAppRefs.setBoardChromeHidden,
     *  mcp/pictureBoard.ts). */
    uiHidden?: boolean
    setUIHidden?: (hidden: boolean) => void
    /** An editor is covering the board, leaving no visible node-placement area. */
    editorOpen?: boolean
    pipelineEngine: NativePipelineEngine
    getNodeOutput: (nodeId: string, portId: string) => NodeOutput | null
    execute: () => void
    graphUndoRef: MutableRefObject<GraphStepWalk | null>
    graphRedoRef: MutableRefObject<GraphStepWalk | null>
    graphUndoStateRef: MutableRefObject<(() => { canUndo: boolean; canRedo: boolean }) | null>
    playbackStore: PlaybackStore
    isPlayingRef: MutableRefObject<boolean>
    playRef: MutableRefObject<() => void>
    pauseRef: MutableRefObject<() => void>
    seekTime: (t: number) => Promise<void>
    /** Agent strokes draw over display frames (mcp/paint.ts). Off in tests
     *  and with MAGERIE_HEADLESS=1, so paint calls stay instant. */
    pacePaint?: boolean
}

export interface UseMCPServerOptions extends AppBoardRefs {
    /** The lifecycle effect re-keys on these. */
    agentServerEnabled: boolean
    registerWithClaudeCode: boolean
    /** Codex's config.toml table (default false). */
    registerWithCodex?: boolean
    mcpServerPort: number
    /** Terminal-node shells' demand: keeps the server up with the toggle off. */
    boardControlDemand?: boolean
}

export interface UsePaintRecallOptions {
    /** The board's current tool mode ("select" or a paint tool). */
    toolMode: string
    onActivateTool: (tool: ActiveTool) => void
    /** The active paint tool's remembered preset id. */
    activePresetId: string | undefined
    /** The paint color now. */
    getColor: () => { r: number; g: number; b: number }
    /** Set the paint color. */
    applyColor: (color: { r: number; g: number; b: number }) => void
    /** Load a preset into `tool`, or the active paint tool. */
    applyPreset: (presetId: string, tool?: BrushToolMode) => void
    /** Load an Omni Library brush into `tool`, or the active paint tool;
     *  false when the ref resolves to no brush (nothing was loaded, so no
     *  tool switch). */
    applyBrushAsset: (assetRef: AssetRef, snapshot?: BrushSlotSnapshot, tool?: BrushToolMode) => boolean
}

export interface UseUndoRedoGraphResetOptions {
    getGraph: () => Graph
    isAtSavePoint: () => boolean
    onGraphReset: (graph: Graph) => void
    onDirtySync: (isDirty: boolean) => void
    /** The board's log: a failed run's take-back of a graph step resets as
     *  an undo walk does. */
    log?: ActionLog
}

export interface UseUndoRedoGraphResetResult {
    /** `walk` returns whether the graph changed. */
    runUndoRedo: (walk: () => boolean) => void
}
