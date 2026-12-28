// Magerie Document Format Types
// Schema for .mage SQLite documents containing node graphs and assets
// (BlobStore in src/core/storage/ holds the bytes; this file types the
// manifest JSON that lives alongside.)

import type { Port, Connection, Annotations } from "../graph-model"
import type { NodeParamsMap, NodeType } from "./nodeParams"
import type { Selection } from "../graph-model"
import type { AssetRef } from "../assets"
import type { BlobStoreHandle } from "../magerie"
import type { MageGraph } from "./mage-format/types"
import type { MutableRefObject } from "react"

// Tool Mode

/**
 * Tool mode for the workspace.
 * - "select": Default mode for node selection, dragging, connections
 * - "brush": Painting mode for drawing on Image nodes
 * - "eraser": Painting mode that composites with destination-out.
 *   Shares the stroke pipeline with "brush" but uses its own size/opacity.
 * - "smudge": Painting mode that smears existing pixels along the stroke.
 *   Each dab reads the canvas at the previous dab's position and blends
 *   the sampled color into the canvas at the current position. Shares the
 *   brush slot row with brush/eraser but keeps its own settings + preset.
 */
/** A recently opened document entry. Settings persists the list
 *  (AppSettings.recentDocuments); useDocumentLifecycle keeps it. */
export interface RecentDocument {
    /** Full file path */
    path: string
    /** Display name (e.g., "MyProject") */
    name: string
    /** Timestamp of last open/save (ms since epoch) */
    lastOpened: number
}

export type ToolMode = "select" | "brush" | "eraser" | "smudge" | "clone" | "heal" | "spot"

/**
 * Unified workspace tool selection. Exactly one is active at a time.
 *
 * - "pointer": default cursor — node selection, drag, connections
 * - "brush" | "smudge" | "eraser" | "clone" | "heal" | "spot": paint tools
 *   (paint panel shows on left; the list is BRUSH_TOOL_MODES in toolMode.ts)
 * - "pen" | "laser" | "lasso": design tools
 * - "path": vector authoring tool (draws editable cubic-bezier paths, #350)
 *
 * Note: Transform is a sub-state of the Lasso tool (entered via the lasso
 * toolbar's Transform button or Cmd+T when a selection exists), not a
 * separate top-level tool. Transform requires an active lasso selection.
 *
 * Derived legacy views passed into NodeGraph:
 *   toolMode          — the paint tool when painting, else "select"
 *   activeDesignTool  — "pen"/"laser-pointer"/"lasso"/"pointer" when not
 *                       painting; null while a paint tool is active
 */
export type ActiveTool =
    | "pointer"
    | "brush"
    | "smudge"
    | "clone"
    | "heal"
    | "spot"
    | "eraser"
    | "pen"
    | "laser"
    | "lasso"
    | "path"
    | "rect"
    | "ellipse"
    | "polygon"
    | "star"
    | "pen-path"
    | "line"
    | "arrow"
    | "text"

// Schema Versioning

export type SchemaVersion = `${number}.${number}.${number}`

export const CURRENT_SCHEMA_VERSION: SchemaVersion = "2.11.0"

// Document Metadata

export interface DocumentMeta {
    /** Document display name */
    name: string
    /** Optional author name */
    author: string | null
    /** ISO 8601 timestamp */
    createdAt: string
    /** ISO 8601 timestamp */
    modifiedAt: string
    /** Optional description */
    description?: string
    /** Custom tags for organization */
    tags?: string[]
    /** Every dropped picture is stored once (store-once).
     *  Set by the person's save that compacted a document saved before it:
     *  an unpainted layer and a recording's first frame that decode to
     *  exactly the picture became more names for its blob. Absent (an
     *  older file, a new board, a recovered archive): the next save runs
     *  that check, once. Optional and additive, so no schema bump. */
    picturesStoredOnce?: boolean
}

// Document Node (extends GraphNode with typed params)

export interface DocumentNode<T extends NodeType = NodeType> {
    /** Globally unique node identifier (UUID v4). Stable across save/load and import. */
    id: string
    /** Node type - determines params shape */
    type: T
    /** World-space X position */
    x: number
    /** World-space Y position */
    y: number
    /** Display label */
    label: string
    /** Input ports */
    inputs: Port[]
    /** Output ports */
    outputs: Port[]
    /** Type-specific parameters */
    params: NodeParamsMap[T]
    /** Optional: collapsed state in UI */
    collapsed?: boolean
    /** Optional: custom color override */
    color?: string
    /** Optional: custom width (world space) */
    width?: number
    /** Optional: custom height (world space) */
    height?: number
    /** Optional: rotation in radians (default 0) */
    rotation?: number
    /** Params schema version (for per-node-type migration). Omit = version 1. */
    paramsVersion?: number
    /** Set by loader when node type is not registered */
    _unknownType?: boolean
    /** If true, this node is hidden in the normal graph view. Hidden nodes still execute. */
    hidden?: boolean
    /** If true, node renders in minimal (square image-only) mode */
    minimal?: boolean
    /** If set, this node is managed by another node. Managed nodes cannot be deleted independently. */
    managedBy?: string
    /** If true, this node is marked for export (importable by other .mage documents) */
    exported?: boolean
    /** If set, this node is an instance of another node (shares its internal definition) */
    instanceOf?: string
    /** Internal graph data for subgraph nodes (opaque — cast to SubgraphInternalGraph at use sites) */
    subgraph?: unknown
}

