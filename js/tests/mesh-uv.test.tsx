// The corners' UVs (docs/design/3d-pipeline.md rung 1): every primitive has
// them, the modeling ops carry them, the uv op lays them out again, the
// .mmesh and the .glb hold them. u runs right and v up, (0, 0) the picture's
// bottom left; a face is never mirrored (its UVs wind the way its corners
// do). Every mesh a test makes is freed.

import { describe, test, expect, afterEach } from "./framework"
import type { MeshElements, MeshOp, MeshShape } from "../src/magerie"
import { centreOnOrigin } from "./mesh-centred"

const made: string[] = []

function prim(shape: MeshShape = "cube"): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    magerie.mesh!.apply(id, { op: "primitive", shape })
    centreOnOrigin(id)
    return id
}

function els(id: string): MeshElements {
    return magerie.mesh!.elements(id)!
}

function run(id: string, op: MeshOp): string {
    const out = magerie.mesh!.apply(id, op)
    return out === null ? `error: ${magerie.mesh!.lastError()}` : out.label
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

const round = (n: number) => Math.round(n * 1e4) / 1e4

describe("mesh UVs", () => {
    afterEach(() => {

    // Every new primitive rests on the ground.
    test("every primitive is built resting on the ground: its lowest point at y = 0, centred across x and z", () => {
        for (const shape of ["cube", "sphere", "cylinder", "cone", "torus", "plane"] as MeshShape[]) {
            const id = magerie.mesh!.create()!
            made.push(id)
            expect(magerie.mesh!.apply(id, { op: "primitive", shape }) !== null).toBe(true)
            const co = magerie.mesh!.elements(id)!.verts.map(v => v.co)
            const lo = [0, 1, 2].map(k => Math.min(...co.map(c => c[k])))
            const hi = [0, 1, 2].map(k => Math.max(...co.map(c => c[k])))
            const r = (n: number) => Math.round(n * 1e6) / 1e6
            expect([shape, r(lo[1]), r(lo[0] + hi[0]), r(lo[2] + hi[2]), hi[1] > lo[1] || shape === "plane"]).toEqual([shape, 0, 0, 0, true])
        }
    })
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    test("every primitive has UVs inside the picture, no face mirrored", () => {
        const shapes: MeshShape[] = ["cube", "plane", "sphere", "cylinder", "cone", "torus"]
        const report = shapes.map(shape => {
            const el = els(prim(shape))
            let inside = true, mirrored = 0, flat = 0
            for (const f of el.faces) {
                if (!f.uvs || f.uvs.length !== f.verts.length) return `${shape}: a face with no UVs`
                for (const [u, v] of f.uvs) if (u < -1e-6 || u > 1 + 1e-6 || v < -1e-6 || v > 1 + 1e-6) inside = false
                const a = uvArea(f.uvs)
                if (a < -1e-9) mirrored++
                else if (a < 1e-9) flat++
            }
            return `${shape}: inside=${inside} mirrored=${mirrored} flat=${flat}`
        })
        expect(report).toEqual(shapes.map(s => `${s}: inside=true mirrored=0 flat=0`))
    })

    test("a cube's side holds the whole picture, upright from outside", () => {
        const el = els(prim())
        const co = new Map(el.verts.map(v => [v.id, v.co]))
        expect(el.faces.map(f => round(uvArea(f.uvs!)))).toEqual([1, 1, 1, 1, 1, 1])
        // On the four walls, up in the picture is up in the world.
        let walls = 0
        for (const f of el.faces) {
            const ys = f.verts.map(v => co.get(v)![1])
            if (Math.max(...ys) - Math.min(...ys) < 0.5) continue
            walls++
            f.verts.forEach((v, i) => expect(f.uvs![i][1]).toBe(co.get(v)![1] + 0.5))
        }
        expect(walls).toBe(4)
    })

    test("a sphere's seam is two corners of one vertex: u reaches 1 there", () => {
        const el = els(prim("sphere"))
        let most = 0
        for (const f of el.faces) for (const [u] of f.uvs!) most = Math.max(most, u)
        expect(most).toBe(1)
    })

    test("the .mmesh keeps the UVs and the hash, and the hash reads them", () => {
        const a = prim()
        const hash = magerie.mesh!.info(a)!.hash
        const bytes = magerie.mesh!.toBytes(a)!
        const b = magerie.mesh!.create()!
        made.push(b)
        expect(magerie.mesh!.load(b, bytes)).toBe(true)
        expect(els(b).faces.map(f => f.uvs)).toEqual(els(a).faces.map(f => f.uvs))
        expect(magerie.mesh!.info(b)!.hash).toBe(hash)
        // Other UVs, another hash; undo brings the first back.
        expect(run(a, { op: "uv", projection: "box", size: 2 })).toBe("Lay out the UVs of 6 faces")
        expect(magerie.mesh!.info(a)!.hash).not.toBe(hash)
        expect(magerie.mesh!.undo(a)).toBe(true)
        expect(magerie.mesh!.info(a)!.hash).toBe(hash)
    })

    test("a loop cut and an inset keep the picture where it was", () => {
        const a = prim()
        const e = els(a).edges[0].id
        expect(run(a, { op: "loopCut", edge: e })).not.toContain("error")
        const cut = els(a)
        // Still six sides' worth of picture, nothing mirrored, and a cut
        // side's two halves are half a picture each.
        const areas = cut.faces.map(f => round(uvArea(f.uvs!))).sort()
        expect(areas).toEqual([0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 1, 1])

        const b = prim()
        const top = els(b).faces[0].id
        expect(run(b, { op: "inset", faces: [top], thickness: 0.25 })).not.toContain("error")
        const inset = els(b)
        const inner = inset.faces.find(f => f.id === top)!
        expect(round(uvArea(inner.uvs!))).toBe(0.25)
        // The ring round it holds the rest of that side's picture.
        const total = inset.faces.reduce((s, f) => s + uvArea(f.uvs!), 0)
        expect(round(total)).toBe(6)
    })

    test("an extrude's walls have no room in the picture until the uv op gives them some", () => {
        const a = prim()
        const top = els(a).faces[0].id
        expect(run(a, { op: "extrude", faces: [top], distance: 0.5 })).not.toContain("error")
        const flatBefore = els(a).faces.filter(f => Math.abs(uvArea(f.uvs!)) < 1e-9).length
        expect(flatBefore).toBe(4)
        expect(run(a, { op: "uv", projection: "box" })).toBe("Lay out the UVs of 10 faces")
        const after = els(a).faces.map(f => uvArea(f.uvs!))
        expect(after.filter(x => x < 1e-9).length).toBe(0)
    })

    test("the uv op: a box on the cube is the cube's own UVs, faces can be named, bad arguments are refused in words", () => {
        const a = prim()
        const before = els(a).faces.map(f => f.uvs)
        expect(run(a, { op: "uv", projection: "box" })).toBe("Lay out the UVs of 6 faces")
        expect(els(a).faces.map(f => f.uvs)).toEqual(before)
        const one = els(a).faces[2].id
        expect(run(a, { op: "uv", projection: "box", faces: [one], size: 4 })).toBe("Lay out the UVs of 1 face")
        expect(els(a).faces.map(f => round(uvArea(f.uvs!)))).toEqual([1, 1, 0.0625, 1, 1, 1])
        expect(run(a, { op: "uv" } as unknown as MeshOp)).toContain("say how")
        expect(run(a, { op: "uv", projection: "ball" } as unknown as MeshOp)).toContain("no projection \"ball\"")
        expect(run(a, { op: "uv", projection: "box", size: 0 })).toContain("above 0")
        expect(run(a, { op: "uv", projection: "box", faces: [9999] })).toContain("no face 9999")
    })

    test("rect fits the named faces into a part of the picture, edge to edge", () => {
        const a = prim()
        const [first, second] = els(a).faces.map(f => f.id)
        expect(run(a, { op: "uv", projection: "box", faces: [first], rect: [0.1, 0.2, 0.3, 0.6] })).toBe("Lay out the UVs of 1 face")
        const uvs = els(a).faces[0].uvs!
        expect([Math.min(...uvs.map(p => p[0])), Math.min(...uvs.map(p => p[1])), Math.max(...uvs.map(p => p[0])), Math.max(...uvs.map(p => p[1]))].map(round)).toEqual([0.1, 0.2, 0.3, 0.6])
        expect(uvArea(uvs)).toBeGreaterThan(0)
        // Only the named face moved.
        expect(round(uvArea(els(a).faces[1].uvs!))).toBe(1)
        // A cube twice as tall still fills the same part: rect fits, it does not measure.
        magerie.mesh!.apply(a, { op: "transform", matrix: [1, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] })
        run(a, { op: "uv", projection: "box", faces: [second], rect: [0.5, 0.5, 1, 1] })
        expect(round(uvArea(els(a).faces[1].uvs!))).toBe(0.25)
        expect(run(a, { op: "uv", projection: "box", rect: [0.5, 0, 0.5, 1] })).toContain("u1 above u0")
        expect(run(a, { op: "uv", projection: "box", rect: [0, 0, 1, 1], size: 2 })).toContain("size or rect, not both")
    })

    test("cylinder wraps the walls round the axis once: no face mirrored, none folded back across the picture", () => {
        const a = prim("cylinder")
        const walls = els(a).faces.filter(f => f.verts.length === 4).map(f => f.id)
        expect(run(a, { op: "uv", projection: "cylinder", faces: walls, rect: [0, 0, 1, 1] })).toBe(`Lay out the UVs of ${walls.length} faces`)
        const laid = els(a).faces.filter(f => walls.includes(f.id))
        const areas = laid.map(f => uvArea(f.uvs!))
        // Each wall an equal strip, the strips filling the part between them.
        expect(areas.filter(x => Math.abs(x - 1 / walls.length) > 1e-4).length).toBe(0)
        expect(round(areas.reduce((x, y) => x + y, 0))).toBe(1)
        const us = laid.flatMap(f => f.uvs!.map(p => p[0]))
        expect([round(Math.min(...us)), round(Math.max(...us))]).toEqual([0, 1])
        // Round another axis the walls are edge on to it in places, and still none is mirrored.
        expect(run(a, { op: "uv", projection: "cylinder", axis: "z", faces: walls })).not.toContain("error")
        expect(els(a).faces.filter(f => walls.includes(f.id) && uvArea(f.uvs!) < -1e-9).length).toBe(0)
        expect(run(a, { op: "uv", projection: "cylinder", axis: "w" } as unknown as MeshOp)).toContain("axis is")
        expect(run(a, { op: "uv", projection: "box", axis: "y" } as unknown as MeshOp)).toContain("axis goes with")
    })

    test("shade makes faces smooth or flat, is content, and undoes", () => {
        const a = prim()
        const hash = magerie.mesh!.info(a)!.hash
        const [one] = els(a).faces.map(f => f.id)
        expect(run(a, { op: "shade", smooth: true, faces: [one] })).toBe("Shade 1 face smooth")
        expect(els(a).faces.map(f => f.smooth)).toEqual([true, false, false, false, false, false])
        expect(magerie.mesh!.info(a)!.hash).not.toBe(hash)
        expect(run(a, { op: "shade", smooth: true })).toBe("Shade 6 faces smooth")
        expect(run(a, { op: "shade", smooth: false })).toBe("Shade 6 faces flat")
        expect(magerie.mesh!.info(a)!.hash).toBe(hash)
        expect(run(a, { op: "shade" } as unknown as MeshOp)).toContain("say which")
        expect(run(a, { op: "shade", smooth: true, faces: [9999] })).toContain("no face 9999")
        magerie.mesh!.undo(a)
        expect(els(a).faces.every(f => f.smooth)).toBe(true)
    })

    test("a primitive added sits beside what is there: its own ids, its own UVs, the old mesh untouched", () => {
        const a = prim()
        const before = els(a)
        const out = magerie.mesh!.apply(a, { op: "primitive", shape: "sphere", settings: { segments: 8, rings: 4 }, add: true })!
        expect(out.label).toBe("Add Sphere")
        const after = els(a)
        expect(after.faces.slice(0, 6)).toEqual(before.faces)
        expect(after.verts.slice(0, 8)).toEqual(before.verts)
        expect(out.made.faces).toEqual(after.faces.slice(6).map(f => f.id))
        expect(out.made.verts).toEqual(after.verts.slice(8).map(v => v.id))
        expect(Math.min(...out.made.faces)).toBeGreaterThan(Math.max(...before.faces.map(f => f.id)))
        // The sphere came smooth and with its UVs, as it does alone.
        expect(after.faces.slice(6).every(f => f.smooth && f.uvs!.length === f.verts.length)).toBe(true)
        const info = magerie.mesh!.info(a)!
        expect(`${info.valid} ${info.origin.kind}`).toBe("true edited")
        magerie.mesh!.undo(a)
        expect(els(a)).toEqual(before)
        // On an empty mesh, add is the primitive itself.
        const empty = magerie.mesh!.create()!
        made.push(empty)
        expect(magerie.mesh!.apply(empty, { op: "primitive", shape: "cube", add: true })!.label).toBe("Add Cube")
        expect(run(a, { op: "primitive", shape: "cube", add: 1 } as unknown as MeshOp)).toContain("add is true or false")
    })

    test("beside: the added shape stands past the mesh's +X side, a quarter of its width away, not inside it (Add Shape)", () => {
        const a = prim()
        const xs = (verts: MeshElements["verts"]) => verts.map(v => v.co[0])
        const where = (beside: boolean) => {
            const out = magerie.mesh!.apply(a, { op: "primitive", shape: "sphere", add: true, beside })!
            const ids = new Set(out.made.verts)
            const verts = els(a).verts.filter(v => ids.has(v.id))
            magerie.mesh!.undo(a)
            return verts
        }
        const built = where(false), beside = where(true)
        // Without beside, where it was built: inside the cube, at the origin.
        expect(round(Math.min(...xs(built)))).toBeLessThan(0.5)
        const width = Math.max(...xs(built)) - Math.min(...xs(built))
        expect(round(Math.min(...xs(beside)))).toBe(round(0.5 + 0.25 * width))
        // Moved along X only.
        beside.forEach((v, i) => expect([round(v.co[1]), round(v.co[2])]).toEqual([round(built[i].co[1]), round(built[i].co[2])]))
        expect(run(a, { op: "primitive", shape: "cube", add: true, beside: "yes" } as unknown as MeshOp)).toContain("beside is true or false")
    })

    test("the .glb carries TEXCOORD_0, v running down from the top", () => {
        const a = prim()
        const glb = magerie.mesh!.toGlb(a, "Crate")!
        const view = new DataView(glb.bytes)
        const jsonLength = view.getUint32(12, true)
        const json = JSON.parse(String.fromCharCode(...new Uint8Array(glb.bytes, 20, jsonLength))) as {
            meshes: Array<{ primitives: Array<{ attributes: { POSITION: number; TEXCOORD_0?: number } }> }>
            accessors: Array<{ bufferView: number; componentType: number; count: number; type: string }>
            bufferViews: Array<{ byteOffset: number; byteLength: number }>
            buffers: Array<{ byteLength: number }>
        }
        const attrs = json.meshes[0].primitives[0].attributes
        expect(attrs.TEXCOORD_0).toBe(3)
        const acc = json.accessors[3]
        expect(`${acc.type} ${acc.componentType} x${acc.count}`).toBe("VEC2 5126 x24")
        const binAt = 20 + jsonLength + 8
        const uvAt = binAt + json.bufferViews[acc.bufferView].byteOffset
        const posAt = binAt + json.bufferViews[json.accessors[attrs.POSITION].bufferView].byteOffset
        expect(view.getUint32(20 + jsonLength, true)).toBe(json.buffers[0].byteLength)
        // On a wall, a corner at the top of the cube is at the top of the picture: v = 0.
        let checked = 0
        for (let i = 0; i < acc.count; i++) {
            const y = view.getFloat32(posAt + i * 12 + 4, true)
            const v = view.getFloat32(uvAt + i * 8 + 4, true)
            // The cube's sides come X, Y, Z, two each: the Y pair is the top and bottom.
            if (i >= 8 && i < 16) continue
            checked++
            expect(v).toBe(y > 0 ? 0 : 1)
        }
        expect(checked).toBe(16)
    })
})
