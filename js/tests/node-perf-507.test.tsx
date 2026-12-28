// #507 perf slice (2026-07-28 audit follow-through).
//
// Pins the JS-layer fixes:
//   - channelMath: a CPU-handle input uploads on demand instead of forcing a
//     readback of the GPU input + a full-res QuickJS loop.
//   - colorSpaceCompose: the GPU path now runs for ANY connected-channel
//     combination - disconnected channels become default-value blank
//     textures, CPU-handle channels upload on demand. The documented
//     partial-input case previously dropped to a per-pixel JS pow loop.
//   - splatterCircular: the stampAlpha "auto" verdict is memoized per texture
//     identity, so the readback + full alpha scan runs once per stamp, not
//     once per execute.
//   - fallback hygiene: CPU fallbacks re-upload their result when a GPU
//     context exists (channelClamp as the representative), so one fallback
//     no longer pins the whole downstream chain to CPU.

import { describe, test, expect } from "./framework"
import type {
    ExecutionContext,
    GPUContext,
    NodeOutput,
    PortOutput,
    ImageHandle,
} from "../src/pipeline"
import { channelMathNode } from "../src/nodes/filters/channelMath"
import { colorSpaceComposeNode } from "../src/nodes/filters/colorSpaceCompose"
import { channelClampNode } from "../src/nodes/filters/channelClamp"
import { splatterCircularNode } from "../src/nodes/generators/splatterCircular"
import { createCPUImageHandle } from "../src/nodes/imageHandles"

// Harness

interface GpuLog {
    readbacks: number
    uploads: string[]
    blanks: Array<{ w: number; h: number; r: number }>
    shaderDispatches: Array<{ input: string; additional: string[] }>
    released: string[]
}

function makeGpu(opts: { shaderFails?: boolean } = {}): { gpu: GPUContext; log: GpuLog } {
    const log: GpuLog = { readbacks: 0, uploads: [], blanks: [], shaderDispatches: [], released: [] }
    let nextId = 1
    const gpu = {
        readbackTexture: (_id: string) => {
            log.readbacks++
            // 4x4 fully-opaque buffer (worst case for the auto-luma scan)
            return { data: new Uint8Array(4 * 4 * 4).fill(255), width: 4, height: 4 }
        },
        createTextureFromRGBA: (_b: Uint8Array, _w: number, _h: number) => {
            const id = `up-${nextId++}`
            log.uploads.push(id)
            return id
        },
        createBlankTexture: (w: number, h: number, r: number) => {
            const id = `blank-${nextId++}`
            log.blanks.push({ w, h, r })
            return id
        },
        compileAndRunShader: (_src: string, input: string, _w: number, _h: number,
            _x: number, _y: number, _z: number, _wp: number, additional?: string[]) => {
            log.shaderDispatches.push({ input, additional: additional ? [...additional] : [] })
            if (opts.shaderFails) return undefined
            return { textureId: `shader-out-${nextId++}`, error: "" }
        },
        applyScatter: () => ({ imageId: `scatter-${nextId++}`, idId: `scatter-id-${nextId++}` }),
        blendTextures: () => `blend-${nextId++}`,
        releaseTexture: (id: string) => { log.released.push(id) },
        retainTexture: () => undefined,
        hasTexture: () => true,
    } as unknown as GPUContext
    return { gpu, log }
}

function makeContext(inputs: Record<string, NodeOutput>, gpu?: GPUContext): ExecutionContext {
    const state = new Map<string, unknown>()
    return {
        nodeId: "test-node",
        getInput: (portId: string) => inputs[portId] ?? null,
        reportProgress: () => undefined,
        isCancelled: () => false,
        readAsset: () => null,
        outputSize: { width: 8, height: 8 },
        getState: <T,>(key: string) => state.get(key) as T | undefined,
        setState: <T,>(key: string, value: T) => { state.set(key, value) },
        gpu,
    } as unknown as ExecutionContext
}

function gpuInput(textureId: string, w = 8, h = 8): NodeOutput {
    return {
        type: "image",
        handle: { id: `h-${textureId}`, width: w, height: h, refCount: 1, textureId, isGPU: true } as ImageHandle,
    }
}

