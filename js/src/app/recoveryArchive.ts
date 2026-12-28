// A crash backup's archive: the graph, where the user is, and every asset
// the bake writes, in one transaction. Alone, each write commits: a journal
// and a sync apiece, 4-12 ms each on Windows. The same writer makes a board
// that stands alone (`standalone`, a take's board, record/), begun at once
// and finished when its layers' readbacks land (beginStandaloneArchive).

import { buildDocumentFile, copyAssetBlobs } from "../document"
import type { DocumentResult } from "../document"
import { graphToDocumentGraph } from "../node-graph"
import type { BoardBake } from "../record"
import { writeBackupBoardPosition } from "./boardPosition"
import { bakeDocumentAssets, createBakeLayerCache, layerFilesInFlight, writeLayerFiles } from "./paintPersistence"
import type { RecoveryArchiveInputs, RecoveryArchiveTimes } from "./types"

/** Built as `<archive>.part` and renamed once closed, so a final name is
 *  always a whole archive. */
export function writeRecoveryArchive(archivePath: string, inputs: RecoveryArchiveInputs): DocumentResult<RecoveryArchiveTimes> {
    const t0 = Date.now()
    const docGraph = graphToDocumentGraph(inputs.graph)
    let bakeAt = t0, bakedAt = t0
    const built = buildDocumentFile(archivePath, inputs.name, (handle) => {
        handle.updateGraph(docGraph)
        handle.updateMeta({ name: inputs.name })
        writeBackupBoardPosition(handle, inputs.position.open, inputs.position.view, inputs.position.subgraphPath)
        return handle.save(() => {
            bakeAt = Date.now()
            if (inputs.standalone) {
                // The open document's pictures and what it staged, store to
                // store (Save As's copy); the bake below adds the layers.
                if (inputs.staged) copyAssetBlobs(inputs.staged, handle)
                bakeDocumentAssets(inputs.graph, handle, inputs.paint)
                handle.gcOrphanAssets({ retainedGraphs: [] })
            } else {
                // Recordings as manifests only: the segments stay in the
                // session's folder, which outlives the archive.
                bakeDocumentAssets(inputs.graph, handle, inputs.paint, { manifestOnly: true })
                // Named, not copied: the staging file outlives a crash.
                inputs.staged?.nameStagedIn(handle, docGraph)
            }
            bakedAt = Date.now()
        })
    })
    if (!built.ok) return built
    return { ok: true, value: { graphMs: bakeAt - t0, bakeMs: bakedAt - bakeAt, saveMs: Date.now() - bakedAt } }
}

/**
 * The board as it is now, as a file that stands alone, for a take (record/).
 * Here, on the main thread: each painted layer's readback is queued into a
 * layer cache of its own, behind the GPU work already submitted, so a stroke
 * after this cannot reach it; the graph is the one given (the board's now).
 * Off it: the readbacks, PNG encodes and hashes (the autosave's layer files,
 * #317). poll(), each frame, writes the archive once they have landed, every
 * layer from its file whatever it shows by then. `inputs.paint.cache` and
 * `options` are this bake's own. Without `layerFiles` (no layer folder yet)
 * the layers are encoded here, at once, as a crash backup's would be.
 */
export function beginStandaloneArchive(archivePath: string, inputs: RecoveryArchiveInputs, layerFiles: boolean): BoardBake {
    const t0 = Date.now()
    // One line a take: the press's share, the wait for the layers, and the
    // main thread's write once they land.
    const report = (beginMs: number, built: DocumentResult<RecoveryArchiveTimes>, landedAt: number) => {
        const times = built.ok ? ` graph=${built.value.graphMs}ms assets=${built.value.bakeMs}ms save=${built.value.saveMs}ms` : ` failed: ${built.error.message}`
        console.log(`[TAKE-BOARD] press=${beginMs}ms wait=${landedAt - t0 - beginMs}ms write=${Date.now() - landedAt}ms${times}`)
    }
    if (!layerFiles) {
        const built = writeRecoveryArchive(archivePath, { ...inputs, paint: { ...inputs.paint, options: { freshDocument: true, readSource: inputs.paint.options?.readSource } }, standalone: true })
        report(Date.now() - t0, built, Date.now())
        const now: { ok: true } | { ok: false; error: string } = built.ok ? { ok: true } : { ok: false, error: built.error.message }
        return { poll: () => now }
    }
    const cache = createBakeLayerCache()
    const { getInstanceState, getInstanceStateKeys } = inputs.paint
    writeLayerFiles(inputs.graph, getInstanceState, getInstanceStateKeys, cache)
    const beginMs = Date.now() - t0
    let done: { ok: true } | { ok: false; error: string } | null = null
    return {
        poll() {
            if (done) return done
            if (layerFilesInFlight(cache) > 0) return "pending"
            const landedAt = Date.now()
            const built = writeRecoveryArchive(archivePath, {
                ...inputs,
                paint: {
                    ...inputs.paint,
                    cache,
                    options: { freshDocument: true, fromLayerFiles: true, pinnedLayerFiles: true, readSource: inputs.paint.options?.readSource },
                },
                standalone: true,
            })
            report(beginMs, built, landedAt)
            done = built.ok ? { ok: true } : { ok: false, error: built.error.message }
            return done
        },
    }
}
