// Magerie Asset Library — Seed
//
// One-time bootstrap that materializes `assets/mal/library.mage` as an
// empty .mage with the right metadata. We (the devs) populate MAL by
// opening it in Magerie itself (`./run.sh --mal`), adding exported
// Brush / Image / Subgraph nodes, and saving. The seed exists only to
// guarantee the file is always *present* (so the loader and copy
// pipelines have something to point at) — its initial content is empty
// on purpose.
//
// `seedMalIfMissing` skips when the file already parses, so re-running
// is harmless. Deleting the .mage to "reset MAL" produces a fresh empty
// file on the next run.

import {
    createDocument,
    openDocumentReadOnly,
    hasArchive,
    type DocumentHandle,
    type DocumentGraph,
} from "../document"

const MAL_DOC_NAME = "Magerie Asset Library"

/**
 * Materialize a fresh empty MAL .mage at `filePath`.
 * Overwrites any existing file at that path.
 */
function seedMal(filePath: string): { ok: true } | { ok: false; error: string } {
    if (!hasArchive()) return { ok: false, error: "BlobStore API not available" }

    const created = createDocument(filePath, MAL_DOC_NAME)
    if (!created.ok) return { ok: false, error: created.error.message }

    return populate(created.value)
}

/**
 * If the file at `filePath` already exists and parses, leave it alone.
 * Otherwise create + seed it.
 */
export function seedMalIfMissing(filePath: string): { ok: true; created: boolean } | { ok: false; error: string } {
    if (!hasArchive()) return { ok: false, error: "BlobStore API not available" }

    const existing = openDocumentReadOnly(filePath)
    if (existing.ok) {
        existing.value.close()
        return { ok: true, created: false }
    }

    const seedResult = seedMal(filePath)
    if (!seedResult.ok) return seedResult
    return { ok: true, created: true }
}

function populate(handle: DocumentHandle): { ok: true } | { ok: false; error: string } {
    const graph: DocumentGraph = { nodes: [], connections: [] }

    handle.updateGraph(graph)
    handle.updateMeta({ name: MAL_DOC_NAME })

    const saveResult = handle.save()
    handle.close()

    if (!saveResult.ok) return { ok: false, error: saveResult.error.message }
    return { ok: true }
}
