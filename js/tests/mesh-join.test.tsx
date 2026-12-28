// join (docs/design/3d-character-gap.md row 10): another mesh added beside
// this one as its own piece, with what it carries, loose or on a joint.
// Every mesh a test makes is freed.

import { describe, test, expect, afterEach } from "./framework"
import { base64Encode } from "../src/document"
import type { MeshOp, MeshOpOutcome } from "../src/magerie"
import { centreOnOrigin } from "./mesh-centred"

const made: string[] = []

function empty(): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    return id
}

function run(id: string, op: MeshOp): MeshOpOutcome {
    const out = magerie.mesh!.apply(id, op)
    if (out === null) throw new Error(magerie.mesh!.lastError())
    return out
}

function refusal(id: string, op: MeshOp): string {
    return magerie.mesh!.apply(id, op) === null ? magerie.mesh!.lastError() : "taken"
}

/** A mesh as the piece a join op carries. */
const piece = (id: string) => base64Encode(magerie.mesh!.toBytes(id)!)

type P = [number, number, number]
const square = (y: number, r = 0.1): P[] => [[r, y, r], [r, y, -r], [-r, y, -r], [-r, y, r]]
const near = (a: number, b: number) => Math.abs(a - b) < 1e-5

const JOINTS = [
    { name: "root", at: [0, 0, 0] as P },
    { name: "hand", parent: "root", at: [0.5, 1, 0] as P },
]

/** A weighted tube with a two-joint skeleton. */
function body(): string {
    const id = empty()
    run(id, { op: "skeleton", joints: JOINTS })
    run(id, { op: "loft", rings: [square(0), square(1)], caps: "both", weights: [[["root", 1]], [["hand", 1]]] })
    return id
}

/** A unit cube with UVs, about the origin. */
function cube(): string {
    const id = empty()
    run(id, { op: "primitive", shape: "cube", settings: { size: 1 } })
    centreOnOrigin(id)
    return id
}

