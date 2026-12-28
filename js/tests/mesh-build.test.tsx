// The building ops (docs/design/3d-pipeline.md gap 3): build makes vertices
// and faces from points, loft skins quads through rings. Each adds beside
// what is there, shares vertices where it is told to, and a loft faces
// outward and carries UVs whichever way its rings were listed. Every mesh a
// test makes is freed.

import { describe, test, expect, afterEach } from "./framework"
import type { MeshElements, MeshOp, MeshOpOutcome } from "../src/magerie"

const made: string[] = []

function empty(): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    return id
}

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

type P = [number, number, number]

/** A square ring of half width r at height y, counter-clockwise seen from above when ccw. */
function ring(y: number, r: number, ccw = true): P[] {
    const pts: P[] = [[r, y, r], [r, y, -r], [-r, y, -r], [-r, y, r]]
    return ccw ? pts : pts.reverse()
}

/** Six times the volume the faces enclose: positive when they face outward. */
function volume6(el: MeshElements): number {
    const at = new Map(el.verts.map(v => [v.id, v.co]))
    let sum = 0
    for (const f of el.faces) {
        const a = at.get(f.verts[0])!
        for (let i = 1; i + 1 < f.verts.length; i++) {
            const b = at.get(f.verts[i])!, c = at.get(f.verts[i + 1])!
            sum += a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])
        }
    }
    return sum
}

function uvArea(uvs: Array<[number, number]>): number {
    let a = 0
    for (let i = 0; i < uvs.length; i++) {
        const p = uvs[i], q = uvs[(i + 1) % uvs.length]
        a += p[0] * q[1] - q[0] * p[1]
    }
    return a / 2
}

const round = (n: number) => Math.round(n * 1e4) / 1e4

