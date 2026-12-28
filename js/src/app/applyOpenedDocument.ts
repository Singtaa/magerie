// The post-open sequence of Open and Open Recent, in app/ because it wires
// document -> graph -> pipeline (document/ importing node-graph would be a
// cycle). A baked board (crash recovery, a dev reload) runs its own variant,
// adoptBakedBoard.

import type { Connection } from "../graph-model"
import { validateInstanceOfReferences, normalizeAnnotations } from "../graph-model"
import { documentNodeToGraphNode, forgetAllBrushPreviewNodes } from "../node-graph"
import type { Graph } from "../node-graph"
import type { ExecutableNode } from "../pipeline"
import { toExecutableNodes } from "../pipeline"
import type { ActionBarData } from "../action-bar"
import type { MagerieDocument, DocumentHandle, BackupData, RecoveredArchive } from "../document"
import { scanMissingMedia, hasMissingMedia, parseBoardView, parseSubgraphPath, openRecoveredArchive, openRecoveredSource } from "../document"
import type { BoardView, SavedSubgraphLevel } from "../document"
import { findCachedProxy } from "../video"
import type { MissingMediaReport } from "../document"
import { getNodeRegistry } from "../nodes"
import { releaseAllSheets } from "../spreadsheet"
import { restoreSheets } from "./sheetPersistence"
import { restoreMeshes } from "./meshPersistence"
import { releaseAllMeshes } from "../mesh"
import { restoreScenes } from "./scenePersistence"
import { restoreEffects } from "./effectPersistence"
import { releaseAllScenes } from "../scene"
import { releaseAllEffects } from "../effect"
import { filenameFromPath } from "../settings"
import { voiceBoardRecovered } from "../voice"
import { restoreTimelapseRecordings, restoreFlipbookFrames, crashedTimelapseDir } from "./paintPersistence"
import { openDraft } from "./DraftFailureNotifier"
import type { ApplyOpenedDocumentActions } from "./types"
import { batchedUpdates } from "../reconciler"

export function buildGraphFromMageDoc(mageDoc: MagerieDocument): Graph {
    return {
        nodes: validateInstanceOfReferences(mageDoc.graph.nodes.map(documentNodeToGraphNode)),
        connections: mageDoc.graph.connections,
        // A file's annotations may lack `strokes`.
        annotations: normalizeAnnotations(mageDoc.graph.annotations),
    }
}

/** Call order is the contract: see the inline comments. `addRecentDocument`
 *  comes after the pushes, so a throw doesn't pollute recents. One React
 *  batch: an open arrives from a dialog callback, a timer or the agent
 *  server, outside React's own batching, where every setter below rendered
 *  the whole App on its own (six renders, ~300 ms of a Windows open, #1427).
 *  Now the board renders and remounts once, when the batch ends. */
export function applyOpenedDocument(
    mageDoc: MagerieDocument,
    path: string,
    actions: ApplyOpenedDocumentActions,
): Graph {
    return batchedUpdates(() => applyOpenedDocumentInBatch(mageDoc, path, actions))
}

