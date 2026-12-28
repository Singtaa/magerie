// MCP spec 2025-11-25.

import type { SheetEditResult, SheetOp } from "./sheetTypes"
import type { Graph, GraphNode, Connection, Port, PortType, VectorPathStyle } from "../graph-model"
import type { NodeCategory, ParameterSchema, PortDefinition } from "../nodes"
import type { GraphCommandBridge, NodeGraphAction, ButtonPressOutcome } from "../node-graph"
import type { PipelineState, Renderable, Renderer2DMetadata, VideoTransportHandle, WorkingScale } from "../pipeline"
import type { ImageArrayDesc } from "../image-array"
import type { FeedbackDesk } from "../feedback"
import type { MeshOp, MeshOpOutcome, MeshInfo, MeshElements, SceneInfo, SceneObjectRow, SceneOp, SceneOpResult } from "../magerie"
import type { Action, ActionLog } from "../actions"

export interface JSONRPCRequest {
    jsonrpc: "2.0"
    id: string | number
    method: string
    params?: Record<string, unknown>
}

export interface JSONRPCResponse {
    jsonrpc: "2.0"
    id: string | number
    result?: unknown
    error?: JSONRPCError
}

export interface JSONRPCNotification {
    jsonrpc: "2.0"
    method: string
    params?: Record<string, unknown>
}

export interface JSONRPCError {
    code: number
    message: string
    data?: unknown
}

export type JSONRPCMessage = JSONRPCRequest | JSONRPCResponse | JSONRPCNotification

export const PARSE_ERROR = -32700
export const INVALID_REQUEST = -32600
export const METHOD_NOT_FOUND = -32601
export const INVALID_PARAMS = -32602
export const INTERNAL_ERROR = -32603

export const MCP_PROTOCOL_VERSION = "2025-11-25"

/** The host in every URL Magerie publishes. An address, never `localhost`:
 *  macOS resolves `localhost` to ::1 first, and a client that follows it sends
 *  its bearer token to whatever owns [::1]:<port> (H1,
 *  docs/agent-access-research.md). Mirrored natively in App.cpp /
 *  MCPBindings.cpp. */
export const MCP_LOOPBACK_HOST = "127.0.0.1"

/** Latest first. Validates the MCP-Protocol-Version header; initialize echoes
 *  a client's requested version when it is listed. */
export const SUPPORTED_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"] as const

export interface ClientCapabilities {
    roots?: { listChanged?: boolean }
    sampling?: Record<string, unknown>
    elicitation?: Record<string, unknown>
}

export interface ServerCapabilities {
    tools?: { listChanged?: boolean }
    resources?: { subscribe?: boolean; listChanged?: boolean }
}

export interface InitializeParams {
    protocolVersion: string
    capabilities: ClientCapabilities
    clientInfo: { name: string; version?: string }
}

export interface InitializeResult {
    protocolVersion: string
    capabilities: ServerCapabilities
    serverInfo: { name: string; version: string }
    /** Folded into the model's context: how a newly connected agent finds its
     *  way around the board without a human briefing. */
    instructions?: string
}

export interface ToolDefinition {
    name: string
    title?: string
    description: string
    inputSchema: Record<string, unknown>
    outputSchema?: Record<string, unknown>
    annotations?: ToolAnnotations
}

export interface ToolAnnotations {
    title?: string
    readOnlyHint?: boolean
    destructiveHint?: boolean
    idempotentHint?: boolean
    openWorldHint?: boolean
}

export interface ToolCallParams {
    name: string
    arguments?: Record<string, unknown>
}

export interface TextContent {
    type: "text"
    text: string
}

export interface ImageContent {
    type: "image"
    data: string
    mimeType: string
}

export type ContentBlock = TextContent | ImageContent

export interface ToolCallResult {
    content: ContentBlock[]
    structuredContent?: Record<string, unknown>
    isError?: boolean
}

export interface ResourceDefinition {
    uri: string
    name: string
    description?: string
    mimeType?: string
}

export interface ResourceTemplate {
    uriTemplate: string
    name: string
    description?: string
    mimeType?: string
}

export interface ResourceContent {
    uri: string
    mimeType?: string
    text?: string
    blob?: string
}

/** Recover Document's two buttons (#1254). */
export type RecoveryChoice = "restore" | "dismiss"

/** Who made a call: the client's name and version from its initialize
 *  ("claude-code 2.1.4"), "magerie-cli" for the shell verb, and its session.
 *  The feedback card names the client; its pacing holds a session back. */
export interface MCPCaller {
    client?: string
    /** The agent session the call came in on (its Mcp-Session-Id). */
    session?: string
}

export interface ToolHandler {
    definition: ToolDefinition
    /** Changes the board or its document. Refused while the app asks the user
     *  something an agent must not act behind (MCPContext.getBlockingPrompt,
     *  #710); reads and the UI group still run. An explicit false says it
     *  leaves the board alone though it writes elsewhere (a file): it counts
     *  as no agent work, so no agent sign (#1499). */
    changesBoard?: boolean
    /** A Promise (awaited bakes) makes the transport defer the HTTP response
     *  until it resolves. */
    handle(args: Record<string, unknown>, context: MCPContext, call?: MCPCaller): ToolCallResult | Promise<ToolCallResult>
}

/** What the runtime file's app= / version= / pid= carry, for GET / and
 *  magerie://windows. */
export interface MagerieInstance {
    app: "Magerie"
    /** Null when the build carries no version. */
    version: string | null
    /** Null when the native binding is absent. */
    pid: number | null
    /** This board's id among its process's windows ("w1", "w2", ...), the
     *  window= line of the runtime file; null when the binding is absent. */
    windowId: string | null
    /** The file this process writes its native output (stderr) to: the
     *  session log (#1079, Windows), or the test log under --test. Null when
     *  it writes to a console or a launcher's redirect, or has no such file. */
    logPath: string | null
}

export interface ResourceHandler {
    resources?: ResourceDefinition[]
    /** Computed from live state (e.g. one graph resource per window) and
     *  merged into resources/list, so clients that never call
     *  resources/templates/list still discover them. */
    dynamicResources?(context: MCPContext): ResourceDefinition[]
    templates?: ResourceTemplate[]
    matches(uri: string): boolean
    read(uri: string, context: MCPContext): ResourceContent[]
    /** When NO handler matches `uri`, the URI the caller likely meant (agents
     *  guessed a query string for a subgraph). */
    hint?(uri: string): string | null
}

/** The app implements this; the server reads state and applies mutations
 *  through it, synchronously unless a signature says otherwise. */
export interface MCPContext {
    listWindows(): WindowInfo[]

    getActiveWindowId(): string | null

    /** The live placement area, or null for a headless or unmounted board. */
    getNodePlacementView?(windowId: string): NodePlacementView | null

    /**
     * `graphPath` is a chain of subgraph node ids from the root; omitted/empty
     * is the ROOT graph wherever the user has navigated (live subgraph edits
     * folded in). Null for an invalid path.
     */
    getGraph(windowId: string, graphPath?: string[]): GraphSnapshot | null

    /** Each node's id and label on one level (root = []), and nothing else:
     *  what naming a node by its label needs, without a snapshot. Null for
     *  an invalid window or path. */
    levelNodes(windowId: string, graphPath?: string[]): Array<{ id: string; label?: string }> | null

    /** The subgraph path the USER is inside (root = []). While non-empty,
     *  mutations targeting any other graph are blocked. */
    getUserGraphPath(windowId: string): string[]

    /** Searches the root graph first, then subgraph interiors; the snapshot's
     *  `graphPath` says where it was found. */
    getNodeSnapshot(windowId: string, nodeId: string): NodeSnapshot | null

