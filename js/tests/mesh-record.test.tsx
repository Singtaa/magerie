// Record Mode sees a Mesh node's mesh (docs/design/3d-mesh.md 4.4): the
// board hash a take's checkpoint keeps and a replay checks folds in each
// Mesh node's content hash through the general content-hasher hook
// (src/core/record/BoardHash.h), so an edit the params never show is drift a
// replay can see. Selection is not content; undo comes back to the same hash.

import { describe, test, expect, afterEach } from "./framework"
import { meshForNode, releaseAllMeshes } from "../src/mesh"

const NODE = "rec-mesh"

function entry(): string {
    const hashes = magerie.record!.boardHashes(true)
    const row = hashes?.nodes?.[NODE]
    expect(row === undefined ? "no entry" : "entry").toBe("entry")
    return row![0]
}

describe("mesh in Record Mode's board hash", () => {
    let graph: ReturnType<typeof magerie.graph.create> = null

    afterEach(() => {
        releaseAllMeshes()
        graph?.release()
        graph = null
    })

    test("a mesh edit moves the node's hash; a selection does not; undo and release bring it back", () => {
        graph = magerie.graph.create()!
        graph.addNode({ id: NODE, type: "mesh", x: 0, y: 0, params: {} })
        const paramsOnly = entry()
        // The node's mesh made (the Cube), bound to the node: its content counts.
        const meshId = meshForNode(NODE)!
        const cube = entry()
        expect(cube === paramsOnly ? "params only" : "content folded in").toBe("content folded in")
        // Selection is not content.
        const face = magerie.mesh!.elements(meshId)!.faces[0].id
        magerie.mesh!.apply(meshId, { op: "select", faces: [face] })
        expect(magerie.mesh!.info(meshId)!.selected.faces).toEqual([face])
        expect(entry()).toBe(cube)
        // One vertex moved: the params are the same, the hash is not.
        magerie.mesh!.apply(meshId, { op: "transform", verts: [magerie.mesh!.elements(meshId)!.verts[0].id], translate: [0, 0.25, 0] })
        const edited = entry()
        expect(edited === cube ? "unchanged" : "moved").toBe("moved")
        magerie.mesh!.undo(meshId)
        expect(entry()).toBe(cube)
        // Released (the document closed): the node has no content again.
        releaseAllMeshes()
        expect(entry()).toBe(paramsOnly)
    })

    test("two nodes with the same mesh hash alike; the board hash follows each", () => {
        graph = magerie.graph.create()!
        graph.addNode({ id: NODE, type: "mesh", x: 0, y: 0, params: {} })
        const before = magerie.record!.boardHashes(false)!.board
        meshForNode(NODE)
        const withCube = magerie.record!.boardHashes(false)!.board
        expect(withCube === before ? "unchanged" : "board moved").toBe("board moved")
        // A replay's board, built the same way, hashes the same.
        releaseAllMeshes()
        expect(magerie.record!.boardHashes(false)!.board).toBe(before)
        meshForNode(NODE)
        expect(magerie.record!.boardHashes(false)!.board).toBe(withCube)
    })
})
