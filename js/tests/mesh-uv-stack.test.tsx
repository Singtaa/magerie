// Mirrored halves stacked in the UVs (docs/design/3d-hand-paint-workflow.md,
// item 5): a pair Mirror left stacked (each corner at its twin corner's UV)
// stays stacked through Unwrap and Pack, so a stroke on one side lands on
// both. stack: false and Unstack lay them apart; halves laid apart stay
// apart; overlapping islands that are not a mirrored pair (a box
// projection's faces) are laid apart as before. Flip mirrors an island in
// the picture. Every mesh a test makes is freed.

import { describe, test, expect, afterEach } from "./framework"
import type { MeshElements, MeshOp } from "../src/magerie"

const made: string[] = []

function apply(id: string, op: MeshOp) {
    const out = magerie.mesh!.apply(id, op)
    if (out === null) throw new Error(`${op.op}: ${magerie.mesh!.lastError()}`)
    return out
}

/** The mesh's elements, with face and edge corners as indices into verts
 *  (elements names them by id). */
function els(id: string): MeshElements {
    const e = magerie.mesh!.elements(id)!
    const at = new Map(e.verts.map((v, i) => [v.id, i]))
    return {
        ...e,
        faces: e.faces.map(f => ({ ...f, verts: f.verts.map(v => at.get(v)!) })),
        edges: e.edges.map(ed => ({ ...ed, verts: [at.get(ed.verts[0])!, at.get(ed.verts[1])!] as [number, number] })),
    }
}

/** A cube made of its + half and that half's mirror (Mirror's stacked UVs),
 *  with a seam along the middle so each half is its own piece. */
function mirroredBody(): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    apply(id, { op: "primitive", shape: "cube", settings: { subdivisions: 2 } })
    apply(id, { op: "mirror", axis: "x" })
    const e = els(id)
    const middle = e.edges.filter(ed => ed.verts.every(v => Math.abs(e.verts[v].co[0]) < 1e-6)).map(ed => ed.id)
    expect(middle.length).toBeGreaterThan(0)
    apply(id, { op: "seam", mark: middle })
    return id
}

/** The faces on each side of the X plane. */
function halves(e: MeshElements): { plus: number[]; minus: number[] } {
    const side = (f: MeshElements["faces"][number]) => f.verts.reduce((s, v) => s + e.verts[v].co[0], 0)
    return {
        plus: e.faces.map((f, i) => (side(f) > 0 ? i : -1)).filter(i => i >= 0),
        minus: e.faces.map((f, i) => (side(f) < 0 ? i : -1)).filter(i => i >= 0),
    }
}

/** Corners of the - half whose UV is not their + twin corner's. */
function unstackedCorners(e: MeshElements): number {
    const at = new Map<string, [number, number]>()
    const key = (co: [number, number, number]) => co.map(c => c.toFixed(4)).join(",")
    const { plus, minus } = halves(e)
    for (const f of plus) e.faces[f].verts.forEach((v, k) => at.set(key(e.verts[v].co) + "|" + f, e.faces[f].uvs![k]))
    // A - face's twin is the + face on its vertices' mirrors.
    const plusByVerts = new Map<string, number>()
    for (const f of plus) plusByVerts.set(e.faces[f].verts.map(v => key(e.verts[v].co)).sort().join(";"), f)
    let off = 0
    for (const g of minus) {
        const mirrored = e.faces[g].verts.map(v => { const c = e.verts[v].co; return key([-c[0], c[1], c[2]]) })
        const f = plusByVerts.get([...mirrored].sort().join(";"))
        if (f === undefined) { off += e.faces[g].verts.length; continue }
        e.faces[g].verts.forEach((_, k) => {
            const uv = e.faces[g].uvs![k], twin = at.get(mirrored[k] + "|" + f)!
            if (Math.abs(uv[0] - twin[0]) > 1e-6 || Math.abs(uv[1] - twin[1]) > 1e-6) off++
        })
    }
    return off
}

