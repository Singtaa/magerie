// The Bake node (docs/design/3d-character-gap.md, the bake section): maps
// of a mesh's surface in its UVs, every texel computed on the GPU from the
// mesh's bake data. Every mesh, snapshot and texture a test makes is freed.
// Both platforms are held to the same worked-out answers (a place in metres,
// a normal, how much sky a wall shuts): @js-twin 3d/bake/kernels

import { describe, describeIf, test, expect, afterEach } from "./framework"
import type { MeshOp } from "../src/magerie"
import { createGPUContext, isGPUAvailable, getGPUTextureCount } from "../src/pipeline"
import { runBakeGPU, bakeNode, BAKE_PORTS } from "../src/nodes/3d/bake"
import type { BakeResult } from "../src/nodes/3d/bake"
import type { BakeNodeParams } from "../src/node-types"
import { MESH_MAX_SLOTS } from "../src/mesh"
import { createMockContext } from "./test-helpers"

const SIZE = 64
const meshes: string[] = []
const snapshots: string[] = []
const textures: string[] = []

function cleanup(): void {
    for (const t of textures.splice(0)) magerie.gpu?.releaseTexture(t)
    for (const s of snapshots.splice(0)) magerie.mesh!.releaseSnapshot(s)
    for (const m of meshes.splice(0)) magerie.mesh!.release(m)
}

function snapshot(...ops: MeshOp[]): string {
    const id = magerie.mesh!.create()!
    meshes.push(id)
    for (const op of ops) {
        if (magerie.mesh!.apply(id, op) === null) throw new Error(magerie.mesh!.lastError())
    }
    const s = magerie.mesh!.snapshot(id)!
    snapshots.push(s)
    return s
}

/** A square facing +Z from (x0, y0) to (x1, y1) at height z, its UVs the box (u0, v0)..(u1, v1). */
function square(x0: number, y0: number, x1: number, y1: number, z: number, u0: number, v0: number, u1: number, v1: number): MeshOp {
    return { op: "build", verts: [[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]], faces: [[0, 1, 2, 3]], uvs: [[[u0, v0], [u1, v0], [u1, v1], [u0, v1]]] }
}

function bake(s: string, params: Partial<BakeNodeParams> = {}, high?: string): BakeResult {
    const r = runBakeGPU(createGPUContext()!, s, { size: String(SIZE) as BakeNodeParams["size"], bleed: 0, samples: 16, ...params }, high)
    if ("error" in r) throw new Error(r.error)
    textures.push(r.position, r.normal, r.occlusion, r.island, r.part, r.curvature, r.height)
    return r
}

/** A map's texel under a place in the UVs: four floats. */
function at(textureId: string, u: number, v: number): number[] {
    const rb = magerie.gpu!.readbackTextureFloat(textureId)!
    const x = Math.min(rb.width - 1, Math.floor(u * rb.width)), y = Math.min(rb.height - 1, Math.floor((1 - v) * rb.height))
    return Array.from(rb.data.subarray((y * rb.width + x) * 4, (y * rb.width + x) * 4 + 4))
}

/** The centre of the texel under a place in the UVs. */
function centre(u: number, v: number): [number, number] {
    return [(Math.floor(u * SIZE) + 0.5) / SIZE, 1 - (Math.floor((1 - v) * SIZE) + 0.5) / SIZE]
}

describe("bake data", () => {
    afterEach(cleanup)

    test("a mesh with no UVs has none, and the error says how to get them", () => {
        const s = snapshot({ op: "build", verts: [[0, 0, 0], [1, 0, 0], [1, 1, 0]], faces: [[0, 1, 2]] })
        expect(magerie.mesh!.bakeData(s)).toBe(null)
        expect(magerie.mesh!.lastError()).toContain("no UVs")
        expect(magerie.mesh!.lastError()).toContain("op:\"uv\"")
    })
})

