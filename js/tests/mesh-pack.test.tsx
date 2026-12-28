// The pack op (docs/design/3d-character-gap.md row 6): a mesh's UV islands
// laid out again in a part of the picture, every island at the same size a
// metre, none overlapping, none mirrored. Every mesh a test makes is freed.

import { describe, test, expect, afterEach } from "./framework"
import type { MeshElements, MeshOp, MeshOpOutcome } from "../src/magerie"

const made: string[] = []

function mesh(...ops: MeshOp[]): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    for (const op of ops) {
        const out = magerie.mesh!.apply(id, op)
        if (out === null) throw new Error(magerie.mesh!.lastError())
    }
    return id
}

function run(id: string, op: MeshOp): MeshOpOutcome | string {
    const out = magerie.mesh!.apply(id, op)
    return out === null ? `error: ${magerie.mesh!.lastError()}` : out
}

type Face = MeshElements["faces"][number]

function uvArea(f: Face): number {
    let a = 0
    const uvs = f.uvs!
    for (let i = 0; i < uvs.length; i++) {
        const p = uvs[i], q = uvs[(i + 1) % uvs.length]
        a += p[0] * q[1] - q[0] * p[1]
    }
    return a / 2
}

function box(faces: Face[]): [number, number, number, number] {
    let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity
    for (const f of faces) for (const [u, v] of f.uvs!) {
        u0 = Math.min(u0, u); v0 = Math.min(v0, v); u1 = Math.max(u1, u); v1 = Math.max(v1, v)
    }
    return [u0, v0, u1, v1]
}

/** The gap between two boxes: negative when they overlap. */
function gap(a: number[], b: number[]): number {
    return Math.max(a[0] - b[2], b[0] - a[2], a[1] - b[3], b[1] - a[3])
}

/** A quad in the XY plane, w by h metres, at x; its UVs its own shape, the longer side the picture's. */
function quad(x: number, w: number, h: number): MeshOp {
    const u = w / Math.max(w, h), v = h / Math.max(w, h)
    return { op: "build", verts: [[x, 0, 0], [x + w, 0, 0], [x + w, h, 0], [x, h, 0]], faces: [[0, 1, 2, 3]], uvs: [[[0, 0], [u, 0], [u, v], [0, v]]] }
}