    /**
     * Apply mutations to a STORED (non-live) subgraph interior while the user
     * is at the root: the live reducer runs on the loaded interior, which
     * commits back through the subgraph chain as ONE undoable setGraph. View
     * and async actions (setSelection, zoomToFit, triggerButton,
     * duplicateNodes) and layerAction are not supported here.
     */
    applyStoredGraphActions(
        windowId: string,
        graphPath: string[],
        actions: GraphMutationAction[]
    ): StoredActionRow[]

    /**
     * Apply one of graph_action's eleven graph verbs to the level the user is
     * viewing. graphVerbs.ts decides what the verb does, for this level and a
     * stored interior alike; this dispatches it.
     */
    applyGraphVerb(windowId: string, action: GraphVerbAction): GraphVerbRow

    /**
     * Duplicates the connections among them and any painted layer textures.
     * New ids in input order, or null when nothing was duplicated.
     */
    duplicateNodes(windowId: string, nodeIds: string[], offset?: { x: number; y: number }): string[] | null

    /** Unknown ids are dropped; empty clears. */
    setSelection(windowId: string, nodeIds: string[]): boolean

    /** An Image node's layer edit by the board's own LayerAction (layerAction.ts):
     *  the undo steps it made, or why it was refused. */
    imageLayerAction(windowId: string, nodeId: string, op: unknown): { ok: true; undoSteps: number } | { ok: false; error: string }

    /** The same codepath as the user clicking it. */
    triggerNodeButton(windowId: string, nodeId: string, buttonKey: string, args?: Record<string, unknown>): boolean

    /** triggerNodeButton, with what the press did when its handler says
     *  (ButtonPressOutcome): wrote, asks a person, or refused. */
    pressNodeButton(windowId: string, nodeId: string, buttonKey: string, args?: Record<string, unknown>): { triggered: boolean; outcome?: ButtonPressOutcome }

    /**
     * Resolves when the button's completion contract fires (a bake's param
     * write, or the pipeline back to idle), at once with
     * `noCompletionContract` for a button without one. Never rejects; on
     * timeout `timedOut` is set and the operation keeps running.
     */
    triggerNodeButtonAndWait(
        windowId: string,
        nodeId: string,
        buttonKey: string,
        timeoutMs: number,
        args?: Record<string, unknown>
    ): Promise<ButtonWaitResult>

    /** Omitted ids: the selection, else all nodes. False without a graph
     *  bridge. */
    frameNodes(windowId: string, nodeIds?: string[]): boolean

    /** A PNG of the board (mcp/pictureBoard.ts): every node framed, the
     *  nodes asked for, or the view as it is. Framing runs only headless. */
    pictureBoard(windowId: string, request: import("./pictureBoard").BoardPictureRequest): Promise<import("./pictureBoard").BoardPicture>

    /** A square PNG of a Mesh node's mesh from a named view or a camera
     *  (mcp/pictureMesh.ts). Null when the node is not a Mesh node: the
     *  caller pictures its output instead. */
    pictureMesh(windowId: string, nodeId: string, size: number, view?: unknown, look?: import("./pictureMesh").MeshPictureLook): import("./pictureMesh").MeshPicture | null

    /** A node's picture as straight RGBA8 (readNodePixels), for a
     *  script's pixels(): brought up to date first, read natively. */
    readPixels(windowId: string, nodeId: string, request: PixelsRequest): PixelsRead

    /**
     * Omitted portId: the first output port.
     * - image: dimensions and an optional base64 thumbnail.
     * - scalar: the value.
     * - renderer2d: rendered offscreen at the recipe's resolution and clock
     *   `time` (default 0).
     * - video: a descriptor summary plus, when a decoder exists, a frame
     *   thumbnail at `time`. The only Promise path.
     */
    getNodeOutput(
        windowId: string,
        nodeId: string,
        portId?: string,
        thumbnailSize?: number,
        time?: number,
        /** The picture's encoding: "jpeg" (default, read_output's glance) or
         *  "png" (lossless, the picture tool). */
        pictureFormat?: "jpeg" | "png"
    ): OutputSnapshot | null | Promise<OutputSnapshot | null>

    /**
     * The board's playback clock. `seek` / `step` resolve once the pipeline
     * has settled at the new time, and also pause + seek every live Video
     * Monitor session, so the board clock, monitor playheads and read_output
     * captures agree on t. Null for an unknown window; throws when the app
     * provided no transport surface.
     */
    transportAction(
        windowId: string,
        action: TransportToolAction,
        opts?: { time?: number; frames?: number; fps?: number }
    ): TransportSnapshot | null | Promise<TransportSnapshot | null>

    getPipelineState(windowId: string): PipelineSnapshot | null

    /** `fn` with the board's passes answering in place, as a read that
     *  leaves the board does (ExecutionContext.blockingAssetLoads): a
     *  script's own edits. A script never sees a later frame, so a node
     *  that answers a frame later (the Terrain, Color Palette) would stay
     *  working for the rest of the run. */
    inPlace?<T>(fn: () => T): T

    /**
     * Through the REAL brush pipeline pointer input drives (routing, lasso
     * masks, layer locks, dynamics, one undo entry per stroke), in CANVAS
     * PIXELS. endStroke drains every queued sample. Targets the level the user
     * is viewing.
     */
    paintStrokes(windowId: string, req: PaintRequest): PaintResult | Promise<PaintResult>

    /** Every filter is optional; none returns the full catalog. */
    searchNodes(
        query?: string,
        category?: string,
        inputType?: string,
        outputType?: string
    ): NodeCatalogEntry[]

    /** One step of the caller's own (own-steps undo); { refused } names why
     *  none ran when the next one cannot go alone. */
    undo(windowId: string): boolean | { refused: string }
    redo(windowId: string): boolean | { refused: string }
    /** The next undo and redo step's scope and label, or null when the app does not say. */
    peekHistory(windowId: string): { undo: { scope: string; label: string } | null; redo: { scope: string; label: string } | null } | null
    getUndoState(windowId: string): UndoSnapshot | null

    /** Copies the file into the document archive. The new nodeId, or null. */
    importImage(
        windowId: string,
        filePath: string,
        position?: { x: number; y: number },
        label?: string,
        /** "view" (no position): where the person is looking, clear of the
         *  other nodes, then selected, and the view moves only if it does not
         *  show the whole picture. */
        place?: "view",
        /** A node's id or label: right of it, level with its top, clear of
         *  the rest, then selected (the view moves only to show it). */
        beside?: string
    ): string | null

    /** A video onto the board, as importImage places a picture: "copy" a
     *  Video node holding the file (a `url` is downloaded first), "link" a
     *  Video Proxy on the file. The new node's id once it lands; rejects
     *  with why not. */
    importVideo(
        windowId: string,
        source: { filePath: string } | { url: string },
        how: "copy" | "link",
        position?: { x: number; y: number },
        label?: string,
        place?: "view",
        /** As importImage's. */
        beside?: string
    ): Promise<string>

    /** A sound onto the board, as importImage places a picture: an Audio
     *  node holding the file (a `url` is downloaded first); audio is never
     *  linked. The new node's id once it lands; rejects with why not. */
    importAudio(
        windowId: string,
        source: { filePath: string } | { url: string },
        position?: { x: number; y: number },
        label?: string,
        place?: "view",
        /** As importImage's. */
        beside?: string
    ): Promise<string>

    /** A .glb onto the board as one Scene node, as importImage places a
     *  picture: its objects, meshes and pictures held inside the node, read
     *  on a worker. The id once the scene is in; rejects with why not. */
    importModel(
        windowId: string,
        filePath: string,
        position?: { x: number; y: number },
        label?: string,
        place?: "view",
        beside?: string
    ): Promise<string>

    /** A .csv, .tsv or .xlsx onto the board as a Spreadsheet node holding its
     *  cells, as a drop makes one. Throws why not. */
    importTable(
        windowId: string,
        filePath: string,
        position?: { x: number; y: number },
        label?: string,
        place?: "view",
        beside?: string
    ): string

