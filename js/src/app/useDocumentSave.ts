// A person's save (Save, Save As, save on close) first waits, off the main
// thread, for each dirty layer's file in the autosave's layer folder, then
// bakes from those bytes: it encodes no layer inside the keypress. saveToPath
// itself stays synchronous (the MCP save calls it directly) and encodes
// whatever has no current file.
//
// A person's save shows a failure as an alert; an agent's passes quiet and
// reads the result, because nobody is there to dismiss a modal.
//
// A document on a network share is open on a local working copy
// (document/workingCopy.ts): a save commits there, then copies the file back
// to the share after checking nobody else saved it since. It reads as saved
// once that lands; a share that changed meanwhile asks (Save As, Replace
// Their Version, Cancel). A save onto a new share path makes its working copy
// first (prepareSaveTarget), so SQLite never opens a share file.

import { useCallback, useRef } from "react"
import type { MutableRefObject } from "react"
import type { Graph } from "../node-graph"
import { bakeDocumentAssets, prepareSaveLayerFiles } from "./paintPersistence"
import type { ActionLog } from "../actions"
import { graphToDocumentGraph } from "../node-graph"
import { openDocumentForEdit, createDocument, copyAssetBlobs } from "../document"
import { deleteDraftIfDraftPath } from "../document"
import {
    closeDocumentHandle, closeWorkingCopy, conflictPromptWords, copyBackToShare, isWorkingCopyHandle,
    prepareSaveTarget, shareName, workingCopyWanted,
} from "../document"
import type { DocumentUpload } from "../document"
import type { WorkingCopyCopyBack } from "../magerie"
import { getNodeRegistry } from "../nodes"
import { replayTakePath } from "../record"
import { voiceBoardSaved } from "../voice"
import type { DocumentHandle } from "../document"
import type { BoardView, SavedSubgraphLevel } from "../document"
import { writeBoardPosition } from "./boardPosition"
import type { SaveOutcome, BakeLayerCache, UseDocumentSaveOptions, UseDocumentSaveResult } from "./types"

// A copy smaller than this is over before the title could show it.
const SAVE_PROGRESS_FROM_BYTES = 64 * 1024 * 1024

/** A save onto a path that is not the document's own: where to create it
 *  (prepareSaveTarget's working copy for a share path). */
export interface SaveTarget {
    storePath?: string
    /** The person chose Replace Their Version for a file another machine
     *  replaced on this disk: write over theirs from this handle. */
    replaceMoved?: boolean
}