describeIf(isGPUAvailable(), "Bake (GPU)", () => {
    afterEach(cleanup)

    test("the data names every triangle and island, and is one float picture", () => {
        const before = getGPUTextureCount()
        const s = snapshot(square(-1, -1, 1, 1, 0, 0.1, 0.1, 0.4, 0.4), square(2, -1, 4, 1, 0, 0.6, 0.6, 0.9, 0.9))
        const data = magerie.mesh!.bakeData(s)!
        expect(`${data.triangles} ${data.mapped} ${data.islands} ${data.width}`).toBe("4 4 2 1024")
        expect(data.uvNodes).toBe(36)
        expect(data.rayNodes).toBeGreaterThan(data.uvNodes)
        expect(data.rayTriangles).toBeGreaterThan(data.rayNodes)
        expect(data.lo).toEqual([-1, -1, 0])
        expect(data.hi).toEqual([4, 1, 0])
        expect(magerie.gpu!.getTextureFormat(data.textureId)).toBe(3)
        // The first triangle's first corner: a place of the mesh and its u.
        const first = Array.from(magerie.gpu!.readbackTextureFloat(data.textureId)!.data.subarray(0, 4))
        expect(Math.abs(first[2])).toBe(0)
        expect([0.1, 0.4, 0.6, 0.9].some(u => Math.abs(first[3] - u) < 1e-6)).toBe(true)
        magerie.gpu!.releaseTexture(data.textureId)
        expect(getGPUTextureCount()).toBe(before)
    })

    test("Position is the surface's place in metres, a float, where the layout is and nothing elsewhere", () => {
        const s = snapshot(square(-3, -1, 5, 3, 2.5, 0.25, 0.25, 0.75, 0.75))
        const r = bake(s)
        expect(magerie.gpu!.getTextureFormat(r.position)).toBe(3)
        for (const [u, v] of [[0.5, 0.5], [0.3, 0.7], [0.72, 0.28]]) {
            const [cu, cv] = centre(u, v)
            const p = at(r.position, u, v)
            expect(Math.abs(p[0] - (-3 + (cu - 0.25) / 0.5 * 8))).toBeLessThan(1e-4)
            expect(Math.abs(p[1] - (-1 + (cv - 0.25) / 0.5 * 4))).toBeLessThan(1e-4)
            expect(Math.abs(p[2] - 2.5)).toBeLessThan(1e-5)
            expect(p[3]).toBe(1)
        }
        expect(at(r.position, 0.1, 0.1)).toEqual([0, 0, 0, 0])
        expect(at(r.position, 0.5, 0.9)).toEqual([0, 0, 0, 0])
        expect(`${r.triangles} ${r.islands} ${r.size}`).toBe(`2 1 ${SIZE}`)
    })

    test("no texel inside the layout is missed, the seam between a face's two triangles included", () => {
        const s = snapshot(square(-1, -1, 1, 1, 0, 0, 0, 1, 1))
        const r = bake(s)
        const rb = magerie.gpu!.readbackTextureFloat(r.position)!
        let holes = 0
        for (let i = 0; i < SIZE * SIZE; i++) if (rb.data[i * 4 + 3] !== 1) holes++
        expect(holes).toBe(0)
    })

    test("Normal is the shading normal, 0.5 + 0.5 n, and Island says where in which island", () => {
        const s = snapshot(square(-1, -1, 1, 1, 0, 0.1, 0.1, 0.4, 0.4), square(2, -1, 4, 1, 0, 0.6, 0.6, 0.9, 0.9))
        const r = bake(s)
        const n = at(r.normal, 0.25, 0.25)
        expect(n.map(c => Math.round(c * 255))).toEqual([128, 128, 255, 255])
        const [cu, cv] = centre(0.2, 0.3)
        const a = at(r.island, 0.2, 0.3)
        expect(Math.abs(a[0] - (cu - 0.1) / 0.3)).toBeLessThan(2e-3)
        expect(Math.abs(a[1] - (cv - 0.1) / 0.3)).toBeLessThan(2e-3)
        expect(Math.abs(a[2] - 0.25)).toBeLessThan(2e-3)
        const b = at(r.island, 0.75, 0.75)
        expect(Math.abs(b[2] - 0.75)).toBeLessThan(2e-3)
        expect(at(r.island, 0.5, 0.5)[3]).toBe(0)
    })

    test("Normal takes authored normals (#1397): a card radiated from below bakes leaning out, the same card computed bakes flat", () => {
        const card = square(-1, -1, 1, 1, 0, 0.1, 0.1, 0.9, 0.9)
        const flat = bake(snapshot(card))
        const radiated = bake(snapshot(card, { op: "normals", mode: "radiate", from: [0, 0, -1] }))
        // The texel over (0.5, 0.5) on the card: u, v 0.7.
        expect(at(flat.normal, 0.7, 0.7).map(c => Math.round(c * 255))).toEqual([128, 128, 255, 255])
        const n = at(radiated.normal, 0.7, 0.7).slice(0, 3).map(c => c * 2 - 1)
        // Out from below: toward +X and +Y there, not straight out of the card.
        expect(n[0]).toBeGreaterThan(0.2)
        expect(n[1]).toBeGreaterThan(0.2)
        expect(n[2]).toBeLessThan(0.95)
    })

    test("Part is the face's part as two bytes, 0 where none is set, and it bleeds with the island", () => {
        const id = magerie.mesh!.create()!
        meshes.push(id)
        for (const op of [square(-1, -1, 1, 1, 0, 0.1, 0.1, 0.4, 0.4), square(2, -1, 4, 1, 0, 0.6, 0.6, 0.9, 0.9)]) magerie.mesh!.apply(id, op)
        const faces = magerie.mesh!.elements(id)!.faces
        expect(faces.map(f => f.part ?? 0)).toEqual([0, 0])
        if (magerie.mesh!.apply(id, { op: "part", part: 3, faces: [faces[0].id] }) === null) throw new Error(magerie.mesh!.lastError())
        if (magerie.mesh!.apply(id, { op: "part", part: 300, faces: [faces[1].id] }) === null) throw new Error(magerie.mesh!.lastError())
        const s = magerie.mesh!.snapshot(id)!
        snapshots.push(s)
        const r = bake(s, { bleed: 4 })
        const bytes = (u: number, v: number) => at(r.part, u, v).map(c => Math.round(c * 255))
        expect(bytes(0.25, 0.25)).toEqual([3, 0, 0, 255])
        expect(bytes(0.75, 0.75)).toEqual([44, 1, 0, 255])
        expect(bytes(0.1 - 2.5 / SIZE, 0.25)).toEqual([3, 0, 0, 255])
        expect(bytes(0.5, 0.5)).toEqual([0, 0, 0, 0])
    })

    // #1264: each material slot's UVs fill their own 0..1, so two slots'
    // faces overlap in one layout. A slot's bake lays out that slot alone.
    function twoSlotSnapshot(): string {
        const id = magerie.mesh!.create()!
        meshes.push(id)
        // Two squares far apart in space, on the same UV square.
        for (const op of [square(-1, -1, 1, 1, 0, 0.1, 0.1, 0.9, 0.9), square(4, -1, 6, 1, 0, 0.1, 0.1, 0.9, 0.9)]) magerie.mesh!.apply(id, op)
        const faces = magerie.mesh!.elements(id)!.faces
        const ops: MeshOp[] = [
            { op: "part", part: 1, faces: [faces[1].id] },
            { op: "slots", set: [{ slot: 1, name: "face" }] },
            { op: "parts", set: [{ part: 1, slot: 1 }] },
        ]
        for (const op of ops) if (magerie.mesh!.apply(id, op) === null) throw new Error(magerie.mesh!.lastError())
        expect(magerie.mesh!.info(id)!.parts!.map(p => [p.part, p.slot]).sort((x, y) => x[0] - y[0])).toEqual([[0, 0], [1, 1]])
        const snap = magerie.mesh!.snapshot(id)!
        snapshots.push(snap)
        return snap
    }

    /** Texels inside 0.2..0.8 whose Part byte names `part`. */
    function texelsOf(r: BakeResult, part: number): number {
        const rb = magerie.gpu!.readbackTextureFloat(r.part)!
        let n = 0
        for (let y = Math.ceil(0.2 * SIZE); y < Math.floor(0.8 * SIZE); y++) {
            for (let x = Math.ceil(0.2 * SIZE); x < Math.floor(0.8 * SIZE); x++) {
                const i = (y * rb.width + x) * 4
                if (rb.data[i + 3] > 0.5 && Math.round(rb.data[i] * 255) === part) n++
            }
        }
        return n
    }

    test("a slot's bake lays out that slot's faces alone, where every slot's UVs overlap (#1264)", () => {
        const snap = twoSlotSnapshot()
        const inner = (Math.floor(0.8 * SIZE) - Math.ceil(0.2 * SIZE)) ** 2
        const first = bake(snap, { slot: "0" })
        expect(`slot 1: part 0 on ${texelsOf(first, 0)}, part 1 on ${texelsOf(first, 1)}`).toBe(`slot 1: part 0 on ${inner}, part 1 on 0`)
        const second = bake(snap, { slot: "1" })
        expect(`slot 2: part 0 on ${texelsOf(second, 0)}, part 1 on ${texelsOf(second, 1)}`).toBe(`slot 2: part 0 on 0, part 1 on ${inner}`)
        // Position follows: the second slot's square sits 5 m along x.
        expect(at(second.position, 0.5, 0.5)[0]).toBeCloseTo(5, 1)
        expect(at(first.position, 0.5, 0.5)[0]).toBeCloseTo(0, 1)
    })

    test("All, and a node saved before the param, bake every face in one layout, as before", () => {
        const snap = twoSlotSnapshot()
        const inner = (Math.floor(0.8 * SIZE) - Math.ceil(0.2 * SIZE)) ** 2
        for (const params of [{ slot: "all" as const }, {}]) {
            const r = bake(snap, params)
            // One part wins every shared texel: the old fault, kept for saved documents.
            expect(texelsOf(r, 0) + texelsOf(r, 1)).toBe(inner)
        }
    })

    test("a slot with no faces is an error that names it; a new node bakes the first slot", () => {
        const snap = twoSlotSnapshot()
        const r = runBakeGPU(createGPUContext()!, snap, { size: String(SIZE) as BakeNodeParams["size"], bleed: 0, samples: 1, slot: "5" })
        expect("error" in r ? r.error : "baked").toBe("slot 6 has no faces")
        // The list runs to the most slots a mesh takes.
        const last = runBakeGPU(createGPUContext()!, snap, { size: String(SIZE) as BakeNodeParams["size"], bleed: 0, samples: 1, slot: `${MESH_MAX_SLOTS - 1}` })
        expect("error" in last ? last.error : "baked").toBe(`slot ${MESH_MAX_SLOTS} has no faces`)
        expect((bakeNode.parameters.slot as { options: unknown[] }).options.length).toBe(MESH_MAX_SLOTS + 1)
        expect(bakeNode.getDefaultParams().slot).toBe("0")
        expect(bakeNode.parameters.slot.default).toBe("all")
    })

    test("bleed carries an island's edge values past it, as far as asked and no further", () => {
        const s = snapshot(square(-1, -1, 1, 1, 0, 0.25, 0.25, 0.75, 0.75))
        const none = bake(s)
        const some = bake(s, { bleed: 4 })
        const out3 = 0.25 - 2.5 / SIZE, out6 = 0.25 - 5.5 / SIZE
        expect(at(none.position, out3, 0.5)[3]).toBe(0)
        const p = at(some.position, out3, 0.5)
        expect(p[3]).toBe(1)
        // The edge's own place: x at the edge, y the texel's.
        expect(Math.abs(p[0] - -1)).toBeLessThan(1e-4)
        expect(Math.abs(p[1] - (centre(out3, 0.5)[1] - 0.25) / 0.5 * 2 + 1)).toBeLessThan(1e-4)
        expect(at(some.position, out6, 0.5)[3]).toBe(0)
        // Inside, the bleed changes nothing.
        expect(at(some.position, 0.4, 0.6)).toEqual(at(none.position, 0.4, 0.6))
    })

    test("Occlusion is white under open sky, dark under a roof, and a ray's reach stops short of a far one", () => {
        const s = snapshot(square(-1, -1, 1, 1, 0, 0.05, 0.05, 0.45, 0.45), square(-4, -4, 4, 4, 0.5, 0.55, 0.55, 0.95, 0.95))
        const r = bake(s, { samples: 32 })
        expect(r.rays).toBe(32)
        // The floor under the roof: every ray up meets it. The roof's own top: none does.
        expect(at(r.occlusion, 0.25, 0.25)[0]).toBeLessThan(0.05)
        expect(at(r.occlusion, 0.75, 0.75)[0]).toBe(1)
        expect(at(r.occlusion, 0.75, 0.75)[3]).toBe(1)
        expect(at(r.occlusion, 0.5, 0.05)[3]).toBe(0)
        // Rays that give up before the roof see sky.
        const near = bake(s, { samples: 32, distance: 0.25 })
        expect(at(near.occlusion, 0.25, 0.25)[0]).toBe(1)
        // A tall wall half a metre off: it shuts the half of the sky on its side.
        const w = snapshot(square(-1, -1, 1, 1, 0, 0.05, 0.05, 0.45, 0.45),
            { op: "build", verts: [[0, -50, 0], [0, 50, 0], [0, 50, 50], [0, -50, 50]], faces: [[0, 1, 2, 3]], uvs: [[[0.55, 0.55], [0.95, 0.55], [0.95, 0.95], [0.55, 0.95]]] })
        const half = at(bake(w, { samples: 64 }).occlusion, 0.35, 0.25)[0]
        expect(Math.abs(half - 0.5)).toBeLessThan(0.08)
    })

    test("more samples than one run holds are cast over several, and the answer is their mean", () => {
        const w = snapshot(square(-1, -1, 1, 1, 0, 0.05, 0.05, 0.45, 0.45),
            { op: "build", verts: [[0, -50, 0], [0, 50, 0], [0, 50, 50], [0, -50, 50]], faces: [[0, 1, 2, 3]], uvs: [[[0.55, 0.55], [0.95, 0.55], [0.95, 0.95], [0.55, 0.95]]] })
        const one = bake(w, { samples: 16 })
        const many = bake(w, { samples: 200 })
        expect(`${one.rays} ${many.rays}`).toBe("16 208")
        // 16 rays give sixteenths; 208 over 13 runs do not.
        const coarse = at(one.occlusion, 0.35, 0.25)[0], fine = at(many.occlusion, 0.35, 0.25)[0]
        expect(Math.abs(coarse * 16 - Math.round(coarse * 16))).toBeLessThan(1e-3)
        expect(Math.abs(fine * 16 - Math.round(fine * 16))).toBeGreaterThan(1e-3)
        expect(Math.abs(coarse - 0.5)).toBeLessThan(0.13)
        expect(Math.abs(fine - 0.5)).toBeLessThan(0.03)
    })

    test("the node answers its seven ports with images, an error on each for a mesh with no UVs, and leaves no texture behind but its kept bake data", async () => {
        const before = getGPUTextureCount()
        const s = snapshot(square(-1, -1, 1, 1, 0, 0, 0, 1, 1))
        const context = createMockContext({ gpu: createGPUContext()!, getInput: port => (port === "in-mesh" ? { type: "mesh", handle: s } : null) })
        const outs = await bakeNode.execute({ ...bakeNode.getDefaultParams(), size: "256", samples: 8 }, context)
        expect(outs.map(o => o.portId)).toEqual([...BAKE_PORTS])
        for (const o of outs) {
            if (o.output.type !== "image" || !o.output.handle.isGPU) throw new Error(`${o.portId}: ${o.output.type}`)
            expect(`${o.output.handle.width} ${o.output.handle.height}`).toBe("256 256")
            textures.push(o.output.handle.textureId)
        }
        // The node keeps its mesh's bake data for its next run (#1381), named
        // in its state so the engine releases it with the node.
        const keptId = context.getState<string>("keptTextureId:bakeData")
        expect(typeof keptId === "string" && magerie.gpu!.hasTexture(keptId), `the kept bake data (state: ${keptId})`).toBe(true)
        expect(getGPUTextureCount()).toBe(before + 8)
        const bare = snapshot({ op: "build", verts: [[0, 0, 0], [1, 0, 0], [1, 1, 0]], faces: [[0, 1, 2]] })
        const refused = await bakeNode.execute(bakeNode.getDefaultParams(), createMockContext({ gpu: createGPUContext()!, getInput: () => ({ type: "mesh", handle: bare }) }))
        for (const o of refused) {
            if (o.output.type !== "error") throw new Error(`${o.portId}: ${o.output.type}`)
            expect(o.output.message).toContain("no UVs")
        }
        const unwired = await bakeNode.execute(bakeNode.getDefaultParams(), createMockContext({ gpu: createGPUContext()! }))
        // Every map waits for the Mesh, a note the pipeline reports (#1404).
        expect(unwired.map(o => (o.output.type === "empty" ? o.output.waitingFor?.join() : o.output.type)).join(" "))
            .toBe(BAKE_PORTS.map(() => "in-mesh").join(" "))
        // The second run read another mesh on the same node: the first mesh's
        // kept data went, and a mesh with no UVs has none to keep.
        expect(magerie.gpu!.hasTexture(keptId!), "another mesh on the node released the first one's kept data").toBe(false)
        expect(getGPUTextureCount()).toBe(before + 7)
    })
})