    /** A new Image node holding these pixels (straight RGBA, 4 bytes a
     *  pixel, row 0 the top), kept in the document as a dropped file is.
     *  The new node's id, or why not. */
    /** Several pictures of Mesh nodes as one PNG, a grid of labelled cells
     *  (mcp/pictureSheet.ts). `rows` holds each cell's node, view and look. */
    pictureSheet(windowId: string, request: import("./pictureSheet").SheetRequest): import("./pictureSheet").MeshSheet
    addPicture(
        windowId: string,
        width: number,
        height: number,
        rgba: Uint8Array,
        position?: { x: number; y: number },
        label?: string
    ): { nodeId: string } | { error: string }

    /** `error` is human-readable (no output, not an image, a folder that is
     *  not there, encoder unavailable, write failure). On success, the size
     *  written. */
    exportNodeOutput(
        windowId: string,
        nodeId: string,
        filePath: string,
        format?: string,
        quality?: number
    ): { success: boolean; error?: string; width?: number; height?: number }

    /**
     * The app's own save, no dialog. With `filePath` the window's document
     * becomes that file, as Save As does. Jailed like export_image (.mage
     * only); an existing file is replaced only when it is this document's own,
     * or with `replace`: a build script's own output (run_script's saveTo),
     * which the next run of the script writes again. No tool passes it.
     */
    saveDocument(windowId: string, filePath?: string, replace?: boolean): { success: boolean; filePath?: string; error?: string }

    /** A fresh untitled board in place. Refuses unsaved changes unless
     *  `discard`. */
    newDocument(windowId: string, discard: boolean): { success: boolean; error?: string }

    /** The board's name (the title bar pill), as the person renames it. */
    renameBoard(windowId: string, name: string): { success: boolean; name?: string; error?: string }

    /** The board's Working Size (pipeline/workingSize.ts), set as the person
     *  sets it in the board's popover when `size` is given ("Full", "Half",
     *  "Quarter", "Eighth"); answers the size it is at. */
    workingSize(windowId: string, size?: string): { success: boolean; size?: string; error?: string }

    /** A .mage from any readable path (jailed like import_images), in place.
     *  Refuses unsaved changes unless `discard`. */
    openDocument(windowId: string, filePath: string, discard: boolean): Promise<{ success: boolean; filePath?: string; error?: string }>

    /** A headless instance quits cleanly (docs/design/headless.md); a person's
     *  window refuses. Unsaved changes refuse unless `save` (to the
     *  document's own file) or `discard`. */
    quitApp(windowId: string, options: { save?: boolean; discard?: boolean }): { success: boolean; saved?: string; error?: string }

    /** Resolves once nothing that will change an output or a file is still
     *  working (the pipeline, a long job, a paint call), quiet for
     *  WAIT_QUIET_MS in a row, or at `timeoutMs` with what was still busy
     *  (mcp/waitIdle.ts). `errors`: the pipeline's node errors at the end. */
    waitIdle(windowId: string, timeoutMs: number): Promise<{ success: boolean; error?: string; result?: WaitIdleResult & { errors: Record<string, string>; waiting: Record<string, string[]> } }>
    /** The app has no window (a headless instance, docs/design/headless.md). */
    isHeadless(): boolean
    /** An agent session started this app: a headless one, or a window for
     *  the person to work in (`magerie start --window`). It may quit it and
     *  answer its dialogs. Absent (test contexts): isHeadless(). */
    agentOwned?(): boolean
    /** Called as an agent's tool call starts: every history step made until
     *  the returned function runs counts as the agent's (the changes tool's
     *  `by`). Absent (test contexts): nothing is told apart. */
    beginAgentCall?(): () => void
    /** The board's history, oldest first, each step marked undone (on the
     *  redo side) and by the agent or the person. Null without a document. */
    historySteps?(): HistoryStep[] | null
    /** The undos and redos made since step `since` landed (all those seen,
     *  without one), oldest first, of steps that landed before it. */
    historyFlips?(since: string): HistoryFlip[]
    /** Calls `listener` at each step, undo or redo from now on, with who
     *  made it; returns the unsubscribe. The changes tool's wait. */
    watchHistory?(listener: (by: "agent" | "person") => void): () => void
    /** The person's extensions, or null where none load (a background
     *  export's child, test refs): the extension_* tools. Absent: none. */
    extensions?(): MCPExtensions | null
    /** The feedback card, or null where nobody can answer it. Absent: none. */
    feedback?(): FeedbackDesk | null
    /** The root graph and its file: the library tool's In Document. Absent: none. */
    documentBoard?(): { graph: Graph; file: string | null }

    /** The title of a dialog the user must answer before an agent may change
     *  the board, or null. Recover Document after an unclean exit is one: its
     *  Restore replaces the board, so an edit made behind it is lost or mixed
     *  into the recovered one (#710). Absent: none. */
    getBlockingPrompt?(): string | null

    /** Answer Recover Document (#1254): only on a headless Magerie, whose
     *  crash check offers only its own kind's sessions, so the work is an
     *  agent's. A person's window refuses: a person answers it there. */
    answerRecovery(windowId: string, choice: RecoveryChoice): Promise<{ success: boolean; error?: string }>

    /** A Mesh node's mesh written as a binary glTF file (.glb) under the
     *  path policy. A read: the mesh does not change. */
    exportMesh(windowId: string, nodeId: string, filePath: string, thin?: number, attributes?: string[]): { success: true; filePath: string; bytes: number; vertices: number; triangles: number; textured: boolean; joints?: number; clips?: number; keys?: number; unweighted?: number } | { success: false; error: string }

    /** A Mesh node's ops (docs/design/3d-mesh.md 15), as one undo step. */
    editMesh(windowId: string, nodeId: string, ops: MeshOp[]): MeshEditResult

    /** A Scene node's ops (src/core/scene/SceneOps.h), as one undo step on
     *  the board the person sees (sceneTool.ts). */
    editScene(windowId: string, nodeId: string, ops: SceneOp[]): SceneEditResult
    /** A Spreadsheet node's cells written, as one undo step, or with no ops
     *  read (sheetTool.ts). */
    editSheet(windowId: string, nodeId: string, ops: SheetOp[]): SheetEditResult
    /** A Scene node's scene: its info and the dump's text; `full` adds every
     *  object as a row (sceneTool.ts). */
    readScene(windowId: string, nodeId: string, full?: boolean): SceneSnapshot | { error: string }

    /** A Mesh node's mesh; `full` adds every element. A node never shown
     *  reads as the Cube it starts as. */
    readMesh(windowId: string, nodeId: string, full?: boolean): MeshSnapshot | { error: string }
    /** The mesh's vertices in bulk, or its skin at a time of a clip
     *  (`pose` given; no clip is the rest pose), as plain number lists. */
    readMeshArrays(windowId: string, nodeId: string, pose?: { clip?: string; time?: number; frame?: number }): MeshNumbers | { error: string }
    /** The mesh's health (magerie.mesh.check), with a symmetry its unpaired vertices. */
    checkMesh(windowId: string, nodeId: string, symmetry?: "x" | "y" | "z", hidden?: boolean): import("../magerie").MeshCheck | { error: string }
    /** The rigged mesh through a skeleton template's stock poses: weight
     *  faults by number. `options.before`: another Mesh node holding the
     *  body as it was before a conform, posed through `map` (the conform's
     *  report.from), so each pose says which faults the conform added;
     *  `floor` and `hidden` as magerie.mesh.poseCheck's. `posesFrom`: the
     *  shipped template whose poses were used, when the one asked for (a
     *  raw op's carried template) has none. */
    /** A Mesh node's body put on a skeleton template for an agent
     *  (mesh/conformAgent.ts): the map shipped, given, read from a file or,
     *  with none, proposed and written to `writeMap`; a dry run conforms a
     *  copy. One undo step when it runs for real. */
    conformMesh(windowId: string, nodeId: string, request: ConformMeshRequest): import("../mesh").ConformAnswer
    retargetMesh(windowId: string, nodeId: string, profile: import("../magerie").MeshRetargetProfile & { sourceNode: string }, apply: boolean): import("../magerie").MeshRetargetReport | { error: string }
    checkMeshPoses(windowId: string, nodeId: string, templateId?: string, options?: { before?: string; map?: Record<string, string>; floor?: number; hidden?: boolean }): (import("../magerie").MeshPoseCheck & { posesFrom?: string }) | { error: string }
    /** A Mesh node's bake maps as numbers (mcp/bakeMaps.ts): each map asked
     *  for as a base64 of float32s, 4 a texel, row 0 the top. A read. */
    bakeMeshMaps(windowId: string, nodeId: string, request: import("./bakeMaps").BakeMapsRequest): import("./bakeMaps").BakeMapsAnswer

