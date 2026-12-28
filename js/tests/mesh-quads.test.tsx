// Tris to Quads (src/core/mesh/MeshQuads.h): a triangulated model, as any
// .glb a game exports arrives, gets its quads back, so loop cut, edge loop
// and edge ring work on it again; borders (UV breaks, seams, hard edges,
// parts, weights) are never joined across; one undo step.

import { describe, test, expect, afterEach } from "./framework"
import { foreignGlb } from "./test-helpers"
import type { MeshElements, MeshOp, MeshOpOutcome } from "../src/magerie"

type P = [number, number, number]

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

function els(id: string): MeshElements {
    return magerie.mesh!.elements(id)!
}

function sizes(el: MeshElements): { tris: number; quads: number; other: number } {
    let tris = 0, quads = 0, other = 0
    for (const f of el.faces) {
        if (f.verts.length === 3) tris++
        else if (f.verts.length === 4) quads++
        else other++
    }
    return { tris, quads, other }
}

/** An octagon ring at height y, counter-clockwise from above, its first column facing +X. */
function oct(y: number, r: number, cx = 0): P[] {
    const pts: P[] = []
    for (let k = 0; k < 8; k++) {
        const a = (22.5 - k * 45) * Math.PI / 180
        pts.push([cx + r * Math.cos(a), y, r * Math.sin(a)])
    }
    return pts
}

const BODY: Array<[number, number]> = [[0.9, 0.16], [1.05, 0.15], [1.2, 0.17], [1.35, 0.19], [1.45, 0.17], [1.52, 0.07], [1.6, 0.07], [1.68, 0.11], [1.8, 0.12], [1.9, 0.09]]

/** A low-poly character of quads, as a box modeler makes one: a body with a
 *  neck and head, two arms lofted from holes in the shoulders, two legs; a
 *  skeleton and weights; the head a part of its own; UVs unwrapped (seams). */
function character(): string {
    const id = empty()
    run(id, {
        op: "skeleton", joints: [
            { name: "hips", at: [0, 0.9, 0] }, { name: "chest", parent: "hips", at: [0, 1.3, 0] }, { name: "head", parent: "chest", at: [0, 1.55, 0] },
            { name: "arm.L", parent: "chest", at: [0.2, 1.4, 0] }, { name: "arm.R", parent: "chest", at: [-0.2, 1.4, 0] },
            { name: "leg.L", parent: "hips", at: [0.08, 0.9, 0] }, { name: "leg.R", parent: "hips", at: [-0.08, 0.9, 0] },
        ],
    })
    const joint = (j: number) => j <= 2 ? "hips" : j <= 4 ? "chest" : "head"
    const body = run(id, { op: "loft", rings: BODY.map(([y, r]) => oct(y, r)), caps: "both", skip: [[3, 0], [3, 4]], weights: BODY.map((_, j) => [[joint(j), 1]]) })
    const v = (j: number, i: number) => body.made.verts[j * 8 + i]
    for (const side of [1, -1]) {
        const c = side > 0 ? 0 : 4
        const rim = [v(3, c), v(3, c + 1), v(4, c + 1), v(4, c)]
        const ring = (x: number): P[] => side > 0
            ? [[x, 1.36, 0.05], [x, 1.36, -0.05], [x, 1.44, -0.05], [x, 1.44, 0.05]]
            : [[-x, 1.36, -0.05], [-x, 1.36, 0.05], [-x, 1.44, 0.05], [-x, 1.44, -0.05]]
        const arm = side > 0 ? "arm.L" : "arm.R"
        run(id, { op: "loft", rings: [rim, ring(0.45), ring(0.7)], caps: "end", weights: [null, [[arm, 1]], [[arm, 1]]] })
    }
    for (const side of [1, -1]) {
        const leg = side > 0 ? "leg.L" : "leg.R"
        run(id, { op: "loft", rings: [oct(0, 0.06, side * 0.08), oct(0.45, 0.07, side * 0.08), oct(0.88, 0.08, side * 0.08)], caps: "both", weights: [[[leg, 1]], [[leg, 1]], [[leg, 1]]] })
    }
    const el = els(id)
    const head = el.faces.filter(f => f.verts.every(vid => el.verts.find(x => x.id === vid)!.co[1] >= 1.52 - 1e-6)).map(f => f.id)
    run(id, { op: "part", part: 1, faces: head })
    run(id, { op: "unwrap" })
    return id
}

/** The same model through a .glb, as a game engine or another tool hands it over: all triangles. */
function triangulated(source: string): string {
    const id = empty()
    run(id, { op: "import", data: magerie.crypto.base64Encode(foreignGlb(magerie.mesh!.toGlb(source, "Villager")!.bytes)) })
    return id
}