// Union of all node types for the array
export type AnyDocumentNode = {
    [K in NodeType]: DocumentNode<K>
}[NodeType]

// Document Graph

export interface DocumentGraph {
    nodes: AnyDocumentNode[]
    connections: Connection[]
    /** Design-tool annotations (pen strokes, etc.) overlaid on the canvas. */
    annotations?: Annotations
}

// Asset Reference

export type AssetType =
    | "canvasData"      // PNG pixel data for canvas nodes
    | "layerData"       // JSON layer structure
    | "importedImage"   // External image imported by user
    | "thumbnail"       // Auto-generated preview
    | "timelapse"       // Binary timelapse recording log (CanvasRecorder blob, #461); a v3 manifest since #766
    | "timelapseSegment" // One sealed timelapse segment, tlseg-<nodeId>-<sha256> (#766 P1-4)
    | "canvasDataRef"   // An autosave archive's layer: the SHA-256 of its PNG in the instance's layer folder (#778); recovery turns it into canvasData
    | "timelapseRef"    // An autosave archive's parked recording: the SHA-256 of its manifest in the instance's timelapse folder; recovery turns it into timelapse
    | "spreadsheet"     // A Spreadsheet node's workbook, sheet-<nodeId>.ironcalc (IronCalc's bytes, #1088)
    | "mesh"            // A Mesh node's mesh, mesh-<nodeId>.mmesh (src/core/mesh/MeshFormat.h, docs/design/3d-mesh.md)
    | "scene"           // A Scene node's scene-<nodeId>.mscene, its held meshes scene-<nodeId>.s<sourceId>.mmesh and pictures scene-<nodeId>.p<index>.<ext> (docs/design/3d-scene-node.md 10.1)
    | "effect"          // An Effect node's effect, effect-<nodeId>.json (src/core/effect ToJson, docs/design/effect-node.md)
    | "stagedRef"       // An autosave archive's staged asset: the name of the instance's staging file that holds it (#1081); recovery copies it in

/** Which part of a Scene node a `scene` asset holds (parseSceneAssetId). */
export type SceneAssetPart = { nodeId: string; kind: "scene" } | { nodeId: string; kind: "source"; sourceId: number } | { nodeId: string; kind: "picture"; index: number }

/** Where an asset's bytes are: the document's file, the
 *  asset's id in it, and its SHA-256 as the document lists it. A worker
 *  reads it from there, and the hash says the bytes are the ones meant. */
export interface AssetLocation {
    path: string
    id: string
    hash: string
    /** Byte size, when the handle knows it. */
    size?: number
}

export interface AssetReference {
    /** Stable asset identifier — used as the key to read/write the asset bytes. */
    id: string
    /** Asset type */
    type: AssetType
    /** SHA-256 hex of the asset bytes — populated by the store; identical bytes share a hash. */
    hash: string
    /** Byte size of the blob */
    size: number
    /** Original import path (for reimport) */
    originalPath?: string
}

// Complete Document (manifest.json)

export interface MagerieDocument {
    /** Schema version for migration support */
    schemaVersion: SchemaVersion
    /** Document metadata */
    meta: DocumentMeta
    /** Node graph */
    graph: DocumentGraph
    /** Asset manifest */
    assets: AssetReference[]
    /** Per-document workspace state (optional, backwards-compatible) */
    workspace?: DocumentWorkspace
}

/** Legacy saved selection slot (StarCraft-style control group), pre-2.4.0.
 *  The 2.4.0 migration folds these into the Action Bar as `nodeGroup` slots
 *  (see migrations.ts + js/src/action-bar). Retained as the shape the
 *  migration reads from old documents. */
export interface SelectionGroup {
    nodeIds: string[]
    connectionIds: string[]
    strokeIds: string[]
}

