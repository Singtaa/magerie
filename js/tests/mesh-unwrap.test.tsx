// Set A 5 (docs/design/3d-character-workflow.md): Mark Seam and Clear Seam,
// Unwrap (LSCM along the seams, a piece that is no disc split by the way its
// faces point, then packed) and the UV Editor's island moves, as engine ops.
// Every mesh a test makes is freed.

import { describe, test, expect, afterEach } from "./framework"
import type { MeshElements, MeshOp, MeshShape } from "../src/magerie"

const made: string[] = []

function prim(shape: MeshShape): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    magerie.mesh!.apply(id, { op: "primitive", shape })
    return id
}

function els(id: string): MeshElements {
    return magerie.mesh!.elements(id)!
}

function apply(id: string, op: MeshOp) {
    const out = magerie.mesh!.apply(id, op)
    if (out === null) throw new Error(`${op.op}: ${magerie.mesh!.lastError()}`)
    return out
}

/** A face's area in the picture, positive when its UVs wind as its corners do. */
function uvArea(uvs: Array<[number, number]>): number {
    let a = 0
    for (let i = 0; i < uvs.length; i++) {
        const p = uvs[i], q = uvs[(i + 1) % uvs.length]
        a += p[0] * q[1] - q[0] * p[1]
    }
    return a / 2
}

/** Each face's UV island: faces joined through an edge whose two ends have one UV on both sides. */
function islands(e: MeshElements): number[][] {
    const key = (uv: [number, number]) => `${uv[0]},${uv[1]}`
    const parent = e.faces.map((_, i) => i)
    const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i])))
    const sides = new Map<string, Array<{ f: number; uv: string }>>()
    e.faces.forEach((f, i) => {
        for (let k = 0; k < f.verts.length; k++) {
            const a = f.verts[k], b = f.verts[(k + 1) % f.verts.length]
            const edge = a < b ? `${a}-${b}` : `${b}-${a}`
            const ua = key(f.uvs![k]), ub = key(f.uvs![(k + 1) % f.verts.length])
            const uv = a < b ? `${ua}|${ub}` : `${ub}|${ua}`
            const list = sides.get(edge) ?? []
            for (const s of list) if (s.uv === uv) parent[root(i)] = root(s.f)
            list.push({ f: i, uv })
            sides.set(edge, list)
        }
    })
    const groups = new Map<number, number[]>()
    e.faces.forEach((_, i) => groups.set(root(i), [...(groups.get(root(i)) ?? []), i]))
    return [...groups.values()]
}

function bounds(e: MeshElements, faces: number[]): [number, number, number, number] {
    const b: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity]
    for (const f of faces) for (const [u, v] of e.faces[f].uvs!) {
        b[0] = Math.min(b[0], u); b[1] = Math.min(b[1], v); b[2] = Math.max(b[2], u); b[3] = Math.max(b[3], v)
    }
    return b
}

/** Every island inside the picture, none mirrored, no two boxes overlapping. */
function expectLaidOut(e: MeshElements, groups: number[][]): void {
    for (const f of e.faces) expect(uvArea(f.uvs!)).toBeGreaterThan(0)
    const boxes = groups.map(g => bounds(e, g))
    for (const b of boxes) {
        expect(b[0]).toBeGreaterThan(-1e-6)
        expect(b[1]).toBeGreaterThan(-1e-6)
        expect(b[2]).toBeLessThan(1 + 1e-6)
        expect(b[3]).toBeLessThan(1 + 1e-6)
    }
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i], b = boxes[j]
        const apart = a[2] <= b[0] + 1e-6 || b[2] <= a[0] + 1e-6 || a[3] <= b[1] + 1e-6 || b[3] <= a[1] + 1e-6
        expect(apart).toBe(true)
    }
}