/** A face by where its corners are, whichever vertex ids the file gave them. */
function placeKey(el: MeshElements, verts: number[]): string {
    const at = new Map(el.verts.map(x => [x.id, x.co]))
    return verts.map(vid => at.get(vid)!.map(c => c.toFixed(4)).join(",")).sort().join("|")
}

describe("tris to quads", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    test("a triangulated character gets its own quads back, none across a border, as one undo step", () => {
        const source = character()
        const before = els(source)
        const quadsBefore = new Set(before.faces.filter(f => f.verts.length === 4).map(f => placeKey(before, f.verts)))
        const id = triangulated(source)
        const imported = sizes(els(id))
        // Liveness: the file really is all triangles, and a loop cut finds no quad.
        expect(`${imported.quads} ${imported.other}`).toBe("0 0")
        const someEdge = els(id).edges[0].id
        expect(magerie.mesh!.apply(id, { op: "loopCut", edge: someEdge })).toBe(null)

        const out = run(id, { op: "trisToQuads" })
        const after = els(id)
        const joined = after.faces.filter(f => f.verts.length === 4)
        // Every quad it made is one the modeler made: none crosses a ring, a seam or a part.
        const strays = joined.filter(f => !quadsBefore.has(placeKey(after, f.verts)))
        expect(strays.length).toBe(0)
        // Nearly all the quads came back; what is left is the caps' fans and a few beside them.
        expect(joined.length >= quadsBefore.size * 0.95).toBe(true)
        expect(out.quads).toEqual({ joined: joined.length, left: sizes(after).tris })
        expect(out.label).toBe(`Tris to Quads (${joined.length} quads, ${sizes(after).tris} triangles left)`)
        expect(magerie.mesh!.info(id)!.valid).toBe(true)
        // The picture is where it was: each quad's corners keep their UVs.
        const uvsBefore = new Map(before.faces.filter(f => f.verts.length === 4).map(f => [placeKey(before, f.verts), f.uvs!.map(uv => uv.map(n => n.toFixed(4)).join(",")).sort().join("|")]))
        const moved = joined.filter(f => uvsBefore.get(placeKey(after, f.verts)) !== f.uvs!.map(uv => uv.map(n => n.toFixed(4)).join(",")).sort().join("|"))
        expect(moved.length).toBe(0)
        // Loops run again: a loop cut across the body takes.
        const bodyQuad = joined.find(f => f.verts.every(vid => { const c = after.verts.find(x => x.id === vid)!.co; return c[1] > 1.0 && c[1] < 1.25 }))!
        const cutEdge = after.edges.find(e => bodyQuad.verts.includes(e.verts[0]) && bodyQuad.verts.includes(e.verts[1]))!
        expect(magerie.mesh!.apply(id, { op: "loopCut", edge: cutEdge.id }) !== null).toBe(true)
        magerie.mesh!.undo(id)
        // One step back: all triangles again.
        magerie.mesh!.undo(id)
        expect(sizes(els(id))).toEqual(imported)
    })

    test("with both angle limits off, the score alone picks the modeler's quads over the slanted ones", () => {
        const source = character()
        const before = els(source)
        const quadsBefore = new Set(before.faces.filter(f => f.verts.length === 4).map(f => placeKey(before, f.verts)))
        const id = triangulated(source)
        const out = run(id, { op: "trisToQuads", faceAngle: 180, shapeAngle: 180 })
        const after = els(id)
        const joined = after.faces.filter(f => f.verts.length === 4)
        // Every one of the modeler's quads is back, none traded for a slanted pair.
        const back = new Set(joined.map(f => placeKey(after, f.verts)))
        expect([...quadsBefore].filter(k => !back.has(k)).length).toBe(0)
        // The rest are an octagon cap's fan, three quads a cap, flat across it.
        const ys = (f: { verts: number[] }) => new Set(f.verts.map(vid => after.verts.find(x => x.id === vid)!.co[1].toFixed(4)))
        const strays = joined.filter(f => !quadsBefore.has(placeKey(after, f.verts)))
        expect(`${strays.length} ${strays.every(f => ys(f).size === 1)}`).toBe("18 true")
        expect(out.quads!.joined).toBe(quadsBefore.size + 18)
    })

    /** Two triangles over the diagonal 0-2 of a unit square, the second folded up by `fold` degrees about it. */
    function square(fold = 0): string {
        const id = empty()
        const t = fold * Math.PI / 180
        // The fold turns corner 3 about the diagonal from (0,0,0) to (1,0,1).
        const mid: P = [0.5, 0, 0.5], away: P = [-0.5, 0, 0.5]
        const c3: P = [mid[0] + away[0] * Math.cos(t), Math.sin(t) * Math.hypot(away[0], away[2]), mid[2] + away[2] * Math.cos(t)]
        run(id, { op: "build", verts: [[0, 0, 0], [1, 0, 0], [1, 0, 1], c3], faces: [[0, 2, 1], [0, 3, 2]], uvs: [[[0, 0], [1, 1], [1, 0]], [[0, 0], [0, 1], [1, 1]]] })
        return id
    }

    function diagonal(id: string): number {
        const el = els(id)
        const at = new Map(el.verts.map(x => [x.id, x.co]))
        return el.edges.find(e => at.get(e.verts[0])![0] !== at.get(e.verts[1])![0] && at.get(e.verts[0])![2] !== at.get(e.verts[1])![2])!.id
    }

    test("each border is kept unless keep says not; the angles hold back a fold", () => {
        const joins = (id: string, op: MeshOp = { op: "trisToQuads" }) => run(id, op).quads!.joined
        // Liveness: a flat square joins.
        expect(joins(square())).toBe(1)
        const seam = square()
        run(seam, { op: "seam", mark: [diagonal(seam)] })
        expect(joins(seam)).toBe(0)
        expect(joins(seam, { op: "trisToQuads", keep: { uvs: false } })).toBe(1)
        const hard = square()
        run(hard, { op: "shade", sharp: [diagonal(hard)] })
        expect(joins(hard)).toBe(0)
        expect(joins(hard, { op: "trisToQuads", keep: { sharp: false } })).toBe(1)
        const parts = square()
        run(parts, { op: "part", part: 2, faces: [els(parts).faces[0].id] })
        expect(joins(parts)).toBe(0)
        expect(joins(parts, { op: "trisToQuads", keep: { parts: false } })).toBe(1)
        const broken = square()
        run(broken, { op: "uvTransform", faces: [els(broken).faces[1].id], matrix: [1, 0, 0, 1, 0.25, 0] })
        expect(joins(broken)).toBe(0)
        // Weights: the diagonal's ends shared half and half, each far corner all on one joint.
        const skin = square()
        run(skin, { op: "skeleton", joints: [{ name: "a", at: [0, 0, 0] }, { name: "b", parent: "a", at: [1, 0, 0] }] })
        const vs = els(skin).verts.map(x => x.id)
        run(skin, { op: "weights", verts: [vs[0], vs[2]], weights: [["a", 1], ["b", 1]] })
        run(skin, { op: "weights", verts: [vs[1]], weights: [["a", 1]] })
        run(skin, { op: "weights", verts: [vs[3]], weights: [["b", 1]] })
        expect(joins(skin)).toBe(0)
        expect(joins(skin, { op: "trisToQuads", keep: { weights: false } })).toBe(1)
        // A fold past Max Face Angle stays two triangles, unless the angle allows it or both are named alone.
        expect(joins(square(60))).toBe(0)
        expect(joins(square(60), { op: "trisToQuads", faceAngle: 90 })).toBe(1)
        const folded = square(60)
        expect(joins(folded, { op: "trisToQuads", faces: els(folded).faces.map(f => f.id) })).toBe(1)
    })

    test("faces limits it to the named triangles; the ones left are selected; bad arguments change nothing", () => {
        const id = triangulated(character())
        const el = els(id)
        const some = el.faces.slice(0, 40).map(f => f.id)
        const out = run(id, { op: "trisToQuads", faces: some })
        const after = els(id)
        expect(after.faces.length).toBe(el.faces.length - out.quads!.joined)
        // A face not named is kept as it was, with its own id.
        const others = new Set(el.faces.slice(40).map(f => f.id))
        expect(after.faces.filter(f => others.has(f.id)).every(f => f.verts.length === 3)).toBe(true)
        const selected = magerie.mesh!.info(id)!.selected.faces.length
        expect(selected).toBe(out.quads!.left)
        const before = magerie.mesh!.info(id)!.hash
        for (const bad of [{ faceAngle: 200 }, { shapeAngle: -1 }, { faces: [999999] }, { keep: { uvs: 1 } }, { keep: true }]) {
            expect(magerie.mesh!.apply(id, { op: "trisToQuads", ...bad } as MeshOp)).toBe(null)
        }
        expect(magerie.mesh!.lastError()).toContain("trisToQuads: keep is")
        expect(magerie.mesh!.info(id)!.hash).toBe(before)
    })
})
