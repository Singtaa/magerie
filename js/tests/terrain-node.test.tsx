// The Terrain node (js/src/nodes/3d/terrain): a height picture in, a mesh out.
// Each test runs the executor on the real GPU and mesh engine and reads the
// mesh back: the grid's counts, where it stands, which way it faces, that a
// new picture gives a new mesh (so it follows a seed), the Color draped as its
// material, and the Grid the working size and a held dial ask for.
// Every mesh, snapshot and texture a test makes is freed.
// The heights are exact numbers (a grey to the millimetre, a ramp with no
// steps), so the same assertions hold Metal and D3D11 to one oracle for the
// packing kernel:
// @js-twin 3d/terrain/kernel

import { describe, describeIf, test, expect, afterEach, settle } from "./framework"
import { createGPUContext, isGPUAvailable, NativePipelineEngine, bringUpToDate } from "../src/pipeline"
import type { ExecutionContext, ExecutableNode, ImageHandle, NodeOutput, NodeResolver, PortOutput } from "../src/pipeline"
import type { Connection } from "../src/graph-model"
import { createGPUImageHandle } from "../src/nodes/imageHandles"
import { terrainNode, gridFor, tapsFor } from "../src/nodes/3d/terrain"
import { peekMeshForNode, releaseAllMeshes } from "../src/mesh"
import type { TerrainParams } from "../src/node-types"
import { createMockContext } from "./test-helpers"
import { getNodeRegistry } from "../src/nodes"

const textures: string[] = []
const snapshots: string[] = []

function cleanup(): void {
    for (const s of snapshots.splice(0)) magerie.mesh!.releaseSnapshot(s)
    for (const t of textures.splice(0)) magerie.gpu!.releaseTexture(t)
    releaseAllMeshes()
}

/** A w x h grey picture on the GPU, its value at (x, y) 0 to 255. */
function picture(w: number, h: number, value: (x: number, y: number) => number): ImageHandle {
    const bytes = new Uint8Array(w * h * 4)
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const v = value(x, y)
            bytes.set([v, v, v, 255], (y * w + x) * 4)
        }
    }
    const id = magerie.gpu!.createTextureFromRGBA(bytes, w, h)
    textures.push(id)
    return createGPUImageHandle("terrain-test", id, w, h)
}

const flat = (v: number): ImageHandle => picture(16, 16, () => v)

/** The Terrain's output for these inputs, its pictures and snapshot freed with the test. */
async function run(nodeId: string, params: Partial<TerrainParams>, height: ImageHandle | null, color?: ImageHandle, more?: Partial<ExecutionContext>, holes?: ImageHandle): Promise<NodeOutput> {
    const inputs: Record<string, NodeOutput> = {}
    if (height) inputs["in-height"] = { type: "image", handle: height }
    if (color) inputs["in-color"] = { type: "image", handle: color }
    if (holes) inputs["in-holes"] = { type: "image", handle: holes }
    const context = createMockContext({ nodeId, gpu: createGPUContext()!, getInput: p => inputs[p] ?? null, ...more })
    const outs: PortOutput[] = await terrainNode.execute({ ...terrainNode.getDefaultParams(), ...params } as TerrainParams, context)
    const out = outs.find(o => o.portId === "out-mesh")!.output
    if (out.type === "mesh") {
        snapshots.push(out.handle)
        if (out.material?.albedo.isGPU) textures.push(out.material.albedo.textureId)
    }
    return out
}

/** The node's own mesh, the one the board's preview draws: its vertices' heights by grid place. */
function heightsOf(nodeId: string): { n: number; y: (i: number, k: number) => number; x: (i: number) => number; z: (k: number) => number } {
    const id = peekMeshForNode(nodeId)
    if (!id) throw new Error(`${nodeId} has no mesh`)
    const a = magerie.mesh!.arrays(id)!
    const n = Math.round(Math.sqrt(a.positions.length / 3))
    const at = (i: number, k: number) => (k * n + i) * 3
    return {
        n,
        y: (i, k) => a.positions[at(i, k) + 1],
        x: i => a.positions[at(i, 0)],
        z: k => a.positions[at(0, k) + 2],
    }
}

const fixed = (v: number) => v.toFixed(3)