function cpuInput(w = 8, h = 8): NodeOutput {
    const handle = createCPUImageHandle("cpu-src", w, h)
    handle.data.fill(128)
    return { type: "image", handle }
}

function outHandle(outputs: PortOutput[], portId = "out-image"): ImageHandle {
    const found = outputs.find(o => o.portId === portId)
    expect(found?.output.type).toBe("image")
    return (found!.output as Extract<NodeOutput, { type: "image" }>).handle
}

// channelMath: upload-on-demand for mixed handles

describe("channelMath mixed handles (#507)", () => {
    test("CPU input B uploads on demand; no readback; temp released", async () => {
        const { gpu, log } = makeGpu()
        const outputs = await channelMathNode.execute(
            { operation: "add", channels: "rgb" },
            makeContext({ "in-a": gpuInput("a-tex"), "in-b": cpuInput() }, gpu),
        )
        expect(log.readbacks).toBe(0)
        expect(log.uploads).toHaveLength(1)
        expect(log.shaderDispatches).toHaveLength(1)
        expect(log.shaderDispatches[0].input).toBe("a-tex")
        expect(log.shaderDispatches[0].additional).toEqual([log.uploads[0]])
        expect(log.released).toEqual([log.uploads[0]])
        expect(outHandle(outputs).isGPU).toBe(true)
    })

    test("both-GPU dispatch unchanged (no uploads, no releases)", async () => {
        const { gpu, log } = makeGpu()
        await channelMathNode.execute(
            { operation: "multiply", channels: "rgb" },
            makeContext({ "in-a": gpuInput("a-tex"), "in-b": gpuInput("b-tex") }, gpu),
        )
        expect(log.uploads).toHaveLength(0)
        expect(log.readbacks).toBe(0)
        expect(log.shaderDispatches[0].additional).toEqual(["b-tex"])
    })
})

// colorSpaceCompose: partial inputs stay on GPU

describe("colorSpaceCompose partial inputs (#507)", () => {
    test("one connected channel dispatches with three default blanks; no readback", async () => {
        const { gpu, log } = makeGpu()
        const outputs = await colorSpaceComposeNode.execute(
            { colorSpace: "hsl" },
            makeContext({ "in-c1": gpuInput("c1-tex") }, gpu),
        )
        expect(log.readbacks).toBe(0)
        expect(log.shaderDispatches).toHaveLength(1)
        expect(log.shaderDispatches[0].input).toBe("c1-tex")
        // c2 + c3 default 0, alpha default 1 - three blanks, all released.
        expect(log.blanks).toHaveLength(3)
        expect(log.blanks.filter(b => b.r === 0)).toHaveLength(2)
        expect(log.blanks.filter(b => b.r === 1)).toHaveLength(1)
        expect(log.released).toHaveLength(3)
        expect(outHandle(outputs).isGPU).toBe(true)
    })

    test("a CPU-handle channel uploads on demand", async () => {
        const { gpu, log } = makeGpu()
        await colorSpaceComposeNode.execute(
            { colorSpace: "hsl" },
            makeContext({ "in-c1": gpuInput("c1-tex"), "in-c2": cpuInput() }, gpu),
        )
        expect(log.readbacks).toBe(0)
        expect(log.uploads).toHaveLength(1)
        expect(log.blanks).toHaveLength(2)
        expect(log.shaderDispatches).toHaveLength(1)
    })
})

// splatterCircular: auto-luma verdict memoized