function applyOpenedDocumentInBatch(
    mageDoc: MagerieDocument,
    path: string,
    actions: ApplyOpenedDocumentActions,
): Graph {
    const graph = buildGraphFromMageDoc(mageDoc)
    actions.updateGraphRef(graph)
    actions.setDocumentName(mageDoc.meta.name || "Main Board")
    actions.setFilePath(path)
    actions.setIsDirty(false)
    // Park the pixel restores BEFORE bumpDocumentKey. The bump remounts
    // NodeGraph (synchronously, before this ran as one batch) and the remount
    // creates the flipbook frame sessions. Restoring after it found no parked
    // bytes, then releaseAllFlipbookSessions killed the new sessions: blank
    // frames until the node was dragged. A caller already inside a batch
    // must keep this order too.
    if (actions.documentHandle) {
        restoreTimelapseRecordings(mageDoc, actions.documentHandle)
        restoreFlipbookFrames(mageDoc, actions.documentHandle)
    }
    // Before the bump too: the remount's BrushNodes record the new strokes
    // right then, and same-id nodes (a reopen) must not keep the old ones.
    forgetAllBrushPreviewNodes()
    restoreNodeStores(mageDoc, actions.documentHandle ?? null)
    actions.setInitialView(parseBoardView(mageDoc.workspace?.view))
    actions.bumpDocumentKey()
    // Empty the pipeline before the purge, so even a node id both documents
    // share keeps no state: otherwise strokes discarded with "Don't Save"
    // come back. restoreCanvasData after the push, so the Image nodes exist.
    actions.setPipelineGraph([], [])
    actions.purgeRemovedInstanceStates()
    actions.setPipelineGraph(toExecutableNodes(graph.nodes), graph.connections)
    actions.restoreCanvasData(mageDoc)
    actions.addRecentDocument(path)
    actions.setInitialBrushSlotIds(mageDoc.workspace?.brushSlots ?? undefined)
    actions.seedActionBar(mageDoc.workspace?.actionBar)
    actions.openSubgraphPath(parseSubgraphPath(mageDoc.workspace?.subgraphPath), parseBoardView(mageDoc.workspace?.view))

    // Video bytes never enter the .mage, so a document that travelled without
    // its footage reports it once, at open.
    if (actions.reportMissingMedia && typeof magerie !== "undefined" && magerie.fs) {
        try {
            const fs = magerie.fs
            const report = scanMissingMedia(graph, (path) => fs.exists(path), (key) => findCachedProxy(key, "") !== "")
            if (hasMissingMedia(report)) actions.reportMissingMedia(report)
        } catch (err) {
            console.warn("[applyOpenedDocument] missing-media scan failed:", err)
        }
    }

    return graph
}

/** What adopting a baked board sets in the app. `bumpDocumentKey` and
 *  `restoreCanvasData` are recovery's: the remount, and the layers' pixels
 *  with no output to invalidate yet. */
export interface AdoptBakedBoardActions extends Pick<ApplyOpenedDocumentActions,
    "updateGraphRef" | "setDocumentName" | "setFilePath" | "setIsDirty" | "setInitialView" | "openSubgraphPath"
    | "bumpDocumentKey" | "purgeRemovedInstanceStates" | "setPipelineGraph" | "restoreCanvasData" | "setInitialBrushSlotIds" | "seedActionBar"> {
    draftsDir: () => string | null
    setDocumentHandle: (handle: DocumentHandle) => void
}

/** A board baked whole, crash recovery's Restore or a dev reload's hand-off
 *  (#1028), as the live document: the archive's pixels, view and level, with
 *  the file and dirty state given. `backup`: a crash's, whose archive is
 *  opened, else its JSON, each fallback noted (openRecoveredSource, #948);
 *  without one, `archivePath` is opened, and missing gives null. The
 *  caller's initial open waited, so no instance state is left over: a stale
 *  `paintCanvasTextureId:*` would shadow the recovered `canvasDataAssetId:*`
 *  and hide the painted pixels. `segmentsLeft`: timelapse segments still in
 *  the baking instance's folder, which must then stay. `missing`: layers
 *  and recordings the archive named and its folders lacked. */
/** The node stores whose saved bytes wait for their node's first use: the
 *  Spreadsheet workbooks, the meshes and the scenes. Same-id nodes must not keep the old
 *  document's; with no handle there is nothing to read, and they go. Both
 *  ways a board opens call this, so neither can miss one. */
function restoreNodeStores(mageDoc: MagerieDocument, handle: DocumentHandle | null): void {
    if (handle) {
        restoreSheets(mageDoc, handle)
        restoreMeshes(mageDoc, handle)
        restoreScenes(mageDoc, handle)
        restoreEffects(mageDoc, handle)
    } else {
        releaseAllSheets()
        releaseAllMeshes()
        releaseAllScenes()
        releaseAllEffects()
    }
}