/** Per-document workspace state — persisted but not part of the graph */
export interface DocumentWorkspace {
    /** Brush slot assignments (preset IDs) */
    brushSlots?: (string | null)[]
    /** The Main Board's Action Bar (per-graph; subgraph bars live in their
     *  SubgraphInternalGraph sidecar). See js/src/action-bar. Pre-2.4.0
     *  `selectionGroups` are migrated into this on load. */
    actionBar?: ActionBarData
    /** The editors' own Action Bars, one per kind of editor per document
     *  (Action Bar 2, docs/design/action-bar-2.md section 3): the 3D editor's
     *  bar is shared by every Mesh node. Absent = every bar empty. 2.10.0. */
    viewBars?: Partial<Record<ActionBarView, ActionBarData>>
    /** Saved thumbnails (nodeId -> asset id) a save wrote before 2026-10-19
     *  for a skeleton mount that never engaged. Never read; the next save
     *  drops the map, and its blobs go with the GC. */
    thumbnails?: Record<string, string>
    /** The Main Board's view when the document was saved: open restores it
     *  instead of fitting the board. Absent on a new board or an older file,
     *  which open fitted. Optional and additive, so no schema bump: an older
     *  build opens the file and ignores it. Read it through parseBoardView,
     *  never as-is (a hand-edited or damaged value must fall back to a fit). */
    view?: BoardView
    /** The subgraph the user was in at save, outermost first: open goes back
     *  in, each level at its own view. Absent (the Main Board, an older file)
     *  opens on the Main Board. Read it through parseSubgraphPath; a level
     *  whose subgraph has since gone ends the path there. */
    subgraphPath?: SavedSubgraphLevel[]
    /** The board's Working Size (pipeline/workingSize.ts): 0.5, 0.25 or
     *  0.125. Absent is Full. Optional and additive, so no schema bump: an
     *  older build opens the file at Full. Read it through parseWorkingScale. */
    workingScale?: number
}

/** One level of a saved subgraph path: the subgraph node entered (its id in
 *  the level above) and the view of its interior. */
export interface SavedSubgraphLevel {
    nodeId: string
    /** Absent: that level opens fitted. */
    view?: BoardView
}

/** A saved board view: the world point at the centre of the visible board,
 *  and the zoom. A centre, not a pan offset, so a window of another size
 *  opens with the same thing in the middle at the same zoom. */
export interface BoardView {
    centerX: number
    centerY: number
    scale: number
}

// Runtime Types (NOT persisted)

/** Viewport state - runtime only, not saved */
/** Where a crash-backup archive was lost: making it, or opening it. */
export type ArchiveFailureStage = "bake" | "recover"

export interface ViewportState {
    x: number
    y: number
    scale: number
}

/** Runtime document with additional state */
export interface RuntimeDocument {
    /** Persisted document data */
    document: MagerieDocument
    /** File path on disk */
    filePath: string | null
    /** Has unsaved changes */
    isDirty: boolean
    /** Viewport state (not persisted) */
    viewport: ViewportState
}

// ID Generation

// generateGuid / generateNodeId / generateConnectionId moved to
// graph-model/ids.ts (#316); re-exported below for back-compat.

// generateAssetId moved to assets/ids.ts (#316); re-exported below.

// Moved to graph-model/ids.ts (#316) — re-exported for back-compat.
export { generateGuid, generateNodeId, generateConnectionId } from "../graph-model"
export { generateAssetId } from "../assets"

// Action Bar data, persisted per graph: the Main Board's in DocumentWorkspace,
// each subgraph's in its SubgraphInternalGraph sidecar. action-bar/ holds the
// helpers and the UI and re-exports these (#926 A3).

/**
 * A saved node selection (the old StarCraft-style control group, now an
 * Action Bar slot). Stores ids of nodes, connections, and pen-stroke
 * annotations; ids whose entities are gone are filtered
 * out lazily on recall (preserves the group across delete + undo). Recall
 * selects the group and frames it (zoom-to-fit) on repeat.
 */
export interface NodeGroupSlot {
    kind: "nodeGroup"
    nodeIds: string[]
    connectionIds: string[]
    strokeIds: string[]
}

/** A paint color. Channels in 0..1 — matches `BrushSettings.color`. */
export interface ColorSlot {
    kind: "color"
    color: { r: number; g: number; b: number }
}

/**
 * A lasso selection — a fixed world-space shape (see js/src/lasso). Recall
 * restores the selection and switches to the Lasso tool. Robust across node
 * moves because the geometry is world-space, not node-relative.
 */
export interface LassoSlot {
    kind: "lasso"
    selection: Selection
}

/**
 * A brush. Identified by `presetId` for brushes dragged from the Brush
 * picker ("builtin:*", "node:*", or a custom-preset UUID), or by `assetRef`
 * for brushes dragged from the Omni Library (resolved to a preset on
 * recall). Exactly one of the two is set.
 *
 * Portability (#259, #273): an `embedded` assetRef names a brush node on this
 * board; a `mal` ref resolves on any install; a `userLib` ref is per-machine,
 * so a userLib slot also carries a `snapshot`: the brush's own copy, with its
 * shape and grain bytes in this document's BlobStore. Recall and the chip use
 * the snapshot, so the slot works on a machine without that user library. The
 * `assetRef` stays as the slot's identity (the active-brush highlight).
 */