    on(event: "graphChanged", callback: (windowId: string) => void): () => void
    on(event: "pipelineChanged", callback: (windowId: string) => void): () => void
    on(event: "windowsChanged", callback: () => void): () => void
}

export interface WindowInfo {
    id: string
    documentName: string
    filePath: string | null
    isDirty: boolean
    isActive: boolean
    viewport: ViewportSnapshot
    /** Root = []. */
    userGraphPath: string[]
}

export interface ViewportSnapshot {
    /** Top-left, world space. */
    x: number
    y: number
    /** 1 = 100%. */
    scale: number
    /** Screen pixels. */
    width: number
    height: number
}

export interface GraphSnapshot {
    /** [] = root, else the subgraph node id chain. */
    graphPath: string[]
    /** Viewport, visibility and selection mean something only when true. */
    isUserLevel: boolean
    nodes: NodeSnapshot[]
    connections: ConnectionSnapshot[]
    viewport: ViewportSnapshot
    visibleNodeIds: string[]
    selectedNodeIds: string[]
}

export interface NodeSnapshot {
    id: string
    type: string
    label: string
    /** Set on getNodeSnapshot results: [] = root, else the subgraph chain. */
    graphPath?: string[]
    position: { x: number; y: number }
    dimensions: { width: number; height: number }
    params: Record<string, unknown>
    inputs: PortSnapshot[]
    outputs: PortSnapshot[]
    isHidden: boolean
    /** The node's export badge is on: the library and other documents see it.
     *  Left out when off. */
    exported?: true
    isSelected: boolean
    isInViewport: boolean
    /** JavaScript nodes: the error from the last run or draw (setup, onFrame,
     *  or a draw recipe). Cleared when a later run succeeds. */
    runtimeError?: string
    /** Frames: members are board annotations, not params, so this is the
     *  only place an agent finds the ids `keyframes.tracks` and `states` key
     *  by. */
    members?: FrameMemberSnapshot[]
}

/** Bounds are FRAME-LOCAL (board position minus the Frame's), the space
 *  keyframe pivots use; `center` is the pivot the app records on a member's
 *  first transform key. */
export interface FrameMemberSnapshot {
    id: string
    kind: "path" | "image" | "text"
    bounds: { x: number; y: number; width: number; height: number }
    center: { x: number; y: number }
    /** A path's stored paint ("none" = absent; no strokeDasharray = solid),
     *  what the style bar shows, so an agent can check a shape without a
     *  screenshot. */
    style?: VectorPathStyle
    /** A path's rest rotation, radians about its anchors' box centre; its
     *  `bounds` are where it draws, turn included. */
    rotation?: number
}

export interface PortSnapshot {
    id: string
    name: string
    type: PortType
    connected: boolean
}

export interface ConnectionSnapshot {
    id: string
    fromNodeId: string
    fromPortId: string
    toNodeId: string
    toPortId: string
}

/** What a script's pixels(node, options) asks for. */
export interface PixelsRequest {
    /** Output port id; the first output when left out. */
    portId?: string
    /** The longest side, never scaled up; a Mesh node's square side (default 1024). */
    size?: number
    /** A Mesh node only, as picture() takes them. */
    view?: unknown
    wire?: boolean
    checker?: boolean
    oversample?: number
    clip?: string
    /** A Mesh node's place in its clip, or a renderer2d recipe's clock, in seconds. */
    time?: number
    /** The most bytes the answer may hold: the run's room, when it has a cap. */
    maxBytes?: number
}

/** pixels() answered: straight RGBA, 4 bytes a pixel, row 0 the top. */
export type PixelsRead =
    | { ok: true; width: number; height: number; format: "rgba8"; colorSpace: "srgb"; data: ArrayBuffer }
    | { ok: false; error: string }

export interface OutputSnapshot {
    nodeId: string
    portId: string
    type: "image" | "number" | "vector2" | "vector3" | "vector4" | "color" | "text" | "renderer2d" | "video" | "imageArray" | "empty" | "error"
    value?: number
    text?: string
    /** 0-1. */
    color?: { r: number; g: number; b: number; a: number; hex: string }
    vector?: { x: number; y: number; z?: number; w?: number }
    /** `thumbnail` is base64 bytes in `thumbnailMime`. Also set for
     *  renderer2d (rendered offscreen at the requested time), so an agent sees
     *  a script's visual without a Renderer 2D node. */
    image?: { width: number; height: number; thumbnail?: string; thumbnailMime?: string }
    /** With a captured frame, `frameTime` is when it was decoded and `image`
     *  carries it. It is the topmost video clip's SOURCE frame: no
     *  multi-track compositing or clip transforms. */
    video?: {
        width: number
        height: number
        fps: number
        duration: number
        trackCount: number
        clipCount: number
        hasAudio: boolean
        frameTime?: number
    }
    /** A Flipbook's Frames port. With a picture, `image` is a contact sheet
     *  `columns` wide, row-major, of the first `shown` frames (at most 36). */
    imageArray?: {
        width: number
        height: number
        frameCount: number
        frames: Array<{ index: number; hold?: number }>
        columns?: number
        shown?: number
    }
    error?: string
}

export interface PipelineSnapshot {
    status: "idle" | "executing" | "error"
    nodeStates: Record<string, "clean" | "dirty" | "executing" | "error">
    /** By node id. */
    errors: Record<string, string>
    /** Nodes that gave nothing for want of an input, by node id: the input
     *  ports each lacks (#1402). Not an error. */
    waiting: Record<string, string[]>
}

export interface NodeCatalogEntry {
    type: string
    displayName: string
    description: string
    category: NodeCategory
    /** The family's label (NODE_FAMILIES), as the Omni menu shows it. */
    family?: string
    inputs: Array<{ id: string; name: string; type: PortType }>
    outputs: Array<{ id: string; name: string; type: PortType }>
    /** Schema params plus the definition's agentSurface params (custom-body
     *  nodes whose real params have no ParameterSchema). */
    parameters: Record<string, {
        type: string; label: string; description?: string; default?: unknown
        /** A select param's values, the only ones setParams and addNode take
         *  (label beside each). Absent on a select whose list the app
         *  fetches when shown (system fonts, Publish's sources). */
        options?: Array<{ value: string; label: string }>
    }>
    /** For graph_action triggerButton: agentSurface buttons plus button-type
     *  params. Absent when none. */
    buttons?: Array<{ key: string; label: string; description: string }>
}

export interface UndoSnapshot {
    canUndo: boolean
    canRedo: boolean
    /** The steps undo and redo can take, read from the board's own history.
     *  Absent when the board does not say: never a stand-in 0. */
    undoCount?: number
    redoCount?: number
}

/** convertToSubgraph / exportOpenPorts. */
export type SubgraphVerbResult =
    | { ok: true; ids: string[]; warnings: string[] }
    | { ok: false; error: string }

