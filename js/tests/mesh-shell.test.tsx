// The shell op (docs/design/3d-character-gap.md section 20): a second skin
// over the part of a mesh where a vertex attribute passes a number, lifted
// along the normals and cut where the number is crossed. The strip here is
// two 1 m quads lying flat, facing up, with "hair" 1 at x = 0 and x = 1 and
// 0 at x = 2: the cut runs at x = 1.5. Every mesh a test makes is freed.

import { describe, test, expect, afterEach } from "./framework"
import type { MeshElements, MeshOp, MeshOpOutcome } from "../src/magerie"

const made: string[] = []

function els(id: string): MeshElements {
    return magerie.mesh!.elements(id)!
}

function run(id: string, op: MeshOp): MeshOpOutcome {
    const out = magerie.mesh!.apply(id, op)
    if (out === null) throw new Error(magerie.mesh!.lastError())
    return out
}

function refusal(id: string, op: MeshOp): string {
    return magerie.mesh!.apply(id, op) === null ? magerie.mesh!.lastError() : "taken"
}

/** The strip, with `hair` on the vertices at x = 0, 1 and 2. */
function strip(hair: [number, number, number] = [1, 1, 0]): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    run(id, {
        op: "build",
        verts: [[0, 0, 0], [1, 0, 0], [2, 0, 0], [0, 0, 1], [1, 0, 1], [2, 0, 1]],
        faces: [[0, 3, 4, 1], [1, 4, 5, 2]],
        uvs: [[[0, 0], [0, 1], [0.5, 1], [0.5, 0]], [[0.5, 0], [0.5, 1], [1, 1], [1, 0]]],
        attributes: { hair: [hair[0], hair[1], hair[2], hair[0], hair[1], hair[2]] },
    })
    return id
}

const near = (a: number, b: number) => Math.abs(a - b) < 1e-5

/** The vertices an op made, as "x,y,z" rounded to a millimetre, sorted. */
function places(id: string, out: MeshOpOutcome): string[] {
    const ids = new Set(out.made.verts)
    return els(id).verts.filter(v => ids.has(v.id)).map(v => v.co.map(c => (Math.round(c * 1000) / 1000).toString()).join(",")).sort()
}

/** The area of the made faces seen from above: over 0 when they face up. */
function areaUp(id: string, out: MeshOpOutcome): number {
    const el = els(id)
    const at = new Map(el.verts.map(v => [v.id, v.co]))
    const ids = new Set(out.made.faces)
    let sum = 0
    for (const f of el.faces) {
        if (!ids.has(f.id)) continue
        for (let i = 0; i < f.verts.length; i++) {
            const p = at.get(f.verts[i])!, q = at.get(f.verts[(i + 1) % f.verts.length])!
            sum += (p[2] * q[0] - q[2] * p[0]) / 2
        }
    }
    return sum
}