describe("splatterCircular auto-luma memo (#507)", () => {
    test("the alpha-scan readback runs once across executes with an unchanged stamp", async () => {
        const { gpu, log } = makeGpu()
        const params = { ...splatterCircularNode.getDefaultParams(), width: 8, height: 8 }
        const ctx = makeContext({ "in-image": gpuInput("stamp-tex") }, gpu)

        await splatterCircularNode.execute(params, ctx)
        const after1 = log.readbacks
        expect(after1).toBe(1)

        // Same context (instance state persists), same stamp textureId:
        // the verdict comes from the memo, no second readback.
        await splatterCircularNode.execute(params, ctx)
        expect(log.readbacks).toBe(after1)
    })

    test("a NEW stamp textureId re-scans (upstream re-render invalidates by identity)", async () => {
        const { gpu, log } = makeGpu()
        const params = { ...splatterCircularNode.getDefaultParams(), width: 8, height: 8 }
        const ctx1 = makeContext({ "in-image": gpuInput("stamp-1") }, gpu)
        await splatterCircularNode.execute(params, ctx1)
        expect(log.readbacks).toBe(1)

        const ctx2 = makeContext({ "in-image": gpuInput("stamp-2") }, gpu)
        await splatterCircularNode.execute(params, ctx2)
        expect(log.readbacks).toBe(2)
    })
})

// Fallback hygiene: re-upload keeps downstream on GPU

describe("fallback re-upload hygiene (#507)", () => {
    test("channelClamp CPU fallback returns a GPU handle when a context exists", async () => {
        const { gpu, log } = makeGpu({ shaderFails: true })
        const outputs = await channelClampNode.execute(
            channelClampNode.getDefaultParams(),
            makeContext({ "in-image": cpuInput() }, gpu),
        )
        const handle = outHandle(outputs)
        expect(handle.isGPU).toBe(true)
        expect(log.uploads.length).toBeGreaterThan(0)
    })

    test("channelClamp CPU fallback still returns a CPU handle without a GPU context", async () => {
        const outputs = await channelClampNode.execute(
            channelClampNode.getDefaultParams(),
            makeContext({ "in-image": cpuInput() }),
        )
        expect(outHandle(outputs).isGPU).toBe(false)
    })
})

// autoLevels histogram reduction (#507 native tier)
//
// The old GPU path's REDUCTION_SHADER scanned the whole image with 2 serial
// threads. min/max now come from gpu.computeHistogram (the #508 native
// atomic-reduction kernel); only the 256-entry bin table crosses back, and
// the stats go up as a 2x1 texture for the unchanged remap pass.

import { autoLevelsNode } from "../src/nodes/filters/autoLevels"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import { describeIf } from "./framework"

function gpuTexIdOf(h: ImageHandle): string {
    return h.isGPU && h.textureId ? h.textureId : ""
}

