// Meshes in the .mage (docs/design/3d-mesh.md section 5), the Spreadsheet's
// rule (sheetPersistence.ts). Each Mesh node's mesh is one `mesh` asset named
// for its node, `mesh-<nodeId>.mmesh` (src/core/mesh/MeshFormat.h), named by
// no param: it lives while its node does (assetReachability), so an edit
// never rewrites the document's params.
//
// A save writes a mesh only when it changed since the last write through the
// same handle (the user save and the autosave each track their own); opening
// parks the bytes and the node's first use loads them.

import type { DocumentHandle, MagerieDocument } from "../document"
import { meshAssetId, parseMeshAssetId } from "../document"
import { liveMeshForNode, keepsSavedMesh, parkMeshBytes, releaseAllMeshes } from "../mesh"

// Per handle: the mesh revision last written through it, by node.
const written = new WeakMap<DocumentHandle, Map<string, number>>()

/** The save's Mesh bake: a function of a node id. */
export function meshNodeBaker(handle: DocumentHandle): (nodeId: string) => void {
    let mine = written.get(handle)
    if (!mine) {
        mine = new Map()
        written.set(handle, mine)
    }
    const revisions = mine
    return (nodeId: string) => {
        // A mesh that did not load, or opened with a gap and is unedited,
        // keeps its saved bytes.
        if (keepsSavedMesh(nodeId)) return
        const meshId = liveMeshForNode(nodeId)
        if (meshId === undefined) return
        const assetId = meshAssetId(nodeId)
        // Selection is saved too (section 3.3), so every change counts.
        const revision = magerie.mesh!.info(meshId)?.revision ?? -1
        if (revisions.get(nodeId) === revision && handle.hasAsset(assetId)) return
        const bytes = magerie.mesh!.toBytes(meshId)
        if (!bytes || !handle.writeAsset(assetId, "mesh", bytes)) {
            console.warn(`mesh: node ${nodeId}'s mesh was not saved (${magerie.mesh!.lastError() || "the write failed"})`)
            return
        }
        revisions.set(nodeId, revision)
        // A save that rolls back did not keep it.
        handle.onSaveRollback(() => {
            if (revisions.get(nodeId) === revision) revisions.delete(nodeId)
        })
    }
}

/** An opened document: release the old meshes, park the saved ones. */
export function restoreMeshes(mageDoc: MagerieDocument, handle: DocumentHandle): void {
    releaseAllMeshes()
    for (const asset of mageDoc.assets) {
        if (asset.type !== "mesh") continue
        const nodeId = parseMeshAssetId(asset.id)
        if (nodeId === null) continue
        const id = asset.id
        const label = mageDoc.graph.nodes.find(n => n.id === nodeId)?.label
        parkMeshBytes(nodeId, () => handle.readAsset(id), label ? `the mesh "${label}"` : undefined)
    }
}
