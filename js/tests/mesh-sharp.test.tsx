// Hard edges (docs/design/3d-character-gap.md row 7): shade's sharp, soft
// and angle mark edges inside smooth faces, and a smooth corner then takes
// the normals only of the faces it reaches without crossing one. Read from
// the .glb, which is written from the surface the preview draws. Every mesh
// a test makes is freed.

import { describe, test, expect, afterEach } from "./framework"
import type { MeshElements, MeshOp, MeshShape } from "../src/magerie"

const made: string[] = []

function prim(shape: MeshShape = "cube"): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    magerie.mesh!.apply(id, { op: "primitive", shape })
    return id
}

function run(id: string, op: MeshOp): string {
    const out = magerie.mesh!.apply(id, op)
    return out === null ? `error: ${magerie.mesh!.lastError()}` : out.label
}

function els(id: string): MeshElements {
    return magerie.mesh!.elements(id)!
}

interface Corner { p: [number, number, number]; n: [number, number, number] }

/** Every vertex the .glb holds: its place and its normal. */
function glbCorners(id: string): Corner[] {
    const glb = magerie.mesh!.toGlb(id, "T")!
    const view = new DataView(glb.bytes)
    const jsonLength = view.getUint32(12, true)
    const json = JSON.parse(String.fromCharCode(...new Uint8Array(glb.bytes, 20, jsonLength))) as {
        meshes: Array<{ primitives: Array<{ attributes: { POSITION: number; NORMAL: number } }> }>
        accessors: Array<{ bufferView: number; count: number }>
        bufferViews: Array<{ byteOffset: number }>
    }
    const attrs = json.meshes[0].primitives[0].attributes
    const binAt = 20 + jsonLength + 8
    const read = (accessor: number, i: number): [number, number, number] => {
        const at = binAt + json.bufferViews[json.accessors[accessor].bufferView].byteOffset + i * 12
        return [view.getFloat32(at, true), view.getFloat32(at + 4, true), view.getFloat32(at + 8, true)]
    }
    const out: Corner[] = []
    for (let i = 0; i < json.accessors[attrs.POSITION].count; i++) out.push({ p: read(attrs.POSITION, i), n: read(attrs.NORMAL, i) })
    return out
}

const key = (v: number[]) => v.map(n => Math.round(n * 1000) / 1000 + 0).join(",")

/** How many different normals the corners at each place have, most first. */
function normalsAPlace(corners: Corner[]): number[] {
    const at = new Map<string, Set<string>>()
    for (const c of corners) {
        if (!at.has(key(c.p))) at.set(key(c.p), new Set())
        at.get(key(c.p))!.add(key(c.n))
    }
    return [...at.values()].map(s => s.size).sort((a, b) => b - a)
}

/** The ids of the cube's four edges round its top. */
function topEdges(el: MeshElements): number[] {
    const y = new Map(el.verts.map(v => [v.id, v.co[1]]))
    return el.edges.filter(e => y.get(e.verts[0])! > 0 && y.get(e.verts[1])! > 0).map(e => e.id)
}