describe("mesh join", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    test("a piece arrives beside what is there under new ids, scaled, turned and moved, with its UVs, as one undo step", () => {
        const id = cube()
        const before = magerie.mesh!.elements(id)!
        const hash = magerie.mesh!.info(id)!.hash
        const stone = cube()
        // A quarter turn about Y takes +X to -Z.
        const out = run(id, { op: "join", data: piece(stone), scale: 0.5, turn: [0, Math.SQRT1_2, 0, Math.SQRT1_2], at: [3, 0, 0] })
        expect(out.edit).toBe(true)
        expect(out.made.verts).toHaveLength(8)
        expect(out.made.edges).toHaveLength(12)
        expect(out.made.faces).toHaveLength(6)
        const after = magerie.mesh!.elements(id)!
        expect(after.verts).toHaveLength(16)
        expect(after.faces).toHaveLength(12)
        // What was there is as it was, and no id is shared.
        expect(after.verts.slice(0, 8)).toEqual(before.verts)
        const old = new Set(before.verts.map(v => v.id))
        expect(out.made.verts.some(v => old.has(v))).toBe(false)
        // The piece: half the size, round (3, 0, 0).
        const added = after.verts.slice(8)
        for (const v of added) expect(near(Math.abs(v.co[0] - 3), 0.25) && near(Math.abs(v.co[1]), 0.25) && near(Math.abs(v.co[2]), 0.25)).toBe(true)
        // Vertex by vertex: (x, y, z) to (3 + z / 2, y / 2, -x / 2).
        const from = magerie.mesh!.elements(stone)!.verts
        for (let i = 0; i < 8; i++) {
            const [x, y, z] = from[i].co
            expect(near(added[i].co[0], 3 + z / 2) && near(added[i].co[1], y / 2) && near(added[i].co[2], -x / 2)).toBe(true)
        }
        // Its faces keep their UVs.
        const fromFaces = magerie.mesh!.elements(stone)!.faces
        expect(after.faces.slice(6).map(f => f.uvs)).toEqual(fromFaces.map(f => f.uvs))
        // The two are separate skins: nothing links them.
        run(id, { op: "select", faces: [after.faces[0].id] })
        run(id, { op: "select", linked: "faces" })
        expect(magerie.mesh!.info(id)!.selected.faces).toHaveLength(6)
        expect(magerie.mesh!.info(id)!.valid).toBe(true)
        run(id, { op: "select", faces: [] })
        expect(magerie.mesh!.undo(id)).toBe(true)
        expect(magerie.mesh!.info(id)!.hash).toBe(hash)
    })

    test("a piece carries its hard edges, smooth faces and named numbers", () => {
        const stone = cube()
        const el = magerie.mesh!.elements(stone)!
        run(stone, { op: "shade", smooth: true, faces: [el.faces[0].id] })
        run(stone, { op: "attribute", name: "grit", verts: [el.verts[0].id, el.verts[1].id], values: [0.25, 0.75] })
        const id = cube()
        run(id, { op: "join", data: piece(stone), at: [2, 0, 0] })
        const after = magerie.mesh!.elements(id)!
        expect(after.faces[6].smooth).toBe(true)
        expect(after.faces[7].smooth).toBe(false)
        // The numbers arrive on the piece and are 0 on what was there.
        expect(after.verts.map(v => v.attributes!.grit)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0.25, 0.75, 0, 0, 0, 0, 0, 0])
    })

    test("on a joint the piece sits from the joint's rest place, rides it alone, and moves with it", () => {
        const id = body()
        const stone = cube()
        const out = run(id, { op: "join", data: piece(stone), joint: "hand", scale: 0.2, at: [0, 0.1, 0] })
        expect(out.label).toContain("on hand")
        const el = magerie.mesh!.elements(id)!
        const added = el.verts.slice(8)
        expect(added).toHaveLength(8)
        for (const v of added) {
            // Round the hand at (0.5, 1, 0), lifted 0.1.
            expect(near(Math.abs(v.co[0] - 0.5), 0.1) && near(Math.abs(v.co[1] - 1.1), 0.1) && near(Math.abs(v.co[2]), 0.1)).toBe(true)
            expect(v.weights).toEqual([[1, 1]])
        }
        // The body's own weights are untouched.
        expect(el.verts[0].weights).toEqual([[0, 1]])
        // The joint moves, and the piece with it by the same step.
        run(id, { op: "clip", name: "raise", fps: 1, translations: { hand: [[0.5, 1, 0], [0.5, 1.4, 0.3]] } })
        const rest = magerie.mesh!.posed(id)!, up = magerie.mesh!.posed(id, "raise", 1)!
        for (let i = 8; i < 16; i++) {
            expect(near(up.positions[i * 3 + 1] - rest.positions[i * 3 + 1], 0.4) && near(up.positions[i * 3 + 2] - rest.positions[i * 3 + 2], 0.3)).toBe(true)
        }
        expect(near(up.positions[1], rest.positions[1])).toBe(true)
        // The file is one skinned mesh with every vertex weighted.
        const glb = magerie.mesh!.toGlb(id, "Carrier")!
        expect(glb.joints).toBe(2)
        expect(glb.unweighted).toBe(0)
        expect(glb.triangles).toBe(12 + 12)
        // By index too.
        run(id, { op: "join", data: piece(stone), joint: 0, scale: 0.1 })
        expect(magerie.mesh!.elements(id)!.verts[16].weights).toEqual([[0, 1]])
    })

    test("a piece with weights and a skeleton keeps them, its joints found by name", () => {
        // The piece's skeleton lists the same joints in another order.
        const glove = empty()
        run(glove, { op: "skeleton", joints: [{ name: "hand", at: [0.5, 1, 0] }, { name: "root", at: [0, 0, 0] }] })
        run(glove, { op: "loft", rings: [square(0.9, 0.12), square(1.1, 0.12)], weights: [[["hand", 3], ["root", 1]], [["hand", 1]]] })
        expect(magerie.mesh!.elements(glove)!.verts[0].weights).toEqual([[0, 0.75], [1, 0.25]])
        const id = body()
        run(id, { op: "join", data: piece(glove) })
        const el = magerie.mesh!.elements(id)!
        // In the body's skeleton hand is joint 1 and root joint 0.
        expect(el.verts[8].weights).toEqual([[1, 0.75], [0, 0.25]])
        expect(el.verts[12].weights).toEqual([[1, 1]])
        expect(magerie.mesh!.info(id)!.skeleton!.map(j => j.name)).toEqual(["root", "hand"])

        // A joint this skeleton lacks, and a mesh with no skeleton, are refused in words.
        const other = empty()
        run(other, { op: "skeleton", joints: [{ name: "root", at: [0, 0, 0] }] })
        run(other, { op: "loft", rings: [square(0), square(1)] })
        expect(refusal(other, { op: "join", data: piece(glove) })).toContain("weighted to the joint hand")
        const bare = cube()
        expect(refusal(bare, { op: "join", data: piece(glove) })).toContain("this mesh has none")
        // A piece with neither arrives unweighted beside a weighted body.
        run(id, { op: "join", data: piece(bare), at: [5, 0, 0] })
        expect(magerie.mesh!.elements(id)!.verts[16].weights).toEqual([])
    })

    test("join refuses no piece, a piece that is no mesh, an empty one, a scale of 0, and a joint the mesh has not", () => {
        const id = cube()
        const hash = magerie.mesh!.info(id)!.hash
        const stone = cube()
        expect(refusal(id, { op: "join" })).toContain("needs from")
        expect(refusal(id, { op: "join", data: "bm90IGEgbWVzaA==" })).toContain("the piece is not a .mmesh file")
        expect(refusal(id, { op: "join", data: piece(empty()) })).toContain("an empty mesh")
        expect(refusal(id, { op: "join", data: piece(stone), scale: 0 })).toContain("scale is a number above 0")
        expect(refusal(id, { op: "join", data: piece(stone), turn: [0, 0, 0, 0] })).toContain("turn is a rotation")
        expect(refusal(id, { op: "join", data: piece(stone), joint: "hand" })).toContain("this mesh has no skeleton yet")
        const rigged = body()
        expect(refusal(rigged, { op: "join", data: piece(stone), joint: "elbow" })).toContain("one of the skeleton's joints")
        expect(magerie.mesh!.info(id)!.hash).toBe(hash)
    })
})
