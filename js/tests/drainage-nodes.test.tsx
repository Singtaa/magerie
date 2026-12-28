// Fill Hollows and Flow: real drainage on a height (nodes/_drainage.ts). Each
// test builds a small height in JS, runs the node's real executor (the GPU
// pack, the native flood, the GPU decode) and reads the outputs back. The
// executors take the async flood here (the board's path) unless a test asks
// for blockingAssetLoads (the export's), and one test pins the two equal.
// @js-twin filters/flow/kernels
// @js-twin filters/fillHollows
// @js-twin _drainage
// Both platforms are held to the same exact numbers (a bowl's rim level and
// depth bytes): the pack, flood and decode kernels together.

import { describe, describeIf, test, expect, skip, missing, readTexture, settle } from "./framework"
import type { Pixels } from "./framework"
import { createGPUContext, isGPUAvailable, NativePipelineEngine, bringUpToDate } from "../src/pipeline"
import type { ExecutableNode, GPUContext, NodeOutput, NodeResolver, PortOutput } from "../src/pipeline"
import type { Connection } from "../src/graph-model"
import { getNodeRegistry } from "../src/nodes"
import { fillHollowsNode, FILL_HOLLOWS_DEFAULTS } from "../src/nodes/filters/fillHollows"
import { flowNode, FLOW_DEFAULTS } from "../src/nodes/filters/flow"
import type { FillHollowsParams, FlowParams } from "../src/node-types"
import { createMockContext, isWaiting } from "./test-helpers"

const N = 64

type Gpu = NonNullable<ReturnType<typeof createGPUContext>>

/** A grey picture from `v(x, y)` in 0..255. */
function picture(gpu: Gpu, v: (x: number, y: number) => number): string {
    const px = new Uint8Array(N * N * 4)
    for (let y = 0; y < N; y++) {
        for (let x = 0; x < N; x++) {
            const i = (y * N + x) * 4
            const g = Math.max(0, Math.min(255, Math.round(v(x, y))))
            px[i] = g; px[i + 1] = g; px[i + 2] = g; px[i + 3] = 255
        }
    }
    return gpu.createTextureFromRGBA(px, N, N)
}

function image(textureId: string): NodeOutput {
    return { type: "image", handle: { id: textureId, width: N, height: N, refCount: 1, textureId, isGPU: true } } as NodeOutput
}

function read(gpu: GPUContext, outputs: PortOutput[], port: string): Pixels {
    const out = outputs.find(o => o.portId === port)?.output
    if (!out || out.type !== "image" || !out.handle.isGPU) {
        throw new Error(`${port} gave ${out?.type}${out?.type === "error" ? `: ${out.message}` : ""}`)
    }
    const pixels = readTexture(out.handle.textureId)
    gpu.releaseTexture(out.handle.textureId)
    return pixels
}

function context(gpu: GPUContext, inputs: Record<string, string>, blocking = false) {
    return createMockContext({
        nodeId: "drainage",
        gpu,
        outputSize: { width: N, height: N },
        blockingAssetLoads: blocking,
        getInput: (port: string) => inputs[port] ? image(inputs[port]) : null,
    })
}

async function fillHollows(gpu: GPUContext, height: string, params: Partial<FillHollowsParams>, blocking = false) {
    const outputs = await fillHollowsNode.execute({ ...FILL_HOLLOWS_DEFAULTS, ...params }, context(gpu, { "in-image": height }, blocking))
    return { filled: read(gpu, outputs, "out-filled"), depth: read(gpu, outputs, "out-depth") }
}

async function flow(gpu: GPUContext, height: string, params: Partial<FlowParams>, rain?: string, blocking = false) {
    const inputs: Record<string, string> = { "in-image": height }
    if (rain) inputs["in-rain"] = rain
    const outputs = await flowNode.execute({ ...FLOW_DEFAULTS, ...params }, context(gpu, inputs, blocking))
    return { flow: read(gpu, outputs, "out-flow"), rivers: read(gpu, outputs, "out-rivers") }
}

const v = (p: Pixels, x: number, y: number): number => p.at(x, y).r / 255

const C = N / 2
const dist = (x: number, y: number) => Math.hypot(x - C, y - C)
/** A bowl: 100 at the middle (32, 32), rising 2 a pixel outwards. Its rim's
 *  lowest spot is the middle of the right and bottom sides, 31 px out:
 *  100 + 2 * 31 = 162. */
const bowl = (x: number, y: number) => 100 + 2 * dist(x, y)
/** A cone: 220 at the middle, falling outwards. No hollow anywhere. */
const cone = (x: number, y: number) => 220 - 2 * dist(x, y)
/** A valley down the middle column, falling to the bottom edge. */
const valley = (x: number, y: number) => 60 + 3 * Math.abs(x - C) + (N - 1 - y)

function withGPU(name: string, body: (gpu: Gpu) => Promise<void>): void {
    test(name, async () => {
        if (!isGPUAvailable() || !magerie.gpu?.computeDrainage) return skip(missing("gpu"))
        await body(createGPUContext()!)
    })
}