/** The verbs graphVerbs.ts decides, on the live level and a stored interior
 *  alike. */
export type GraphVerbAction = Extract<GraphMutationAction, {
    action: "addNode" | "removeNodes" | "moveNodes" | "setParams" | "addConnection" | "removeConnections"
        | "setHidden" | "setExported" | "renameNode" | "resizeNode" | "convertToSubgraph" | "exportOpenPorts"
}>

/** Before the batch gives it an index. */
export type GraphVerbRow = Omit<StoredActionRow, "index">

/** The same shape the live graph_action loop produces. */
/** The mesh tool's and the mesh resource's picture of a Mesh node. */
export interface MeshSnapshot extends Omit<MeshInfo, "revision" | "contentRevision" | "valid"> {
    nodeId: string
    /** A wired node its edits hold, with a new mesh on its Mesh input:
     *  the op {op:"takeInput"} takes it (#1449). Absent otherwise. */
    inputWaiting?: boolean
    elements?: MeshElements
}

/** MeshArrays or MeshPose as JSON: every typed array a list of numbers. */
export type MeshNumbers = Record<string, number[] | Record<string, number[]>>

export interface MeshEditResult {
    success: boolean
    error?: string
    /** Ops that ran, in order; on an error, the ones before it (still one step). */
    opsApplied: number
    /** 1 when the call made an undo step, 0 for selections alone. */
    undoSteps: number
    /** New element ids by kind, over every op. */
    made: { verts: number[]; edges: number[]; faces: number[] }
    /** Each op that ran, in order: its name, its label and the counts it
     *  reports (trisToQuads quads, symmetrize, snapSymmetry snapped and
     *  largest, pack, unwrap, select unpaired). */
    results: Omit<import("../magerie").MeshOpOutcome, "made" | "edit">[]
    /** The first Image node an import added for the file's pictures (none
     *  when its only look is a glow of one colour), and the first Material
     *  node that carries them into the Mesh node's material inputs. */
    picture?: string
    material?: string
    /** A conformSkeleton op's report: the fit, the joints left unplaced, the weights moved. */
    conform?: import("../magerie").MeshConformReport
    /** A checkBody op's report, and what its select picked. */
    checkBody?: import("../magerie").MeshCheckBodyReport
    selected?: import("../magerie").MeshOpOutcome["selected"]
    mesh?: MeshSnapshot
}

export interface StoredActionRow {
    index: number
    action: string
    success: boolean
    id?: string
    /** exportOpenPorts. */
    ids?: string[]
    /** convertToSubgraph / exportOpenPorts skips. */
    warnings?: string[]
    /** addNode: where the node is and how big, world px, after any move
     *  clear of the nodes already there. Place the next one from it. */
    rect?: { x: number; y: number; width: number; height: number }
    error?: string
    codeSync?: {
        error: string | null
        inputs: Array<{ id: string; name: string; type: string }>
        outputs: Array<{ id: string; name: string; type: string }>
    }
}

export interface ButtonWaitResult {
    /** False: unknown node or button; nothing ran. */
    triggered: boolean
    /** Fire-and-forget. */
    noCompletionContract?: boolean
    completed?: boolean
    /** The operation may still be running. */
    timedOut?: boolean
    elapsedMs?: number
    /** param-change contracts: the watched param's value after completion. */
    param?: { key: string; value: unknown }
    /** pipeline-idle contracts. */
    pipeline?: { status: string; errors: Record<string, string>; waiting: Record<string, string[]> }
    /** What the press did at once, when its handler says (then nothing is
     *  awaited; `completed` only when it wrote). */
    outcome?: ButtonPressOutcome
    /** JavaScript nodes: thrown by setup/onFrame. */
    runtimeError?: string
}

/** `status` is a pure read. */
export type TransportToolAction = "play" | "pause" | "seek" | "step" | "status"

/** Native monitor seeks are coalesced onto the engine tick, so a status read
 *  right after a seek may briefly lag the board time in `monitors`. */
export interface TransportSnapshot {
    isPlaying: boolean
    /** Seconds; what Time nodes sample during playback. */
    time: number
    /** soundFailure: why that session's sound stopped for good (absent while it can play, #1094);
     *  frameFailure: why its picture did (absent while it reads, #1476). */
    monitors: Array<{ nodeId: string; time: number; duration: number; playing: boolean; soundFailure?: string; frameFailure?: string }>
}

export interface PaintStrokePoint {
    /** Canvas pixels on the target texture (0..texW). */
    x: number
    /** 0..texH. */
    y: number
    /** 0-1, default 0.5. */
    pressure?: number
    tiltX?: number
    tiltY?: number
}

/** One op, applied in order:
 *  - polyline stroke: `points`
 *  - polygon fill: `points` (a CLOSED polygon) + `fill: true`, expanded to an
 *    outline + scan-line strokes; a convex shape is ONE undo entry
 *  - flood fill: `flood: {x, y}`, the Color Drop from a canvas-pixel seed
 *    (needs a color; one undo entry)
 *  Per-op tool/size/color/opacity/spacing override the call-level values. */
export interface PaintStroke {
    points?: PaintStrokePoint[]
    fill?: boolean
    flood?: { x: number; y: number }
    /** flood only: barrier threshold 0-1 (default 0.15; higher crosses softer edges). */
    threshold?: number
    tool?: "brush" | "eraser" | "smudge"
    size?: number
    color?: string
    opacity?: number
    spacing?: number
}

export interface PaintRequest {
    nodeId: string
    /** Default brush. */
    tool?: "brush" | "eraser" | "smudge"
    /** Radius in CANVAS PIXELS. Default brush 12, eraser/smudge 30. */
    size?: number
    /** "#rrggbb". Ignored by eraser/smudge. */
    color?: string
    /** 0-1. Default brush/eraser 1, smudge 0.1. */
    opacity?: number
    /** Fraction of brush diameter. Default 0.15. */
    spacing?: number
    /** Each is one undo entry. Required unless `strokesFile`. */
    strokes?: PaintStroke[]
    /** Absolute path to a .json holding the strokes (an array, or an object
     *  with a `strokes` array), read through the import path jail. Exclusive
     *  with `strokes`. */
    strokesFile?: string
    /** Max thumbnail dimension (default 256; 0 skips). */
    thumbnailSize?: number
    /** "live" (default in the running app): strokes draw over frames at
     *  `speed` and the call resolves after the last one. "instant": one frame.
     *  Tests and headless runs are always instant. */
    pace?: "live" | "instant"
    /** Canvas px per second along the path (default 1200). */
    speed?: number
    /** Flipbook only: "new" adds a blank frame after the active one and paints
     *  it; an index (0-based) switches to that frame. Omitted: the active
     *  frame. */
    frame?: number | "new"
}

export interface PaintResult {
    ok: boolean
    error?: string
    strokes?: number
    points?: number
    /** Can differ from `strokes` (fill expansion, floods); feed to undo_redo
     *  `steps` to revert cleanly. */
    undoEntries?: number
    /** The request's coordinate space. */
    texW?: number
    texH?: number
    /** The LIVE composite that was painted, which the thumbnail encodes: the
     *  first stroke on a node creates a session composite the cached pipeline
     *  output doesn't reference yet. */
    textureId?: string
    thumbnail?: string
    thumbnailMime?: string
    paced?: boolean
    /** A user pointer-down stopped a paced call: the stroke in flight landed
     *  where it was, the rest never started. */
    interrupted?: boolean
    /** Paced calls: strokes that landed (a stroke cut short counts). */
    landed?: number
    /** Paced calls: wall time from the first dab to the result. */
    durationMs?: number
    /** Flipbook calls: the frame painted, the count after, and whether the
     *  call added it (then one undo entry is the new frame). */
    frame?: { index: number; count: number; added: boolean }
}