describe("mesh pack: UV islands laid out in the picture", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    test("a cube's six sides, each the whole picture, become six islands apart, inside, equal and unmirrored", () => {
        const id = mesh({ op: "primitive", shape: "cube" })
        const out = run(id, { op: "pack" }) as MeshOpOutcome
        expect(out.label).toBe("Pack 6 UV islands")
        expect(out.packed!.islands).toBe(6)
        const faces = magerie.mesh!.elements(id)!.faces
        const boxes = faces.map(f => box([f]))
        let least = Infinity
        for (let i = 0; i < 6; i++) for (let j = i + 1; j < 6; j++) least = Math.min(least, gap(boxes[i], boxes[j]))
        // The margin between any two, half of it at the picture's edge.
        expect(least).toBeGreaterThan(0.01 - 1e-5)
        for (const b of boxes) {
            expect(Math.min(b[0], b[1])).toBeGreaterThan(0.005 - 1e-5)
            expect(Math.max(b[2], b[3])).toBeLessThan(0.995 + 1e-5)
        }
        // A 1 m side spans `density` of the picture: every side the same square.
        const d = out.packed!.density
        for (const f of faces) expect(Math.abs(uvArea(f) - d * d)).toBeLessThan(1e-5)
        // Six squares in a square: three across at best, less the margins.
        expect(d).toBeGreaterThan(0.3)
        expect(d).toBeLessThan(1 / 3)
        expect(Math.abs(out.packed!.fill - 6 * d * d)).toBeLessThan(1e-6)
    })

    test("islands of different sizes get one density, the picture's area by the mesh's", () => {
        // 2 m by 1 m, and 0.5 m square: both arrive with their longer side the picture's.
        const id = mesh(quad(0, 2, 1), quad(3, 0.5, 0.5))
        const out = run(id, { op: "pack", margin: 0 }) as MeshOpOutcome
        const [big, small] = magerie.mesh!.elements(id)!.faces
        const d = out.packed!.density
        expect(Math.abs(uvArea(big) - 2 * d * d)).toBeLessThan(1e-6)
        expect(Math.abs(uvArea(small) - 0.25 * d * d)).toBeLessThan(1e-6)
        // An island keeps its shape: twice as long as it is high, either way up.
        const b = box([big])
        const w = b[2] - b[0], h = b[3] - b[1]
        expect(Math.abs(Math.max(w, h) / Math.min(w, h) - 2)).toBeLessThan(1e-4)
        // With no margin the 2 m side spans the picture.
        expect(Math.abs(d - 0.5)).toBeLessThan(1e-4)
        expect(gap(b, box([small]))).toBeGreaterThan(-1e-6)
    })

    test("faces that share their UV edge stay one island; a seam parts two", () => {
        // A plane cut in four shares every inner edge: one island, its shape kept.
        const id = mesh({ op: "primitive", shape: "plane", settings: { subdivisions: 2 } })
        const before = magerie.mesh!.elements(id)!.faces.length
        const out = run(id, { op: "pack", rect: [0.5, 0.5, 1, 1], margin: 0 }) as MeshOpOutcome
        expect(`${before} faces, ${out.packed!.islands} island`).toBe("4 faces, 1 island")
        const faces = magerie.mesh!.elements(id)!.faces
        const b = box(faces)
        expect(b.map(n => Math.round(n * 1e4) / 1e4)).toEqual([0.5, 0.5, 1, 1])
        // Still joined: each inner edge's two sides agree, so a second pack finds one island again.
        expect((run(id, { op: "pack" }) as MeshOpOutcome).packed!.islands).toBe(1)
    })

    test("rotate turns an island a quarter where that packs tighter, and never mirrors it", () => {
        // A 4 m by 1 m strip into a tall rect: lying down it is a quarter of the width.
        const strip = quad(0, 4, 1)
        const a = mesh(strip), b = mesh(strip)
        const turned = run(a, { op: "pack", rect: [0, 0, 0.25, 1], margin: 0 }) as MeshOpOutcome
        const kept = run(b, { op: "pack", rect: [0, 0, 0.25, 1], margin: 0, rotate: false }) as MeshOpOutcome
        expect(Math.abs(turned.packed!.density - 0.25)).toBeLessThan(1e-4)
        expect(Math.abs(kept.packed!.density - 0.0625)).toBeLessThan(1e-4)
        const f = magerie.mesh!.elements(a)!.faces[0]
        expect(uvArea(f)).toBeGreaterThan(0)
        // Its long side now runs up the picture.
        const bx = box([f])
        expect(Math.round((bx[3] - bx[1]) / (bx[2] - bx[0]))).toBe(4)
    })

    test("only the named faces move, and a density is kept or refused with the most that fits", () => {
        const id = mesh({ op: "primitive", shape: "cube" })
        const before = magerie.mesh!.elements(id)!.faces
        const two = [before[0].id, before[1].id]
        const out = run(id, { op: "pack", faces: two, density: 0.2, rect: [0, 0, 0.5, 0.5] }) as MeshOpOutcome
        expect(out.packed).toEqual({ islands: 2, density: 0.2, fill: 2 * 0.04 / 0.25, skipped: 0, stacked: 0 })
        const after = magerie.mesh!.elements(id)!.faces
        expect(JSON.stringify(after.slice(2).map(f => f.uvs))).toBe(JSON.stringify(before.slice(2).map(f => f.uvs)))
        expect(box(after.slice(0, 2))[2]).toBeLessThan(0.5)
        const hash = magerie.mesh!.info(id)!.hash
        const refused = run(id, { op: "pack", density: 2 }) as string
        expect(refused).toContain("pack: 6 islands do not fit the rect at density 2; the most that fits is 0.3")
        expect(magerie.mesh!.info(id)!.hash).toBe(hash)
    })

    test("one undo step, and bad arguments are refused in words with the mesh as it was", () => {
        const id = mesh({ op: "primitive", shape: "cube" })
        const before = JSON.stringify(magerie.mesh!.elements(id)!.faces.map(f => f.uvs))
        run(id, { op: "pack" })
        expect(JSON.stringify(magerie.mesh!.elements(id)!.faces.map(f => f.uvs)) === before).toBe(false)
        magerie.mesh!.undo(id)
        expect(JSON.stringify(magerie.mesh!.elements(id)!.faces.map(f => f.uvs))).toBe(before)
        expect(run(id, { op: "pack", rect: [0.5, 0, 0.5, 1] })).toContain("pack: rect is [u0, v0, u1, v1]")
        expect(run(id, { op: "pack", margin: 1 })).toContain("pack: margin is the gap between islands")
        expect(run(id, { op: "pack", faces: [99999] })).toBe("error: pack: no face 99999")
        expect(run(id, { op: "pack", density: -1 })).toContain("pack: density is the part of the picture's width one metre spans")
        // A face with no UVs has no island to pack: alone it is refused, beside others it is left and counted.
        const bare = mesh({ op: "build", verts: [[0, 0, 0], [1, 0, 0], [1, 1, 0]], faces: [[0, 1, 2]] })
        expect(run(bare, { op: "pack" })).toContain("pack: no face named has any area in the picture")
        magerie.mesh!.apply(bare, quad(3, 1, 1))
        const mixed = run(bare, { op: "pack" }) as MeshOpOutcome
        expect(`${mixed.packed!.islands} island, ${mixed.packed!.skipped} skipped`).toBe("1 island, 1 skipped")
        expect(magerie.mesh!.elements(bare)!.faces[0].uvs).toEqual([[0, 0], [0, 0], [0, 0]])
    })

    test("scales sizes islands apart: one at twice the texels a metre, the rest as one, none overlapping", () => {
        // Three 1 m squares; the first wants twice the texels a metre (a face), the last half (a sole).
        const id = mesh(quad(0, 1, 1), quad(2, 1, 1), quad(4, 1, 1))
        const [a, b, c] = magerie.mesh!.elements(id)!.faces
        const out = run(id, { op: "pack", scales: [{ faces: [a.id], scale: 2 }, { faces: [c.id], scale: 0.5 }] }) as MeshOpOutcome
        const d = out.packed!.density
        const [fa, fb, fc] = magerie.mesh!.elements(id)!.faces
        expect(Math.abs(uvArea(fb) - d * d)).toBeLessThan(1e-6)
        expect(Math.abs(uvArea(fa) - 4 * d * d)).toBeLessThan(1e-6)
        expect(Math.abs(uvArea(fc) - 0.25 * d * d)).toBeLessThan(1e-6)
        const boxes = [fa, fb, fc].map(f => box([f]))
        for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) expect(gap(boxes[i], boxes[j])).toBeGreaterThan(-1e-6)
        for (const bx of boxes) {
            expect(Math.min(bx[0], bx[1])).toBeGreaterThan(-1e-6)
            expect(Math.max(bx[2], bx[3])).toBeLessThan(1 + 1e-6)
        }
        // The fill counts each island at its own size.
        expect(Math.abs(out.packed!.fill - 5.25 * d * d)).toBeLessThan(1e-6)
        // At a density given, the scaled island is that many times it.
        run(id, { op: "pack", density: 0.2, scales: [{ faces: [a.id], scale: 2 }] })
        const [ga, gb] = magerie.mesh!.elements(id)!.faces
        expect(Math.abs(uvArea(ga) - 0.16)).toBeLessThan(1e-6)
        expect(Math.abs(uvArea(gb) - 0.04)).toBeLessThan(1e-6)
    })

    test("unwrap passes scales to its pack; a bad entry is refused with what scales takes", () => {
        const id = mesh({ op: "primitive", shape: "cube" })
        const top = magerie.mesh!.elements(id)!.faces[0]
        const out = run(id, { op: "unwrap", scales: [{ faces: [top.id], scale: 1.5 }] }) as MeshOpOutcome
        const d = out.packed!.density
        const faces = magerie.mesh!.elements(id)!.faces
        expect(Math.abs(uvArea(faces[0]) - 2.25 * d * d)).toBeLessThan(1e-6)
        for (const f of faces.slice(1)) expect(Math.abs(uvArea(f) - d * d)).toBeLessThan(1e-6)
        expect(run(id, { op: "pack", scales: [{ faces: [top.id], scale: 0 }] })).toContain("scales is a list")
        expect(run(id, { op: "pack", scales: [{ scale: 2 } as never] })).toContain("scales is a list")
        expect(run(id, { op: "pack", scales: {} as never })).toContain("scales is a list")
        expect(run(id, { op: "pack", scales: [{ faces: [99999], scale: 2 }] })).toContain("no face 99999")
    })
})
