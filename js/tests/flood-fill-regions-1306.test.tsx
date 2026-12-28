// Flood Fill to Position, BBox Size and Gradient on the GPU, with no readback
// and no region limit short of 49,152 (#1306).
//
// gpu.applyKeyRegions keeps the per-region table on the GPU: no per-key stats
// cross to JS (gpu.computeKeyStats waits on all the GPU work queued ahead),
// and no image comes back for QuickJS to loop over, at any region count up to
// the table's. The board's passes park the node until the GPU's verdict
// (did the regions fit?) lands a frame later; a pass answering a read that
// leaves the board waits for it in place. Past the table, the node shows an
// error instead of a wrong picture.

import { describeIf, test, expect, settle, readTexture } from "./framework"
import { createMockContext } from "./test-helpers"
import { createGPUContext, getGPUTextureCount, isGPUAvailable, NativePipelineEngine, bringUpToDate } from "../src/pipeline"
import type { ExecutableNode, GPUContext, NodeOutput, NodeResolver, PortOutput } from "../src/pipeline"
import type { Connection } from "../src/graph-model"
import { getNodeRegistry } from "../src/nodes"
import { floodFillToPositionNode } from "../src/nodes/filters/floodFillToPosition"
import { floodFillToBBoxSizeNode } from "../src/nodes/filters/floodFillToBBoxSize"
import { floodFillToGradientNode } from "../src/nodes/filters/floodFillToGradient"
import { mulberry32 } from "../src/utils"

function keyOf(i: number): number { return ((i + 1) * 65537) % 16777215 }

/** Jittered-grid Voronoi regions, g x g of them, with background holes. */
function voronoi(size: number, g: number, seed: number): Uint8Array {
    const rand = mulberry32(seed)
    const sx = new Float64Array(g * g), sy = new Float64Array(g * g)
    const cell = size / g
    for (let j = 0; j < g; j++) for (let i = 0; i < g; i++) {
        sx[j * g + i] = (i + rand()) * cell
        sy[j * g + i] = (j + rand()) * cell
    }
    const px = new Uint8Array(size * size * 4)
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        if (x < 2 || y < 2 || (x * 7 + y * 13) % 61 === 0) continue
        const ci = Math.min(g - 1, Math.floor(x / cell)), cj = Math.min(g - 1, Math.floor(y / cell))
        let best = -1, bd = Infinity
        for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
            const i = ci + di, j = cj + dj
            if (i < 0 || j < 0 || i >= g || j >= g) continue
            const d = (sx[j * g + i] - x) ** 2 + (sy[j * g + i] - y) ** 2
            if (d < bd) { bd = d; best = j * g + i }
        }
        const key = keyOf(best), o = (y * size + x) * 4
        px[o] = key >> 16; px[o + 1] = (key >> 8) & 255; px[o + 2] = key & 255; px[o + 3] = 255
    }
    return px
}

/** `count` single-pixel regions in a w-wide image, the rest background. */
function distinctPixels(w: number, h: number, count: number): Uint8Array {
    const px = new Uint8Array(w * h * 4)
    for (let i = 0; i < count; i++) {
        const key = keyOf(i)
        px[i * 4] = key >> 16; px[i * 4 + 1] = (key >> 8) & 255; px[i * 4 + 2] = key & 255; px[i * 4 + 3] = 255
    }
    return px
}

/** floor(a / b) for integers below 2^53, exactly. */
function idiv(a: number, b: number): number {
    let q = Math.floor(a / b)
    while (q * b > a) q--
    while ((q + 1) * b <= a) q++
    return q
}

interface Region { count: number; sumX: number; sumY: number; minX: number; minY: number; maxX: number; maxY: number }

function regionsOf(px: Uint8Array, w: number, h: number): Map<number, Region> {
    const map = new Map<number, Region>()
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4
        if (px[i + 3] === 0) continue
        const key = (px[i] << 16) | (px[i + 1] << 8) | px[i + 2]
        const r = map.get(key)
        if (!r) { map.set(key, { count: 1, sumX: x, sumY: y, minX: x, minY: y, maxX: x, maxY: y }); continue }
        r.count++; r.sumX += x; r.sumY += y
        r.minX = Math.min(r.minX, x); r.minY = Math.min(r.minY, y); r.maxX = Math.max(r.maxX, x); r.maxY = Math.max(r.maxY, y)
    }
    return map
}

/** Position and BBox Size with exact half-up rounding: the GPU's integer math. */
function exactPixels(px: Uint8Array, w: number, h: number, mode: "position" | "bbox"): Uint8Array {
    const regions = regionsOf(px, w, h)
    const centroid = (sum: number, count: number, size: number) => {
        if (size <= 1) return 0
        const d = count * (size - 1)
        return Math.min(255, idiv(510 * sum + d, 2 * d))
    }
    const box = (span: number, size: number) => Math.min(255, idiv(510 * span + size, 2 * size))
    const out = new Uint8Array(px.length)
    for (let p = 0; p < w * h; p++) {
        const i = p * 4
        if (px[i + 3] === 0) continue
        const r = regions.get((px[i] << 16) | (px[i + 1] << 8) | px[i + 2])!
        out[i] = mode === "position" ? centroid(r.sumX, r.count, w) : box(r.maxX - r.minX + 1, w)
        out[i + 1] = mode === "position" ? centroid(r.sumY, r.count, h) : box(r.maxY - r.minY + 1, h)
        out[i + 3] = 255
    }
    return out
}