describe("Fill Hollows", () => {
    test("waits for a height", async () => {
        const outputs = await fillHollowsNode.execute({ ...FILL_HOLLOWS_DEFAULTS }, createMockContext({ nodeId: "fh" }))
        expect(outputs.every(o => isWaiting(o.output))).toBe(true)
    })

    withGPU("a bowl fills to its lowest rim, and Depth is the water over the floor", async gpu => {
        const h = picture(gpu, bowl)
        try {
            const { filled, depth } = await fillHollows(gpu, h, { depthRange: 0.5 })
            // Everything inside the rim stands at 162.
            expect(Math.abs(filled.at(C, C).r - 162)).toBeLessThanOrEqual(1)
            expect(Math.abs(filled.at(C + 10, C).r - 162)).toBeLessThanOrEqual(1)
            // 62 deep at the middle over a range of half: 62 / 255 / 0.5.
            expect(Math.abs(v(depth, C, C) - 62 / 255 / 0.5)).toBeLessThan(0.02)
            // A corner is above the brim: dry, and its own height.
            expect(v(depth, 1, 1)).toBe(0)
            expect(Math.abs(filled.at(1, 1).r - Math.round(bowl(1, 1)))).toBeLessThanOrEqual(1)
        } finally { gpu.releaseTexture(h) }
    })

    withGPU("a cone has no hollow: Filled is the height and Depth is black", async gpu => {
        const h = picture(gpu, cone)
        try {
            const { filled, depth } = await fillHollows(gpu, h, {})
            for (const [x, y] of [[C, C], [10, 20], [50, 5], [3, 60]]) {
                expect(Math.abs(filled.at(x, y).r - Math.round(cone(x, y)))).toBeLessThanOrEqual(1)
                expect(v(depth, x, y)).toBe(0)
            }
        } finally { gpu.releaseTexture(h) }
    })

    withGPU("a hollow open to the sea stays empty", async gpu => {
        const h = picture(gpu, bowl)
        try {
            // The floor (100) is under Sea Level: the bowl drains into it.
            const { depth } = await fillHollows(gpu, h, { seaLevel: 0.45 })
            expect(v(depth, C, C)).toBe(0)
            expect(v(depth, C + 12, C)).toBe(0)
        } finally { gpu.releaseTexture(h) }
    })

    withGPU("the board's async flood and the export's in-place one agree", async gpu => {
        const h = picture(gpu, (x, y) => bowl(x, y) + 20 * Math.sin(x * 0.4) * Math.cos(y * 0.3))
        try {
            const a = await fillHollows(gpu, h, { depthRange: 0.2 }, false)
            const b = await fillHollows(gpu, h, { depthRange: 0.2 }, true)
            expect(a.depth.data).toEqual(b.depth.data)
            expect(a.filled.data).toEqual(b.filled.data)
        } finally { gpu.releaseTexture(h) }
    })
})

describe("Flow", () => {
    test("waits for a height", async () => {
        const outputs = await flowNode.execute({ ...FLOW_DEFAULTS }, createMockContext({ nodeId: "flow" }))
        expect(outputs.every(o => isWaiting(o.output))).toBe(true)
    })

    withGPU("every drop ends at an outlet: a closed bowl sends all its water to the floor", async gpu => {
        const h = picture(gpu, bowl)
        try {
            // No sea, no edge: the lowest spot is the one way out, so the
            // whole picture's water passes through it (1 on the log scale).
            const { flow: f } = await flow(gpu, h, { edgesDrain: false })
            expect(f.at(C, C).r).toBeGreaterThanOrEqual(254)
            // A corner gets only its own rain.
            expect(v(f, 0, 0)).toBeLessThan(0.1)
        } finally { gpu.releaseTexture(h) }
    })

    withGPU("water gathers down a valley: a river on its floor, none on its sides", async gpu => {
        const h = picture(gpu, valley)
        try {
            // River Start 5% is 205 spots: the floor passes it in a few rows,
            // and no spot on a side drains that much.
            const { flow: f, rivers } = await flow(gpu, h, { riverStart: 0.05, riverWidth: 0.05 })
            // Down the floor the water grows; a side spot carries a few
            // spots' worth (0.3 on the log scale is about 10).
            expect(v(f, C, 60)).toBeGreaterThan(v(f, C, 20))
            expect(v(f, C, 60)).toBeGreaterThan(0.9)
            expect(v(f, 10, 40)).toBeLessThan(0.5)
            expect(v(rivers, C, 40)).toBeGreaterThan(0.9)
            expect(v(rivers, 10, 40)).toBe(0)
        } finally { gpu.releaseTexture(h) }
    })

    withGPU("a river widens with its water", async gpu => {
        const h = picture(gpu, valley)
        try {
            // River Width 5% of 64 is 3.2 px for a quarter of the picture.
            // A side spot runs diagonally to the floor, so the floor at row y
            // drains about y * y spots: near the mouth most of the picture, a
            // half width near 3 px; at row 20 about 400, a half width of 1.
            const { rivers } = await flow(gpu, h, { riverStart: 0.05, riverWidth: 0.05 })
            expect(v(rivers, C + 2, 60)).toBeGreaterThan(0.9)
            expect(v(rivers, C + 2, 20)).toBe(0)
            expect(v(rivers, C, 20)).toBeGreaterThan(0.5)
        } finally { gpu.releaseTexture(h) }
    })

    withGPU("Rain counts: no rain, no water and no river", async gpu => {
        const h = picture(gpu, valley)
        const dry = picture(gpu, () => 0)
        try {
            const { flow: f, rivers } = await flow(gpu, h, {}, dry)
            expect(v(f, C, 60)).toBe(0)
            expect(v(rivers, C, 60)).toBe(0)
        } finally {
            gpu.releaseTexture(h)
            gpu.releaseTexture(dry)
        }
    })

    withGPU("the board's async flood and the export's in-place one agree", async gpu => {
        const h = picture(gpu, (x, y) => valley(x, y) + 8 * Math.sin(x * 0.7 + y * 0.2))
        try {
            const a = await flow(gpu, h, {}, undefined, false)
            const b = await flow(gpu, h, {}, undefined, true)
            expect(a.flow.data).toEqual(b.flow.data)
            expect(a.rivers.data).toEqual(b.rivers.data)
        } finally { gpu.releaseTexture(h) }
    })
})

