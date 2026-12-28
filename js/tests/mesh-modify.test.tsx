// The Modifiers (docs/design/painted-textures.md): the seven 3D nodes that take a
// mesh and give a mesh, each one native call (magerie.mesh.modify). Counts
// and boxes are worked out from the shapes: a cube's 12 edges bevelled are
// 26 faces and 44 triangles; a level of subdivision is a quad a corner.
// Every mesh and snapshot a test makes is freed.

import { describe, describeIf, test, expect, afterEach } from "./framework"
import type { MeshOp, MeshModified } from "../src/magerie"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import { MODIFIER_NODES, meshBevelNode, meshDecimateNode, meshUVProjectNode, meshDamageNode, meshSetMaterialNode, meshNormalsNode, normalsOps } from "../src/nodes/3d/modify"
import { createGPUImageHandle } from "../src/nodes/imageHandles"
import type { ImageHandle, NodeOutput } from "../src/pipeline"
import { nodeRegistry } from "../src/nodes"
import { runBakeGPU } from "../src/nodes/3d/bake"
import { createMockContext } from "./test-helpers"
import type { MeshNormalsParams } from "../src/node-types"

const meshes: string[] = []
const snapshots: string[] = []
const textures: string[] = []

function cleanup(): void {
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

function modify(from: string, ...ops: MeshOp[]): MeshModified {
    const made = magerie.mesh!.modify(from, ops)
    if (!made) throw new Error(magerie.mesh!.lastError())
    snapshots.push(made.snapshot)
    return made
}

const cube = (): string => snapshot({ op: "primitive", shape: "cube", settings: { size: 1 } })
/** A brick: 2.4 x 1 x 1 m. */
const brick = (): string => snapshot({ op: "primitive", shape: "cube", settings: { size: 1 } }, { op: "transform", matrix: [2.4, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] })

const box = (m: MeshModified): string => [...m.lo, ...m.hi].map(x => x.toFixed(3)).join(" ")

describe("Modifiers: the ops", () => {
    afterEach(cleanup)

    test("Bevel by angle takes a cube's 12 edges: 26 faces, 44 triangles, the box unchanged", () => {
        const made = modify(cube(), { op: "bevel", angle: 30, width: 0.1 })
        expect(`${made.faces} ${made.triangles} ${made.vertices}`).toBe("26 44 24")
        expect(box(made)).toBe("-0.500 0.000 -0.500 0.500 1.000 0.500")
    })

    test("Bevel Vary widens and narrows the cut corner by corner, fixed by its seed; 0 is the even bevel", () => {
        const even = modify(cube(), { op: "bevel", angle: 30, width: 0.1 })
        const zero = modify(cube(), { op: "bevel", angle: 30, width: 0.1, vary: 0, seed: 7 })
        expect(`${box(zero)} ${zero.volume.toFixed(6)}`).toBe(`${box(even)} ${even.volume.toFixed(6)}`)
        const a = modify(cube(), { op: "bevel", angle: 30, width: 0.1, vary: 0.5, seed: 1 })
        const again = modify(cube(), { op: "bevel", angle: 30, width: 0.1, vary: 0.5, seed: 1 })
        const b = modify(cube(), { op: "bevel", angle: 30, width: 0.1, vary: 0.5, seed: 2 })
        // The same faces, the box kept (the cut only moves along the faces).
        expect(`${a.faces} ${a.triangles} ${box(a)}`).toBe(`26 44 ${box(even)}`)
        expect(again.volume).toBe(a.volume)
        expect(Math.abs(a.volume - even.volume)).toBeGreaterThan(1e-4)
        expect(Math.abs(b.volume - a.volume)).toBeGreaterThan(1e-5)
        expect(magerie.mesh!.modify(cube(), [{ op: "bevel", angle: 30, width: 0.1, vary: 1 }])).toBe(null)
        expect(magerie.mesh!.lastError()).toContain("vary is 0 to 0.9")
    })

    test("Bevel with nothing sharp enough says so", () => {
        expect(magerie.mesh!.modify(cube(), [{ op: "bevel", angle: 120, width: 0.1 }])).toBe(null)
        expect(magerie.mesh!.lastError()).toContain("no edge bends more than 120 degrees")
    })

    test("Subdivide: a level is a quad a corner; off Smooth keeps the box, on Smooth rounds it", () => {
        const flat1 = modify(cube(), { op: "subdivideSurface", levels: 1, smooth: false })
        const flat2 = modify(cube(), { op: "subdivideSurface", levels: 2, smooth: false })
        expect(`${flat1.faces} ${flat2.faces} ${flat2.triangles}`).toBe("24 96 192")
        expect(box(flat2)).toBe("-0.500 0.000 -0.500 0.500 1.000 0.500")
        // Catmull-Clark pulls a bare cube's corners in, toward a ball.
        const round = modify(cube(), { op: "subdivideSurface", levels: 3, smooth: true })
        expect(round.hi[0]).toBeLessThan(0.45)
        // A bevelled cube keeps its flat faces out and rounds only its edges.
        const soft = modify(cube(), { op: "bevel", angle: 30, width: 0.12 }, { op: "subdivideSurface", levels: 3, smooth: true })
        expect(soft.hi[0]).toBeGreaterThan(0.49)
        // Level 1 makes an n-sided face n quads (18 quads and 8 corner
        // triangles: 96); each level after is four a quad.
        expect(soft.faces).toBe(((26 - 8) * 4 + 8 * 3) * 16)
    })

    test("Subdivide carries the UVs: the dense brick still bakes, every triangle mapped", () => {
        const made = modify(brick(), { op: "subdivideSurface", levels: 2, smooth: true })
        const data = magerie.mesh!.bakeData(made.snapshot)
        expect(data === null ? magerie.mesh!.lastError() : `${data.triangles} ${data.mapped}`).toBe(`${made.triangles} ${made.triangles}`)
        if (data) magerie.gpu?.releaseTexture(data.textureId)
    })

    test("Displace moves points along their normals by at most Amount, the same for one seed", () => {
        const dense = modify(brick(), { op: "subdivideSurface", levels: 3, smooth: false })
        const a = modify(dense.snapshot, { op: "displace", amount: 0.05, size: 0.5, detail: 2, seed: 1 })
        const again = modify(dense.snapshot, { op: "displace", amount: 0.05, size: 0.5, detail: 2, seed: 1 })
        const b = modify(dense.snapshot, { op: "displace", amount: 0.05, size: 0.5, detail: 2, seed: 2 })
        const none = modify(dense.snapshot, { op: "displace", amount: 0, size: 0.5, detail: 2, seed: 1 })
        expect(`${a.faces} ${a.vertices}`).toBe(`${dense.faces} ${dense.vertices}`)
        expect(box(again)).toBe(box(a))
        expect(box(b)).not.toBe(box(a))
        expect(box(none)).toBe(box(dense))
        for (let k = 0; k < 3; k++) {
            expect(Math.abs(a.hi[k] - dense.hi[k])).toBeLessThan(0.0501)
            expect(Math.abs(a.lo[k] - dense.lo[k])).toBeLessThan(0.0501)
        }
        expect(Math.abs(a.hi[0] - dense.hi[0]) + Math.abs(a.hi[1] - dense.hi[1]) + Math.abs(a.hi[2] - dense.hi[2])).toBeGreaterThan(0.005)
    })

    test("Damage cuts corners off: eight knocked take about eight corner pieces; none leaves the mesh as it was", () => {
        const dense = modify(cube(), { op: "subdivideSurface", levels: 4, smooth: false })
        expect(dense.volume.toFixed(4)).toBe("1.0000")
        const none = modify(dense.snapshot, { op: "damage", corners: 0, dents: 0 })
        expect(`${box(none)} ${none.volume.toFixed(4)}`).toBe(`${box(dense)} 1.0000`)
        // A cut d in from a corner along its diagonal takes a corner piece of
        // (d * sqrt 3)^3 / 6, its legs d * sqrt 3. At 0.2 (each drawn 0.64 to
        // 1.36 times) the legs stay under half an edge, so the eight pieces
        // never meet: 0.0069 m3 each at 0.2, between 0.014 and 0.14 for eight.
        const cut = modify(dense.snapshot, { op: "damage", corners: 8, depth: 0.2, dents: 0, softness: 0, seed: 3 })
        expect(cut.faces).toBe(dense.faces)
        expect(cut.volume).toBeLessThan(0.986)
        expect(cut.volume).toBeGreaterThan(0.85)
        for (let k = 0; k < 3; k++) expect(cut.hi[k]).toBeLessThan(dense.hi[k] + 1e-4)
        const again = modify(dense.snapshot, { op: "damage", corners: 8, depth: 0.2, dents: 0, softness: 0, seed: 3 })
        expect(again.volume).toBe(cut.volume)
        const two = modify(dense.snapshot, { op: "damage", corners: 2, depth: 0.2, dents: 0, softness: 0, seed: 3 })
        expect(two.volume).toBeGreaterThan(cut.volume)
        expect(two.volume).toBeLessThan(0.999)
    })

    test("Damage Lean tilts each face off true by at most Lean at its edge, fixed by its seed; 0 leaves the block", () => {
        const dense = modify(cube(), { op: "subdivideSurface", levels: 3, smooth: false })
        const none = modify(dense.snapshot, { op: "damage", corners: 0, dents: 0, lean: 0 })
        expect(box(none)).toBe(box(dense))
        const leant = modify(dense.snapshot, { op: "damage", corners: 0, dents: 0, lean: 0.03, seed: 5 })
        const again = modify(dense.snapshot, { op: "damage", corners: 0, dents: 0, lean: 0.03, seed: 5 })
        const other = modify(dense.snapshot, { op: "damage", corners: 0, dents: 0, lean: 0.03, seed: 6 })
        expect(box(again)).toBe(box(leant))
        expect(box(other)).not.toBe(box(leant))
        // A slope a side of at most 0.7 each way, two ways: 1.4 Lean at a corner.
        let moved = 0
        for (let k = 0; k < 3; k++) {
            const up = leant.hi[k] - dense.hi[k], down = dense.lo[k] - leant.lo[k]
            expect(Math.abs(up)).toBeLessThan(0.03 * 1.4 + 1e-4)
            expect(Math.abs(down)).toBeLessThan(0.03 * 1.4 + 1e-4)
            moved += Math.abs(up) + Math.abs(down)
        }
        expect(moved).toBeGreaterThan(0.01)
        // A plane turned about its middle keeps the volume near what it was.
        expect(Math.abs(leant.volume - 1)).toBeLessThan(0.03)
        expect(`${leant.faces} ${leant.vertices}`).toBe(`${dense.faces} ${dense.vertices}`)
        expect(magerie.mesh!.modify(dense.snapshot, [{ op: "damage", corners: 0, dents: 0, lean: -1 }])).toBe(null)
        expect(magerie.mesh!.lastError()).toContain("lean is 0 or more")
    })

    test("Damage dents press in, never out", () => {
        const dense = modify(brick(), { op: "subdivideSurface", levels: 4, smooth: false })
        const dented = modify(dense.snapshot, { op: "damage", corners: 0, dents: 8, dentSize: 0.4, dentDepth: 0.05, softness: 0.02, seed: 4 })
        expect(dented.volume).toBeLessThan(dense.volume - 0.005)
        for (let k = 0; k < 3; k++) {
            expect(dented.hi[k]).toBeLessThan(dense.hi[k] + 1e-4)
            expect(dented.lo[k]).toBeGreaterThan(dense.lo[k] - 1e-4)
        }
    })

    test("Decimate a dense box to 12 triangles: a box again, its corners where they were", () => {
        const dense = modify(cube(), { op: "subdivideSurface", levels: 3, smooth: false })
        expect(dense.triangles).toBe(768)
        const low = modify(dense.snapshot, { op: "decimate", triangles: 12 })
        expect(`${low.triangles} ${low.vertices}`).toBe("12 8")
        expect(box(low)).toBe("-0.500 0.000 -0.500 0.500 1.000 0.500")
    })

    test("Decimate stops at the budget on a curved mesh", () => {
        const ball = modify(cube(), { op: "subdivideSurface", levels: 4, smooth: true })
        const low = modify(ball.snapshot, { op: "decimate", triangles: 100 })
        expect(low.triangles).toBeLessThan(101)
        expect(low.triangles).toBeGreaterThan(97)
    })
})

describe("Modifiers: the nodes", () => {
    afterEach(cleanup)

    test("eight nodes in the 3D category's Modifiers family, a Mesh in (Set Material a Material too) and a Mesh out", () => {
        expect(MODIFIER_NODES.map(n => n.displayName).join(", ")).toBe("Bevel, Subdivide, Displace, Damage, Decimate, UV Project, Normals, Set Material")
        for (const node of MODIFIER_NODES) {
            expect(nodeRegistry.get(node.type)?.displayName).toBe(node.displayName)
            expect(`${node.category} ${node.family}`).toBe("3D modifiers")
            expect(node.ports.inputs.map(p => `${p.id}:${p.type}`).join()).toBe(node === meshSetMaterialNode ? "in-mesh:mesh,in-material:material" : "in-mesh:mesh")
            expect(node.ports.outputs.map(p => `${p.id}:${p.type}`).join()).toBe("out-mesh:mesh")
            for (const [key, schema] of Object.entries(node.parameters)) {
                expect(`${key}: ${schema.description && schema.description.length > 20 ? "described" : "bare"}`).toBe(`${key}: described`)
            }
        }
    })

    test("a node runs its ops on the wired mesh; unwired waits for its Mesh; a Character is refused", async () => {
        const s = cube()
        const outs = await meshBevelNode.execute(meshBevelNode.getDefaultParams(), createMockContext({ getInput: p => (p === "in-mesh" ? { type: "mesh", handle: s } : null) }))
        const out = outs[0].output
        expect(out.type).toBe("mesh")
        if (out.type === "mesh") {
            snapshots.push(out.handle)
            expect(out.handle).not.toBe(s)
        }
        // Nothing wired: empty, with the note the pipeline reports as waiting (#1404).
        const unwired = (await meshBevelNode.execute(meshBevelNode.getDefaultParams(), createMockContext()))[0].output
        expect(unwired.type === "empty" ? unwired.waitingFor : unwired.type).toEqual(["in-mesh"])
        const bare = (await meshSetMaterialNode.execute({}, createMockContext()))[0].output
        expect(bare.type === "empty" ? bare.waitingFor : bare.type, "Set Material with no mesh").toEqual(["in-mesh"])
        const refused = await meshDamageNode.execute(meshDamageNode.getDefaultParams(), createMockContext({ getInput: () => ({ type: "skeleton", handle: s }) }))
        expect(refused[0].output.type === "error" ? refused[0].output.message : "no error").toContain("Wire a Mesh here")
    })

    test("a bad dial is the node's error, in words", async () => {
        const s = cube()
        const outs = await meshDecimateNode.execute({ triangles: 2 }, createMockContext({ getInput: () => ({ type: "mesh", handle: s }) }))
        expect(outs[0].output.type === "error" ? outs[0].output.message : "no error").toContain("triangles is 4 or more")
    })
})

describeIf(isGPUAvailable(), "Modifiers: the worn brick, low", () => {
    afterEach(cleanup)

    test("dense, worn, decimated to 44 and box-projected: it bakes, every triangle mapped", async () => {
        const high = modify(brick(),
            { op: "bevel", angle: 30, width: 0.11 },
            { op: "subdivideSurface", levels: 4, smooth: true },
            { op: "displace", amount: 0.025, size: 1.1, detail: 2, seed: 1 },
            { op: "damage", seed: 1 })
        expect(high.triangles).toBeGreaterThan(10000)
        const low = modify(high.snapshot, { op: "decimate", triangles: 44 })
        expect(low.triangles).toBe(44)
        const outs = await meshUVProjectNode.execute(meshUVProjectNode.getDefaultParams(), createMockContext({ getInput: () => ({ type: "mesh", handle: low.snapshot }) }))
        const out = outs[0].output
        expect(out.type).toBe("mesh")
        if (out.type !== "mesh") return
        snapshots.push(out.handle)
        const baked = runBakeGPU(createGPUContext()!, out.handle, { size: "256", bleed: 2, samples: 4 })
        expect("error" in baked ? baked.error : `${baked.triangles}`).toBe("44")
        if (!("error" in baked)) for (const t of [baked.position, baked.normal, baked.occlusion, baked.island, baked.part]) magerie.gpu!.releaseTexture(t)
    })

    // A texel straddling a hard edge inside an island shows as a stair on the
    // render (the bevel strip's rim on the face beside it). An island's own
    // edge does not: its bleed carries each side's value past it.
    test("UV Project parts islands at every hard edge: a bevelled brick's 26 flat faces are 26 islands; shaded smooth, far fewer", async () => {
        const islands = async (snapshot: string): Promise<number> => {
            const outs = await meshUVProjectNode.execute(meshUVProjectNode.getDefaultParams(), createMockContext({ getInput: () => ({ type: "mesh", handle: snapshot }) }))
            const out = outs[0].output
            if (out.type !== "mesh") throw new Error(out.type === "error" ? out.message : out.type)
            snapshots.push(out.handle)
            const baked = runBakeGPU(createGPUContext()!, out.handle, { size: "256", bleed: 2, samples: 1 })
            if ("error" in baked) throw new Error(baked.error)
            for (const t of [baked.position, baked.normal, baked.occlusion, baked.island, baked.part, baked.curvature, baked.height]) magerie.gpu!.releaseTexture(t)
            return baked.islands
        }
        const flat = modify(brick(), { op: "bevel", angle: 30, width: 0.11 }, { op: "shade", smooth: false })
        expect(flat.faces).toBe(26)
        expect(await islands(flat.snapshot)).toBe(26)
        const smooth = modify(flat.snapshot, { op: "shade", smooth: true })
        expect(await islands(smooth.snapshot)).toBeLessThan(10)
    })
})

/** A 4 x 4 picture of one colour on the GPU, as a Material's albedo. */
function picture(rgb: [number, number, number]): ImageHandle {
    const bytes = new Uint8Array(4 * 4 * 4)
    for (let i = 0; i < 16; i++) bytes.set([...rgb, 255], i * 4)
    const id = magerie.gpu!.createTextureFromRGBA(bytes, 4, 4)
    textures.push(id)
    return createGPUImageHandle("test", id, 4, 4)
}

/** A mesh output's pictures, released with the test. */
function keep(out: NodeOutput): NodeOutput {
    if (out.type !== "mesh") return out
    snapshots.push(out.handle)
    for (const h of [out.material?.albedo, ...(out.slotAlbedos ?? [])]) if (h && h.isGPU) textures.push(h.textureId)
    return out
}

describeIf(isGPUAvailable(), "Set Material and the material through a chain", () => {
    afterEach(() => {
        cleanup()
        for (const t of textures.splice(0)) magerie.gpu!.releaseTexture(t)
    })

    test("Set Material puts the wired Material on the mesh, holding the same snapshot again; unwired, the mesh keeps its own", async () => {
        const s = cube()
        const red = picture([255, 0, 0]), blue = picture([0, 0, 255])
        const before = magerie.mesh!.snapshotCount()
        const wired = createMockContext({
            gpu: createGPUContext()!,
            getInput: p => (p === "in-mesh" ? { type: "mesh", handle: s, material: { albedo: red } } : p === "in-material" ? { type: "material", albedo: blue } : null),
        })
        const out = keep((await meshSetMaterialNode.execute({}, wired))[0].output)
        expect(out.type === "mesh" ? out.handle : out.type).toBe(s)
        expect(magerie.mesh!.snapshotCount()).toBe(before)
        // Its albedo is the wired one's picture: blue.
        const albedo = out.type === "mesh" ? out.material?.albedo : undefined
        const read = albedo && albedo.isGPU ? magerie.gpu!.readbackTexture(albedo.textureId) : null
        expect(read ? `${read.data[0]} ${read.data[2]}` : "no albedo").toBe("0 255")
        // The output's reference is its own: released, the input still draws.
        expect(magerie.mesh!.releaseSnapshot(s)).toBe(true)
        snapshots.splice(snapshots.indexOf(s), 1)
        const drawn = magerie.mesh!.render(s, { width: 16, height: 16 })
        expect(drawn ? "drawn" : magerie.mesh!.lastError()).toBe("drawn")
        if (drawn) magerie.gpu!.releaseTexture(drawn.textureId)
        const unwired = createMockContext({ gpu: createGPUContext()!, getInput: p => (p === "in-mesh" ? { type: "mesh", handle: s, material: { albedo: red } } : null) })
        const kept = keep((await meshSetMaterialNode.execute({}, unwired))[0].output)
        const own = kept.type === "mesh" ? kept.material?.albedo : undefined
        const ownRead = own && own.isGPU ? magerie.gpu!.readbackTexture(own.textureId) : null
        expect(ownRead ? `${ownRead.data[0]} ${ownRead.data[2]}` : "no albedo").toBe("255 0")
        const refused = await meshSetMaterialNode.execute({}, createMockContext({ getInput: () => ({ type: "skeleton", handle: s }) }))
        expect(refused[0].output.type === "error" ? refused[0].output.message : "no error").toContain("Set Material takes one mesh")
    })

    test("a Modifier keeps the mesh's material; UV Project, laying new UVs, drops it", async () => {
        const s = cube()
        const red = picture([255, 0, 0])
        const context = createMockContext({ gpu: createGPUContext()!, getInput: () => ({ type: "mesh", handle: s, material: { albedo: red } }) })
        const bevelled = keep((await meshBevelNode.execute(meshBevelNode.getDefaultParams(), context))[0].output)
        expect(bevelled.type === "mesh" && bevelled.material?.albedo ? "carried" : "dropped").toBe("carried")
        const projected = keep((await meshUVProjectNode.execute(meshUVProjectNode.getDefaultParams(), context))[0].output)
        expect(projected.type === "mesh" ? (projected.material ? "carried" : "dropped") : projected.type).toBe("dropped")
    })

    test("render draws a snapshot (a Modifier's output) as it draws an editable mesh", () => {
        const s = modify(cube(), { op: "bevel", angle: 30, width: 0.1 }).snapshot
        const drawn = magerie.mesh!.render(s, { width: 32, height: 32 })
        expect(drawn ? `${drawn.width}` : magerie.mesh!.lastError()).toBe("32")
        if (!drawn) return
        textures.push(drawn.textureId)
        const read = magerie.gpu!.readbackTexture(drawn.textureId)!
        // The bevelled cube fills the middle of the picture; a corner is clear.
        expect(read.data[(16 * 32 + 16) * 4 + 3]).toBeGreaterThan(200)
        expect(read.data[3]).toBe(0)
        expect(magerie.mesh!.render("mesh_999999", { width: 8, height: 8 })).toBe(null)
        expect(magerie.mesh!.lastError()).toBe("no mesh with that id")
    })
})

describe("Normals (the Modifier)", () => {
    const p = (over: Partial<MeshNormalsParams>): MeshNormalsParams => ({ ...meshNormalsNode.getDefaultParams(), ...over })

    test("each mode is one normals op; From is a height off the mesh's middle, Direction an axis", () => {
        const ops = (over: Partial<MeshNormalsParams>) => JSON.stringify(normalsOps(p(over)))
        expect(ops({})).toBe(JSON.stringify([{ op: "normals", mode: "radiate", offset: [0, 0, 0], blend: 1, lift: 0 }]))
        expect(ops({ from: -0.5, blend: 0.6, lift: 0.3 })).toBe(JSON.stringify([{ op: "normals", mode: "radiate", offset: [0, -0.5, 0], blend: 0.6, lift: 0.3 }]))
        expect(ops({ mode: "lean", direction: "front" })).toBe(JSON.stringify([{ op: "normals", mode: "lean", direction: [0, 0, 1], blend: 1 }]))
        expect(ops({ mode: "angle", angle: 45 })).toBe(JSON.stringify([{ op: "normals", mode: "angle", angle: 45 }]))
        expect(ops({ mode: "clear" })).toBe(JSON.stringify([{ op: "normals", mode: "clear" }]))
    })

    test("a dial shows only under the modes it moves", () => {
        const params = meshNormalsNode.parameters as Record<string, { visibleWhen?: { values: unknown[] } }>
        expect(["mode", "from", "direction", "blend", "lift", "angle"].map(k => `${k}:${(params[k].visibleWhen?.values ?? ["all"]).join(",")}`).join(" "))
            .toBe("mode:all from:radiate direction:lean blend:radiate,lean lift:radiate angle:angle")
    })
})

describeIf(isGPUAvailable(), "Normals (the Modifier) on a card, baked", () => {
    afterEach(cleanup)
    afterEach(() => { for (const t of textures.splice(0)) magerie.gpu!.releaseTexture(t) })

    /** The baked Normal map's texel at a UV place. */
    function normalAt(snap: string, u: number, v: number): number[] {
        const baked = runBakeGPU(createGPUContext()!, snap, { size: "256", bleed: 0, samples: 1 })
        if ("error" in baked) throw new Error(baked.error)
        textures.push(baked.position, baked.normal, baked.occlusion, baked.island, baked.part, baked.curvature, baked.height)
        const rb = magerie.gpu!.readbackTextureFloat(baked.normal)!
        const x = Math.min(rb.width - 1, Math.floor(u * rb.width)), y = Math.min(rb.height - 1, Math.floor((1 - v) * rb.height))
        return Array.from(rb.data.subarray((y * rb.width + x) * 4, (y * rb.width + x) * 4 + 3))
    }

    async function through(snap: string, over: Partial<MeshNormalsParams>): Promise<string> {
        const out = (await meshNormalsNode.execute({ ...meshNormalsNode.getDefaultParams(), ...over }, createMockContext({ getInput: () => ({ type: "mesh", handle: snap }) })))[0].output
        if (out.type !== "mesh") throw new Error(out.type === "error" ? out.message : out.type)
        snapshots.push(out.handle)
        return out.handle
    }

    test("Radiate from below bends a card's corners off its face; Clear gives the flat card back", async () => {
        const card = snapshot({ op: "primitive", shape: "plane" })
        const differ = (s: string) => {
            const mid = normalAt(s, 0.5, 0.5), corner = normalAt(s, 0.06, 0.06)
            return Math.max(...mid.map((m, i) => Math.abs(m - corner[i])))
        }
        // Liveness: the flat card's map is one normal everywhere.
        expect(differ(card)).toBeLessThan(0.02)
        // The card is 1 m across: a corner 0.44 m out, 1 m above the point, leans
        // about 0.38 off straight up, 0.19 in the map's 0.5 + 0.5n.
        expect(differ(await through(card, { from: -1 }))).toBeGreaterThan(0.1)
        expect(differ(await through(await through(card, { from: -1 }), { mode: "clear" }))).toBeLessThan(0.02)
    })
})