export interface BrushSlot {
    kind: "brush"
    presetId?: string
    assetRef?: AssetRef
    /** Set on a `userLib` slot when the brush was stored with a doc handle. */
    snapshot?: BrushSlotSnapshot
}

/**
 * A User Library brush copied into the document when it fills a slot (#273),
 * the same copy a Board drop makes (`cloneBrushWithDeps`), minus the nodes.
 * `shape` / `grain` are texture refs: `assets/<id>` in this document's
 * BlobStore (pinned by assetReachability's `assets/` walk) or `mal:<id>`.
 * Absent = the brush has no shape / grain input.
 */
export interface BrushSlotSnapshot {
    label: string
    /** The brush node's params (`BrushNodeParams`), without `previewThumbnail`. */
    params: Record<string, unknown>
    shape?: string
    grain?: string
}

/** A view with its own Action Bar besides the boards: one per kind of editor
 *  (docs/design/action-bar-2.md section 3). A new editor adds its kind. */
export type ActionBarView = "mesh" | "skeleton" | "scene"

/** Where a command was run and replays: a board (the Main Board or a
 *  subgraph) or an editor. */
export type CommandView = "board" | ActionBarView

/** What a command needs selected to replay; it refuses without it. */
export type CommandNeeds = "faces" | "edges" | "verts" | "elements" | "nodes" | "imageNode" | "members" | "objects" | "joints" | "none"

/**
 * A command as last run, with its resolved parameters and no target ids, so
 * it replays on whatever is selected then (docs/design/action-bar-2.md
 * section 2). Not an undo record: undo keeps state, this keeps intent.
 */
export interface ReplayableCommand {
    view: CommandView
    /** Namespaced: "mesh.extrude", "graph.paramChange", "image.flipH". */
    name: string
    /** The whole name as a person reads it: "Extrude 0.2 m". */
    label: string
    /** The short name a slot shows: "Extrude". */
    title: string
    /** The main parameter a slot shows: "0.2 m". Absent when it has none. */
    detail?: string
    params: Record<string, unknown>
    needs: CommandNeeds
}

/** A command bound with Cmd+Alt+digit; the digit replays it on the current
 *  selection as one undo step. */
export interface CommandSlot {
    kind: "command"
    command: ReplayableCommand
}

/**
 * A tool, bound by Cmd+Alt+digit when the last thing done was a stroke: the
 * digit picks the tool again with its brush and colour (the design's answer
 * for "replay a stroke"). `brush` is a BrushSlot's identity, so the same
 * reachability and portability rules hold.
 */
export interface ToolSlot {
    kind: "tool"
    /** The tool's id in its view: a board ToolMode, or "paint" in the 3D editor. */
    tool: string
    label: string
    brush?: Omit<BrushSlot, "kind">
    color?: ColorSlot["color"]
}

export type ActionBarSlot = NodeGroupSlot | ColorSlot | LassoSlot | BrushSlot | CommandSlot | ToolSlot

/**
 * Per-graph Action Bar state. `slots` is a fixed-length, sparse array of
 * ACTION_BAR_SLOT_COUNT entries; `null` is an empty slot. Index 0..8 maps to
 * keys "1".."9", index 9 maps to "0" (see `slotKeyLabel`).
 */
export interface ActionBarData {
    slots: (ActionBarSlot | null)[]
}

export interface AssetCarrySource {
    readAsset(id: string): ArrayBuffer | null
    /** Where a large asset is, so its bytes travel as a file. */
    locateAsset?(id: string): AssetLocation | null
    readonly document: { readonly assets: readonly AssetReference[] }
}

export interface AssetCarryDestination {
    stageAsset(id: string, type: AssetType, data: ArrayBuffer): boolean
    /** A carried file staged on a worker. Without it a large asset stays unlanded. */
    stageFileAsync?(id: string, type: AssetType, path: string): Promise<boolean>
}

/** A large carried asset: a file holding its bytes, written out on a worker
 *  ("" when it could not be), never the bytes in JS. */
export interface CarriedFile {
    readonly type: AssetType
    readonly hash: string
    readonly path: Promise<string>
}

/** Keyed by bare asset id in the source. */
export interface CarriedAssets {
    /** The document they came from: a paste back into it needs nothing. */
    readonly source: object
    readonly blobs: ReadonlyMap<string, { data: ArrayBuffer; type: AssetType }>
    readonly files: ReadonlyMap<string, CarriedFile>
}

/**
 * `canvas-<nodeId>.png` (legacy single layer) or
 * `canvas-<nodeId>-layer-<layerId>.png`. Layer ids always start `layer-`, so
 * the separator is unambiguous even though node ids contain `-`.
 *
 * The one parser for the convention: restoreCanvasData, wrapDocumentAsSubgraph
 * and the GC depend on it, and the writer (`bakePaintedTextures`) must change
 * with it.
 */