function box(e: MeshElements, faces: number[]): [number, number, number, number] {
    const b: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity]
    for (const f of faces) for (const [u, v] of e.faces[f].uvs!) {
        b[0] = Math.min(b[0], u); b[1] = Math.min(b[1], v); b[2] = Math.max(b[2], u); b[3] = Math.max(b[3], v)
    }
    return b
}

function overlap(a: number[], b: number[]): boolean {
    return a[0] < b[2] - 1e-6 && b[0] < a[2] - 1e-6 && a[1] < b[3] - 1e-6 && b[1] < a[3] - 1e-6
}

describe("UVs: mirrored halves stay stacked", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    test("Mirror leaves the halves stacked; Unwrap flattens the + half once and the - half takes its UVs", () => {
        const id = mirroredBody()
        expect(unstackedCorners(els(id))).toBe(0)
        const out = apply(id, { op: "unwrap" })
        expect(out.unwrapped!.mirrored).toBe(1)
        expect(out.packed!.stacked).toBe(1)
        const e = els(id)
        expect(unstackedCorners(e)).toBe(0)
        // A real layout, not everything at one point.
        const b = box(e, halves(e).plus)
        expect(b[2] - b[0]).toBeGreaterThan(0.2)
    })

    test("Pack keeps them stacked; stack: false lays them apart, and Unwrap then keeps them apart", () => {
        const id = mirroredBody()
        apply(id, { op: "unwrap" })
        const kept = apply(id, { op: "pack" })
        expect(kept.packed!.stacked).toBe(1)
        expect(unstackedCorners(els(id))).toBe(0)

        const apart = apply(id, { op: "pack", stack: false })
        expect(apart.packed!.stacked).toBe(0)
        let e = els(id)
        expect(overlap(box(e, halves(e).plus), box(e, halves(e).minus))).toBe(false)

        const again = apply(id, { op: "unwrap" })
        expect(again.unwrapped!.mirrored).toBe(0)
        e = els(id)
        expect(overlap(box(e, halves(e).plus), box(e, halves(e).minus))).toBe(false)
    })

    test("Unstack takes the selected half's island out of the pair; the other stacks are kept", () => {
        const id = mirroredBody()
        apply(id, { op: "unwrap" })
        const e0 = els(id)
        const one = e0.faces[halves(e0).minus[0]].id
        const out = apply(id, { op: "pack", unstack: [one] })
        expect(out.packed!.stacked).toBe(0)
        const e = els(id)
        expect(overlap(box(e, halves(e).plus), box(e, halves(e).minus))).toBe(false)
    })

    test("islands that only lie on each other (a box projection's faces) are not a pair: Pack lays them apart", () => {
        const id = magerie.mesh!.create()!
        made.push(id)
        apply(id, { op: "primitive", shape: "cube" })
        apply(id, { op: "uv", projection: "box" })
        const out = apply(id, { op: "pack" })
        expect(out.packed!.stacked).toBe(0)
        const e = els(id)
        const boxes = e.faces.map((_, i) => box(e, [i]))
        let overlaps = 0
        for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) if (overlap(boxes[i], boxes[j])) overlaps++
        expect(overlaps).toBe(0)
    })

    test("Flip mirrors an island across its own middle, left for right, as one undo step", () => {
        const id = mirroredBody()
        apply(id, { op: "unwrap", stack: false })
        const before = els(id)
        const plus = halves(before).plus
        const b = box(before, plus)
        const out = apply(id, { op: "uvFlip", faces: [before.faces[plus[0]].id] })
        expect(out.flipped!.islands).toBe(1)
        const after = els(id)
        for (const f of plus) {
            after.faces[f].uvs!.forEach((uv, k) => {
                expect(uv[0]).toBeCloseTo(b[0] + b[2] - before.faces[f].uvs![k][0], 5)
                expect(uv[1]).toBeCloseTo(before.faces[f].uvs![k][1], 5)
            })
        }
        // The other half did not move.
        for (const f of halves(before).minus) expect(after.faces[f].uvs).toEqual(before.faces[f].uvs)
        expect(magerie.mesh!.undo(id)).toBe(true)
        expect(els(id).faces.map(f => f.uvs)).toEqual(before.faces.map(f => f.uvs))
    })
})
