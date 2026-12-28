// Save a graph through the real .mage path and open it again: createDocument,
// updateGraph, save, close, then openDocument with the node registry, which
// runs io.ts's openDocumentCore (manifest JSON, migrateDocument,
// migrateDocumentNodes), the path every load takes. For round-trip checks:
// what a node carries must come back from disk the way the app reopens it.

import { getFS, hasNativeFS } from "../../src/fs"
import { createDocument, openDocument, hasArchive } from "../../src/document"
import type { AnyDocumentNode, DocumentNode, MagerieDocument } from "../../src/document"
import { getNodeRegistry } from "../../src/nodes"

/** A node as a test writes it: ports and position default to empty and 0,0. */
export type RoundTripNode = Omit<Partial<DocumentNode>, "type" | "params"> & { id: string; type: string; params: Record<string, unknown> }

/** True where the round trip can run: the native store and file system. */
export function documentRoundTripAvailable(): boolean {
    return hasArchive() && hasNativeFS()
}

/** Writes `nodes` (and `connections`) to a fresh .mage in a scratch folder,
 *  reopens it, deletes the folder, and returns the reopened document. */
export async function roundTripDocument(
    nodes: RoundTripNode[],
    connections: MagerieDocument["graph"]["connections"] = [],
): Promise<MagerieDocument> {
    const fs = getFS()
    const dir = fs.join(fs.tempDir, `magerie-roundtrip-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
    fs.mkdir(dir)
    try {
        const path = fs.join(dir, "round-trip.mage")
        const created = createDocument(path, "Round trip")
        if (!created.ok) throw new Error(`createDocument: ${created.error.message}`)
        const full = nodes.map(n => ({ x: 0, y: 0, label: n.id, inputs: [], outputs: [], ...n })) as unknown as AnyDocumentNode[]
        created.value.updateGraph({ nodes: full, connections })
        const saved = created.value.save()
        created.value.close()
        if (!saved.ok) throw new Error(`save: ${saved.error.message}`)
        const opened = openDocument(path, getNodeRegistry())
        if (!opened.ok) throw new Error(`openDocument: ${opened.error.message}`)
        return opened.value.document
    } finally {
        await fs.deleteRecursive(dir)
    }
}