export function useDocumentSave(opts: UseDocumentSaveOptions): UseDocumentSaveResult {
    // The newest copy-back is the one the title shows; an older one landing
    // after a newer started leaves it.
    const uploadSeqRef = useRef(0)
    const saveAsRef = useRef<() => void>(() => {})
    // The handle that took over from another in a save (Save As).
    const savedAsRef = useRef(new WeakMap<DocumentHandle, DocumentHandle>())

    // A copy-back under way, to its end: the title says where it is, and a
    // person is asked when the share changed.
    const settleUpload = useCallback(async (
        handle: DocumentHandle, upload: Promise<WorkingCopyCopyBack>, quiet: boolean,
    ): Promise<boolean> => {
        const documentPath = handle.documentPath
        const seq = ++uploadSeqRef.current
        const current = () => seq === uploadSeqRef.current && opts.docHandleRef.current === handle
        opts.setUpload?.({ kind: "uploading", documentPath })
        const r = await upload
        if (!current()) return r.outcome === "landed"
        if (r.outcome === "landed") {
            opts.setUpload?.(null)
            return true
        }
        // Not on the share: the upload state keeps the window unsaved
        // (useDocumentLifecycle), whatever is edited meanwhile.
        if (r.outcome === "failed") {
            opts.setUpload?.({ kind: "failed", documentPath, reason: r.reason })
            console.warn(`[working-copy] copy-back of ${documentPath} failed: ${r.reason}`)
            if (!quiet) {
                magerie.dialog.showAlert({
                    title: `Not Saved to ${shareName(documentPath)}`,
                    message: `Saved on this computer. ${r.reason}`,
                    buttons: ["OK"],
                }, () => {})
            }
            return false
        }
        opts.setUpload?.({ kind: "conflict", documentPath })
        if (quiet) return false
        const words = conflictPromptWords(documentPath)
        const choice = await new Promise<number>(resolve => magerie.dialog.showAlert({
            title: words.title, message: words.message, buttons: words.buttons,
            defaultButtonIndex: 0, cancelButtonIndex: 2,
        }, resolve))
        if (!current()) return false
        if (choice === 0) {
            saveAsRef.current()
            return false
        }
        if (choice === 1) {
            const forced = copyBackToShare(handle, true)
            if (!forced) return false
            return settleUpload(handle, forced, quiet)
        }
        return false
    }, [opts])

    // A file open in place that another machine's copy-back replaced on this
    // disk (Mac): SQLite refuses the save, so the person is asked instead.
    const saveToPathRef = useRef<(savePath: string, graph: Graph, options?: { quiet?: boolean } & SaveTarget) => SaveOutcome>(
        () => ({ ok: false, error: "not ready" }))
    const askMoved = useCallback(async (savePath: string) => {
        const words = conflictPromptWords(savePath)
        const choice = await new Promise<number>(resolve => magerie.dialog.showAlert({
            title: words.title, message: words.message, buttons: words.buttons,
            defaultButtonIndex: 0, cancelButtonIndex: 2,
        }, resolve))
        if (opts.docHandleRef.current?.documentPath !== savePath) return
        if (choice === 0) saveAsRef.current()
        else if (choice === 1) saveToPathRef.current(savePath, opts.graphRef.current, { replaceMoved: true })
    }, [opts])

    const saveToPath = useCallback((savePath: string, graph: Graph, options?: { quiet?: boolean } & SaveTarget): SaveOutcome => {
        const fail = (title: string, message: string): SaveOutcome => {
            if (!options?.quiet) magerie.dialog.showAlert({ title, message, buttons: ["OK"] }, () => {})
            return { ok: false, error: message }
        }
        // A replay's board is the player's scratch copy (record/replay.ts).
        if (replayTakePath()) return fail("A replay is not saved", "The take stays as it was recorded.")
        const graphToSave = opts.subgraphPathRef.current.length > 0
            ? opts.reconstructRootGraph()
            : graph
        const docGraph = graphToDocumentGraph(graphToSave)

        // A new path opens or creates its handle WHILE the current one stays
        // live: until the new file holds the board, the old handle (and a
        // draft's file) are the only copy of its assets.
        const current = opts.docHandleRef.current
        const sameDocument = !!current && current.documentPath === savePath
        if (current && sameDocument && !isWorkingCopyHandle(current) && !options?.replaceMoved && current.hasMoved()) {
            if (!options?.quiet) void askMoved(savePath)
            return { ok: false, error: `${savePath} was replaced by another save since it was opened.` }
        }
        let handle: DocumentHandle | null = sameDocument && !options?.replaceMoved ? current : null
        const source = handle ? null : current
        let createdPath: string | null = null
        if (!handle) {
            const storePath = options?.storePath ?? savePath
            if (storePath === savePath && workingCopyWanted(savePath)) {
                // Only prepareSaveTarget's working copy may hold a share document.
                return fail("Save Failed", `Saving onto ${shareName(savePath)} needs Save As here.`)
            }
            const editResult = storePath === savePath ? openDocumentForEdit(savePath, getNodeRegistry()) : null
            if (editResult?.ok) {
                handle = editResult.value
            } else if (editResult?.error.code === "NEWER_VERSION") {
                return fail("Save Failed", `${editResult.error.message} Nothing was saved over it: save under another name.`)
            } else {
                const createResult = createDocument(storePath, opts.documentNameRef.current)
                if (!createResult.ok) {
                    if (storePath !== savePath) void closeWorkingCopy(storePath, true)
                    return fail("Save Failed", createResult.error.message)
                }
                handle = createResult.value
                createdPath = storePath
            }
        }

        // One transaction with the manifest: a crash before the commit leaves
        // the last save whole, a throw rolls it all back.
        const doc = handle
        const saveResult = doc.save(() => {
            if (source) {
                // Store to store, never through JS.
                copyAssetBlobs(source, doc)
                // The same blobs: compacted when the source was.
                if (source.document.meta.picturesStoredOnce) doc.updateMeta({ picturesStoredOnce: true })
                const workspace = source.document.workspace
                if (workspace) doc.updateWorkspace(workspace)
            }
            // Rides every save; navigating alone never dirties the document.
            writeBoardPosition(doc, opts.getBoardView?.(), opts.getSubgraphPath?.())

            doc.updateGraph(docGraph)
            doc.updateMeta({ name: opts.documentNameRef.current })
            // The ROOT graph, not `graph` (the subgraph interior when saving
            // inside one). Before gcOrphanAssets, so fresh blobs survive.
            bakeDocumentAssets(graphToSave, doc, {
                getInstanceState: opts.getNodeInstanceState,
                getInstanceStateKeys: opts.getNodeInstanceStateKeys,
                cache: opts.bakeCache,
                setInstanceState: opts.setNodeInstanceState,
                options: { fromLayerFiles: opts.bakeCache !== undefined && (opts.layerFilesReady?.() ?? false) },
            }, { reportFailures: true, compactOlder: true })

            // A file from before 2026-10-19 names its saved thumbnails here;
            // nothing shows them any more, so the map goes
            // and the GC below takes their blobs.
            const { thumbnails: _unshown, ...workspace } = doc.document.workspace ?? {}
            if (_unshown) doc.updateWorkspace(workspace)

            // Without this a deleted Image node's bytes stay and the .mage never
            // shrinks. What the undo history can restore counts as live:
            // delete a picture, save, Cmd+Z, and it comes back to its bytes.
            const log = opts.historyLogRef?.current
            doc.gcOrphanAssets({ retainedGraphs: log ? log.getActions().flatMap(a => a.retainedGraphs ?? []) : [] })
        })
        // Renamed over while the save ran (the check above came first):
        // SQLite refused the commit, or it went to the file no longer at the
        // path. Either way asked, as before a save, never a bare error.
        if (doc === current && !isWorkingCopyHandle(doc) && doc.hasMoved()) {
            if (!options?.quiet) void askMoved(savePath)
            return { ok: false, error: `${savePath} was replaced by another save while this one ran.` }
        }
        if (!saveResult.ok) {
            if (doc !== current) {
                const created = createdPath
                void closeDocumentHandle(doc, true)
                if (created && created === savePath) magerie.fs.delete(created)
            }
            return fail("Save Failed", saveResult.error.message)
        }
        if (doc !== current) {
            // A draft's file is deleted; a real file stays: Save As copies.
            // The old document stays as it was last saved, so its working
            // copy goes without a copy-back.
            if (current) {
                savedAsRef.current.set(current, doc)
                const oldPath = current.documentPath
                void closeDocumentHandle(current, true)
                deleteDraftIfDraftPath(oldPath)
                voiceBoardSaved(oldPath, savePath)
            }
            opts.setDocHandle(doc)
            opts.docHandleRef.current = doc
            opts.setUpload?.(null)
        }

        // documentName is not updated: it is meta.name, set in the title
        // popover, not the file name.
        opts.setIsDirty(false)
        opts.markGraphSavedRef.current?.()
        opts.setFilePath(savePath)
        opts.addRecentDocument(savePath)
        const upload = copyBackToShare(doc)
        if (!upload) return { ok: true }
        return { ok: true, upload: settleUpload(doc, upload, options?.quiet ?? false) }
    }, [opts, settleUpload, askMoved])
    saveToPathRef.current = saveToPath

    // A save onto a path that is not the document's own claims that path's
    // owner file first (someone with it open is asked about). False when the
    // person cancels; a save that then fails lets the claim go.
    const claimSavePath = useCallback(async (path: string): Promise<boolean> => {
        if (!opts.claimDocument || path === opts.filePathRef.current) return true
        return opts.claimDocument(path, "save")
    }, [opts])
    const saveClaimed = useCallback((path: string, graph: Graph, target?: SaveTarget): SaveOutcome => {
        const outcome = saveToPath(path, graph, target)
        if (!outcome.ok && path !== opts.filePathRef.current) opts.abandonClaim?.(path)
        return outcome
    }, [opts, saveToPath])
    // Before a save onto a path that is not the document's own: a share path
    // gets its working copy. Null (and an alert) when that fails.
    const prepareTarget = useCallback(async (path: string): Promise<SaveTarget | null> => {
        if (opts.docHandleRef.current?.documentPath === path) return {}
        const target = await prepareSaveTarget(path)
        if (target.ok) return target.storePath === path ? {} : { storePath: target.storePath }
        magerie.dialog.showAlert({ title: "Save Failed", message: target.message, buttons: ["OK"] }, () => {})
        if (path !== opts.filePathRef.current) opts.abandonClaim?.(path)
        return null
    }, [opts])

    // Before a save into the open document, a worker copies the staged bytes
    // its graph references into the file (#1084), so the save itself only
    // points rows at them and the board stays live through a large one.
    const precopyStaged = useCallback(async (path: string) => {
        const doc = opts.docHandleRef.current
        if (!doc?.prepareSave || doc.documentPath !== path) return
        const graph = opts.subgraphPathRef.current.length > 0 ? opts.reconstructRootGraph() : opts.graphRef.current
        try {
            await doc.prepareSave(graphToDocumentGraph(graph), (done, total) => {
                if (total >= SAVE_PROGRESS_FROM_BYTES) opts.setSaveProgress?.(done / total)
            })
        } catch (err) {
            console.warn("[save] staged copy:", err)
        } finally {
            opts.setSaveProgress?.(null)
        }
    }, [opts])

    // A person's saves run in order, each after its layer files land: a second
    // Cmd+S or a close during the wait queues rather than races. Nothing is
    // written before the wait ends.
    const saveQueueRef = useRef<Promise<void>>(Promise.resolve())
    const inTurn = useCallback((save: () => Promise<void>) => {
        saveQueueRef.current = saveQueueRef.current.then(save).catch(err => console.error("[save]", err))
    }, [])
    const afterLayerFiles = useCallback(async (path: string) => {
        const cache = opts.bakeCache
        if (cache && (opts.layerFilesReady?.() ?? false)) {
            const graph = opts.subgraphPathRef.current.length > 0 ? opts.reconstructRootGraph() : opts.graphRef.current
            try {
                await prepareSaveLayerFiles(graph, opts.getNodeInstanceState, opts.getNodeInstanceStateKeys, cache)
            } catch (err) {
                console.warn("[save] layer files:", err)
            }
        }
        await precopyStaged(path)
    }, [opts, precopyStaged])

    // A save onto a path a person chose. Its claim and its working copy are
    // part of its turn: a Save pressed during them waits behind it (#1237).
    // `done` hears how it ended, also when it threw.
    const saveOnto = useCallback((path: () => string, done?: (outcome: SaveOutcome) => void) => inTurn(async () => {
        let outcome: SaveOutcome = { ok: false, error: "not saved" }
        try {
            const to = path()
            if (!await claimSavePath(to)) return
            const target = await prepareTarget(to)
            if (!target) return
            await afterLayerFiles(to)
            outcome = saveClaimed(to, opts.graphRef.current, target)
        } finally {
            done?.(outcome)
        }
    }), [opts, inTurn, claimSavePath, prepareTarget, afterLayerFiles, saveClaimed])

    // The open document's file when a save's turn comes: a Save As ahead of
    // it in the queue moves the document, and the save follows it, never back
    // over the file before it (#1237).
    const fileInTurn = useCallback((currentPath: string) => {
        const pressed = opts.docHandleRef.current
        return () => {
            let doc = pressed
            for (let next = doc; next; next = savedAsRef.current.get(next) ?? null) doc = next
            return doc && doc !== pressed ? doc.documentPath : currentPath
        }
    }, [opts])

    const handleSaveDocumentAs = useCallback(() => {
        const defaultName = opts.filePathRef.current
            ? opts.filePathRef.current.split("/").pop() ?? "New Magerie Doc.mage"
            : "New Magerie Doc.mage"

        magerie.dialog.showSaveDialog({
            title: "Save Document",
            defaultName,
            filters: [{ name: "Magerie Document", extensions: ["mage"] }],
        }, (path: string) => {
            if (path) saveOnto(() => path)
        })
    }, [opts, saveOnto])
    saveAsRef.current = handleSaveDocumentAs

    const handleSaveDocument = useCallback(() => {
        const currentPath = opts.filePathRef.current
        if (currentPath) {
            const file = fileInTurn(currentPath)
            inTurn(async () => {
                await afterLayerFiles(file())
                saveToPath(file(), opts.graphRef.current)
            })
        } else {
            handleSaveDocumentAs()
        }
    }, [opts, saveToPath, handleSaveDocumentAs, inTurn, afterLayerFiles, fileInTurn])

    // Native closes the window on true, so a failed save must pass false. On
    // a share, true waits for the copy-back to land.
    const completeWith = useCallback((outcome: SaveOutcome) => {
        if (!outcome.ok) {
            magerie.document?.completeSave(false)
            return
        }
        if (!outcome.upload) {
            magerie.document?.completeSave(true)
            return
        }
        void outcome.upload.then(landed => magerie.document?.completeSave(landed))
    }, [])
    const handleNativeSaveRequest = useCallback((nativeSavePath?: string) => {
        const currentPath = opts.filePathRef.current
        if (nativeSavePath) return saveOnto(() => nativeSavePath, completeWith)
        if (currentPath) return saveOnto(fileInTurn(currentPath), completeWith)
        // Windows only: macOS's NSDocument shows its own panel and passes the
        // path. completeSave fires from the async dialog's callback.
        const defaultName = opts.documentNameRef.current
            ? `${opts.documentNameRef.current}.mage`
            : "New Magerie Doc.mage"
        magerie.dialog.showSaveDialog({
            title: "Save Document",
            defaultName,
            filters: [{ name: "Magerie Document", extensions: ["mage"] }],
        }, (path: string) => {
            if (path) saveOnto(() => path, completeWith)
            else magerie.document?.completeSave(false)
        })
    }, [opts, saveOnto, fileInTurn, completeWith])

    return { saveToPath, handleSaveDocumentAs, handleSaveDocument, handleNativeSaveRequest }
}
