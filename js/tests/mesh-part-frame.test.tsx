// A submesh's own frame (src/core/mesh/MeshPartFrame.h): the values the
// inspector panel tweaks exactly when a mesh object is selected, Apply
// Transforms included. The points stay in the mesh's space; the frame is the
// part's origin, turn and size, which partFrame types into and applyFrame
// zeroes. The transform op carries the frame of a part it moves whole, and
// the .mmesh keeps it.

import { describe, test, expect, afterEach } from "./framework"
import type { MeshOp, MeshPartFrame } from "../src/magerie"

const made: string[] = []

/** Two cubes: "Cube" (part 1) at (2, 1, 0) and "Other" (part 2) at the middle. */
function twoCubes(): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    magerie.mesh!.apply(id, { op: "primitive", shape: "cube" })
    magerie.mesh!.apply(id, { op: "part", part: 2, name: "Other" })
    // A primitive rests on the ground: centred on the middle instead.
    magerie.mesh!.apply(id, { op: "transform", translate: [0, -0.5, 0] })
    const before = new Set(magerie.mesh!.elements(id)!.verts.map(v => v.id))
    magerie.mesh!.apply(id, { op: "primitive", shape: "cube", add: true })
    const fresh = magerie.mesh!.elements(id)!.faces.filter(f => f.verts.every(v => !before.has(v))).map(f => f.id)
    magerie.mesh!.apply(id, { op: "part", part: 1, faces: fresh, name: "Cube" })
    const verts = partVerts(id, 1)
    magerie.mesh!.apply(id, { op: "transform", verts, translate: [2, 0.5, 0] })
    return id
}

function run(id: string, op: MeshOp): string {
    const out = magerie.mesh!.apply(id, op)
    return out === null ? `error: ${magerie.mesh!.lastError()}` : out.label
}

function partVerts(id: string, part: number): number[] {
    const ids = new Set<number>()
    for (const f of magerie.mesh!.elements(id)!.faces) if ((f.part ?? 0) === part) for (const v of f.verts) ids.add(v)
    return [...ids].sort((a, b) => a - b)
}

function frame(id: string, part: number): MeshPartFrame {
    const p = magerie.mesh!.info(id)!.parts!.find(q => q.part === part)!
    return p.frame!
}

/** The frame in words, 3 decimals, so float noise does not fail a test. */
function said(f: MeshPartFrame): string {
    const n = (v: number[]) => v.map(x => (Math.abs(x) < 5e-4 ? 0 : x).toFixed(3)).join(",")
    return `origin ${n(f.origin)} turn ${n(f.turn)} size ${n(f.size)} ${f.placed ? "placed" : "faces"}`
}

/** The part's points' box, 3 decimals. */
function box(id: string, part: number): string {
    const want = new Set(partVerts(id, part))
    const cos = magerie.mesh!.elements(id)!.verts.filter(v => want.has(v.id)).map(v => v.co)
    const lo = [0, 1, 2].map(k => Math.min(...cos.map(c => c[k])))
    const hi = [0, 1, 2].map(k => Math.max(...cos.map(c => c[k])))
    const n = (v: number[]) => v.map(x => (Math.abs(x) < 5e-4 ? 0 : x).toFixed(3)).join(",")
    return `${n(lo)} to ${n(hi)}`
}

function cos(id: string): string {
    return JSON.stringify(magerie.mesh!.elements(id)!.verts.map(v => v.co.map(c => c.toFixed(4))))
}