export interface CanvasAssetIdParts {
    nodeId: string
    /** null for the legacy single-layer id. */
    layerId: string | null
}

export type AssetRefSite = "param" | "actionBar"

/** Returns the string to store. `key` is the property (an array's index) so
 *  a visitor can tell `assetRef` from `previewThumbnail`. */
export type AssetRefVisitor = (ref: string, site: AssetRefSite, key: string) => string

export interface AssetRefNode {
    params?: unknown
    subgraph?: unknown
}

export interface DocumentLoadResult {
    document: MagerieDocument
    warnings: string[]
}

export interface DocumentError {
    /** NEWER_VERSION: a newer Magerie's file. It never opens as an empty
     *  board, and nothing here saves over it. */
    code: "NOT_FOUND" | "INVALID_FORMAT" | "NEWER_VERSION" | "MIGRATION_FAILED" | "WRITE_FAILED" | "UNKNOWN"
    message: string
}

/** A recovery archive opened as a draft, and what it named that was gone. */
export interface RecoveredArchive {
    handle: DocumentHandle
    /** `assets`: staged assets (drops, pastes, renders since the last
     *  save) whose staging file was gone or damaged. */
    missing: { layers: number; recordings: number; assets: number }
}

export type DocumentResult<T> =
    | { ok: true; value: T }
    | { ok: false; error: DocumentError }

export interface DocumentHandle {
    readonly document: MagerieDocument
    /** What SQLite opened. For a document on a network share, its local
     *  working copy (src/core/storage/WorkingCopy.h): every reader of the
     *  document's bytes opens this. */
    readonly filePath: string
    /** The document as the person knows it: the share path for a working
     *  copy, else `filePath`. Recents, the title, the owner file and the
     *  Terminal node's folder go by this. */
    readonly documentPath: string
    readonly isDirty: boolean
    /** From `openDocumentReadOnly()`: mutators warn and do nothing. */
    readonly readOnly: boolean

    // `id` is bare ("canvas-abc.png"); an "assets/" prefix is stripped.
    hasAsset(id: string): boolean
    readAsset(id: string): ArrayBuffer | null
    /** Where the asset is, from the asset list this handle holds: no read,
     *  so a worker can read it instead of the main thread. Null when the
     *  document does not list it. */
    locateAsset(id: string): AssetLocation | null
    readAssetText(id: string): string | null
    /** False when the write did not land: over `MAX_ASSET_BYTES`, a read-only
     *  handle, or a store failure. Callers must check it, or a ref is handed out
     *  for bytes that were never stored. */
    writeAsset(id: string, type: AssetType, data: ArrayBuffer, originalPath?: string): boolean
    writeAssetText(id: string, type: AssetType, content: string, originalPath?: string): boolean
    /** A render's bytes, held outside the file until the next save that
     *  references them (#1068): hasAsset / readAsset / locateAsset find them at
     *  once, the save moves them in inside its transaction, and a close without
     *  one drops them. Without a staging folder (setAssetStagingDir) they go
     *  into the document as writeAsset. False when the write did not land. */
    stageAsset(id: string, type: AssetType, data: ArrayBuffer, originalPath?: string): boolean
    /** stageAsset from a file, off the main thread (#1084 P2): a render's
     *  output is never read whole into JS. Resolves true once hasAsset /
     *  readAsset find it. Without a staging folder or the native job, the
     *  bytes go through JS as stageAsset. */
    stageFileAsync(id: string, type: AssetType, path: string, originalPath?: string): Promise<boolean>
    /** Copy every staged asset into `dest`, store to store (Save As, whose GC
     *  drops the ones its graph does not reference). Call inside
     *  `dest.save(writes)`. The count copied. */
    copyStagedTo(dest: DocumentHandle): number
    /** A crash backup: name in `archive` each staged asset `graph`
     *  references (a `stagedRef` row naming this handle's staging file),
     *  instead of copying it. The staging file outlives a crash in the
     *  instance's folder; recovery copies them in (#1081). The count named. */
    nameStagedIn(archive: DocumentHandle, graph: DocumentGraph): number
    /** Recovery of an archive that names staged assets: copy each from the
     *  crashed instance's `stagingFolder` into this handle's own staging
     *  (into the document without a staging folder). The count lost. */
    adoptStagedRefs(stagingFolder: string): number
    /** Asset `id` names the bytes `fromId` names: one more row on the same
     *  blob, nothing encoded or copied (an Image layer that still shows the
     *  picture it started from). False when `fromId` is not in this document. */
    aliasAsset(id: string, type: AssetType, fromId: string): boolean
    deleteAsset(id: string): void
    /**
     * Lend the native store to a native writer that stores assets itself, so
     * the bytes never cross the JS heap (`canvas.saveTimelapseTo(store,
     * nodeId)`). With `write`, a read-only handle
     * refuses (undefined); afterwards the asset list is re-read from the store
     * and the document marked dirty.
     */
    withNativeStore<T>(fn: (store: BlobStoreHandle) => T, opts?: { write?: boolean }): T | undefined
    /** Write layer file `hash` (the session's layer folder) as asset `id`,
     *  natively: a save's layer bytes never enter JS and are not hashed again.
     *  False when the file is missing or the binding is absent. */
    importLayerFile(id: string, hash: string): boolean
    /** An autosave archive: asset `id` names parked manifest `hash` in the
     *  session's timelapse folder instead of carrying it. False when the
     *  folder lacks it. */
    nameTimelapseManifest(id: string, hash: string): boolean