describe("mesh building ops", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    test("build makes faces from points, with their UVs, and joins a later face to them", () => {
        const id = empty()
        const first = run(id, {
            op: "build",
            verts: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]],
            faces: [[0, 1, 2, 3]],
            uvs: [[[0.1, 0.1], [0.4, 0.1], [0.4, 0.4], [0.1, 0.4]]],
        })
        expect(first.made.verts.length).toBe(4)
        expect(first.made.faces.length).toBe(1)
        expect(first.label).toBe("Build 1 face")
        // A triangle on the quad's top edge: one new vertex, two joined.
        const quad = els(id).faces[0]
        const second = run(id, { op: "build", verts: [[0.5, 2, 0]], join: [quad.verts[3], quad.verts[2]], faces: [[1, 2, 0]], smooth: true })
        expect(second.made.verts.length).toBe(1)
        expect(second.made.edges.length).toBe(2)
        const el = els(id)
        expect(el.verts.length).toBe(5)
        expect(el.edges.length).toBe(6)
        expect(el.faces.map(f => f.smooth)).toEqual([false, true])
        expect(el.faces[0].uvs!.map(uv => uv.map(round))).toEqual([[0.1, 0.1], [0.4, 0.1], [0.4, 0.4], [0.1, 0.4]])
        expect(magerie.mesh!.info(id)!.valid).toBe(true)
        // One step each: undo takes the triangle and leaves the quad.
        expect(magerie.mesh!.undo(id)).toBe(true)
        expect(els(id).faces.length).toBe(1)
    })

    test("build refuses what it cannot make and changes nothing", () => {
        const id = empty()
        run(id, { op: "build", verts: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], faces: [[0, 1, 2]] })
        const before = magerie.mesh!.info(id)!.hash
        expect(refusal(id, { op: "build", verts: [[0, 0, 1]], faces: [[0, 1, 2]] })).toContain("faces[0] has a corner that is not 0 to 0")
        expect(refusal(id, { op: "build", verts: [[0, 0, 1], [1, 0, 1], [0, 1, 1]], faces: [[0, 1, 1]] })).toContain("names one vertex twice")
        expect(refusal(id, { op: "build", verts: [[0, 0, 1]], join: [999], faces: [[0, 1, 2]] })).toContain("join[0] is not a vertex of this mesh")
        expect(refusal(id, { op: "build", verts: [[0, 0, 1], [1, 0, 1], [0, 1, 1]], faces: [[0, 1, 2]], uvs: [[[0, 0], [1, 0]]] })).toContain("uvs[0] needs a [u, v] for each of the face's 3 corners")
        expect(magerie.mesh!.info(id)!.hash).toBe(before)
        expect(els(id).verts.length).toBe(3)
    })

    test("a capped loft is a closed skin facing outward, whichever way its rings were listed", () => {
        const report = [true, false].map(ccw => {
            const id = empty()
            const out = run(id, { op: "loft", rings: [ring(0, 0.5, ccw), ring(1, 0.3, ccw), ring(2, 0.5, ccw)], caps: "both" })
            const el = els(id)
            // Every edge between exactly two faces, each going its own way along it.
            const uses = new Map<string, number>()
            let twice = 0
            for (const f of el.faces) {
                f.verts.forEach((a, i) => {
                    const key = `${a}>${f.verts[(i + 1) % f.verts.length]}`
                    if (uses.has(key)) twice++
                    uses.set(key, 1)
                })
            }
            let open = 0
            for (const key of uses.keys()) {
                const [a, b] = key.split(">")
                if (!uses.has(`${b}>${a}`)) open++
            }
            return `verts=${el.verts.length} edges=${el.edges.length} faces=${out.made.faces.length} twice=${twice} open=${open} outward=${volume6(el) > 0} valid=${magerie.mesh!.info(id)!.valid}`
        })
        expect(report).toEqual(Array(2).fill("verts=12 edges=20 faces=10 twice=0 open=0 outward=true valid=true"))
    })

    test("flip turns the skin inside out", () => {
        const id = empty()
        run(id, { op: "loft", rings: [ring(0, 0.5), ring(1, 0.5)], caps: "both", flip: true })
        expect(volume6(els(id)) < 0).toBe(true)
    })

    test("a loft's UVs: u round the ring, v along the skin by length, inside rect, no face mirrored", () => {
        const report = [true, false].map(ccw => {
            const id = empty()
            // The second gap is three times the first: v's middle line sits a quarter up.
            const out = run(id, { op: "loft", rings: [ring(0, 0.5, ccw), ring(1, 0.5, ccw), ring(4, 0.5, ccw)], rect: [0.2, 0.1, 0.6, 0.9] })
            const el = els(id)
            const faces = new Map(el.faces.map(f => [f.id, f]))
            const walls = out.made.faces.map(f => faces.get(f)!)
            let mirrored = 0, outside = 0
            const us = new Set<number>(), vs = new Set<number>()
            for (const f of walls) {
                if (uvArea(f.uvs!) <= 1e-9) mirrored++
                for (const [u, v] of f.uvs!) {
                    if (u < 0.2 - 1e-6 || u > 0.6 + 1e-6 || v < 0.1 - 1e-6 || v > 0.9 + 1e-6) outside++
                    us.add(round(u))
                    vs.add(round(v))
                }
            }
            return `walls=${walls.length} mirrored=${mirrored} outside=${outside} u=${[...us].sort().join(",")} v=${[...vs].sort().join(",")}`
        })
        expect(report).toEqual(Array(2).fill("walls=8 mirrored=0 outside=0 u=0.2,0.3,0.4,0.5,0.6 v=0.1,0.3,0.9"))
    })

    test("made.faces runs ring by ring, column by column, from the first point", () => {
        const id = empty()
        const rings = [ring(0, 0.5), ring(1, 0.5), ring(2, 0.5)]
        const out = run(id, { op: "loft", rings })
        const el = els(id)
        const at = new Map(el.verts.map(v => [v.id, v.co]))
        const faces = new Map(el.faces.map(f => [f.id, f]))
        const has = (faceId: number, p: P) => faces.get(faceId)!.verts.some(v => at.get(v)!.every((c, k) => Math.abs(c - p[k]) < 1e-6))
        // Face j * 4 + i holds ring j's points i and i + 1 and ring j + 1's.
        let right = 0
        for (let j = 0; j < 2; j++) {
            for (let i = 0; i < 4; i++) {
                const f = out.made.faces[j * 4 + i]
                if (has(f, rings[j][i]) && has(f, rings[j][(i + 1) % 4]) && has(f, rings[j + 1][i]) && has(f, rings[j + 1][(i + 1) % 4])) right++
            }
        }
        expect(right).toBe(8)
    })

    test("a ring of ids grows the skin from vertices the mesh has", () => {
        const id = empty()
        const trunk = run(id, { op: "loft", rings: [ring(0, 0.5), ring(1, 0.5)] })
        const el = els(id)
        const top = el.verts.filter(v => Math.abs(v.co[1] - 1) < 1e-6)
        // The same order the ring was listed in.
        const rim = ring(1, 0.5).map(p => top.find(v => v.co.every((c, k) => Math.abs(c - p[k]) < 1e-6))!.id)
        const more = run(id, { op: "loft", rings: [rim, ring(2, 0.2)], caps: "end" })
        expect(trunk.made.verts.length).toBe(8)
        expect(more.made.verts.length).toBe(4)
        expect(more.made.faces.length).toBe(5)
        const after = els(id)
        expect(after.verts.length).toBe(12)
        // One skin: every face reached from the first.
        magerie.mesh!.apply(id, { op: "select", faces: [after.faces[0].id] })
        magerie.mesh!.apply(id, { op: "select", linked: "faces" })
        expect(magerie.mesh!.info(id)!.selected.faces.length).toBe(9)
        expect(magerie.mesh!.info(id)!.valid).toBe(true)
    })

    test("a loop is a band closed on itself: no border, facing outward", () => {
        const id = empty()
        // Four square sections round the Y axis: a square torus.
        const section = (turn: number): P[] => {
            const c = Math.cos(turn), s = Math.sin(turn)
            return ([[0.8, -0.1], [1.2, -0.1], [1.2, 0.1], [0.8, 0.1]] as Array<[number, number]>).map(([r, y]) => [r * c, y, r * s] as P)
        }
        const out = run(id, { op: "loft", loop: true, rings: [0, 1, 2, 3].map(k => section(k * Math.PI / 2)) })
        const el = els(id)
        const uses = new Set<string>()
        for (const f of el.faces) f.verts.forEach((a, i) => uses.add(`${a}>${f.verts[(i + 1) % f.verts.length]}`))
        let open = 0
        for (const key of uses) {
            const [a, b] = key.split(">")
            if (!uses.has(`${b}>${a}`)) open++
        }
        expect(`verts=${el.verts.length} faces=${out.made.faces.length} open=${open} outward=${volume6(el) > 0}`).toBe("verts=16 faces=16 open=0 outward=true")
        expect(el.faces.every(f => uvArea(f.uvs!) > 0)).toBe(true)
        expect(refusal(id, { op: "loft", loop: true, caps: "both", rings: [0, 1, 2].map(k => section(k)) })).toContain("a loop has no ends to cap")
    })

    test("skip leaves a hole whose rim made.verts names, and a limb lofts from it", () => {
        const id = empty()
        const trunk = run(id, { op: "loft", rings: [ring(0, 0.5), ring(1, 0.5), ring(2, 0.5)], skip: [[1, 0]] })
        expect(trunk.made.faces.length).toBe(7)
        // The hole between rings 1 and 2 in column 0: points 0 and 1 of each.
        const v = (j: number, i: number) => trunk.made.verts[j * 4 + i]
        const rim = [v(1, 0), v(1, 1), v(2, 1), v(2, 0)]
        const limb = run(id, { op: "loft", rings: [rim, [[1, 1, 0.3], [1, 1, -0.3], [1, 2, -0.3], [1, 2, 0.3]]], caps: "end" })
        expect(limb.made.verts.length).toBe(4)
        const el = els(id)
        const uses = new Set<string>()
        let twice = 0
        for (const f of el.faces) {
            f.verts.forEach((a, i) => {
                const key = `${a}>${f.verts[(i + 1) % f.verts.length]}`
                if (uses.has(key)) twice++
                uses.add(key)
            })
        }
        // Open only at the trunk's two ends (4 edges each); the limb's root is sealed to the hole.
        let open = 0
        for (const key of uses) {
            const [a, b] = key.split(">")
            if (!uses.has(`${b}>${a}`)) open++
        }
        expect(`twice=${twice} open=${open} valid=${magerie.mesh!.info(id)!.valid}`).toBe("twice=0 open=8 valid=true")
        expect(refusal(id, { op: "loft", rings: [ring(5, 1), ring(6, 1)], skip: [[1, 0]] })).toContain("skip names a quad past the skin's 1 by 4")
    })

    test("an open loft is a strip, its front where the rings run left to right going up", () => {
        const id = empty()
        const out = run(id, { op: "loft", closed: false, rings: [[[0, 0, 0], [1, 0, 0], [2, 0, 0]], [[0, 1, 0], [1, 1, 0], [2, 1, 0]]] })
        expect(out.made.faces.length).toBe(2)
        expect(out.made.verts.length).toBe(6)
        const el = els(id)
        // Facing +Z: x to the right and y up, seen from +Z.
        const at = new Map(el.verts.map(v => [v.id, v.co]))
        const f = el.faces[0].verts.map(v => at.get(v)!)
        const nz = (f[1][0] - f[0][0]) * (f[2][1] - f[0][1]) - (f[1][1] - f[0][1]) * (f[2][0] - f[0][0])
        expect(nz > 0).toBe(true)
        expect(el.faces.every(face => uvArea(face.uvs!) > 0)).toBe(true)
    })

    test("build and loft write weights and attributes, heaviest four, summing to 1", () => {
        const id = empty()
        run(id, {
            op: "build",
            verts: [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
            faces: [[0, 1, 2]],
            weights: [[[3, 2], [5, 2]], [[1, 1], [2, 2], [3, 3], [4, 4], [5, 10]], [[7, 1], [7, 1], [8, 2]]],
            attributes: { along: [0, 0.5, 1] },
        })
        const el = els(id)
        expect(el.verts.map(v => v.weights!.map(([j, w]) => [j, round(w)]))).toEqual([
            [[3, 0.5], [5, 0.5]],
            // Joint 1, the lightest of five, is dropped: 10, 4, 3, 2 of 19.
            [[5, round(10 / 19)], [4, round(4 / 19)], [3, round(3 / 19)], [2, round(2 / 19)]],
            // A joint named twice counts once.
            [[7, 0.5], [8, 0.5]],
        ])
        expect(el.verts.map(v => v.attributes!.along)).toEqual([0, 0.5, 1])
        // A ring's entry: one list for the ring, a list a point, or null.
        const tube = run(id, {
            op: "loft",
            rings: [ring(2, 0.5), ring(3, 0.5), ring(4, 0.5)],
            weights: [[[0, 1]], [[[0, 1]], [[1, 1]], [[0, 1], [1, 1]], [[1, 3], [0, 1]]], null],
            attributes: { along: [0, [0.1, 0.2, 0.3, 0.4], null] },
        })
        const after = new Map(els(id).verts.map(v => [v.id, v]))
        const at = (j: number, i: number) => after.get(tube.made.verts[j * 4 + i])!
        expect(at(0, 2).weights).toEqual([[0, 1]])
        expect(at(1, 3).weights!.map(([j, w]) => [j, round(w)])).toEqual([[1, 0.75], [0, 0.25]])
        expect(at(2, 0).weights).toEqual([])
        expect([0, 1, 2, 3].map(i => round(at(1, i).attributes!.along))).toEqual([0.1, 0.2, 0.3, 0.4])
        expect(at(2, 1).attributes!.along).toBe(0)
    })

    test("the modeling ops carry the layers: a cut blends its edge's ends, an extrude copies", () => {
        const id = empty()
        const tube = run(id, { op: "loft", rings: [ring(0, 0.5), ring(1, 0.5)], caps: "end", weights: [[[0, 1]], [[1, 1]]], attributes: { along: [0, 1] } })
        const v = (j: number, i: number) => tube.made.verts[j * 4 + i]
        const upright = els(id).edges.find(e => e.verts.includes(v(0, 0)) && e.verts.includes(v(1, 0)))!
        const cut = run(id, { op: "loopCut", edge: upright.id, factor: 0.25 })
        expect(cut.made.verts.length).toBe(4)
        let el = new Map(els(id).verts.map(x => [x.id, x]))
        for (const made of cut.made.verts) {
            const x = el.get(made)!
            // A quarter of the way from one ring to the other, the same way for both layers.
            const along = round(x.attributes!.along)
            expect(along === 0.25 || along === 0.75).toBe(true)
            const byJoint = new Map(x.weights!.map(([j, w]) => [j, round(w)]))
            expect(byJoint.get(1)).toBe(along)
            expect(byJoint.get(0)).toBe(round(1 - along))
        }
        // The old vertices keep theirs.
        expect(el.get(v(0, 1))!.weights).toEqual([[0, 1]])
        expect(el.get(v(1, 1))!.attributes!.along).toBe(1)
        const cap = tube.made.faces[tube.made.faces.length - 1]
        const up = run(id, { op: "extrude", faces: [cap], distance: 0.5 })
        el = new Map(els(id).verts.map(x => [x.id, x]))
        expect(up.made.verts.length).toBe(4)
        for (const made of up.made.verts) {
            expect(el.get(made)!.weights).toEqual([[1, 1]])
            expect(el.get(made)!.attributes!.along).toBe(1)
        }
        expect(magerie.mesh!.info(id)!.valid).toBe(true)
    })

    test("weights and attribute set layers afterwards, are content, are undone, and survive the file", () => {
        const id = empty()
        const tube = run(id, { op: "loft", rings: [ring(0, 0.5), ring(1, 0.5)] })
        const plain = magerie.mesh!.info(id)!.hash
        expect(els(id).verts[0].weights).toBe(undefined)
        const some = tube.made.verts.slice(0, 2)
        expect(run(id, { op: "weights", verts: some, weights: [[2, 1]] }).label).toBe("Set the weights of 2 vertices")
        const weighted = magerie.mesh!.info(id)!.hash
        expect(weighted === plain).toBe(false)
        run(id, { op: "attribute", name: "wet", verts: [some[1], some[0]], values: [0.25, 0.75] })
        const both = magerie.mesh!.info(id)!.hash
        expect(both === weighted).toBe(false)
        let el = new Map(els(id).verts.map(x => [x.id, x]))
        expect(el.get(some[0])!.attributes!.wet).toBe(0.75)
        expect(el.get(some[1])!.weights).toEqual([[2, 1]])
        expect(el.get(tube.made.verts[3])!.weights).toEqual([])
        // The file holds them: the same hash after a round trip into a fresh mesh.
        const copy = empty()
        expect(magerie.mesh!.load(copy, magerie.mesh!.toBytes(id)!)).toBe(true)
        expect(magerie.mesh!.info(copy)!.hash).toBe(both)
        expect(els(copy).verts.find(x => x.id === some[0])!.attributes!.wet).toBe(0.75)
        // Two steps back: the mesh as lofted.
        expect(magerie.mesh!.undo(id)).toBe(true)
        expect(magerie.mesh!.info(id)!.hash).toBe(weighted)
        expect(magerie.mesh!.undo(id)).toBe(true)
        expect(magerie.mesh!.info(id)!.hash).toBe(plain)
        expect(els(id).verts[0].weights).toBe(undefined)
    })

    test("layers refuse what they cannot take and change nothing", () => {
        const id = empty()
        const tube = run(id, { op: "loft", rings: [ring(0, 0.5), ring(1, 0.5)] })
        const before = magerie.mesh!.info(id)!.hash
        const verts = tube.made.verts.slice(0, 2)
        expect(refusal(id, { op: "weights", verts, weights: [[0, 0]] })).toContain("weights is [[joint, weight], ..]")
        expect(refusal(id, { op: "weights", verts, weights: [[[0, 1]], [[1, 1]], [[2, 1]]] })).toContain("a list for each of the 2 vertices")
        expect(refusal(id, { op: "weights", verts: [9999], weights: [[0, 1]] })).toContain("a vertex this mesh does not have")
        expect(refusal(id, { op: "attribute", name: "two words", verts, values: 1 })).toContain("name is 1 to 64 of")
        expect(refusal(id, { op: "attribute", name: "along", verts, values: [1] })).toContain("a number for each of the 2 vertices")
        expect(refusal(id, { op: "loft", rings: [ring(2, 1), ring(3, 1)], weights: [[[0, 1]]] })).toContain("weights is an array with an entry for each ring (2)")
        expect(refusal(id, { op: "loft", rings: [ring(2, 1), ring(3, 1)], attributes: { along: [0, [1, 2]] } })).toContain("attributes.along[1] is a number, or one for each of the ring's points")
        expect(magerie.mesh!.info(id)!.hash).toBe(before)
        expect(els(id).verts.length).toBe(8)
    })

    test("loft refuses what it cannot skin and changes nothing", () => {
        const id = empty()
        run(id, { op: "loft", rings: [ring(0, 0.5), ring(1, 0.5)] })
        const before = magerie.mesh!.info(id)!.hash
        expect(refusal(id, { op: "loft", rings: [ring(0, 1)] })).toContain("rings is two or more rings")
        expect(refusal(id, { op: "loft", rings: [ring(0, 1), ring(1, 1).slice(0, 3)] })).toContain("rings[1] needs 4 points, as many as the first ring")
        expect(refusal(id, { op: "loft", rings: [[901, 902, 903], ring(1, 1).slice(0, 3)] })).toContain("rings[0][0] is not a vertex of this mesh")
        expect(refusal(id, { op: "loft", closed: false, caps: "both", rings: [ring(0, 1), ring(1, 1)] })).toContain("caps go on closed rings")
        expect(refusal(id, { op: "loft", rings: [ring(0, 1), ring(1, 1)], rect: [0.5, 0, 0.5, 1] })).toContain("rect is [u0, v0, u1, v1]")
        expect(magerie.mesh!.info(id)!.hash).toBe(before)
    })

    test("mirror runs u the other way round the ring: every face mirrored in the picture, none moved", () => {
        const plain = empty(), turned = empty()
        run(plain, { op: "loft", rings: [ring(0, 0.5), ring(1, 0.5)], rect: [0.2, 0, 0.6, 1] })
        run(turned, { op: "loft", rings: [ring(0, 0.5), ring(1, 0.5)], rect: [0.2, 0, 0.6, 1], mirror: true })
        const a = els(plain), b = els(turned)
        expect(b.faces.length).toBe(4)
        for (let f = 0; f < 4; f++) {
            expect(b.faces[f].verts.map(v => b.verts.find(x => x.id === v)!.co)).toEqual(a.faces[f].verts.map(v => a.verts.find(x => x.id === v)!.co))
            expect(uvArea(a.faces[f].uvs!) > 1e-9).toBe(true)
            expect(uvArea(b.faces[f].uvs!) < -1e-9).toBe(true)
            // u is reflected inside rect, v is as it was.
            expect(b.faces[f].uvs!.map(([u, v]) => [round(0.8 - u), round(v)])).toEqual(a.faces[f].uvs!.map(([u, v]) => [round(u), round(v)]))
        }
        expect(volume6(b)).toBe(volume6(a))
    })

    test("seam says which column u starts at: the picture turns round the ring, whole", () => {
        const plain = empty(), turned = empty()
        run(plain, { op: "loft", rings: [ring(0, 0.5), ring(1, 0.5)] })
        run(turned, { op: "loft", rings: [ring(0, 0.5), ring(1, 0.5)], seam: 3 })
        const a = els(plain), b = els(turned)
        for (let f = 0; f < 4; f++) {
            // A column of the turned skin shows what the next column of the plain one shows.
            expect(b.faces[f].uvs!.map(([u, v]) => [round(u), round(v)])).toEqual(a.faces[(f + 1) % 4].uvs!.map(([u, v]) => [round(u), round(v)]))
            expect(uvArea(b.faces[f].uvs!) > 1e-9).toBe(true)
        }
        // The column before the seam ends at the picture's far edge.
        expect(Math.max(...b.faces[2].uvs!.map(uv => round(uv[0])))).toBe(1)
        expect(Math.min(...b.faces[3].uvs!.map(uv => round(uv[0])))).toBe(0)
        expect(refusal(plain, { op: "loft", rings: [ring(2, 0.5), ring(3, 0.5)], seam: 4 })).toContain("seam is the column u starts at, 0 to 3")
        expect(refusal(plain, { op: "loft", closed: false, rings: [ring(2, 0.5), ring(3, 0.5)], seam: 1 })).toContain("seam turns u round closed rings")
    })

    test("fan caps a ring with triangles round a pushed middle point that takes the ring's layers", () => {
        for (const ccw of [true, false]) {
            const id = empty()
            const out = run(id, { op: "loft", rings: [ring(0, 0.5, ccw), ring(1, 0.5, ccw)], caps: "both", fan: [0.25, -0.5], weights: [[[0, 1]], [[[1, 1]], [[1, 1]], [[2, 1]], [[2, 1]]]], attributes: { along: [0, [1, 1, 3, 3]] } })
            // 4 sides, then 4 triangles a cap; the two middle points come after the rings'.
            expect(out.made.faces.length).toBe(12)
            expect(out.made.verts.length).toBe(10)
            const el = els(id)
            const at = new Map(el.verts.map(v => [v.id, v]))
            const start = at.get(out.made.verts[8])!, end = at.get(out.made.verts[9])!
            // The start's middle is pushed out, below the tube; the end's in, down into it.
            expect(start.co.map(round)).toEqual([0, -0.25, 0])
            expect(end.co.map(round)).toEqual([0, 0.5, 0])
            expect(start.weights).toEqual([[0, 1]])
            expect(end.weights).toEqual([[1, 0.5], [2, 0.5]])
            expect(round(start.attributes!.along)).toBe(0)
            expect(round(end.attributes!.along)).toBe(2)
            expect(el.faces.slice(4).every(f => f.verts.length === 3)).toBe(true)
            // Closed and facing outward: a unit tube, plus a pyramid of 1/12 below, less one of 1/6 at the top.
            const uses = new Map<string, number>()
            for (const f of el.faces) f.verts.forEach((v, i) => {
                const key = v + ">" + f.verts[(i + 1) % f.verts.length]
                uses.set(key, (uses.get(key) ?? 0) + 1)
            })
            expect([...uses.entries()].every(([key, count]) => count === 1 && uses.has(key.split(">").reverse().join(">")))).toBe(true)
            expect(round(volume6(el) / 6)).toBe(round(1 + 1 / 12 - 1 / 6))
        }
        const id = empty()
        // One number pushes both; 0 is a flat fan.
        const flat = run(id, { op: "loft", rings: [ring(0, 0.5), ring(1, 0.5)], caps: "end", fan: 0 })
        expect(flat.made.verts.length).toBe(9)
        expect(els(id).verts[8].co.map(round)).toEqual([0, 1, 0])
        expect(refusal(id, { op: "loft", rings: [ring(2, 0.5), ring(3, 0.5)], fan: 0.1 })).toContain("fan shapes the caps, so it needs caps")
        expect(refusal(id, { op: "loft", rings: [ring(2, 0.5), ring(3, 0.5)], caps: "both", fan: "out" as unknown as number })).toContain("fan is how far a cap's middle point is pushed out")
    })
})