describe("a submesh's own frame (partFrame, applyFrame)", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    test("a part never placed has its frame from its faces: the box's centre, no turn, size 1", () => {
        const id = twoCubes()
        expect(said(frame(id, 1))).toBe("origin 2.000,1.000,0.000 turn 0.000,0.000,0.000 size 1.000,1.000,1.000 faces")
        expect(said(frame(id, 2))).toBe("origin 0.000,0.000,0.000 turn 0.000,0.000,0.000 size 1.000,1.000,1.000 faces")
        // A plain move of an unplaced part leaves it to its faces.
        run(id, { op: "transform", verts: partVerts(id, 1), translate: [0, 0, 1] })
        expect(said(frame(id, 1))).toBe("origin 2.000,1.000,1.000 turn 0.000,0.000,0.000 size 1.000,1.000,1.000 faces")
    })

    test("typed size, turn and origin move the points about the origin, one undo step each; undo brings both back", () => {
        const id = twoCubes()
        const start = cos(id)
        const other = box(id, 2)
        const half = (magerie.mesh!.elements(id)!.verts.find(v => partVerts(id, 1).includes(v.id))!.co[0] - 2)
        const h = Math.abs(half)
        const steps = magerie.mesh!.history(id)!.undo
        expect(run(id, { op: "partFrame", part: 1, size: [2, 1, 1] })).toBe("Scale Cube")
        expect(box(id, 1)).toBe(`${(2 - 2 * h).toFixed(3)},${(1 - h).toFixed(3)},${(-h).toFixed(3)} to ${(2 + 2 * h).toFixed(3)},${(1 + h).toFixed(3)},${h.toFixed(3)}`)
        expect(said(frame(id, 1))).toBe("origin 2.000,1.000,0.000 turn 0.000,0.000,0.000 size 2.000,1.000,1.000 placed")
        // A quarter turn about Z: the long side (X, size 2) now runs along Y.
        expect(run(id, { op: "partFrame", part: 1, turn: [0, 0, 90] })).toBe("Rotate Cube")
        expect(box(id, 1)).toBe(`${(2 - h).toFixed(3)},${(1 - 2 * h).toFixed(3)},${(-h).toFixed(3)} to ${(2 + h).toFixed(3)},${(1 + 2 * h).toFixed(3)},${h.toFixed(3)}`)
        expect(run(id, { op: "partFrame", part: 1, origin: [0, 0, 3] })).toBe("Move Cube")
        expect(box(id, 1)).toBe(`${(-h).toFixed(3)},${(-2 * h).toFixed(3)},${(3 - h).toFixed(3)} to ${h.toFixed(3)},${(2 * h).toFixed(3)},${(3 + h).toFixed(3)}`)
        expect(said(frame(id, 1))).toBe("origin 0.000,0.000,3.000 turn 0.000,0.000,90.000 size 2.000,1.000,1.000 placed")
        expect(run(id, { op: "partFrame", part: 1, origin: [1, 0, 3], size: [1, 1, 1] })).toBe("Transform Cube")
        // The other part never moves.
        expect(box(id, 2)).toBe(other)
        expect(magerie.mesh!.history(id)!.undo).toBe(steps + 4)
        for (let i = 0; i < 4; ++i) expect(magerie.mesh!.undo(id)).toBe(true)
        expect(cos(id)).toBe(start)
        expect(said(frame(id, 1))).toBe("origin 2.000,1.000,0.000 turn 0.000,0.000,0.000 size 1.000,1.000,1.000 faces")
        expect(magerie.mesh!.redo(id)).toBe(true)
        expect(said(frame(id, 1))).toBe("origin 2.000,1.000,0.000 turn 0.000,0.000,0.000 size 2.000,1.000,1.000 placed")
    })

    test("Apply Transforms keeps the points and zeroes the frame; a size typed after it scales about the mesh's middle", () => {
        const id = twoCubes()
        run(id, { op: "partFrame", part: 1, size: [2, 1, 1], turn: [0, 0, 90] })
        const placedAt = cos(id)
        const hash = magerie.mesh!.info(id)!.hash
        expect(run(id, { op: "applyFrame", parts: [1], rotation: true })).toBe("Apply Rotation to Cube")
        expect(said(frame(id, 1))).toBe("origin 2.000,1.000,0.000 turn 0.000,0.000,0.000 size 2.000,1.000,1.000 placed")
        expect(run(id, { op: "applyFrame", parts: [1] })).toBe("Apply All Transforms to Cube")
        expect(cos(id)).toBe(placedAt)
        expect(said(frame(id, 1))).toBe("origin 0.000,0.000,0.000 turn 0.000,0.000,0.000 size 1.000,1.000,1.000 placed")
        // A frame change alone is an edit: the hash moves, and undo brings it back.
        expect(magerie.mesh!.info(id)!.hash).not.toBe(hash)
        expect(run(id, { op: "applyFrame", parts: [1] })).toBe("error: applyFrame: nothing to apply")
        const before = box(id, 1)
        expect(run(id, { op: "partFrame", part: 1, size: [1, 1, 2] })).toBe("Scale Cube")
        // About (0, 0, 0) now: the Z extent doubles about 0.
        const [lo, hi] = before.split(" to ").map(s => s.split(",").map(Number))
        expect(box(id, 1)).toBe(`${lo[0].toFixed(3)},${lo[1].toFixed(3)},${(lo[2] * 2).toFixed(3)} to ${hi[0].toFixed(3)},${hi[1].toFixed(3)},${(hi[2] * 2).toFixed(3)}`)
        expect(magerie.mesh!.undo(id) && magerie.mesh!.undo(id) && magerie.mesh!.undo(id)).toBe(true)
        expect(said(frame(id, 1))).toBe("origin 2.000,1.000,0.000 turn 0.000,0.000,90.000 size 2.000,1.000,1.000 placed")
        expect(cos(id)).toBe(placedAt)
        expect(magerie.mesh!.info(id)!.hash).toBe(hash)
    })

    test("the gizmo's transform carries a whole part's frame (turn, size, then a move); a few of its vertices leave it", () => {
        const id = twoCubes()
        const verts = partVerts(id, 1)
        const c = Math.cos(Math.PI / 2), s = Math.sin(Math.PI / 2)
        const quarterZ = [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
        run(id, { op: "transform", verts, matrix: quarterZ, pivot: [2, 1, 0] })
        expect(said(frame(id, 1))).toBe("origin 2.000,1.000,0.000 turn 0.000,0.000,90.000 size 1.000,1.000,1.000 placed")
        // Twice as big on the board's X: the part's Y side, after the quarter turn.
        run(id, { op: "transform", verts, matrix: [2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], pivot: [2, 1, 0] })
        expect(said(frame(id, 1))).toBe("origin 2.000,1.000,0.000 turn 0.000,0.000,90.000 size 1.000,2.000,1.000 placed")
        // Placed, a plain move carries the origin.
        run(id, { op: "transform", verts, translate: [0, 0, 1] })
        expect(said(frame(id, 1))).toBe("origin 2.000,1.000,1.000 turn 0.000,0.000,90.000 size 1.000,2.000,1.000 placed")
        // About another pivot the origin swings round it.
        run(id, { op: "transform", verts, matrix: quarterZ, pivot: [0, 0, 0] })
        expect(said(frame(id, 1))).toBe("origin -1.000,2.000,1.000 turn 0.000,0.000,180.000 size 1.000,2.000,1.000 placed")
        // One vertex alone is no whole part: the frame stays.
        const kept = said(frame(id, 1))
        run(id, { op: "transform", verts: [verts[0]], translate: [0, 0.1, 0] })
        expect(said(frame(id, 1))).toBe(kept)
        expect(said(frame(id, 2))).toBe("origin 0.000,0.000,0.000 turn 0.000,0.000,0.000 size 1.000,1.000,1.000 faces")
        // Each was one step; undo walks the frame back with the points.
        for (let i = 0; i < 5; ++i) expect(magerie.mesh!.undo(id)).toBe(true)
        expect(said(frame(id, 1))).toBe("origin 2.000,1.000,0.000 turn 0.000,0.000,0.000 size 1.000,1.000,1.000 faces")
    })

    test("Duplicate (Cmd+D) keeps the frame on the copy, which sits where its source does; the source keeps its own", () => {
        const id = twoCubes()
        run(id, { op: "partFrame", part: 1, turn: [0, 0, 30], size: [2, 1, 1] })
        const faces = magerie.mesh!.elements(id)!.faces.filter(f => f.part === 1).map(f => f.id)
        expect(run(id, { op: "duplicate", faces, part: "new" })).toBe("Duplicate as Cube 2")
        const copy = magerie.mesh!.info(id)!.parts!.find(p => p.name === "Cube 2")!
        expect(said(frame(id, copy.part))).toBe("origin 2.000,1.000,0.000 turn 0.000,0.000,30.000 size 2.000,1.000,1.000 placed")
        expect(said(frame(id, 1))).toBe(said(frame(id, copy.part)))
        // A turn typed into the copy turns the copy alone.
        run(id, { op: "partFrame", part: copy.part, turn: [0, 0, 0] })
        expect(said(frame(id, 1))).toBe("origin 2.000,1.000,0.000 turn 0.000,0.000,30.000 size 2.000,1.000,1.000 placed")
    })

    test("frames are saved with the mesh and come back on load, with the same hash", () => {
        const id = twoCubes()
        run(id, { op: "partFrame", part: 1, turn: [10, 20, 30], size: [1.5, 1, 0.5] })
        const bytes = magerie.mesh!.toBytes(id)!
        const back = magerie.mesh!.create()!
        made.push(back)
        expect(magerie.mesh!.load(back, bytes)).toBe(true)
        expect(said(frame(back, 1))).toBe(said(frame(id, 1)))
        expect(said(frame(back, 1))).toBe("origin 2.000,1.000,0.000 turn 10.000,20.000,30.000 size 1.500,1.000,0.500 placed")
        expect(said(frame(back, 2))).toBe("origin 0.000,0.000,0.000 turn 0.000,0.000,0.000 size 1.000,1.000,1.000 faces")
        expect(magerie.mesh!.info(back)!.hash).toBe(magerie.mesh!.info(id)!.hash)
    })

    test("refused, the mesh untouched: a size of 0, a hidden part, a part with no faces, the frame it has, no values", () => {
        const id = twoCubes()
        const start = cos(id)
        expect(run(id, { op: "partFrame", part: 1, size: [0, 1, 1] })).toBe("error: partFrame: a size of 0 would flatten Cube for good")
        expect(run(id, { op: "partFrame", part: 9, size: [2, 1, 1] })).toBe("error: partFrame: no faces in submesh 9")
        expect(run(id, { op: "partFrame", part: 1, origin: [2, 1, 0] })).toBe("error: partFrame: Cube is there already")
        expect(run(id, { op: "partFrame", part: 1 })).toBe("error: partFrame: give origin, turn or size")
        expect(run(id, { op: "applyFrame", parts: [9] })).toBe("error: applyFrame: no faces in submesh 9")
        run(id, { op: "parts", set: [{ part: 1, visible: false }] })
        expect(run(id, { op: "partFrame", part: 1, size: [2, 1, 1] })).toBe("error: partFrame: Cube is hidden or locked; show and unlock it first")
        expect(cos(id)).toBe(start)
    })
})
