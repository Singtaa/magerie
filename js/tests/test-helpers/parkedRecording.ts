// Park a timelapse recording the way the app does (#821). Only two paths
// park one: a document open or recovery (restoreTimelapseRecordings) and a
// #804 eviction. Tests park through the first: each recording becomes its
// node's `timelapse-<nodeId>` asset in a fresh document, which is then
// restored, so the parked entry is the same document source a reopen makes.

import { createDocument } from "../../src/document"
import type { DocumentHandle } from "../../src/document"
import { restoreTimelapseRecordings } from "../../src/app"
import { getPendingTimelapseInfo, isPendingTimelapseInfoLoading, isTimelapseResuming } from "../../src/canvas"
import { flushAll } from "../framework"

export interface ParkedRecordings {
    /** The document the recordings stay in; parked entries read from it. */
    handle: DocumentHandle
    /** Close the document and delete its folder. */
    dispose: () => void
}

/** Park `recordings` (node id -> recording bytes, any format a load takes)
 *  as a document open parks them. Clears whatever was parked before, as an
 *  open does. */
export function parkRecordingsFromDocument(recordings: Record<string, ArrayBuffer | Uint8Array>): ParkedRecordings {
    const fs = magerie.fs
    const dir = fs.join(fs.tempDir, `magerie-parked-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
    fs.mkdir(dir, true)
    const created = createDocument(fs.join(dir, "parked.mage"), "parked")
    if (!created.ok) throw new Error(created.error.message)
    const handle = created.value
    for (const [nodeId, bytes] of Object.entries(recordings)) {
        const buffer = bytes instanceof ArrayBuffer
            ? bytes
            : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
        if (!handle.writeAsset(`timelapse-${nodeId}`, "timelapse", buffer)) throw new Error(`could not write ${nodeId}'s recording`)
    }
    restoreTimelapseRecordings(handle.document, handle)
    return {
        handle,
        dispose: () => {
            handle.close()
            if (fs.exists(dir)) fs.deleteRecursive(dir)
        },
    }
}

/** Wait until each node's parked recording has landed in the session that
 *  registered for it (a session resumes it off the main thread rather than
 *  loading it at registration). Real time, not advanceTime: the copy runs
 *  on a worker. False on timeout. */
export async function timelapseResumesLanded(nodeIds: readonly string[], timeoutMs = 10000): Promise<boolean> {
    const landed = () => nodeIds.every(id => !isTimelapseResuming(id))
    const start = Date.now()
    while (Date.now() - start < timeoutMs) {
        flushAll()
        if (landed()) return true
        await new Promise(r => setTimeout(r, 16))
    }
    return landed()
}

/** Ask for each node's parked recording shape and wait until it has landed
 *  (read on a worker). Real time. False on timeout. */
export async function timelapseInfosLanded(nodeIds: readonly string[], timeoutMs = 10000): Promise<boolean> {
    for (const id of nodeIds) getPendingTimelapseInfo(id)
    const landed = () => nodeIds.every(id => !isPendingTimelapseInfoLoading(id))
    const start = Date.now()
    while (Date.now() - start < timeoutMs) {
        flushAll()
        if (landed()) return true
        await new Promise(r => setTimeout(r, 16))
    }
    return landed()
}