    updateGraph(graph: DocumentGraph): void
    updateWorkspace(workspace: DocumentWorkspace): void
    updateMeta(meta: Partial<DocumentMeta>): void

    /**
     * Delete every asset the graph does not reference (embedded refs in
     * params, and the paint canvases of nodes still present, both walked into
     * subgraph sidecars). Returns the removed ids.
     *
     * Call inside `save(writes)`, after the bake, so the deletes commit with
     * the manifest. Without it a deleted node's bytes stay forever:
     * `incremental_vacuum` has no freelist pages to reclaim.
     *
     * Separate from `save()` because the store may legitimately hold assets the
     * graph doesn't pin yet (an image dropped moments before its node exists);
     * the app's save flow decides when that is final.
     *
     * `retainedGraphs`: the graphs undo can still restore. Their nodes count as
     * live, so an undoable delete keeps its refs, layers, frames and recording.
     */
    gcOrphanAssets(options?: { retainedGraphs?: Iterable<unknown> }): string[]

    /**
     * Commit the manifest and, with `writes`, everything the save writes (the
     * bake's assets, the GC's deletes, Save As's migrated assets) as ONE
     * transaction. A kill or power cut before the commit leaves the file as
     * the last save left it; SQLite rolls the journal back on the next open.
     *
     * A throw from `writes` or a failed write rolls everything back and
     * returns WRITE_FAILED: the store is unchanged, the asset list is re-read
     * from it, the document stays dirty, and every `onSaveRollback` undo
     * registered during `writes` runs.
     */
    save(writes?: () => void): DocumentResult<void>
    /**
     * Before a save of `graph` into this document (#1084): copies the staged
     * bytes `graph` references into the file on a worker, so the save's
     * transaction only points rows at them and the UI stays live through a
     * large one. `onProgress` in bytes. Resolves with how many blobs the
     * file now holds (0 when nothing is staged or the store cannot). Bytes
     * no save names afterwards (a crash, a failed save) are dropped by the
     * next save. Optional for stub handles.
     */
    prepareSave?(graph: DocumentGraph, onProgress?: (done: number, total: number) => void): Promise<number>
    /**
     * Inside `save(writes)`: register the undo of a mark that says the store
     * holds something (a layer's clean stamp, a recording's written revision),
     * run if the save rolls back so the next save writes it again. Outside a
     * save it does nothing: a write commits on its own.
     */
    onSaveRollback(undo: () => void): void
    /**
     * Full `VACUUM`: slow on large documents, it rewrites the whole file. Every
     * `save()` already runs `incremental_vacuum`; this is "Compact Document".
     * Not inside a transaction. False on read-only handles or failure.
     */
    compact(): boolean
    close(): void
    /** The file was renamed over since the open (another machine's
     *  working-copy copy-back): a save in place would be refused. */
    hasMoved(): boolean
}

export interface AssetCopyResult {
    count: number
    warnings: string[]
}

/** One unresolvable media reference in a document. */
export interface MissingMediaEntry {
    nodeId: string
    /** Subgraph ids from the root down to the node's level; empty on the board. */
    path: string[]
    label: string
    /** As stored; foreign here, never shown in full. */
    sourcePath: string
    /** What the user recognises and what matching uses. */
    fileName: string
    sourceGuid: string
    /** An embedded Optimize proxy still plays (the executor falls back to
     *  it): a quality warning, not a broken reference. */
    playableFromProxy: boolean
}

export interface MissingMediaReport {
    /** Nothing to play at all. */
    missing: MissingMediaEntry[]
    proxyOnly: MissingMediaEntry[]
    /** For "3 of 7". */
    totalSources: number
}

export interface SessionDocument {
    id: string
    filePath: string | null
    backupPath: string | null
    lastBackupAt: string | null
    name: string
    isDirty: boolean
    viewport: ViewportState
}

export interface SessionState {
    version: string
    startedAt: string
    lastUpdatedAt: string
    documents: SessionDocument[]
}

export interface CrashCheckResult {
    crashed: boolean
    previousSession: SessionState | null
    recoverableDocuments: SessionDocument[]
    /** Other crashed windows with work to restore, left for another window
     *  to offer (#955). */
    othersToRecover: number
    /** With none offered: crashed sessions whose lock the system has not let
     *  go of yet (#1525). Check again shortly. */
    stillLocked: number
}