describe("Terrain: the grid for a run", () => {
    test("Grid at Full; a smaller working size scales it; a held dial halves it; never under 8", () => {
        expect(gridFor(256, 1, false)).toBe(256)
        expect(gridFor(256, 0.5, false)).toBe(128)
        expect(gridFor(256, 0.25, false)).toBe(64)
        expect(gridFor(256, 1, true)).toBe(128)
        expect(gridFor(256, 0.125, true)).toBe(16)
        expect(gridFor(20, 0.125, false)).toBe(8)
        // A Grid below the floor is kept as asked.
        expect(gridFor(8, 0.5, true)).toBe(8)
    })

    test("a cell is averaged over about two texels a tap, 1 to 8 taps a side", () => {
        expect(tapsFor(0.5)).toBe(1)
        expect(tapsFor(2)).toBe(1)
        expect(tapsFor(8)).toBe(4)
        expect(tapsFor(100)).toBe(8)
    })
})

describeIf(isGPUAvailable(), "Terrain: the mesh", () => {
    afterEach(cleanup)

    test("no Height wired: the node waits, no mesh", async () => {
        const out = await run("terrain-wait", {}, null)
        expect(out.type === "empty" && out.waitingFor !== undefined).toBe(true)
    })

    test("a Grid of 8 is 9 x 9 vertices, 64 smooth quads, Size wide, centred on the ground", async () => {
        const out = await run("terrain-count", { grid: 8, size: 10, height: 2 }, flat(0))
        expect(out.type).toBe("mesh")
        if (out.type !== "mesh") return
        const info = magerie.mesh!.info(peekMeshForNode("terrain-count")!)!
        expect(`${info.vertices} ${info.faces} ${info.triangles}`).toBe("81 64 128")
        const h = heightsOf("terrain-count")
        expect(`${fixed(h.x(0))} ${fixed(h.x(8))} ${fixed(h.z(0))} ${fixed(h.z(8))}`).toBe("-5.000 5.000 -5.000 5.000")
        expect(fixed(h.y(4, 4))).toBe("0.000")
    })

    test("Holes: white cuts the cells out, and the vertices only they used", async () => {
        // The left half white on a Grid of 8: columns 0-3 of cells go (the
        // fourth averages its corners past half), 4-7 stay: 32 quads on 5 x 9 vertices.
        const half = picture(16, 16, x => (x < 8 ? 255 : 0))
        const out = await run("terrain-holes", { grid: 8, size: 10, height: 2 }, flat(128), undefined, undefined, half)
        expect(out.type).toBe("mesh")
        const id = peekMeshForNode("terrain-holes")!
        const info = magerie.mesh!.info(id)!
        expect(`${info.vertices} ${info.faces} ${info.triangles}`).toBe("45 32 64")
        const xs = magerie.mesh!.arrays(id)!.positions.filter((_, i) => i % 3 === 0)
        expect(Math.min(...xs) > -1e-6).toBe(true)
        expect(fixed(Math.max(...xs))).toBe("5.000")
    })

    test("Holes: a black picture cuts nothing, and nothing wired cuts nothing", async () => {
        await run("terrain-no-holes", { grid: 8 }, flat(128), undefined, undefined, picture(16, 16, () => 0))
        const info = magerie.mesh!.info(peekMeshForNode("terrain-no-holes")!)!
        expect(`${info.vertices} ${info.faces}`).toBe("81 64")
        // Vertex order stays the grid's: row k, column i at k * 9 + i.
        const h = heightsOf("terrain-no-holes")
        expect(`${fixed(h.x(0))} ${fixed(h.x(8))} ${fixed(h.z(8))}`).toBe("-5.000 5.000 5.000")
    })

    test("white stands Height metres up, black at 0, mid grey halfway", async () => {
        await run("terrain-white", { grid: 8, height: 2 }, flat(255))
        expect(fixed(heightsOf("terrain-white").y(3, 5))).toBe("2.000")
        await run("terrain-grey", { grid: 8, height: 2 }, flat(128))
        // 128 / 255 of 2 m: the 16-bit pack keeps it to a millimetre.
        expect(fixed(heightsOf("terrain-grey").y(3, 5))).toBe((2 * 128 / 255).toFixed(3))
    })

    test("the picture lies the right way round: its top at -Z, its left at -X", async () => {
        // Bright at the top-left corner only.
        await run("terrain-corner", { grid: 8, height: 1 }, picture(64, 64, (x, y) => (x < 8 && y < 8 ? 255 : 0)))
        const h = heightsOf("terrain-corner")
        expect(h.x(0) < 0 && h.z(0) < 0).toBe(true)
        expect(h.y(0, 0)).toBeGreaterThan(0.5)
        expect(h.y(8, 0)).toBeLessThan(0.01)
        expect(h.y(0, 8)).toBeLessThan(0.01)
        expect(h.y(8, 8)).toBeLessThan(0.01)
    })

    test("every face looks up: a flat terrain's triangles all wind counter-clockwise from above", async () => {
        await run("terrain-up", { grid: 8 }, flat(0))
        const a = magerie.mesh!.arrays(peekMeshForNode("terrain-up")!)!
        let up = 0
        for (let t = 0; t < a.triangles.length; t += 3) {
            const [p, q, r] = [a.triangles[t], a.triangles[t + 1], a.triangles[t + 2]].map(v => v * 3)
            const ux = a.positions[q] - a.positions[p], uz = a.positions[q + 2] - a.positions[p + 2]
            const vx = a.positions[r] - a.positions[p], vz = a.positions[r + 2] - a.positions[p + 2]
            // The normal's Y: up when positive.
            if (uz * vx - ux * vz > 0) up++
        }
        expect(up).toBe(a.triangles.length / 3)
    })

    test("a ramp gives a smooth slope: an 8-bit ramp averaged into the grid has no flat steps", async () => {
        // 256 columns, 0 to 255 left to right: 2 texels a grid cell at Grid 128.
        await run("terrain-ramp", { grid: 128, height: 1 }, picture(256, 4, x => x))
        const h = heightsOf("terrain-ramp")
        let steps = 0
        for (let i = 1; i < h.n; i++) if (h.y(i, 1) - h.y(i - 1, 1) <= 1e-6) steps++
        // Only the clamped first and last edges may stand level.
        expect(steps).toBeLessThan(3)
        expect(h.y(h.n - 1, 1)).toBeGreaterThan(0.99)
    })

    test("a pass answering a script's read builds in place: the same mesh, no later frame", async () => {
        const ramp = picture(64, 64, x => x * 4)
        await run("terrain-later", { grid: 16, height: 1 }, ramp)
        const later = heightsOf("terrain-later")
        await run("terrain-in-place", { grid: 16, height: 1 }, ramp, undefined, { blockingAssetLoads: true })
        const inPlace = heightsOf("terrain-in-place")
        expect(inPlace.n).toBe(17)
        const rows = (h: typeof later) => Array.from({ length: h.n }, (_, i) => fixed(h.y(i, 8))).join(" ")
        expect(rows(inPlace)).toBe(rows(later))
        expect(inPlace.y(16, 8)).toBeGreaterThan(0.9)
    })

    test("a new picture builds a new mesh: the terrain follows a change upstream", async () => {
        const first = await run("terrain-follow", { grid: 8, height: 1 }, flat(0))
        expect(fixed(heightsOf("terrain-follow").y(4, 4))).toBe("0.000")
        const second = await run("terrain-follow", { grid: 8, height: 1 }, flat(255))
        expect(fixed(heightsOf("terrain-follow").y(4, 4))).toBe("1.000")
        if (first.type === "mesh" && second.type === "mesh") expect(second.handle).not.toBe(first.handle)
    })

    test("a Color wired in rides the output as its material; without one there is none", async () => {
        const bare = await run("terrain-bare", { grid: 8 }, flat(100))
        expect(bare.type === "mesh" && bare.material === undefined).toBe(true)
        const draped = await run("terrain-draped", { grid: 8 }, flat(100), picture(4, 4, () => 200))
        expect(draped.type === "mesh" && draped.material?.albedo.isGPU === true).toBe(true)
    })

    test("a Mesh node fed the Terrain shows its draped Color; a wired Material wins", async () => {
        const terrain = await run("terrain-fed", { grid: 8 }, flat(100), picture(4, 4, () => 200))
        const mesh = getNodeRegistry().get("mesh")!
        const outOf = async (material: NodeOutput | null): Promise<NodeOutput> => {
            const context = createMockContext({ nodeId: "terrain-fed-mesh", gpu: createGPUContext()!, getInput: p => (p === "in-mesh" ? terrain : p === "in-material" ? material : null) })
            const out = (await mesh.execute({}, context)).find(o => o.portId === "out-mesh")!.output
            if (out.type === "mesh") {
                snapshots.push(out.handle)
                if (out.material?.albedo.isGPU) textures.push(out.material.albedo.textureId)
            }
            return out
        }
        /** The first byte of the picture a Mesh output carries, or -1 with none. */
        const firstByte = (out: NodeOutput): number => {
            if (out.type !== "mesh" || !out.material?.albedo.isGPU) return -1
            return new Uint8Array(magerie.gpu!.readbackTexture(out.material.albedo.textureId)!.data)[0]
        }
        const fed = await outOf(null)
        expect(magerie.mesh!.info(peekMeshForNode("terrain-fed-mesh")!)!.vertices).toBe(81)
        expect(firstByte(fed)).toBe(200)
        const wired = await outOf({ type: "material", albedo: picture(4, 4, () => 30) } as NodeOutput)
        expect(firstByte(wired)).toBe(30)
    })

    test("Half working size and a held dial build fewer vertices", async () => {
        await run("terrain-half", { grid: 32 }, flat(50), undefined, { workingScale: 0.5 } as Partial<ExecutionContext>)
        expect(magerie.mesh!.info(peekMeshForNode("terrain-half")!)!.vertices).toBe(17 * 17)
        await run("terrain-draft", { grid: 32 }, flat(50), undefined, { draft: true })
        expect(magerie.mesh!.info(peekMeshForNode("terrain-draft")!)!.vertices).toBe(17 * 17)
    })

    test("the mesh draws: the board's preview renders the node's mesh with the Color on it", async () => {
        await run("terrain-draw", { grid: 16, height: 2 }, picture(32, 32, (x, y) => (x + y) * 4), picture(4, 4, () => 200))
        const out = magerie.mesh!.render(peekMeshForNode("terrain-draw")!, { width: 64, height: 64, camera: { yaw: 35, pitch: 35 }, shading: "lit" })
        expect(out !== null).toBe(true)
        if (out) magerie.gpu!.releaseTexture(out.textureId)
    })
})