/** The texel whose Position is nearest a place, and how far it is. */
function nearest(position: string, place: [number, number, number]): { index: number; off: number } {
    const rb = magerie.gpu!.readbackTextureFloat(position)!
    let index = -1, off = Infinity
    for (let i = 0; i < rb.width * rb.height; i++) {
        const t = rb.data.subarray(i * 4, i * 4 + 4)
        if (t[3] < 0.5) continue
        const d = Math.hypot(t[0] - place[0], t[1] - place[1], t[2] - place[2])
        if (d < off) { off = d; index = i }
    }
    return { index, off }
}

/** A map's four floats at a texel number. */
function texel(textureId: string, i: number): number[] {
    const rb = magerie.gpu!.readbackTextureFloat(textureId)!
    return Array.from(rb.data.subarray(i * 4, i * 4 + 4))
}

/** A square facing +Z with no UVs (a High needs none), corners lifted by z(x). */
function plane(z: (x: number) => number): MeshOp {
    return { op: "build", verts: [[-1.2, -1.2, z(-1.2)], [1.2, -1.2, z(1.2)], [1.2, 1.2, z(1.2)], [-1.2, 1.2, z(-1.2)]], faces: [[0, 1, 2, 3]] }
}

describeIf(isGPUAvailable(), "Bake from a High (GPU)", () => {
    afterEach(cleanup)

    test("Height is how far out the High lies, 0.5 on the mesh and 0 and 1 at Reach", () => {
        const low = snapshot(square(-1, -1, 1, 1, 0, 0, 0, 1, 1))
        const up = bake(low, { reach: 0.1 }, snapshot(plane(() => 0.05)))
        const down = bake(low, { reach: 0.1 }, snapshot(plane(() => -0.05)))
        const self = bake(low, { reach: 0.1 })
        const [u, v] = centre(0.3, 0.6)
        expect(at(up.height, u, v)[0].toFixed(3)).toBe("0.750")
        expect(at(down.height, u, v)[0].toFixed(3)).toBe("0.250")
        expect(at(self.height, u, v)[0].toFixed(3)).toBe("0.500")
        expect(`${up.highTriangles} ${self.highTriangles}`).toBe("2 0")
    })

    test("Normal is the High's: a plane tilted at a slope of 0.2 reads as tilted, the flat mesh does not", () => {
        const low = snapshot(square(-1, -1, 1, 1, 0, 0, 0, 1, 1))
        const tilted = bake(low, { reach: 0.5 }, snapshot(plane(x => 0.2 * x)))
        const flat = bake(low)
        const [u, v] = centre(0.75, 0.5)
        // n = (-0.2, 0, 1) / |(-0.2, 0, 1)| = (-0.196, 0, 0.981), stored 0.5 + 0.5 n.
        const n = at(tilted.normal, u, v).slice(0, 3).map(c => c.toFixed(2)).join(" ")
        expect(n).toBe(`${(0.5 - 0.5 * 0.2 / Math.hypot(0.2, 1)).toFixed(2)} 0.50 ${(0.5 + 0.5 / Math.hypot(0.2, 1)).toFixed(2)}`)
        expect(at(flat.normal, u, v).slice(0, 3).map(c => c.toFixed(2)).join(" ")).toBe("0.50 0.50 1.00")
        // The High is 0.2 x up there: 0.5 + 0.2 x / (2 x 0.5) with a Reach of 0.5.
        const place = at(tilted.position, u, v)
        expect(at(tilted.height, u, v)[0].toFixed(2)).toBe((0.5 + 0.2 * place[0]).toFixed(2))
    })

    test("Occlusion is the High's: a roof over half the square shades it only with the High wired", () => {
        const low = snapshot(square(-1, -1, 1, 1, 0, 0, 0, 1, 1))
        const roofed = snapshot({
            op: "build",
            verts: [[-1.2, -1.2, 0], [1.2, -1.2, 0], [1.2, 1.2, 0], [-1.2, 1.2, 0], [-1.2, -1.2, 0.3], [0, -1.2, 0.3], [0, 1.2, 0.3], [-1.2, 1.2, 0.3]],
            faces: [[0, 1, 2, 3], [4, 5, 6, 7]],
        })
        const withHigh = bake(low, { samples: 64 }, roofed)
        const without = bake(low, { samples: 64 })
        const under = centre(0.2, 0.5), open = centre(0.85, 0.5)
        expect(at(without.occlusion, under[0], under[1])[0]).toBeGreaterThan(0.99)
        expect(at(withHigh.occlusion, under[0], under[1])[0]).toBeLessThan(0.4)
        expect(at(withHigh.occlusion, open[0], open[1])[0]).toBeGreaterThan(at(withHigh.occlusion, under[0], under[1])[0] + 0.3)
    })

    test("Curvature: 0.5 on a flat face, brighter on a ball; a mesh with no High reads its own", () => {
        const make = (smooth: boolean, levels: number): string => {
            // Laid out a box side an island, as UV Project does: the cube's own UVs overlap.
            const made = magerie.mesh!.modify(snapshot({ op: "primitive", shape: "cube", settings: { size: 1 } }), [{ op: "subdivideSurface", levels, smooth }, { op: "uv", projection: "box" }, { op: "pack" }])!
            snapshots.push(made.snapshot)
            return made.snapshot
        }
        const flat = make(false, 3)
        const ball = make(true, 4)
        const own = bake(flat, { size: "256" })
        const fromBall = bake(flat, { size: "256", reach: 0.5 }, ball)
        const top = nearest(own.position, [0, 1, 0])
        expect(top.off).toBeLessThan(0.02)
        expect(Math.abs(texel(own.curvature, top.index)[0] - 0.5)).toBeLessThan(0.01)
        expect(texel(fromBall.curvature, top.index)[0]).toBeGreaterThan(0.55)
        // The ball sits inside the cube: under the top face's centre it is below it.
        expect(texel(fromBall.height, top.index)[0]).toBeLessThan(0.5)
        const corner = nearest(own.position, [0.49, 0.99, 0.49])
        expect(texel(own.curvature, corner.index)[0]).toBeGreaterThan(0.55)
    })

    test("the node reads its High input and refuses a Character there", async () => {
        const low = snapshot(square(-1, -1, 1, 1, 0, 0, 0, 1, 1))
        const up = snapshot(plane(() => 0.05))
        const params = { ...bakeNode.getDefaultParams(), size: "256" as const, samples: 4, reach: 0.1 }
        const wired = createMockContext({ gpu: createGPUContext()!, getInput: port => (port === "in-mesh" ? { type: "mesh", handle: low } : port === "in-high" ? { type: "mesh", handle: up } : null) })
        const outs = await bakeNode.execute(params, wired)
        for (const o of outs) if (o.output.type === "image" && o.output.handle.isGPU) textures.push(o.output.handle.textureId)
        const height = outs.find(o => o.portId === "out-height")!.output
        expect(height.type === "image" && height.handle.isGPU ? at(height.handle.textureId, 0.3, 0.6)[0].toFixed(2) : height.type).toBe("0.75")
        const character = createMockContext({ gpu: createGPUContext()!, getInput: port => (port === "in-mesh" ? { type: "mesh", handle: low } : { type: "skeleton", handle: up }) })
        const refused = await bakeNode.execute(params, character)
        expect(refused[0].output.type === "error" ? refused[0].output.message : refused[0].output.type).toContain("High takes one mesh")
    })
    test("the kept bake data is the High's too: wiring a High builds it again", async () => {
        const low = snapshot(square(-1, -1, 1, 1, 0, 0, 0, 1, 1))
        const up = snapshot(plane(() => 0.05))
        const params = { ...bakeNode.getDefaultParams(), size: "256" as const, samples: 1, reach: 0.1 }
        let high: string | null = null
        const context = createMockContext({ gpu: createGPUContext()!, getInput: port => (port === "in-mesh" ? { type: "mesh", handle: low } : port === "in-high" && high ? { type: "mesh", handle: high } : null) })
        const keep = (outs: Awaited<ReturnType<typeof bakeNode.execute>>) => { for (const o of outs) if (o.output.type === "image" && o.output.handle.isGPU) textures.push(o.output.handle.textureId) }
        keep(await bakeNode.execute(params, context))
        const own = context.getState<string>("keptTextureId:bakeData")
        keep(await bakeNode.execute(params, context))
        expect(context.getState<string>("keptTextureId:bakeData"), "the same mesh and no High: the kept data is used again").toBe(own)
        high = up
        keep(await bakeNode.execute(params, context))
        const withHigh = context.getState<string>("keptTextureId:bakeData")
        expect(typeof own === "string" && withHigh !== own, `kept ${own}, then ${withHigh}`).toBe(true)
        expect(magerie.gpu!.hasTexture(own!), "the data kept without a High went when one was wired").toBe(false)
    })
})