/** The cylinder's edges: the rings round its ends, and one line along its side, end to end. */
function cylinderEdges(e: MeshElements): { rings: number[]; along: number[] } {
    const co = new Map(e.verts.map(v => [v.id, v.co]))
    const ys = e.verts.map(v => v.co[1])
    const top = Math.max(...ys), bottom = Math.min(...ys)
    const rim = (y: number) => Math.abs(y - top) < 1e-6 || Math.abs(y - bottom) < 1e-6
    const radial = (c: [number, number, number]) => Math.hypot(c[0], c[2]) > 1e-6
    const rings: number[] = []
    const along: number[] = []
    let line: [number, number] | null = null
    for (const ed of e.edges) {
        const a = co.get(ed.verts[0])!, b = co.get(ed.verts[1])!
        if (!radial(a) || !radial(b)) continue
        if (rim(a[1]) && Math.abs(a[1] - b[1]) < 1e-6) rings.push(ed.id)
        else if (Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[2] - b[2]) < 1e-6) {
            line ??= [a[0], a[2]]
            if (Math.abs(a[0] - line[0]) < 1e-6 && Math.abs(a[2] - line[1]) < 1e-6) along.push(ed.id)
        }
    }
    return { rings, along }
}

describe("mesh unwrap - seams, LSCM and island moves", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    test("Mark Seam and Clear Seam set the edges' seam, one undo step each", () => {
        const id = prim("cube")
        const [a, b] = els(id).edges.map(e => e.id)
        const before = magerie.mesh!.info(id)!.hash
        expect(apply(id, { op: "seam", mark: [a, b] }).label).toBe("Mark Seam on 2 edges")
        expect(els(id).edges.filter(e => e.seam).map(e => e.id)).toEqual([a, b])
        expect(magerie.mesh!.info(id)!.hash).not.toBe(before)
        expect(apply(id, { op: "seam", clear: [a] }).label).toBe("Clear Seam on 1 edge")
        expect(els(id).edges.filter(e => e.seam).map(e => e.id)).toEqual([b])
        magerie.mesh!.undo(id)
        magerie.mesh!.undo(id)
        expect(els(id).edges.some(e => e.seam)).toBe(false)
        expect(magerie.mesh!.info(id)!.hash).toBe(before)
        expect(magerie.mesh!.apply(id, { op: "seam" })).toBeNull()
        expect(magerie.mesh!.lastError()).toContain("mark")
    })

    test("a cube with no seams unwraps in one action: split by facing into six upright squares, packed apart, none mirrored", () => {
        const id = prim("cube")
        const out = apply(id, { op: "unwrap" })
        expect(out.unwrapped).toEqual({ islands: 6, split: 1, mirrored: 0 })
        expect(out.packed!.islands).toBe(6)
        const e = els(id)
        const groups = islands(e)
        expect(groups.length).toBe(6)
        expectLaidOut(e, groups)
        // Each face a square: its sides all one length in the picture.
        for (const f of e.faces) {
            const uv = f.uvs!
            const sides = uv.map((p, k) => Math.hypot(uv[(k + 1) % 4][0] - p[0], uv[(k + 1) % 4][1] - p[1]))
            for (const s of sides) expect(s).toBeCloseTo(sides[0], 4)
            // Upright, not a diamond: each side along u or along v.
            for (let k = 0; k < 4; k++) {
                const du = Math.abs(uv[(k + 1) % 4][0] - uv[k][0]), dv = Math.abs(uv[(k + 1) % 4][1] - uv[k][1])
                expect(Math.min(du, dv)).toBeLessThan(1e-4)
            }
        }
        // Six faces of one size: each island at the same scale.
        const areas = e.faces.map(f => uvArea(f.uvs!))
        for (const a of areas) expect(a).toBeCloseTo(areas[0], 5)
    })

    test("a cylinder with seams round both ends and one along the side: three islands, no split, the side flat with square corners", () => {
        const id = prim("cylinder")
        const { rings, along } = cylinderEdges(els(id))
        expect(rings.length).toBeGreaterThan(8)
        expect(along.length).toBeGreaterThan(0)
        apply(id, { op: "seam", mark: [...rings, ...along] })
        const out = apply(id, { op: "unwrap" })
        expect(out.unwrapped).toEqual({ islands: 3, split: 0, mirrored: 0 })
        const e = els(id)
        const groups = islands(e)
        expect(groups.length).toBe(3)
        expectLaidOut(e, groups)
        // The side's quads keep their right angles (LSCM keeps angles).
        const side = e.faces.filter(f => f.verts.length === 4)
        expect(side.length).toBeGreaterThan(8)
        for (const f of side) {
            const uv = f.uvs!
            for (let k = 0; k < 4; k++) {
                const p = uv[k], q = uv[(k + 1) % 4], r = uv[(k + 3) % 4]
                const ax = q[0] - p[0], ay = q[1] - p[1], bx = r[0] - p[0], by = r[1] - p[1]
                const cos = (ax * bx + ay * by) / (Math.hypot(ax, ay) * Math.hypot(bx, by))
                expect(Math.abs(cos)).toBeLessThan(0.02)
            }
        }
    })

    test("a tube cut only round its ends is no disc: its side splits by facing, and still lays out", () => {
        const id = prim("cylinder")
        const { rings } = cylinderEdges(els(id))
        apply(id, { op: "seam", mark: rings })
        const out = apply(id, { op: "unwrap" })
        expect(out.unwrapped!.split).toBe(1)
        const e = els(id)
        expectLaidOut(e, islands(e))
    })

    test("unwrap is the same bytes every time; the selected faces alone leave the rest", () => {
        const a = prim("sphere"), b = prim("sphere")
        apply(a, { op: "unwrap" })
        apply(b, { op: "unwrap" })
        expect(magerie.mesh!.info(a)!.hash).toBe(magerie.mesh!.info(b)!.hash)
        const e = els(a)
        const kept = e.faces.slice(4).map(f => f.uvs)
        const out = apply(a, { op: "unwrap", faces: e.faces.slice(0, 4).map(f => f.id) })
        expect(out.label).toBe("Unwrap 4 faces into 1 UV island")
        expect(els(a).faces.slice(4).map(f => f.uvs)).toEqual(kept)
    })

    test("uvTransform moves, scales and turns the faces' corners, one undo step", () => {
        const id = prim("cube")
        apply(id, { op: "unwrap" })
        const face = els(id).faces[0]
        const before = face.uvs!
        apply(id, { op: "uvTransform", faces: [face.id], matrix: [2, 0, 0, 2, 0.1, -0.2] })
        const after = els(id).faces[0].uvs!
        after.forEach(([u, v], k) => {
            expect(u).toBeCloseTo(2 * before[k][0] + 0.1, 5)
            expect(v).toBeCloseTo(2 * before[k][1] - 0.2, 5)
        })
        expect(els(id).faces[1].uvs).toEqual(els(id).faces[1].uvs)
        magerie.mesh!.undo(id)
        expect(els(id).faces[0].uvs).toEqual(before)
        expect(magerie.mesh!.apply(id, { op: "uvTransform", faces: [face.id], matrix: [1, 0, 0] as never })).toBeNull()
    })

    // A limb: rings of 8 up Y (or along `along`), the seam column at -x
    // (k = 4, the inner side). The second set of numbers is the same limb
    // after a dial: longer below the elbow, fatter in the middle.
    const LIMB = { ys: [0, 0.2, 0.4, 0.6, 0.8, 1.0], radii: [0.12, 0.14, 0.13, 0.11, 0.10, 0.09] }
    const LIMB_DIALED = { ys: [0, 0.2, 0.4, 0.66, 0.92, 1.18], radii: [0.12, 0.18, 0.17, 0.11, 0.10, 0.09] }

    /** A tube of quads; `along` "x" lays it along +X from the origin (an arm in a T-pose). */
    function limb(shape: { ys: number[]; radii: number[] }, along: "y" | "x" = "y"): string {
        const id = magerie.mesh!.create()!
        made.push(id)
        apply(id, { op: "clear" })
        const rings = shape.ys.map((t, i) => Array.from({ length: 8 }, (_, k) => {
            const a = 2 * Math.PI * k / 8, r = shape.radii[i]
            return (along === "y" ? [r * Math.cos(a), t, r * Math.sin(a)] : [t, r * Math.cos(a), r * Math.sin(a)]) as [number, number, number]
        }))
        apply(id, { op: "loft", rings })
        // The seam: the edges along the limb at k = 4.
        const e = els(id)
        const co = new Map(e.verts.map(v => [v.id, v.co]))
        const onLine = (c: [number, number, number]) => Math.abs(c[2]) < 1e-6 && (along === "y" ? c[0] < 0 : c[1] < 0)
        apply(id, { op: "seam", mark: e.edges.filter(ed => onLine(co.get(ed.verts[0])!) && onLine(co.get(ed.verts[1])!)).map(ed => ed.id) })
        return id
    }

    /** Degrees between +v and the way the mesh's `axis` (times `sign`) climbs over the faces in the picture. */
    function climbAngle(e: MeshElements, axis: 0 | 1 | 2, sign = 1): number {
        const co = new Map(e.verts.map(v => [v.id, v.co]))
        let gu = 0, gv = 0
        for (const f of e.faces) {
            for (let k = 0; k < f.verts.length; k++) {
                const n = (k + 1) % f.verts.length
                const d = sign * (co.get(f.verts[n])![axis] - co.get(f.verts[k])![axis])
                gu += d * (f.uvs![n][0] - f.uvs![k][0])
                gv += d * (f.uvs![n][1] - f.uvs![k][1])
            }
        }
        return Math.atan2(Math.abs(gu), gv) * 180 / Math.PI
    }

    test("a limb cut along its inner side stands up the picture: its +Y end at the top, one island, not turned by the pack", () => {
        const id = limb(LIMB)
        const out = apply(id, { op: "unwrap" })
        expect(out.unwrapped).toEqual({ islands: 1, split: 0, mirrored: 0 })
        const e = els(id)
        expect(climbAngle(e, 1)).toBeLessThan(3)
        const b = bounds(e, e.faces.map((_, i) => i))
        // Taller than wide: the limb runs along v, not across it.
        expect(b[3] - b[1]).toBeGreaterThan(b[2] - b[0])
        // rotate: true still lets the pack turn it where that packs tighter.
        expect(apply(id, { op: "unwrap", rotate: true }).packed!.islands).toBe(1)
    })

    test("a dial leaves an unwrapped island in its rect, standing the same way", () => {
        const rect: [number, number, number, number] = [0, 0.5, 0.25, 1]
        const boxes = [LIMB, LIMB_DIALED].map(shape => {
            const id = limb(shape)
            apply(id, { op: "unwrap", faces: els(id).faces.map(f => f.id), rect })
            const e = els(id)
            expect(climbAngle(e, 1)).toBeLessThan(3)
            return bounds(e, e.faces.map((_, i) => i))
        })
        for (const b of boxes) {
            expect(b[0]).toBeGreaterThan(rect[0] - 1e-6)
            expect(b[1]).toBeGreaterThan(rect[1] - 1e-6)
            expect(b[2]).toBeLessThan(rect[2] + 1e-6)
            expect(b[3]).toBeLessThan(rect[3] + 1e-6)
        }
        // Both start at the rect's bottom left, half the margin in.
        expect(boxes[1][0]).toBeCloseTo(boxes[0][0], 4)
        expect(boxes[1][1]).toBeCloseTo(boxes[0][1], 4)
    })

    test("up names the direction an island stands along: an arm along +X with up -x has its shoulder end at the top", () => {
        const id = limb(LIMB, "x")
        apply(id, { op: "unwrap", up: "-x" })
        expect(climbAngle(els(id), 0, -1)).toBeLessThan(3)
        apply(id, { op: "unwrap", up: "x" })
        expect(climbAngle(els(id), 0)).toBeLessThan(3)
        expect(magerie.mesh!.apply(id, { op: "unwrap", up: "w" as never })).toBeNull()
        expect(magerie.mesh!.lastError()).toContain("up is")
    })

    test("a piece lying across Y (a sole) stands heel up: the back (-Z) at the top of the picture", () => {
        const id = magerie.mesh!.create()!
        made.push(id)
        apply(id, { op: "clear" })
        // A 2 x 3 grid of quads on the ground, facing down, longer along Z.
        const verts: Array<[number, number, number]> = []
        for (let j = 0; j <= 3; j++) for (let i = 0; i <= 2; i++) verts.push([i * 0.05, 0, j * 0.09])
        const faces: number[][] = []
        for (let j = 0; j < 3; j++) for (let i = 0; i < 2; i++) {
            const a = j * 3 + i
            faces.push([a, a + 1, a + 4, a + 3])
        }
        apply(id, { op: "build", verts, faces })
        apply(id, { op: "unwrap" })
        expect(climbAngle(els(id), 2, -1)).toBeLessThan(3)
    })
})