function imageInput(textureId: string, w: number, h: number): NodeOutput {
    return { type: "image", handle: { id: "src", width: w, height: h, refCount: 1, textureId, isGPU: true } }
}

type Run = (ctx: ReturnType<typeof createMockContext>) => Promise<PortOutput[]>
const position: Run = ctx => floodFillToPositionNode.execute({}, ctx)
const bbox: Run = ctx => floodFillToBBoxSizeNode.execute({}, ctx)
const gradient = (seed: number): Run => ctx => floodFillToGradientNode.execute({ seed }, ctx)

/** Runs `run` on `px` the board's way (async), with counted waits. */
async function runNode(gpu: GPUContext, px: Uint8Array, w: number, h: number, run: Run, blocking = false):
    Promise<{ output: PortOutput["output"]; bytes: Uint8Array | null; waits: number }> {
    let waits = 0
    // Every op that answers in place (waits for the GPU) counts.
    const counting = <K extends "readbackTexture" | "computeKeyStats" | "applyKeyRegions">(key: K): GPUContext[K] => {
        const op = gpu[key] as ((...args: unknown[]) => unknown) | undefined
        return (op ? (...args: unknown[]) => { waits++; return op.apply(gpu, args) } : undefined) as GPUContext[K]
    }
    const counted: GPUContext = {
        ...gpu,
        readbackTexture: counting("readbackTexture"),
        computeKeyStats: counting("computeKeyStats"),
        applyKeyRegions: counting("applyKeyRegions"),
    }
    const tex = gpu.createTextureFromRGBA(px, w, h)
    try {
        const ctx = createMockContext({ nodeId: "ff", gpu: counted, blockingAssetLoads: blocking, getInput: (id: string) => id === "in-image" ? imageInput(tex, w, h) : null })
        const out = await run(ctx)
        const o = out[0].output
        let bytes: Uint8Array | null = null
        if (o.type === "image" && o.handle.isGPU) {
            bytes = new Uint8Array(readTexture(o.handle.textureId).data)
            gpu.releaseTexture(o.handle.textureId)
        }
        return { output: o, bytes, waits }
    } finally {
        gpu.releaseTexture(tex)
    }
}

function firstDiff(a: Uint8Array, b: Uint8Array): string {
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) return `byte ${i} (pixel ${i >> 2}): ${a[i]} vs ${b[i]}`
    }
    return "none"
}