describe("mesh hard edges: a normal a corner", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    test("a smooth cube has one normal a vertex; hard edges round its top give the lid its own", () => {
        const id = prim()
        run(id, { op: "shade", smooth: true })
        expect(normalsAPlace(glbCorners(id))).toEqual([1, 1, 1, 1, 1, 1, 1, 1])
        const top = topEdges(els(id))
        expect(top.length).toBe(4)
        expect(run(id, { op: "shade", sharp: top })).toBe("Shade 4 edges hard")
        expect(els(id).edges.filter(e => e.sharp).map(e => e.id).sort()).toEqual([...top].sort())
        const corners = glbCorners(id)
        // The four top vertices have two normals each: the lid's, straight up, and the walls'.
        expect(normalsAPlace(corners)).toEqual([2, 2, 2, 2, 1, 1, 1, 1])
        const upper = corners.filter(c => c.p[1] > 0)
        expect(upper.filter(c => key(c.n) === "0,1,0").length).toBe(4)
        // The walls blend with each other round the corner, and stay level.
        const walls = upper.filter(c => key(c.n) !== "0,1,0")
        expect(walls.length).toBeGreaterThan(0)
        for (const c of walls) {
            expect(Math.abs(c.n[1])).toBeLessThan(1e-6)
            expect(Math.abs(Math.abs(c.n[0]) - Math.SQRT1_2)).toBeLessThan(1e-5)
            expect(Math.abs(Math.abs(c.n[2]) - Math.SQRT1_2)).toBeLessThan(1e-5)
        }
        // The bottom is as it was: one normal, leaning out and down.
        for (const c of corners.filter(c => c.p[1] < 0)) expect(c.n[1]).toBeLessThan(-0.5)
    })

    test("soft takes the mark off, and the whole is one undo step each way", () => {
        const id = prim()
        run(id, { op: "shade", smooth: true })
        const plain = magerie.mesh!.info(id)!.hash
        const top = topEdges(els(id))
        run(id, { op: "shade", sharp: top })
        // A hard edge is content.
        const hard = magerie.mesh!.info(id)!.hash
        expect(hard === plain).toBe(false)
        expect(run(id, { op: "shade", soft: top.slice(0, 2) })).toBe("Shade 2 edges soft")
        expect(els(id).edges.filter(e => e.sharp).length).toBe(2)
        magerie.mesh!.undo(id)
        expect(magerie.mesh!.info(id)!.hash).toBe(hard)
        magerie.mesh!.undo(id)
        expect(magerie.mesh!.info(id)!.hash).toBe(plain)
        expect(normalsAPlace(glbCorners(id))).toEqual([1, 1, 1, 1, 1, 1, 1, 1])
    })

    test("angle marks the edges that turn by more: a cylinder's rims go hard, its wall stays round", () => {
        const id = prim("cylinder")
        run(id, { op: "shade", smooth: true })
        // All smooth: the rim's normals lean between the wall and the cap.
        const leaning = (cs: Corner[]) => cs.filter(c => Math.abs(c.n[1]) > 0.01 && Math.abs(c.n[1]) < 0.99).length
        expect(leaning(glbCorners(id))).toBeGreaterThan(0)
        const label = run(id, { op: "shade", angle: 30 })
        const sharp = els(id).edges.filter(e => e.sharp)
        expect(sharp.length).toBeGreaterThan(5)
        expect(label).toBe(`Shade ${sharp.length} edges hard past 30 degrees`)
        // Every hard edge lies in a rim: both ends at one height.
        const y = new Map(els(id).verts.map(v => [v.id, v.co[1]]))
        expect(sharp.every(e => y.get(e.verts[0]) === y.get(e.verts[1]))).toBe(true)
        // Caps straight up and down, the wall level, nothing between.
        const after = glbCorners(id)
        expect(leaning(after)).toBe(0)
        expect(after.some(c => Math.abs(c.n[1]) < 0.01)).toBe(true)
        expect(after.some(c => c.n[1] > 0.99)).toBe(true)
        // A wider angle than any edge turns takes every mark off again.
        expect(run(id, { op: "shade", angle: 120 })).toBe("Shade 0 edges hard past 120 degrees")
        expect(els(id).edges.filter(e => e.sharp).length).toBe(0)
    })

    test("with smooth it is one op, flat faces are untouched by a hard edge, and bad arguments are refused in words", () => {
        const id = prim()
        const top = topEdges(els(id))
        expect(run(id, { op: "shade", smooth: true, sharp: top })).toBe("Shade 6 faces smooth, 4 edges hard")
        expect(normalsAPlace(glbCorners(id))).toEqual([2, 2, 2, 2, 1, 1, 1, 1])
        // Flat again: three normals a vertex, hard edges or not.
        run(id, { op: "shade", smooth: false })
        expect(normalsAPlace(glbCorners(id))).toEqual([3, 3, 3, 3, 3, 3, 3, 3])
        const hash = magerie.mesh!.info(id)!.hash
        expect(run(id, { op: "shade", sharp: [99999] })).toBe("error: shade: no edge 99999")
        expect(run(id, { op: "shade", angle: 200 })).toContain("shade: angle is in degrees, 0 to 180")
        expect(run(id, { op: "shade", angle: 30, sharp: top })).toContain("shade: angle or sharp and soft, not both")
        expect(run(id, { op: "shade" } as unknown as MeshOp)).toContain("say which")
        expect(magerie.mesh!.info(id)!.hash).toBe(hash)
    })
})