export type GraphMutationAction =
    | { action: "addNode"; type: string; position?: { x: number; y: number }; params?: Record<string, unknown>; label?: string }
    | { action: "removeNodes"; nodeIds: string[] }
    | { action: "moveNodes"; positions: Array<{ nodeId: string; x: number; y: number }> }
    | { action: "setParams"; nodeId: string; params: Record<string, unknown> }
    | { action: "addConnection"; fromNode: string; fromPort: string; toNode: string; toPort: string }
    | { action: "removeConnections"; connectionIds: string[] }
    | { action: "setHidden"; nodeIds: string[]; hidden: boolean }
    | { action: "setExported"; nodeIds: string[]; exported: boolean }
    | { action: "triggerButton"; nodeId: string; buttonKey: string; awaitCompletion?: boolean; timeoutSec?: number; args?: Record<string, unknown> }
    | { action: "zoomToFit"; nodeIds?: string[] }
    | { action: "renameNode"; nodeId: string; label: string }
    | { action: "resizeNode"; nodeId: string; width: number; height: number }
    | { action: "duplicateNodes"; nodeIds: string[]; offset?: { x: number; y: number } }
    | { action: "setSelection"; nodeIds: string[] }
    | { action: "layerAction"; nodeId: string; op: Record<string, unknown> }
    | { action: "convertToSubgraph"; nodeIds: string[] }
    | { action: "exportOpenPorts"; nodeIds: string[] }

export interface MCPServerOptions {
    name?: string
    version?: string
    /** Returned as `instructions` on initialize; a function is asked at each one. */
    instructions?: string | (() => string)
    onPushSSE?: (data: string) => void
    /** Notifications go over SSE only: with no stream open they are dropped
     *  (the client re-reads resources), never piggybacked onto POST responses
     *  (the spec at `MCP_PROTOCOL_VERSION` forbids batch arrays). */
    hasSSEClients?: () => boolean
}

export interface MCPTransportOptions {
    port: number
    context: MCPContext
}

export interface ClaudeRegistrationStatus {
    state: "idle" | "registering" | "registered" | "cli-not-found" | "failed"
        | "removing" | "removed" | "remove-failed"
    /** Human-readable detail for the Settings status row (CLI stderr tail). */
    detail?: string
    cliPath?: string
    /** The port the registration points at. */
    port?: number
}

/** Magerie's table in Codex's config.toml (codexConnection). "connected":
 *  the table says this port (written now, or already); "no-codex": no Codex
 *  folder; "unparseable": config.toml is not TOML; "foreign": a magerie entry
 *  Magerie did not write. Nothing is written in the last four. */
export interface CodexConnectionStatus {
    state: "idle" | "writing" | "connected" | "removing" | "removed"
        | "no-codex" | "unparseable" | "foreign" | "failed"
    /** In words: the parse error, the foreign entry, the missing folder. */
    detail?: string
    /** config.toml. */
    path?: string
    /** The port the table points at. */
    port?: number
}

/** What a path is asked for (pathPolicy access): a file to open, a
 *  folder to list, a file to write. */
export type AccessMode = "read" | "list" | "write"

/** Who asks for a path (pathPolicy access, design v2): an agent's own tool
 *  (the forbidden places only), a build script (it opens files only in its
 *  own folder), or an extension (its own folder, and
 *  writes only where the person allowed). */
export type PathCaller =
    | { kind: "agent" }
    | { kind: "run"; dir: string | null }
    | {
        kind: "extension"
        /** Its name, as the person sees it. */
        name: string
        dir: string
        /** The run's own staging folder, a real path, while it has one. */
        staging: string | null
        /** Whether the person allowed this real path for this use. */
        granted(path: string, mode: AccessMode): boolean
        /** The first folder a write was refused for: the one to ask about. */
        asked: string | null
    }

/** What a file a save makes holds, by its ending (pathPolicy's table). */
export type SavedKind = "picture" | "video" | "text" | "model" | "board"

/** What a path's use takes beside its mode: `extensions` replaces the
 *  picture list; `replaces`, the kind of .json file a write may replace. */
export interface AccessOptions {
    extensions?: readonly string[]
    replaces?: "lottie" | "skeletonMap" | "text"
}

export interface PathPolicyResult {
    ok: boolean
    /** Canonical (symlink-resolved) form the decision was made against, for
     *  diagnostics; the caller still operates on its original path (same
     *  inode). Present when ok. */
    path?: string
    /** Human-readable rejection reason. Present when !ok. */
    error?: string
    /** An extension's write outside the person's grants: the folder to ask them for. */
    askFolder?: string
}

/** What an extension_* tool answers: a short text for a shell, and the
 *  same as data. */
export interface MCPExtensionAnswer {
    ok: boolean
    text: string
    data: Record<string, unknown>
}

/** The App's extensions as an agent reaches them (docs/develop-your-own-tool.md
 *  Part 8): `magerie extension new | list | check | run`. The extensions
 *  module answers (extensions/agent.ts); this module only asks. */
export interface MCPExtensions {
    /** Each extension: loaded or broken with the reason, its commands, and a
     *  default key someone else holds. */
    list(): MCPExtensionAnswer
    /** Reads the folder `id` afresh in a throwaway runtime, registering
     *  nothing: the same reasons a load gives, and the warnings. */
    check(id: string): MCPExtensionAnswer
    /** A starter folder `id`: extension.json, a working extension.js, a README. */
    create(id: string): MCPExtensionAnswer
    /** Runs a command as its key does, answered and never carded. A text
     *  given for a number or switch arg is read as one ("4", "true"). A run
     *  that asked the person for a folder answers once they do, or after a
     *  while: Don't Allow in words, Allow with the run it started again. */
    run(commandId: string, args: Record<string, unknown>): MCPExtensionAnswer | Promise<MCPExtensionAnswer>
}

export interface NodePlacementRect {
    x: number
    y: number
    width: number
    height: number
}

export interface NodePlacementView {
    /** View and UI obstructions, in the current board level's world coordinates. */
    view: NodePlacementRect
    obstacles: readonly NodePlacementRect[]
}