function execNode(id: string, type: string, params: Record<string, unknown>): ExecutableNode {
    const def = getNodeRegistry().get(type)!
    return {
        id, type, x: 0, y: 0, label: id,
        inputs: def.ports.inputs.map(p => ({ id: p.id, name: p.name, type: p.type })),
        outputs: def.ports.outputs.map(p => ({ id: p.id, name: p.name, type: p.type })),
        params: { ...def.getDefaultParams(), ...params },
    } as unknown as ExecutableNode
}

/** A height picture's colour: mid grey, 128. */
const MID_GREY = "#808080"
const HEIGHT_WIRE: Connection = { id: "tw", fromNodeId: "tn-src", fromPortId: "out-image", toNodeId: "tn-terrain", toPortId: "in-height" }

describeIf(isGPUAvailable(), "Terrain on the real engine: late on the board, never stale off it", () => {
    function setup(color: string): NativePipelineEngine {
        const registry = getNodeRegistry()
        const resolver: NodeResolver = { getDefinition: type => registry.get(type) }
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 }, resolver)
        engine.setGraph([
            execNode("tn-src", "solidColor", { color, width: 64, height: 64 }),
            execNode("tn-terrain", "terrain", { grid: 8, size: 10, height: 2 }),
        ], [HEIGHT_WIRE])
        return engine
    }
    const idle = (engine: NativePipelineEngine) => () => engine.getState().executingNodes.size === 0
    /** The middle vertex's height on the node's own mesh, metres. */
    const middle = () => fixed(heightsOf("tn-terrain").y(4, 4))
    /** Mid grey (128) at 2 m. */
    const GREY = (2 * 128 / 255).toFixed(3)

    afterEach(cleanup)

    test("the board's pass parks the node and lands the new mesh on a later frame", async () => {
        const engine = setup("#ffffff")
        try {
            await engine.execute()
            await settle("first terrain", idle(engine), { pump: "frames", budgetMs: 10000 })
            expect(middle()).toBe("2.000")
            engine.updateNodeParams("tn-src", { color: MID_GREY })
            await engine.execute()
            // The pass did not wait for the copy: the node is still working.
            expect(engine.getState().executingNodes.has("tn-terrain")).toBe(true)
            await settle("second terrain", idle(engine), { pump: "frames", budgetMs: 10000 })
            expect(middle()).toBe(GREY)
        } finally {
            engine.dispose()
        }
    })

    test("a read that leaves the board (a script's picture, an export) gets this run's mesh in its own pass", async () => {
        const engine = setup("#ffffff")
        try {
            // A first run straight off the script, nothing earlier on the board.
            expect(bringUpToDate(engine, [HEIGHT_WIRE], "tn-terrain")).toBe(null)
            expect(middle()).toBe("2.000")
            engine.updateNodeParams("tn-src", { color: MID_GREY })
            expect(bringUpToDate(engine, [HEIGHT_WIRE], "tn-terrain")).toBe(null)
            expect(middle()).toBe(GREY)
            expect(engine.getNodeOutput("tn-terrain", "out-mesh")?.type).toBe("mesh")
        } finally {
            engine.dispose()
        }
    })
})