function execNode(id: string, type: string, params: Record<string, unknown>): ExecutableNode {
    const def = getNodeRegistry().get(type)!
    return {
        id, type, x: 0, y: 0, label: id,
        inputs: def.ports.inputs.map(p => ({ id: p.id, name: p.name, type: p.type })),
        outputs: def.ports.outputs.map(p => ({ id: p.id, name: p.name, type: p.type })),
        params: { ...(def.getDefaultParams() as Record<string, unknown>), ...params },
    } as unknown as ExecutableNode
}

describeIf(isGPUAvailable() && !!magerie.gpu?.computeDrainage, "Fill Hollows and Flow on the real engine", () => {
    const WIRES: Connection[] = [
        { id: "c1", fromNodeId: "src", fromPortId: "out-image", toNodeId: "fh", toPortId: "in-image" },
        { id: "c2", fromNodeId: "src", fromPortId: "out-image", toNodeId: "fl", toPortId: "in-image" },
    ]
    function setup(): NativePipelineEngine {
        const registry = getNodeRegistry()
        const resolver: NodeResolver = { getDefinition: (type) => registry.get(type) }
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 }, resolver)
        engine.setGraph([
            execNode("src", "noise", { type: "simplex", scale: 4, octaves: 4, width: 128, height: 128 }),
            execNode("fh", "fillHollows", {}),
            execNode("fl", "flow", {}),
        ], WIRES)
        return engine
    }
    const idle = (engine: NativePipelineEngine) => () => engine.getState().executingNodes.size === 0

    test("the board's pass parks both nodes, and they land on a later frame", async () => {
        const engine = setup()
        try {
            await engine.execute()
            expect(engine.getState().executingNodes.has("fh")).toBe(true)
            expect(engine.getState().executingNodes.has("fl")).toBe(true)
            await settle("the floods landed", idle(engine), { pump: "frames", budgetMs: 10000 })
            expect(engine.getNodeOutput("fh", "out-depth")?.type).toBe("image")
            expect(engine.getNodeOutput("fl", "out-rivers")?.type).toBe("image")
        } finally {
            engine.dispose()
        }
    })

    test("a read that leaves the board (a script, an export) answers in its own pass", async () => {
        const engine = setup()
        try {
            expect(bringUpToDate(engine, WIRES, "fh")).toBe(null)
            expect(bringUpToDate(engine, WIRES, "fl")).toBe(null)
            expect(engine.getNodeOutput("fh", "out-depth")?.type).toBe("image")
            expect(engine.getNodeOutput("fl", "out-rivers")?.type).toBe("image")
        } finally {
            engine.dispose()
        }
    })

    test("inside a script edit's hold, the pass a connect starts runs the flood in place", async () => {
        const engine = setup()
        try {
            // A script's board.connect holds it for its pass (MCPContext.inPlace).
            engine.setBlockingAssetLoads(true)
            // The app's own pass after the connect: nothing parks.
            await engine.execute()
            expect([...engine.getState().executingNodes]).toEqual([])
            expect(engine.getNodeOutput("fl", "out-rivers")?.type).toBe("image")
            engine.updateNodeParams("fl", { riverStart: 0.01 })
            await engine.execute()
            expect([...engine.getState().executingNodes]).toEqual([])
            engine.setBlockingAssetLoads(false)
            // Let go: the board's next pass parks again.
            engine.updateNodeParams("fl", { riverStart: 0.02 })
            await engine.execute()
            expect(engine.getState().executingNodes.has("fl")).toBe(true)
            await settle("the flood landed", idle(engine), { pump: "frames", budgetMs: 10000 })
        } finally {
            engine.dispose()
        }
    })
})