export function adoptBakedBoard(
    opts: { archivePath?: string | null; backup?: { docId: string; data: BackupData }; filePath: string | null; isDirty: boolean },
    actions: AdoptBakedBoardActions,
): { segmentsLeft: number; missing: RecoveredArchive["missing"] } | null {
    let mageDoc: MagerieDocument | null = null
    let recoveredHandle: DocumentHandle | null = null
    let missing: RecoveredArchive["missing"] = { layers: 0, recordings: 0, assets: 0 }
    const open = (path: string) => openRecoveredArchive(path, getNodeRegistry(), actions.draftsDir())
    const archivePath = opts.backup ? opts.backup.data.archivePath : opts.archivePath
    if (opts.backup) {
        const source = openRecoveredSource(opts.backup.docId, opts.backup.data, open)
        mageDoc = source.document
        recoveredHandle = source.handle
        if (source.missing) missing = source.missing
    } else if (archivePath && magerie.fs?.exists(archivePath)) {
        const opened = open(archivePath)
        if (opened.ok) {
            recoveredHandle = opened.value.handle
            missing = opened.value.missing
            mageDoc = recoveredHandle.document
        } else {
            console.warn("[crash-recover] sidecar archive failed to open:", opened.error.message)
        }
    }
    if (!mageDoc) return null
    const graph = buildGraphFromMageDoc(mageDoc)

    let segmentsLeft = 0
    let draft: DocumentHandle | null = null
    if (recoveredHandle) {
        actions.setDocumentHandle(recoveredHandle)
        actions.restoreCanvasData(mageDoc)
        // applyOpenedDocument's restores, mirrored (recovery stays dirty and must not
        // touch recents): skipping them loads flipbook frames blank and the next save
        // destroys the real pixels. Segments are in the baking instance's
        // <instance>/timelapse, beside the <instance>/backups/ the archive came from.
        segmentsLeft = restoreTimelapseRecordings(mageDoc, recoveredHandle, { segmentFolder: crashedTimelapseDir(archivePath!) })
        restoreFlipbookFrames(mageDoc, recoveredHandle)
    } else {
        // No sidecar: a fresh draft. The pixels are lost.
        draft = openDraft(mageDoc.meta.name, actions.draftsDir(), "draft for crash recovery")
        if (draft) actions.setDocumentHandle(draft)
    }
    // A board with no file: its unread voice notes know it by the draft it had.
    const nowIn = (recoveredHandle ?? draft)?.documentPath
    if (opts.backup && !opts.filePath && nowIn) voiceBoardRecovered(nowIn)
    // Before the bump, as applyOpenedDocument's: the remount's first use
    // loads them. Missing here, a reload or a recovery gave every Mesh node
    // a new Cube and every Spreadsheet an empty workbook, and the next save
    // wrote those over the work.
    restoreNodeStores(mageDoc, recoveredHandle)

    actions.updateGraphRef(graph)
    actions.setDocumentName(mageDoc.meta.name || (opts.filePath ? filenameFromPath(opts.filePath) : "Recovered"))
    // Saves go to the original file: useDocumentOwner claims it, and says
    // who else has it open (the recovered work stays either way).
    actions.setFilePath(opts.filePath)
    actions.setIsDirty(opts.isDirty)
    actions.setInitialView(parseBoardView(mageDoc.workspace?.view))
    actions.bumpDocumentKey()
    actions.purgeRemovedInstanceStates()
    actions.setPipelineGraph(toExecutableNodes(graph.nodes), graph.connections)
    actions.setInitialBrushSlotIds(mageDoc.workspace?.brushSlots ?? undefined)
    actions.seedActionBar(mageDoc.workspace?.actionBar)
    // After the root is in place, as applyOpenedDocument does.
    actions.openSubgraphPath(parseSubgraphPath(mageDoc.workspace?.subgraphPath), parseBoardView(mageDoc.workspace?.view))
    return { segmentsLeft, missing }
}