export interface MCPAppRefs {
    /** What the user is VIEWING (root, or a subgraph interior);
     *  dispatchAction operates on it. */
    getGraph: () => Graph
    /** Root = []. Absent (test refs): root. */
    getUserGraphPath?: () => string[]
    /** Root with live subgraph edits folded in (reconstructRootGraph).
     *  Absent: getGraph() IS root. */
    getRootGraph?: () => Graph
    getDocumentName: () => string
    getFilePath: () => string | null
    getIsDirty: () => boolean
    dispatchAction: (action: NodeGraphAction) => void
    /** Set by NodeGraph via onBridgeReady. */
    getBridge: () => GraphCommandBridge | null
    getNodePlacementView?: () => NodePlacementView | null
    /** embedFileToHandle on the live handle: an imported image becomes an
     *  `assets/<id>`, exactly like a drop. Absent: the import keeps the file's
     *  path, the drop's own fallback without a document. */
    embedFile?: (externalPath: string) => string | null
    /** embedFile on a worker, a chunk at a time (embedFileAsync): how a
     *  video is copied in. Absent: a video can only be linked. */
    embedFileAsync?: (externalPath: string) => Promise<string | null>
    /** The open document's asset reader, to size an embedded image. */
    readAsset?: (ref: string) => ArrayBuffer | null
    pipeline: {
        getNodeOutput: (nodeId: string, portId?: string) => unknown | null
        /** A node inside a Subgraph below the level shown, as the board's own
         *  pass made it; `path` runs from the level shown (the pipeline's
         *  root) down to the wrapper whose inside holds it (#874). */
        getInteriorOutput?: (path: readonly string[], nodeId: string, portId?: string) => unknown | null
        execute: () => void
        /** While on, a pass decodes embedded pictures on this thread, so a
         *  node answers in the pass a tool call waits on. Absent: test refs. */
        setBlockingAssetLoads?: (on: boolean) => void
        /** The graph's Working Size (pipeline/workingSize.ts): an export
         *  switches to Full for its pass. Absent: test refs, always Full. */
        getWorkingScale?: () => number
        setWorkingScale?: (scale: number) => void
        /** Via the platform encoder. False when the write fails or there is no
         *  encoder; absent (test refs): exportNodeOutput reports it unavailable. */
        exportTexture?: (textureId: string, filePath: string, format: string, quality: number) => boolean
        /** Longest edge to `maxSize`, as base64 JPEG; undefined without an
         *  encoder. */
        encodeThumbnail?: (textureId: string, width: number, height: number, maxSize: number, format?: "jpeg" | "png") => { base64: string; mime: string } | undefined
        /** A renderer2d recipe into a fresh offscreen texture at its declared
         *  resolution and clock time; the caller releases it. Absent: read_output
         *  reports the bare type. */
        renderRecipe?: (renderable: Renderable, metadata: Renderer2DMetadata | undefined, time: number) => { textureId: string; width: number; height: number } | undefined
        /** Release a texture returned by `renderRecipe` or `composeFrameSheet`. */
        releaseTexture?: (textureId: string) => void
        /** An image array's frames as one grid texture the caller releases:
         *  read_output's picture of an `imageArray` port. Absent: the summary alone. */
        composeFrameSheet?: (desc: ImageArrayDesc, cell: number) => { textureId: string; width: number; height: number; columns: number; rows: number; shown: number } | null
        getState?: () => PipelineState
        /** The native scheduler's own work (the handle's getActivity). Absent
         *  (test refs): only executing nodes count as busy. */
        getActivity?: () => { scheduled: boolean; running: boolean }
        /** Nodes a transient-read retry will re-run soon (#936). Absent: none. */
        getRetryingNodes?: () => string[]
        /** Clean nodes that gave nothing for want of an input: the ports each
         *  waits for (#1402). Absent: none. */
        getWaiting?: () => Map<string, string[]>
        onStateChange?: (callback: () => void) => () => void
        /** One frame of a video SOURCE FILE at timeSec (longest edge to maxDim),
         *  into a texture the caller releases. Undefined on failure or without a
         *  video engine; absent: no frame. */
        decodeVideoFrame?: (sourcePath: string, timeSec: number, maxDim: number) => Promise<{ textureId: string; width: number; height: number } | undefined>
    }
    /**
     * Absent (test refs): the transport tool fails loudly. `play` must run the
     * production togglePlayback path (arm JavaScript onFrame nodes, then start
     * the loop); `seek` applies to a PAUSED clock and resolves once the pipeline
     * has settled at t (usePipeline.seekTime, which raises the playing signal so
     * Time nodes sample context.time).
     */
    transport?: {
        isPlaying: () => boolean
        getTime: () => number
        play: () => void
        pause: () => void
        seek: (t: number) => Promise<void> | void
        /** For the seek fan-out. */
        monitors?: () => Array<{ nodeId: string; handle: VideoTransportHandle }>
    }
    /** The board's Cmd+Z and Cmd+Shift+Z: own-steps undo and redo, whose
     *  outcome a board that has it returns. */
    /** A boolean or nothing from a board without own-steps undo. */
    undo: () => void | boolean | OwnStepOutcome
    redo: () => void | boolean | OwnStepOutcome
    /** The step undo and redo would take next: its scope ("graph",
     *  "node:<id>") and label. Absent: undo_redo cannot keep to one node. */
    peekHistory?: () => { undo: { scope: string; label: string } | null; redo: { scope: string; label: string } | null }
    getCanUndo: () => boolean
    getCanRedo: () => boolean
    /** How many steps undo and redo can take. Absent: undo_redo leaves the
     *  counts out of its answer. */
    getUndoCounts?: () => { undoCount: number; redoCount: number } | null
    /** Paced painting: run `cb` on the next display frame. Absent (tests,
     *  headless): every paint call is instant and deterministic. */
    schedulePaintFrame?: (cb: () => void) => void
    /** The user is mid-gesture anywhere in the window; a paced call yields. */
    isUserPointerActive?: () => boolean
    /** useDocumentSave.saveToPath, quiet: a failure comes back instead of an
     *  alert. Absent: save_document reports saving unavailable. */
    saveDocument?: (filePath: string) => { ok: true } | { ok: false; error: string }
    /** A fresh board, no dirty gate (the context asked). Absent:
     *  new_document reports it unavailable. */
    newDocument?: () => void
    /** The title bar pill's rename: the board's name, which `magerie
     *  --target <name>` finds the window by. Absent: rename_board reports it
     *  unavailable. */
    renameBoard?: (name: string) => void
    /** The board popover's Working Size. Absent: working_size reports it
     *  unavailable. */
    workingSize?: { get: () => WorkingScale; set: (scale: WorkingScale) => void }
    /** Open `path` in place, no dirty gate and no alert: a failure comes
     *  back. Absent: open_document reports it unavailable. */
    openDocument?: (path: string) => Promise<{ ok: true } | { ok: false; error: string }>
    /** magerie.window.isHeadless: the app with no window. Absent: false. */
    isHeadless?: () => boolean
    /** magerie.window.isAgentWindow: a window an agent session started
     *  (--agent-window). Absent: false. */
    isAgentWindow?: () => boolean
    /** The document's history log (app/ActionLog), for the changes tool.
     *  Absent or null: no history. */
    history?: () => MCPHistoryLog | null
    /** magerie.window.quitApp: true when a headless instance or an agent
     *  window is quitting. quit_app calls it only on one of those. */
    quitApp?: () => boolean
    /** magerie.power.longJobs: exports, renders, proxies and add-on downloads
     *  running now, by kind. Absent (test refs): none. */
    longJobs?: () => Array<{ kind: string; count: number }>
    /** MCPContext.getBlockingPrompt. Absent (test refs): none. */
    getBlockingPrompt?: () => string | null
    /** The open dialog's answer, as its buttons give it: Restore or Dismiss
     *  (#1254). Absent: recover_document reports it unavailable. */
    answerBlockingPrompt?: (choice: RecoveryChoice) => Promise<void>
    /** Runs a Mesh node's ops as one step in the document's undo log
     *  (node-graph meshStep). Absent: the mesh tool reports it unavailable. */
    meshOps?: (nodeId: string, ops: MeshOp[]) => { applied: MeshOpOutcome[]; error?: string }
    /** Runs a Scene node's ops as one step in the document's undo log
     *  (scene-editor sceneOpsWithResults, the editor's own path). Absent:
     *  the scene tool reports it unavailable. */
    sceneOps?: (nodeId: string, ops: SceneOp[]) => { results: SceneOpResult[]; stepped: boolean } | { error: string; index?: number }
    /** Runs `change` on a Spreadsheet node's workbook as one step in the
     *  document's undo log (spreadsheet commitSheetChange): the engine steps
     *  it made. Absent: the sheet tool reports it unavailable. */
    sheetStep?: (nodeId: string, label: string, change: (sheetId: string) => number) => void
    /** Hide (true) or show the board's chrome, as Hide UI does; returns
     *  whether it was hidden before. A headless board picture hides it.
     *  Absent (test refs): the chrome stays. */
    setBoardChromeHidden?: (hidden: boolean) => boolean
    /** The App's extensions (app/ExtensionsBridge.tsx). Absent, or null:
     *  none load here. */
    extensions?: () => MCPExtensions | null
    /** The feedback card (app/FeedbackBridge.tsx). Absent, or null: the
     *  feedback tool reports it unavailable. */
    feedback?: () => FeedbackDesk | null
}

/** What the scene tool answers (sceneTool.ts). */
export type SceneEditResult =
    | { success: true; opsApplied: number; undoSteps: 0 | 1; results: SceneOpResult[]; scene: SceneSnapshot }
    | { success: false; error: string; opsApplied: 0; undoSteps: 0; failedOp?: number }

