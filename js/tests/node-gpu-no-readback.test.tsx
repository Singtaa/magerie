// Every registered image-in node, default params, real GPU input: zero
// readbacks, zero counted CPU fallbacks (runKernelOrFallback). The fallback
// matches the kernel's pixels, so a missing kernel (no HLSL twin) would show
// only as slowness.
//
// A readback here is any binding that returns GPU results to JS and so
// blocks on the GPU: readbackTexture(Float) and the analysis bindings
// computeHistogram, computeKeyStats and extractColorPalette (#1305).
//
// Readback by design: ALLOWED_READBACKS, with reason and ceiling. A kernel
// missing on this platform needs the kernel,
// not an allowlist entry.

import { describeIf, describe, test, expect } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import type { GPUContext, ImageHandle, NodeOutput, PortOutput } from "../src/pipeline"
import {
    getNodeRegistry,
    ADDON_NODE_PREFIX,
} from "../src/nodes"
import { _kernelFallbackCountForTests, _resetKernelFallbackCountForTests } from "../src/nodes/testing"
import type { NodeDefinition } from "../src/nodes"
import { createMockContext } from "./test-helpers"

const SIZE = 64

/** Readback by design: max per default-params execute, and why. */
const ALLOWED_READBACKS: Record<string, { max: number; reason: string }> = {
    splatterCircular: {
        max: 1,
        reason: "with Distance wired, Iso-line mode reads back a 512x512 remap of the distance field and walks the contour in JS to place the stamps (placement geometry, not output pixels), once per distance field and Iso Offset: the node keeps the contour (#1309)",
    },
}

/** Image inputs alone produce no output: no liveness check, but still no
 *  readback. */
const NOT_STANDALONE: Record<string, string> = {
    materialBlend: "its A and B inputs are material bundles; the only image input is the mask",
    videoTimeline: "its image inputs are stills for timeline clips, and the default timeline has none",
}

const TESTED_CATEGORIES = new Set(["FILTERS", "BLEND", "GENERATORS"])

function imageInputs(def: NodeDefinition): string[] {
    return def.ports.inputs.filter(p => p.type === "image").map(p => p.id)
}

function nodesUnderTest(): NodeDefinition[] {
    return getNodeRegistry().getAll()
        .filter(def => TESTED_CATEGORIES.has(def.category))
        // Model nodes: the readback IS the op (CPU RGBA to the inference
        // runtime), and they register only once installed.
        .filter(def => !def.type.startsWith(ADDON_NODE_PREFIX))
        .filter(def => imageInputs(def).length > 0)
}

/** Opaque 16 px blocks of 8 colours: dark and light (threshold nodes see both
 *  sides), and under the Flood Fill lookups' 256-key GPU cap. */
function createPatternTexture(gpu: GPUContext, size = SIZE): string {
    const palette = [
        [20, 20, 30], [230, 230, 220], [200, 40, 40], [40, 180, 60],
        [50, 70, 210], [240, 200, 40], [120, 120, 120], [10, 140, 150],
    ]
    const data = new Uint8Array(size * size * 4)
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const c = palette[((y >> 4) * 5 + (x >> 4)) % palette.length]
            const i = (y * size + x) * 4
            data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 255
        }
    }
    const id = gpu.createTextureFromRGBA(data, size, size)
    if (!id) throw new Error("could not upload the pattern texture")
    return id
}

function gpuImage(textureId: string, size = SIZE): NodeOutput {
    return { type: "image", handle: { id: `in-${textureId}`, isGPU: true, textureId, width: size, height: size, refCount: 1 } }
}

/** `failShaders`: compileAndRunShader returns nothing, like a missing kernel. */
function countingGPU(real: GPUContext, opts: { failShaders?: boolean } = {}): { gpu: GPUContext; readbacks: () => number } {
    let n = 0
    const gpu: GPUContext = {
        ...real,
        readbackTexture: (id: string) => { n++; return real.readbackTexture(id) },
        readbackTextureFloat: (id: string) => { n++; return real.readbackTextureFloat?.(id) },
        // The analysis bindings wait on the GPU for a small table just as a
        // readback does (#1305: Auto Levels' histogram was most of a frame).
        computeHistogram: (id: string, channel?: number) => { n++; return real.computeHistogram(id, channel) },
        computeKeyStats: (id: string) => { n++; return real.computeKeyStats(id) },
        extractColorPalette: (...args: Parameters<GPUContext["extractColorPalette"]>) => { n++; return real.extractColorPalette(...args) },
        // Reads its overflow verdict at once (#1306): the board's passes use the Async form.
        applyKeyRegions: (...args: Parameters<NonNullable<GPUContext["applyKeyRegions"]>>) => { n++; return real.applyKeyRegions!(...args) },
        compileAndRunShader: opts.failShaders ? () => undefined : real.compileAndRunShader,
    }
    return { gpu, readbacks: () => n }
}

/** Excludes the inputs (a pass-through's extra retain stays: one small
 *  texture). */
function outputTextures(outputs: PortOutput[], inputs: Set<string>): string[] {
    const ids = new Set<string>()
    const add = (h: ImageHandle | undefined) => {
        if (h && h.isGPU && h.textureId && !inputs.has(h.textureId)) ids.add(h.textureId)
    }
    for (const { output } of outputs) {
        if (output.type === "image") add(output.handle)
        if (output.type === "material") {
            for (const h of [output.albedo, output.normal, output.roughness, output.metallic, output.height,
                output.ao, output.emissive, output.opacity, output.preview]) add(h)
        }
    }
    return [...ids]
}