describeIf(isGPUAvailable(), "autoLevels histogram reduction: real GPU (#507)", () => {
    function runAutoLevels(inputTexId: string, w: number, h: number, mode: "luminance" | "perChannel") {
        const gpu = createGPUContext()!
        const ctx: ExecutionContext = {
            getInput: () => ({
                type: "image",
                handle: { id: "in", isGPU: true, textureId: inputTexId, width: w, height: h },
            } as NodeOutput),
            gpu,
            isCancelled: () => false,
        } as unknown as ExecutionContext
        return autoLevelsNode.execute({ mode }, ctx)
    }

    test("luminance: mid-range solid regions stretch to full range", async () => {
        const gpu = createGPUContext()!
        // Left half 64-gray, right half 191-gray: luma min 64, max 191.
        const cpu = createCPUImageHandle("src", 8, 8)
        for (let i = 0; i < 64; i++) {
            const v = (i % 8) < 4 ? 64 : 191
            cpu.data.set([v, v, v, 255], i * 4)
        }
        const texId = gpu.createTextureFromRGBA(cpu.data, 8, 8)!
        const outputs = await runAutoLevels(texId, 8, 8, "luminance")
        const out = outputs[0].output
        expect(out.type).toBe("image")
        if (out.type !== "image") return
        const rb = gpu.readbackTexture(gpuTexIdOf(out.handle))!
        // 64 -> 0, 191 -> 255 (full stretch), within 8-bit remap tolerance.
        expect(rb.data[0] <= 2).toBe(true)
        expect(rb.data[(7 * 4)] >= 253).toBe(true)
        gpu.releaseTexture(texId)
        gpu.releaseTexture(gpuTexIdOf(out.handle))
    })

    test("transparent pixels no longer drag the min to 0 (deliberate #507 change)", async () => {
        const gpu = createGPUContext()!
        // Opaque 100..200 grays plus a fully transparent BLACK pixel. The
        // old reduction read raw premultiplied rgb, so the transparent
        // pixel forced min=0 and broke the stretch; the histogram kernel
        // skips it.
        const cpu = createCPUImageHandle("src", 4, 4)
        for (let i = 0; i < 16; i++) {
            const v = i % 2 === 0 ? 100 : 200
            cpu.data.set([v, v, v, 255], i * 4)
        }
        cpu.data.set([0, 0, 0, 0], 0)  // transparent black at (0,0)
        const texId = gpu.createTextureFromRGBA(cpu.data, 4, 4)!
        const outputs = await runAutoLevels(texId, 4, 4, "luminance")
        const out = outputs[0].output
        expect(out.type).toBe("image")
        if (out.type !== "image") return
        const rb = gpu.readbackTexture(gpuTexIdOf(out.handle))!
        // min must be 100 (not 0): the 100-gray pixels map to ~0 and the
        // 200-gray pixels to ~255. With the old semantics 100 would map
        // to ~128 instead. Pixel 0 is the transparent one; pixel 1 is
        // 200-gray, pixel 2 is 100-gray.
        expect(rb.data[2 * 4] <= 3).toBe(true)    // a 100-gray pixel -> ~0
        expect(rb.data[1 * 4] >= 252).toBe(true)  // a 200-gray pixel -> ~255
        gpu.releaseTexture(texId)
        gpu.releaseTexture(gpuTexIdOf(out.handle))
    })

    test("perChannel: independent channel stretch via 3 channel histograms", async () => {
        const gpu = createGPUContext()!
        // R spans 50..150, G constant 128, B spans 0..255.
        const cpu = createCPUImageHandle("src", 4, 4)
        for (let i = 0; i < 16; i++) {
            const r = i % 2 === 0 ? 50 : 150
            const b = i % 2 === 0 ? 0 : 255
            cpu.data.set([r, 128, b, 255], i * 4)
        }
        const texId = gpu.createTextureFromRGBA(cpu.data, 4, 4)!
        const outputs = await runAutoLevels(texId, 4, 4, "perChannel")
        const out = outputs[0].output
        expect(out.type).toBe("image")
        if (out.type !== "image") return
        const rb = gpu.readbackTexture(gpuTexIdOf(out.handle))!
        expect(rb.data[0] <= 3).toBe(true)       // R 50 -> ~0
        expect(rb.data[4] >= 252).toBe(true)     // R 150 -> ~255
        expect(rb.data[2] <= 3).toBe(true)       // B 0 -> 0
        expect(rb.data[6] >= 252).toBe(true)     // B 255 -> 255
        gpu.releaseTexture(texId)
        gpu.releaseTexture(gpuTexIdOf(out.handle))
    })
})

// pattern static shader (#507 native tier)

import { patternNode } from "../src/nodes/generators/pattern"

describe("pattern static shader (#507)", () => {
    test("different colors dispatch the SAME source (pipeline cache holds across color drags)", async () => {
        const sources = new Set<string>()
        const uniforms: number[][] = []
        const gpu = {
            compileAndRunShader: (src: string, _in: string, _w: number, _h: number,
                _a: number, _b: number, _c: number, _d: number,
                _add?: string[], userUniforms?: number[]) => {
                sources.add(src)
                if (userUniforms) uniforms.push(userUniforms)
                return { textureId: "t-out", error: "" }
            },
        } as unknown as GPUContext
        const ctx = {
            getInput: () => null,
            gpu,
            isCancelled: () => false,
            outputSize: { width: 8, height: 8 },
        } as unknown as ExecutionContext
        const base = patternNode.getDefaultParams()
        await patternNode.execute({ ...base, colorA: "#ff0000" }, ctx)
        await patternNode.execute({ ...base, colorA: "#00ff00" }, ctx)
        expect(sources.size).toBe(1)
        expect(uniforms.length).toBe(2)
        expect(uniforms[0][0]).toBe(1)   // red A first run
        expect(uniforms[1][1]).toBe(1)   // green A second run
    })
})