export interface SessionManagerOptions {
    /** 0 disables. */
    autoSaveInterval?: number
    maxBackupsPerDocument?: number
    /** Holds every instance's dir. Default `<appDataDir>/session`, chosen
     *  natively (#956). */
    rootDir?: string
}

export interface BackupData {
    document: MagerieDocument
    viewport: ViewportState
    backedUpAt: string
    /** Sidecar `.mage` baked at backup time, pixels included. When present,
     *  recovery loads it and ignores `document`. */
    archivePath?: string
    /** Why there is no archive, when its bake failed. */
    archiveError?: string
}

export interface SubgraphInternalGraph extends MageGraph {
    layout: Record<string, { x: number; y: number; width?: number; height?: number; rotation?: number }>
    /** Absent = empty bar. */
    actionBar?: ActionBarData
}

/** A tool mode with a brush in hand: every ToolMode but "select". It is also
 *  an ActiveTool, so it stands for the paint tools on either side. */
export type BrushToolMode = Exclude<ToolMode, "select">

export interface UseDocumentLifecycleOptions {
    initialName: string
    /** Called at each change, never per render: every window shares the
     *  store, so a change starts from its list, which has every window's. */
    readStoredRecents: () => RecentDocument[]
    /** Writes the recents list to settings. A no-op until wired. */
    updateSettingsRef: MutableRefObject<
        ((partial: { recentDocuments: RecentDocument[] }, options?: { immediate?: boolean }) => void) | null
    >
    /** A replay window's take (its .mgr path), null for a board. A replay's
     *  board is a scratch copy the player drives: it never reads as edited
     *  (no modified dot, no save prompt, no backup), the take joins the
     *  recents in its place, and the window shows the take's path
     *  (docs/design/record-mode.md). */
    replayOf?: () => string | null
    /** Whether a path joins the recents (Record Mode leaves takes out while
     *  it is hidden, record/hidden.ts). Every path, when unset. */
    listsRecent?: (path: string) => boolean
}

export interface UseDocumentLifecycleResult {
    documentName: string
    setDocumentName: (n: string) => void
    documentNameRef: MutableRefObject<string>

    // Null for a draft.
    filePath: string | null
    setFilePath: (p: string | null) => void
    filePathRef: MutableRefObject<string | null>

    isDirty: boolean
    setIsDirty: (d: boolean) => void
    /** Unsaved work, for a switch to another document: `isDirty`, or a
     *  save the share refused or failed (one on its way does not count: the
     *  close waits for it). The modified dot also counts one on its way. */
    isDirtyRef: MutableRefObject<boolean>

    /** A document on a share: where its share copy stands. Null when the
     *  share holds the last save, or the document is in place. Until it
     *  lands the window counts as modified (the modified dot, the
     *  save-on-close sheet, the open and new gates). */
    upload: DocumentUpload | null
    setUpload: (u: DocumentUpload | null) => void

    docHandle: DocumentHandle | null
    setDocHandle: (h: DocumentHandle | null) => void
    docHandleRef: MutableRefObject<DocumentHandle | null>

    /** A draft's file is deleted too. */
    closeDocHandle: () => void

    /** Moves to the head; the list keeps 10. */
    addRecentDocument: (path: string) => void
    removeRecentDocument: (path: string) => void
    clearRecentDocuments: () => void
}

export interface UseSessionOptions {
    /** ms, default 30000. */
    autoSaveInterval?: number
    /** Default 5. */
    maxBackupsPerDocument?: number
    /** A test seam: the app never sets it. */
    rootDir?: string
    /** A test seam: the app opens a real window. */
    openWindow?: () => void
    /**
     * Writes a `.mage` archive at `archivePath` (createDocument + updateGraph +
     * bakePaintedTextures + save) on every backup tick; true puts the path in
     * `BackupData.archivePath` so recovery loads it pixel-perfect. A throw or
     * false falls back to the manifest-only backup.
     *
     * `"deferred"`: the chunked bake warmed caches within its budget but is not
     * ready; the tick defers (doc stays dirty, the next tick resumes). Past the
     * chunk-defer cap it is called with `opts.mustComplete` and must not defer,
     * so crash protection is never starved.
     */
    bakeBackupArchive?: (docId: string, archivePath: string, opts?: BakeBackupOptions) => boolean | "deferred"
    /**
     * Date.now ms of the last graph interaction. Ticks inside the quiet window
     * after it defer: building the payload reads back and encodes every painted
     * layer, a 1-2 s stall in heavy docs, which must not land at a stroke
     * commit. Capped by MAX_CONSECUTIVE_BACKUP_DEFERS.
     */
    getLastInteractionAt?: () => number
    /**
     * True while a stroke is in flight: ticks ALWAYS defer, cap or not. A
     * mid-stroke bake stalls against an uncoalesced pointer backlog and the
     * stroke trails in slow motion. A backup the stroke alone held back runs
     * as the stroke ends (#853).
     */
    isStrokeInFlight?: () => boolean
    /** The board position a backup writes, as a key. A pan or zoom is no
     *  graph interaction, yet stales the last backup. */
    getBoardPosition?: () => string | undefined
}

