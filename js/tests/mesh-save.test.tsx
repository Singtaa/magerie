// Meshes in the .mage (docs/design/3d-mesh.md section 5): each Mesh node's
// mesh is a `mesh` asset named for its node, written by the save's bake when
// it changed, parked on open and loaded on the node's first use, kept by the
// GC while its node lives. A mesh whose bytes do not load is never
// overwritten by the empty one its node then shows. A duplicate shares the
// source's mesh until either is edited.

import { describe, test, expect, afterEach } from "./framework"
import { createGraphNode } from "../src/node-graph"
import { meshNodeBaker, restoreMeshes } from "../src/app"
import { createDocument, openDocumentForEdit, meshAssetId, CURRENT_SCHEMA_VERSION } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { getNodeRegistry } from "../src/nodes"
import { meshForNode, peekMeshForNode, releaseAllMeshes, copyMeshToNode } from "../src/mesh"

const NODE = "mesh-save-n1"
const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e9)}`
const docPath = `${magerie.fs?.tempDir}/mesh-save-${stamp}.mage`
const handles: DocumentHandle[] = []

function graphWithMesh(): never {
    const node = createGraphNode({ type: "mesh", id: NODE, x: 0, y: 0, label: "Mesh" })
    return { nodes: [node], connections: [], annotations: [] } as never
}

/** A new document holding the node, saved with its mesh baked. */
function savedWith(edit: (meshId: string) => void): DocumentHandle {
    const made = createDocument(docPath, "Mesh Save")
    if (!made.ok) throw new Error("create failed")
    handles.push(made.value)
    made.value.updateGraph(graphWithMesh())
    edit(meshForNode(NODE)!)
    expect(made.value.save(() => meshNodeBaker(made.value)(NODE)).ok).toBe(true)
    return made.value
}

function reopen(): DocumentHandle {
    const opened = openDocumentForEdit(docPath, getNodeRegistry())
    if (!opened.ok) throw new Error("reopen failed")
    handles.push(opened.value)
    restoreMeshes(opened.value.document, opened.value)
    return opened.value
}

function countWrites(handle: DocumentHandle): () => number {
    let n = 0
    const write = handle.writeAsset.bind(handle)
    handle.writeAsset = (...args: Parameters<DocumentHandle["writeAsset"]>) => {
        n++
        return write(...args)
    }
    return () => n
}

describe("meshes in the document", () => {
    afterEach(() => {
        releaseAllMeshes()
        for (const h of handles.splice(0)) h.close()
        magerie.fs?.delete(docPath)
    })

    test("a new Mesh node is a Cube with no undo step to take it away", () => {
        const id = meshForNode("mesh-save-fresh")!
        const info = magerie.mesh!.info(id)!
        expect(`${info.vertices}/${info.edges}/${info.faces} undo ${magerie.mesh!.history(id)!.undo}`).toBe("8/12/6 undo 0")
        expect(info.origin).toMatchObject({ kind: "primitive", shape: "cube" })
    })

    test("a mesh saves as its node's asset and comes back on open: the same bytes, hash and selection", () => {
        let hash = ""
        let bytes: number[] = []
        const first = savedWith(id => {
            magerie.mesh!.apply(id, { op: "transform", verts: [magerie.mesh!.elements(id)!.verts[0].id], translate: [0, 0.5, 0] })
            magerie.mesh!.apply(id, { op: "select", faces: [magerie.mesh!.elements(id)!.faces[1].id] })
            hash = magerie.mesh!.info(id)!.hash
            bytes = Array.from(new Uint8Array(magerie.mesh!.toBytes(id)!))
        })
        expect(first.hasAsset(meshAssetId(NODE))).toBe(true)
        expect(first.document.schemaVersion).toBe(CURRENT_SCHEMA_VERSION)
        expect(CURRENT_SCHEMA_VERSION).toBe("2.11.0")
        first.close()
        handles.splice(0)
        releaseAllMeshes()

        reopen()
        // Parked, not loaded: the open reads nothing the board does not show.
        expect(peekMeshForNode(NODE)).toBeUndefined()
        // The saved mesh wins over a new Cube, and keeps its origin: one
        // vertex moved is edited work.
        const id = meshForNode(NODE)!
        const info = magerie.mesh!.info(id)!
        expect(info.hash).toBe(hash)
        expect(info.selected.faces).toHaveLength(1)
        expect(info.origin).toEqual({ kind: "edited" })
        expect(Array.from(new Uint8Array(magerie.mesh!.toBytes(id)!)).join(",") === bytes.join(",")).toBe(true)
        // A loaded mesh starts with no history to undo.
        expect(magerie.mesh!.undo(id)).toBe(false)
    })

    test("an unchanged mesh is not written again; an edit or a selection is", () => {
        const handle = savedWith(() => {})
        const writes = countWrites(handle)
        const bake = meshNodeBaker(handle)
        expect(handle.save(() => bake(NODE)).ok).toBe(true)
        expect(writes()).toBe(0)
        // The selection is saved with the mesh (section 3.3).
        const id = peekMeshForNode(NODE)!
        magerie.mesh!.apply(id, { op: "select", faces: [magerie.mesh!.elements(id)!.faces[0].id] })
        expect(handle.save(() => bake(NODE)).ok).toBe(true)
        expect(writes()).toBe(1)
        magerie.mesh!.apply(id, { op: "primitive", shape: "cone" })
        expect(handle.save(() => bake(NODE)).ok).toBe(true)
        expect(writes()).toBe(2)
    })

    test("a mesh whose bytes do not load stays as saved, says so in a toast naming the node, and the empty one its node shows is not written", () => {
        const made = createDocument(docPath, "Mesh Save")
        if (!made.ok) throw new Error("create failed")
        made.value.updateGraph(graphWithMesh())
        const junk = new Uint8Array([1, 2, 3, 4, 5]).buffer
        expect(made.value.writeAsset(meshAssetId(NODE), "mesh", junk)).toBe(true)
        expect(made.value.save().ok).toBe(true)
        made.value.close()

        const handle = reopen()
        const id = meshForNode(NODE)
        expect(id === null ? "none" : `${magerie.mesh!.info(id)!.faces} faces`).toBe("0 faces")
        // Not silent: a toast names the node and gives the reader's reason.
        const reason = magerie.mesh!.lastError()
        expect(reason.length).toBeGreaterThan(0)
        const toast = magerie.progress.getSnapshot().find(e => e.label === "Can't open the mesh \"Mesh\"")
        expect(toast?.error ?? "no toast").toContain(reason.slice(1).replace(/\.$/, ""))
        expect(toast?.error ?? "no toast").toContain("saving keeps the saved mesh")
        const writes = countWrites(handle)
        expect(handle.save(() => meshNodeBaker(handle)(NODE)).ok).toBe(true)
        expect(writes()).toBe(0)
        expect(new Uint8Array(handle.readAsset(meshAssetId(NODE))!)).toEqual(new Uint8Array(junk))
    })

    test("the GC keeps a mesh while its node lives and sweeps it once the node is gone", () => {
        const handle = savedWith(() => {})
        expect(handle.gcOrphanAssets()).not.toContain(meshAssetId(NODE))
        expect(handle.hasAsset(meshAssetId(NODE))).toBe(true)
        handle.updateGraph({ nodes: [], connections: [], annotations: [] } as never)
        expect(handle.gcOrphanAssets()).toContain(meshAssetId(NODE))
    })

    test("a duplicate starts as its source's mesh and goes its own way at its first edit", () => {
        const source = meshForNode("mesh-dup-a")!
        magerie.mesh!.apply(source, { op: "primitive", shape: "torus" })
        expect(copyMeshToNode("mesh-dup-b", "mesh-dup-a")).toBe(true)
        const copy = peekMeshForNode("mesh-dup-b")!
        expect(magerie.mesh!.info(copy)!.hash).toBe(magerie.mesh!.info(source)!.hash)
        magerie.mesh!.apply(copy, { op: "primitive", shape: "plane" })
        expect(`${magerie.mesh!.info(source)!.faces} ${magerie.mesh!.info(copy)!.faces}`).toBe("288 1")
        expect(`${magerie.mesh!.info(source)!.origin.kind}:${(magerie.mesh!.info(copy)!.origin as { shape?: string }).shape}`).toBe("primitive:plane")
        // A node with no mesh is nothing to copy.
        expect(copyMeshToNode("mesh-dup-c", "not-a-mesh-node")).toBe(false)
    })
})