describe("Mesh shell", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    test("shell covers where the attribute is over the cut, lifted along the normals, and cuts the face the line crosses", () => {
        const id = strip()
        const out = run(id, { op: "shell", by: "hair", lift: 0.1 })
        expect(out.label).toBe("Shell of 3 faces")
        // The four kept vertices' twins, and three where the cut crosses: the
        // far edge, the fan's diagonal and the near edge of the second quad.
        expect(places(id, out)).toEqual(["0,0.1,0", "0,0.1,1", "1,0.1,0", "1,0.1,1", "1.5,0.1,0", "1.5,0.1,0.5", "1.5,0.1,1"])
        expect(out.made.faces).toHaveLength(3)
        // The whole quad stays a quad; the cut one is what is left of its triangles.
        const el = els(id)
        const faces = el.faces.filter(f => out.made.faces.includes(f.id))
        expect(faces.map(f => f.verts.length).sort()).toEqual([3, 4, 4])
        // It faces the way the skin does, and covers x = 0 to 1.5.
        expect(near(areaUp(id, out), 1.5)).toBe(true)
        // The mesh under it stays.
        expect(el.faces).toHaveLength(5)
        expect(el.verts).toHaveLength(13)
    })

    test("a shell vertex carries the attributes and the UVs of the place it came from", () => {
        const id = strip()
        const out = run(id, { op: "shell", by: "hair", lift: 0.1 })
        const el = els(id)
        const ids = new Set(out.made.verts)
        for (const v of el.verts) {
            if (!ids.has(v.id)) continue
            // On the cut the attribute is the cut's number, and u is x / 2 everywhere.
            expect(near(v.attributes!.hair, v.co[0] === 1.5 ? 0.5 : 1)).toBe(true)
        }
        const at = new Map(el.verts.map(v => [v.id, v.co]))
        for (const f of el.faces) {
            if (!out.made.faces.includes(f.id)) continue
            f.verts.forEach((v, i) => {
                expect(near(f.uvs![i][0], at.get(v)![0] / 2)).toBe(true)
                expect(near(f.uvs![i][1], at.get(v)![2])).toBe(true)
            })
        }
    })

    test("taper brings the rim down onto the skin; keep below covers the other side; part names the new faces", () => {
        const id = strip()
        const tapered = run(id, { op: "shell", by: "hair", lift: 0.1, taper: 0.25, part: 3 })
        // The cut's vertices sit on the skin, the rest lifted whole (0.5 past the cut, taper 0.25).
        expect(places(id, tapered)).toEqual(["0,0.1,0", "0,0.1,1", "1,0.1,0", "1,0.1,1", "1.5,0,0", "1.5,0,0.5", "1.5,0,1"])
        const parts = els(id).faces.map(f => f.part ?? 0)
        expect(parts).toEqual([0, 0, 3, 3, 3])

        const other = strip()
        const below = run(other, { op: "shell", by: "hair", lift: 0.1, keep: "below" })
        expect(places(other, below)).toEqual(["1.5,0.1,0", "1.5,0.1,0.5", "1.5,0.1,1", "2,0.1,0", "2,0.1,1"])
        expect(near(areaUp(other, below), 0.5)).toBe(true)
    })

    test("a vertex on the cut itself is the rim: no sliver past it", () => {
        const id = strip([1, 0.5, 0])
        const out = run(id, { op: "shell", by: "hair", lift: 0.1 })
        expect(out.label).toBe("Shell of 1 face")
        expect(places(id, out)).toEqual(["0,0.1,0", "0,0.1,1", "1,0.1,0", "1,0.1,1"])
    })

    test("faces limits what it may cover, and the shell is one undo step", () => {
        const id = strip()
        const first = els(id).faces[0].id
        const before = magerie.mesh!.info(id)!.hash
        const steps = magerie.mesh!.history(id)!.undo
        const out = run(id, { op: "shell", by: "hair", lift: 0.1, faces: [first] })
        expect(out.label).toBe("Shell of 1 face")
        expect(magerie.mesh!.history(id)!.undo).toBe(steps + 1)
        expect(magerie.mesh!.history(id)!.undoLabel).toBe("Shell of 1 face")
        expect(magerie.mesh!.undo(id)).toBe(true)
        expect(els(id).faces).toHaveLength(2)
        expect(magerie.mesh!.info(id)!.hash).toBe(before)
    })

    test("crossings puts the cut where it is told between two vertices, either way round; liftBy scales the lift a vertex", () => {
        const id = strip()
        const v = els(id).verts.map(x => x.id)
        // Between (1, 0, 1) and (2, 0, 1) the cut is a quarter of the way, told from the far end; the pair the cut does not cross is passed over.
        const told = run(id, { op: "shell", by: "hair", lift: 0.1, crossings: [[v[5], v[4], 0.75], [v[0], v[1], 0.5]] })
        expect(places(id, told)).toEqual(["0,0.1,0", "0,0.1,1", "1,0.1,0", "1,0.1,1", "1.25,0.1,1", "1.5,0.1,0", "1.5,0.1,0.5"])
        expect(refusal(id, { op: "shell", by: "hair", lift: 0.1, crossings: [[v[4], 99999, 0.5]] })).toContain("a crossing names a vertex this mesh has not")
        expect(refusal(id, { op: "shell", by: "hair", lift: 0.1, crossings: [[v[4], v[5], 1.5]] })).toContain("a t outside 0 to 1")

        const other = strip()
        const w = els(other).verts.map(x => x.id)
        run(other, { op: "attribute", name: "thick", verts: w, values: [2, 1, 0, 2, 1, 0] })
        const thick = run(other, { op: "shell", by: "hair", lift: 0.1, liftBy: "thick" })
        // Twice the lift at x = 0, once at x = 1, half on the cut between 1 and 0.
        expect(places(other, thick)).toEqual(["0,0.2,0", "0,0.2,1", "1,0.1,0", "1,0.1,1", "1.5,0.05,0", "1.5,0.05,0.5", "1.5,0.05,1"])
        expect(refusal(other, { op: "shell", by: "hair", lift: 0.1, liftBy: "thin" })).toBe("shell: no attribute \"thin\" on this mesh for liftBy")
    })

    test("shell says what is wrong in words", () => {
        const id = strip()
        expect(refusal(id, { op: "shell", by: "beard", lift: 0.1 })).toBe("shell: no attribute \"beard\" on this mesh (the attribute op sets one)")
        expect(refusal(id, { op: "shell", by: "hair" } as unknown as MeshOp)).toBe("shell: lift is the metres along the normals; at (default 0.5) and taper (0 or more) are numbers")
        expect(refusal(id, { op: "shell", by: "hair", lift: 0.1, at: 2 })).toBe("shell: nothing to cover: \"hair\" is under the cut on every vertex of the faces")
        expect(refusal(id, { op: "shell", by: "hair", lift: 0.1, faces: [99999] })).toBe("shell: no face 99999")
        // A refusal leaves the mesh as it was.
        expect(els(id).faces).toHaveLength(2)
    })
})