/** A Scene node's scene as the Scene resource reads it (sceneTool.ts). */
export interface SceneSnapshot {
    nodeId: string
    info: SceneInfo | null
    /** magerie.scene.dump: the scene as text, an object a line. */
    dump: string
    objects?: SceneObjectRow[]
}

/** What the changes tool reads of the history log (app/ActionLog). */
/** Own-steps undo or redo (ownSteps.ts): the step it ran, or why none did.
 *  null: it walked the shared history as it always has (no agent yet). */
export type OwnStepOutcome = { ran: string } | { refused: string } | null

/** One own-steps undo, for its redo. "cursor": it walked the history back
 *  (the step was on top). "out": taken back out of turn, by `takesBackKey`'s
 *  step (a graph step) and `held`, the node steps it took out of the log. */
export type OwnRedoEntry =
    | { kind: "cursor"; key: string; label: string; scope: string }
    | { kind: "out"; label: string; scope: string; keys: readonly string[]; takesBackKey?: string; held: Action[]; at: number; level: readonly string[] }

/** What own-steps undo needs of the board. */
export interface OwnStepBoard {
    log: ActionLog
    /** The shared walk, as Cmd+Z always took it (levels, graph reset). */
    walk: (direction: "undo" | "redo") => void
    /** The board on screen. */
    getGraph: () => Graph
    getLevel: () => readonly string[]
    /** Goes to a level; false when it is gone. */
    goToLevel: (level: readonly string[]) => boolean
    /** Lands `graph` as one history step named `label`. */
    commitGraph: (graph: Graph, label: string) => void
    /** After a node step went back out of turn: dirty state and the board. */
    refresh: () => void
}

export interface MCPHistoryLog {
    /** Every step it holds, oldest first. */
    getActions(): ReadonlyArray<{ id: string; scope: string; kind: string; label: string; timestamp: number; retainedGraphs?: readonly unknown[] }>
    /** How many of them are done; the rest are undone (redo). */
    getCursor(): number
    /** Each step once it lands; returns the unsubscribe. */
    onAfterAppend(listener: (action: { id: string }) => void): () => void
    /** The log's events: an undo or redo walk is "undone" / "redone" per
     *  action. Absent: undo and redo are not followed. */
    subscribe?(listener: (event: { type: string; action?: { id: string; label: string } }) => void): () => void
}

/** One row of what a graph step changed (the changes tool, mcp/graphDiff.ts):
 *  a node's field with its old and new value, a node added or removed
 *  (field "added" / "removed", no values), a wire (field "wire", the wire on
 *  the side it exists), or the annotations (no values). A large value is
 *  named by its kind and size. */
export interface StepChange {
    node?: string
    type?: string
    name?: string
    /** The Subgraph levels the node sits in, outermost first (graph_action's graphPath). */
    graphPath?: string[]
    field: string
    old?: unknown
    new?: unknown
}

/** An undo or a redo of a step, by whoever pressed it (MCPContext.historyFlips). */
export interface HistoryFlip {
    id: string
    label: string
    /** Undone by it (true) or redone (false). */
    undone: boolean
    by: "agent" | "person"
    /** Unix ms. */
    at: number
}

/** One step of the board's history (MCPContext.historySteps). */
export interface HistoryStep {
    id: string
    /** "graph", or "node:<id>" for a node's own (a mesh edit, a stroke). */
    scope: string
    kind: string
    label: string
    /** Unix ms. */
    at: number
    /** Undone: on the redo side now. */
    undone: boolean
    by: "agent" | "person"
    /** A graph step's before and after graphs (its undo snapshots). */
    graphs?: readonly unknown[]
}

/** MCPContext.waitIdle's wait (mcp/waitIdle.ts). */
export interface WaitIdleResult {
    idle: boolean
    waitedMs: number
    /** Everything seen busy during the wait, first seen first. */
    waitedOn: string[]
    /** What was still busy when the wait gave up; empty when idle. */
    stillBusy: string[]
}


/** conform_skeleton's arguments, as the context takes them. */
export interface ConformMeshRequest {
    /** A shipped template's id (default "humanoid"). */
    template?: string
    /** A template file of one's own (absolute path), over `template`. */
    templateFile?: string
    /** A shipped map's id, or the map itself ({ joints, keep?, prefix? }). */
    map?: string | { joints: Record<string, import("../magerie").MeshMapEntry>; keep?: import("../magerie").MeshSkeletonMap["keep"]; prefix?: string }
    /** A map file (absolute path), over `map`. */
    mapFile?: string
    /** No map: where the proposed one is written (absolute path, .json). */
    writeMap?: string
    dryRun?: boolean
    symmetric?: boolean
    matchRest?: boolean
    dropClips?: boolean
}

/** Where in a build script's files a frame points. */
export interface ScriptWhere { file: string; line: number; column: number }

/** One sandboxed run: what run_script does with a tool call's arguments,
 *  and what an extension's load and run do (js/src/extensions). */
export interface SandboxSpec {
    source: string
    /** The file name its errors carry. */
    name: string
    /** The undo step a run that changed the board makes. */
    undoLabel: string
    /** The folder relative paths, imports and readFile are from; null: none. */
    dir: string | null
    /** What the script sees as `args`. */
    args: unknown[]
    timeoutMs: number
    maxCalls: number
    windowId: string
    /** Save the board here when the script has finished. */
    saveTo?: string | null
    /** The error a run past `timeoutMs` fails with. */
    pastTime: string
    /** The error a run past `maxCalls` fails with. */
    pastCalls: (max: number) => string
    /** A runtime of its own, capped at this many bytes (magerie.script.run). */
    memoryLimitBytes?: number
    /** The error a run past the cap fails with. */
    pastMemory?: string
    /** JS text in place of SCRIPT_PRELUDE: `(host) => runner`. */
    prelude?: string
    /** Merged into the prelude's start answer. */
    start?: Record<string, unknown>
    /** Evaluate as an ES module, whatever its lines say. */
    module?: boolean
    /** The tools it may call; default every tool a build script reaches.
     *  An empty list: none (an extension's setup). */
    tools?: readonly string[]
    /** Why it may not call this tool with these arguments, or null. */
    refuseCall?: (tool: string, args: Record<string, unknown>) => string | null
    /** Run with no board (ctx null): every board call fails with this. */
    noBoard?: string
    /** An extension's load or run: every path goes by access() as this
     *  extension's (its own folder; writes only where the person allowed),
     *  and each write is made only when the run succeeds, so a refused write
     *  leaves no file behind. A write outside the grants stops the run, even
     *  caught, and the outcome names its folder. Absent: a build script,
     *  whose writes are made at each call. */
    extension?: {
        name: string
        granted(path: string, mode: AccessMode): boolean
    }
}

export interface SandboxOutcome {
    success: boolean
    name: string
    /** What the script returned (null for nothing). */
    value?: unknown
    nodes: Array<{ id: string; type: string; name?: string }>
    meshes?: Array<Record<string, unknown>>
    files: string[]
    /** The files among them that replaced one there, an extension's run's:
     *  the old one went to the Trash first. */
    replaced?: string[]
    pictures: Array<Record<string, unknown>>
    /** The pictures' images, in order: content blocks for a tool's answer. */
    images: ContentBlock[]
    console: Array<{ level: string; text: string }>
    calls: number
    ms: number
    undoSteps: number
    /** With memoryLimitBytes: the most its runtime held, and what it left. */
    peakBytes?: number
    leftBytes?: number
    error?: { message: string; where?: ScriptWhere; refused?: { tool: string; args: unknown } }
    /** An extension's run that stopped at a write outside the person's
     *  grants: the folder to ask them for. */
    needsFolder?: string
}