export interface BakeBackupOptions {
    /** Past the chunk-defer cap: finish this tick, never `"deferred"`. */
    mustComplete: boolean
}

/** A backup's snapshot: when it was built, the board position it wrote. */
export interface BackupStamp {
    builtAt: number
    position?: string
}

/** Late-bound (getters / refs) so each tick reads current state. */
export interface BackupCallbackDeps {
    getTracked: (docId: string) => TrackedDocument | undefined
    /** undefined = no quiet-window gate. */
    getLastInteractionAt: () => number | undefined
    isStrokeInFlight: () => boolean
    getBoardPosition?: () => string | undefined
    /** Resets only when the gate lets a bake proceed. */
    consecutiveDefers: { current: number }
    /** Resets on any completed bake attempt. */
    consecutiveChunkDefers: { current: number }
    /** Per doc, of the last SUCCESSFUL backup. */
    lastBackup: Map<string, BackupStamp>
    /** Promoted on the backupComplete event. */
    pendingBackup: Map<string, BackupStamp>
    bakeBackupArchive: (docId: string, archivePath: string, opts?: BakeBackupOptions) => boolean | "deferred"
    /** A backup only the stroke in flight held back: run it when the stroke
     *  ends. The next tick is a whole interval away and can land mid-stroke
     *  too, so steady painting would starve it (#853). */
    retryAfterStroke?: (docId: string) => void
    now?: () => number
}

export interface TrackedDocument {
    sessionId: string
    /** Called as a backup runs, never per edit (#922). */
    buildDocument: () => MagerieDocument
    name: string
    filePath: string | null
    isDirty: boolean
    viewport: ViewportState
}

export interface UseSessionResult {
    isReady: boolean
    crashInfo: CrashCheckResult | null
    /** A session crashed moments ago and can't be restored until the system
     *  lets go of its lock (#1525). `isReady` waits for it. */
    crashStillLocked: boolean
    /** Native's tracked documents, read now: not state, so a session event
     *  renders nothing. */
    getTrackedDocuments: () => SessionDocument[]
    trackDocument: (doc: TrackedDocument) => string
    updateDocument: (sessionId: string, updates: Partial<Omit<TrackedDocument, "sessionId">>) => void
    untrackDocument: (sessionId: string) => void
    recoverDocument: (sessionDoc: SessionDocument) => Promise<BackupData | null>
    /** Ends the recovery prompt without a restore: clears the crashed
     *  session, then starts this one. */
    dismissRecovery: () => Promise<void>
    /** Ends the recovery prompt after a Restore: starts this session and
     *  backs the restored board up at once; the crashed session goes when a
     *  backup with its archive lands or the board is saved, so a crash before
     *  then still offers it (#954). `keepCrashed` leaves it on disk (a restored
     *  recording still reads from it, #953); a later launch offers it again.
     *  Track the restored board, dirty, first. */
    finishRestore: (options?: { keepCrashed?: boolean }) => Promise<void>
    /** Run a deferred autosave now that what it waited on (layer files) has
     *  landed. Same gates as a tick. */
    retryAutoSave: (sessionId: string) => boolean
    /** On app quit. */
    endSession: () => Promise<void>
    /** Inside the session dir, removed with it. For createDraftDocument. */
    getDraftsDir: () => string | null
    /** Inside the session dir, so segments last exactly as long as the crash
     *  backups that name them. */
    getTimelapseDir: () => string | null
    /** The autosave archives' layer PNGs, by hash, inside the session dir. */
    getLayersDir: () => string | null
    /** The native session's id, for the script after a reload (#1028). */
    getSessionId: () => string | null
    /** A dev reload's bake of a dirty board (#1028): the archive path the
     *  next script adopts, or null. */
    backupForReload: (docId: string, bake: (archivePath: string) => boolean) => string | null
    /** After a reload: the old script's session, once its board is adopted.
     *  It stays, its backup the one to recover, until this session holds
     *  its own (#1035). */
    takeOverSession: (sessionId: string) => void
}

/** Where the share copy of the open document stands, for the title bar. Null:
 *  the share holds the last save (or the document is in place). */
export type DocumentUpload =
    /** The open copy, before the document shows. */
    | { kind: "copying"; documentPath: string; done: number; total: number }
    | { kind: "uploading"; documentPath: string }
    | { kind: "failed"; documentPath: string; reason: string }
    /** Someone else saved the share file since this window last saw it. */
    | { kind: "conflict"; documentPath: string }