function describeOutputs(outputs: PortOutput[]): string {
    return outputs.map(o => `${o.portId}=${o.output.type}${o.output.type === "error" ? ` (${o.output.message})` : ""}`).join(", ") || "(none)"
}

describeIf(isGPUAvailable(), "node executors on a real GPU: no readback, no CPU fallback (M5)", () => {
    test("the suite covers the GPU-first filters it exists for", () => {
        const types = new Set(nodesUnderTest().map(d => d.type as string))
        // Liveness: a filter change that drops these would pass for free.
        for (const t of ["luminance", "alphaMerge", "autoLevels", "colorPalette", "channelMath", "floodFillToPosition", "scatter"]) {
            expect(types.has(t)).toBe(true)
        }
    })

    test("a failing kernel is caught: readbacks and the fallback count both go up", async () => {
        const real = createGPUContext()!
        const texId = createPatternTexture(real)
        try {
            const { gpu, readbacks } = countingGPU(real, { failShaders: true })
            const def = getNodeRegistry().get("luminance")!
            _resetKernelFallbackCountForTests()
            const outputs = await def.execute(def.getDefaultParams(), createMockContext({
                gpu, getInput: (portId: string) => portId === "in-image" ? gpuImage(texId) : null,
            }))
            expect(outputs[0].output.type).toBe("image")
            expect(readbacks()).toBe(1)
            expect(_kernelFallbackCountForTests()).toBe(1)
            for (const id of outputTextures(outputs, new Set([texId]))) real.releaseTexture(id)
        } finally {
            real.releaseTexture(texId)
        }
    })

    // The hidden cost, measured: Luminance at 1024^2, kernel vs failing kernel
    // (readback + QuickJS loop + upload). Asserts only the path each run took.
    test("fallback cost at 1024^2 (Luminance, logged)", async () => {
        const N = 1024
        const real = createGPUContext()!
        const texId = createPatternTexture(real, N)
        const def = getNodeRegistry().get("luminance")!
        const run = async (failShaders: boolean): Promise<number> => {
            const { gpu, readbacks } = countingGPU(real, { failShaders })
            _resetKernelFallbackCountForTests()
            const t0 = Date.now()
            const outputs = await def.execute(def.getDefaultParams(), createMockContext({
                gpu, getInput: (portId: string) => portId === "in-image" ? gpuImage(texId, N) : null,
            }))
            const ms = Date.now() - t0
            expect(outputs[0].output.type).toBe("image")
            expect(readbacks()).toBe(failShaders ? 1 : 0)
            expect(_kernelFallbackCountForTests()).toBe(failShaders ? 1 : 0)
            for (const id of outputTextures(outputs, new Set([texId]))) real.releaseTexture(id)
            return ms
        }
        try {
            await run(false)  // warm-up: the first dispatch compiles the kernel
            const kernelMs = await run(false)
            const fallbackMs = await run(true)
            console.log(`[M5-FALLBACK-COST] luminance ${N}x${N}: kernel ${kernelMs} ms, readback + CPU loop ${fallbackMs} ms`)
        } finally {
            real.releaseTexture(texId)
        }
    })

    for (const def of nodesUnderTest()) {
        test(`${def.type}`, async () => {
            const real = createGPUContext()!
            const texId = createPatternTexture(real)
            try {
                const { gpu, readbacks } = countingGPU(real)
                const ports = new Set(imageInputs(def))
                // A line for a node that reads one (Path): two points across.
                const lines = new Set(def.ports.inputs.filter(p => p.type === "path").map(p => p.id))
                const line = { type: "path" as const, points: [{ x: 0.1, y: 0.3 }, { x: 0.9, y: 0.7 }] }
                _resetKernelFallbackCountForTests()
                const outputs = await def.execute(def.getDefaultParams() as never, createMockContext({
                    gpu, getInput: (portId: string) => ports.has(portId) ? gpuImage(texId) : lines.has(portId) ? line : null,
                }))

                if (!(def.type in NOT_STANDALONE)) {
                    const live = outputs.some(o => o.output.type !== "error" && o.output.type !== "empty")
                    if (!live) throw new Error(`${def.type} produced no output to check: ${describeOutputs(outputs)}`)
                }
                const allowed = ALLOWED_READBACKS[def.type]
                if (allowed) expect(readbacks() <= allowed.max).toBe(true)
                else expect(readbacks()).toBe(0)
                expect(_kernelFallbackCountForTests()).toBe(0)

                for (const id of outputTextures(outputs, new Set([texId]))) real.releaseTexture(id)
            } finally {
                real.releaseTexture(texId)
            }
        })
    }
})

describe("node executors without a GPU: the CPU path stays silent", () => {
    test("no GPU means the CPU path, and it is not counted as a fallback", async () => {
        const def = getNodeRegistry().get("luminance")!
        const data = new Uint8Array(4 * 4 * 4).fill(200)
        const cpu: NodeOutput = { type: "image", handle: { id: "cpu-in", isGPU: false, data, width: 4, height: 4, refCount: 1 } }
        _resetKernelFallbackCountForTests()
        const outputs = await def.execute(def.getDefaultParams(), createMockContext({
            getInput: (portId: string) => portId === "in-image" ? cpu : null,
        }))
        const out = outputs[0].output
        expect(out.type).toBe("image")
        expect(out.type === "image" && !out.handle.isGPU).toBe(true)
        expect(_kernelFallbackCountForTests()).toBe(0)
    })
})