describeIf(isGPUAvailable(), "Flood Fill to Position / BBox Size / Gradient on the GPU (#1306)", () => {
    test("Position and BBox Size round exactly, with no wait, at 196 and at 3025 regions", async () => {
        const gpu = createGPUContext()!
        for (const g of [14, 55]) {
            const px = voronoi(256, g, g)
            // Liveness: the fixture has the regions it says (holes split none away).
            expect(regionsOf(px, 256, 256).size).toBe(g * g)
            for (const [name, run] of [["position", position], ["bbox", bbox]] as const) {
                const got = await runNode(gpu, px, 256, 256, run)
                expect(`${name} ${g * g}: ${got.output.type}`).toBe(`${name} ${g * g}: image`)
                expect(`${name} ${g * g}: waits ${got.waits}`).toBe(`${name} ${g * g}: waits 0`)
                expect(`${name} ${g * g}: ${firstDiff(got.bytes!, exactPixels(px, 256, 256, name))}`).toBe(`${name} ${g * g}: none`)
            }
        }
    })

    test("Gradient keeps the CPU path's ramps within one level, at 3025 regions", async () => {
        const gpu = createGPUContext()!
        const px = voronoi(256, 55, 3)
        const got = await runNode(gpu, px, 256, 256, gradient(42))
        expect(got.output.type).toBe("image")
        expect(got.waits).toBe(0)
        // The CPU path (no GPU op) is the double-precision reference.
        const noOp: GPUContext = { ...gpu, applyKeyRegions: undefined, applyKeyRegionsAsync: undefined }
        const ref = await runNode(noOp, px, 256, 256, gradient(42))
        let worst = 0, changed = 0
        for (let i = 0; i < px.length; i++) {
            const d = Math.abs(got.bytes![i] - ref.bytes![i])
            worst = Math.max(worst, d)
            if (d > 0) changed++
        }
        expect(worst).toBeLessThanOrEqual(1)
        // Liveness: the ramps are real (not all one level).
        expect(new Set(Array.from(got.bytes!.filter((_, i) => i % 4 === 0))).size).toBeGreaterThan(200)
        expect(changed).toBeLessThan(px.length / 20)
    })

    test("49,152 regions answer; one more is an error on the node, not a wrong picture", async () => {
        const gpu = createGPUContext()!
        const at = await runNode(gpu, distinctPixels(256, 193, 49152), 256, 193, position)
        expect(at.output.type).toBe("image")
        const past = await runNode(gpu, distinctPixels(256, 193, 49153), 256, 193, position)
        expect(past.output.type).toBe("error")
        expect(past.output.type === "error" && past.output.message).toBe("Too many shapes: Flood Fill to Position tells apart up to 49,152")
        // And the same in a pass that waits in place (an export).
        const pastBlocking = await runNode(gpu, distinctPixels(256, 193, 49153), 256, 193, bbox, true)
        expect(pastBlocking.output.type).toBe("error")
    })

    test("a float input gives a float output", async () => {
        const gpu = createGPUContext()!
        const noise = gpu.createNoiseTexture(64, 64, 0, 4, 1, 1, 0.5, 0, 0, 4, 0, { float32: true })
        const ctx = createMockContext({ nodeId: "ff", gpu, getInput: (id: string) => id === "in-image" ? imageInput(noise, 64, 64) : null })
        const out = await floodFillToGradientNode.execute({ seed: 1 }, ctx)
        const o = out[0].output
        expect(o.type).toBe("image")
        const outId = o.type === "image" && o.handle.isGPU ? o.handle.textureId : ""
        expect(gpu.getTextureFormat!(outId)).toBe(gpu.getTextureFormat!(noise))
        gpu.releaseTexture(outId)
        gpu.releaseTexture(noise)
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

const WIRE: Connection = { id: "c1", fromNodeId: "src", fromPortId: "out-image", toNodeId: "ff", toPortId: "in-image" }

describeIf(isGPUAvailable(), "Flood Fill to Gradient on the real engine (#1306)", () => {
    function setup(): NativePipelineEngine {
        const registry = getNodeRegistry()
        const resolver: NodeResolver = { getDefinition: (type) => registry.get(type) }
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 }, resolver)
        engine.setGraph([
            execNode("src", "solidColor", { color: "#c81e28", width: 64, height: 64 }),
            execNode("ff", "floodFillToGradient", { seed: 1 }),
        ], [WIRE])
        return engine
    }
    const idle = (engine: NativePipelineEngine) => () => engine.getState().executingNodes.size === 0
    const landed = (label: string, done: () => boolean) => settle(label, done, { pump: "frames", budgetMs: 10000 })

    function outputBytes(engine: NativePipelineEngine): string {
        const out = engine.getNodeOutput("ff", "out-image")
        if (!out || out.type !== "image" || !out.handle.isGPU) return `no image (${out?.type ?? "missing"})`
        return Array.from(readTexture(out.handle.textureId).data.slice(0, 64 * 4)).join(",")
    }

    test("the board's pass parks the node and lands the ramp on a later frame", async () => {
        const engine = setup()
        try {
            await engine.execute()
            // The pass did not wait for the verdict: the node is still working.
            expect(engine.getState().executingNodes.has("ff")).toBe(true)
            await landed("ramp landed", idle(engine))
            expect(engine.getNodeOutput("ff", "out-image")?.type).toBe("image")
        } finally {
            engine.dispose()
        }
    })

    test("a read that leaves the board (an export) gets the new seed's ramp in its own pass", async () => {
        const engine = setup()
        try {
            await engine.execute()
            await landed("first ramp", idle(engine))
            const first = outputBytes(engine)
            engine.updateNodeParams("ff", { seed: 2 })
            expect(bringUpToDate(engine, [WIRE], "ff")).toBe(null)
            const second = outputBytes(engine)
            // Liveness: the seed moved the ramp.
            expect(second === first).toBe(false)
            // And it is the ramp a settled board pass gives for seed 2.
            engine.updateNodeParams("ff", { seed: 1 })
            await engine.execute()
            await landed("back to seed 1", idle(engine))
            engine.updateNodeParams("ff", { seed: 2 })
            await engine.execute()
            await landed("seed 2 on the board", idle(engine))
            expect(outputBytes(engine)).toBe(second)
        } finally {
            engine.dispose()
        }
    })

    test("a parked run whose answer comes back stale gives its texture back", async () => {
        const before = getGPUTextureCount()
        const engine = setup()
        try {
            await engine.execute()
            await landed("first ramp", idle(engine))
            for (let seed = 2; seed < 8; seed++) {
                // Superseded: a new pass while the run is parked.
                engine.updateNodeParams("ff", { seed })
                await engine.execute()
                engine.updateNodeParams("ff", { seed: seed + 100 })
                await engine.execute()
                // Stale on arrival: the params moved and no pass ran.
                engine.updateNodeParams("ff", { seed: seed + 200 })
                await landed(`seed ${seed} settled`, idle(engine))
                await engine.execute()
                await landed(`seed ${seed} landed`, idle(engine))
            }
        } finally {
            engine.dispose()
        }
        // Releases land through the engine's eviction events: a few frames.
        await landed("textures given back", () => getGPUTextureCount() <= before).catch(() => undefined)
        expect(`leaked ${getGPUTextureCount() - before}`).toBe("leaked 0")
    })
})
