// Tonemap node tests.
//
// Covers:
//   - Registry registration + port shape + default params.
//   - GPU param flow: operator index / exposure / white point / linearize flag
//     reach the shader as params.x / .y / .z / .w.
//   - Error paths: missing input, shader failure.
//   - CPU-path math contract (gpu undefined): identity at None, highlight
//     compression for the compressive operators, known ACES value, alpha
//     preservation.

import { describe, describeIf, test, expect, assertGPUPixel } from "./framework"
import { createMockContext } from "./test-helpers"
import {
    createGPUContext,
    isGPUAvailable,
    type ExecutionContext,
    type GPUContext,
    type NodeOutput,
    type PortOutput,
    type ImageHandle,
} from "../src/pipeline"
import { tonemapNode } from "../src/nodes/filters/tonemap"
import { nodeRegistry } from "../src/nodes"
import { isWaiting } from "./test-helpers"

interface ShaderCall {
    source: string
    inputTextureId: string
    width: number
    height: number
    paramsX: number
    paramsY: number
    paramsZ: number
    paramsW: number
}

interface GpuStats {
    shaderCalls: ShaderCall[]
}

function createMockGpu(opts: { shaderReturns?: { textureId: string; error: string } | null } = {}): { gpu: GPUContext; stats: GpuStats } {
    const stats: GpuStats = { shaderCalls: [] }
    let nextId = 1
    const gpu: GPUContext = {
        retainTexture: () => undefined,
        releaseTexture: () => undefined,
        hasTexture: () => true,
        getTextureSize: () => ({ width: 256, height: 256 }),
        // No readback in these tests — shader-failure should surface as an error.
        readbackTexture: () => undefined,
        compileAndRunShader: (
            source: string,
            inputTextureId: string,
            width: number,
            height: number,
            paramsX: number,
            paramsY: number,
            paramsZ: number,
            paramsW: number,
        ) => {
            stats.shaderCalls.push({ source, inputTextureId, width, height, paramsX, paramsY, paramsZ, paramsW })
            if (opts.shaderReturns === undefined) {
                return { textureId: "tonemap-out-" + (nextId++), error: "" }
            }
            return opts.shaderReturns
        },
    } as unknown as GPUContext
    return { gpu, stats }
}

function makeGpuHandle(textureId: string, width = 256, height = 256): ImageHandle {
    return { id: `handle-${textureId}`, width, height, refCount: 1, textureId, isGPU: true } as ImageHandle
}

function makeCpuHandle(data: Uint8Array, width: number, height: number): ImageHandle {
    return { id: "cpu-in", width, height, refCount: 1, isGPU: false, data } as unknown as ImageHandle
}

function makeContext(gpu: GPUContext | undefined, inputs: Record<string, NodeOutput>): ExecutionContext {
    return createMockContext({
        gpu,
        getInput: (id: string) => inputs[id] ?? null,
        outputSize: { width: 256, height: 256 },
    })
}

function getImageOutput(outputs: PortOutput[]): Extract<NodeOutput, { type: "image" }> | undefined {
    const found = outputs.find(o => o.output.type === "image")
    if (!found || found.output.type !== "image") return undefined
    return found.output
}

function gpuInputs(srcId = "src-tex"): Record<string, NodeOutput> {
    return { "in-image": { type: "image", handle: makeGpuHandle(srcId) } }
}

// One-pixel CPU input with the given RGBA bytes.
function pixelInputs(r: number, g: number, b: number, a = 255): Record<string, NodeOutput> {
    const data = new Uint8Array([r, g, b, a])
    return { "in-image": { type: "image", handle: makeCpuHandle(data, 1, 1) } }
}

async function runPixel(params: Parameters<typeof tonemapNode.execute>[0], r: number, g: number, b: number, a = 255) {
    const outputs = await tonemapNode.execute(params, makeContext(undefined, pixelInputs(r, g, b, a)))
    const image = getImageOutput(outputs)
    expect(image).toBeTruthy()
    return image!.handle.data!
}

// Registration

describe("tonemap node: registration", () => {
    test("is registered with the node registry", () => {
        const def = nodeRegistry.get("tonemap")
        expect(def).toBeTruthy()
        expect(def?.type).toBe("tonemap")
        expect(def?.displayName).toBe("Tonemap")
        expect(def?.category).toBe("FILTERS")
    })

    test("has one image input and one image output", () => {
        expect(tonemapNode.ports.inputs).toHaveLength(1)
        expect(tonemapNode.ports.inputs[0].id).toBe("in-image")
        expect(tonemapNode.ports.outputs).toHaveLength(1)
        expect(tonemapNode.ports.outputs[0].id).toBe("out-image")
    })

    test("default params: ACES Narkowicz, exposure 0, sRGB on", () => {
        const d = tonemapNode.getDefaultParams()
        expect(d.operator).toBe("acesNarkowicz")
        expect(d.exposure).toBe(0)
        expect(d.whitePoint).toBe(4)
        expect(d.linearize).toBe(true)
    })

    test("white point is only visible for Reinhard Extended", () => {
        const wp = (tonemapNode.parameters as Record<string, { visibleWhen?: { param: string; values: unknown[] } }>).whitePoint
        expect(wp.visibleWhen?.param).toBe("operator")
        expect(wp.visibleWhen?.values).toContain("reinhardExtended")
        expect(wp.visibleWhen?.values).not.toContain("acesNarkowicz")
    })
})

// GPU param flow

describe("tonemap node: GPU param flow", () => {
    test("operator maps to its shader index in params.x", async () => {
        const cases: Array<[string, number]> = [
            ["none", 0], ["reinhard", 1], ["reinhardExtended", 2],
            ["acesNarkowicz", 3], ["acesHill", 4], ["hable", 5], ["agx", 6],
        ]
        for (const [operator, index] of cases) {
            const { gpu, stats } = createMockGpu()
            await tonemapNode.execute(
                { operator: operator as never, exposure: 0, whitePoint: 4, linearize: true },
                makeContext(gpu, gpuInputs()),
            )
            expect(stats.shaderCalls[0].paramsX).toBe(index)
        }
    })

    test("exposure reaches the shader as params.y", async () => {
        const { gpu, stats } = createMockGpu()
        await tonemapNode.execute(
            { operator: "acesNarkowicz", exposure: 2.5, whitePoint: 4, linearize: true },
            makeContext(gpu, gpuInputs()),
        )
        expect(stats.shaderCalls[0].paramsY).toBe(2.5)
    })

    test("white point reaches the shader as params.z", async () => {
        const { gpu, stats } = createMockGpu()
        await tonemapNode.execute(
            { operator: "reinhardExtended", exposure: 0, whitePoint: 11, linearize: true },
            makeContext(gpu, gpuInputs()),
        )
        expect(stats.shaderCalls[0].paramsZ).toBe(11)
    })

    test("linearize flag reaches the shader as params.w (1 on, 0 off)", async () => {
        const on = createMockGpu()
        await tonemapNode.execute(
            { operator: "acesNarkowicz", exposure: 0, whitePoint: 4, linearize: true },
            makeContext(on.gpu, gpuInputs()),
        )
        expect(on.stats.shaderCalls[0].paramsW).toBe(1)

        const off = createMockGpu()
        await tonemapNode.execute(
            { operator: "acesNarkowicz", exposure: 0, whitePoint: 4, linearize: false },
            makeContext(off.gpu, gpuInputs()),
        )
        expect(off.stats.shaderCalls[0].paramsW).toBe(0)
    })

    test("output dimensions match the input's dimensions", async () => {
        const { gpu, stats } = createMockGpu()
        const inputs: Record<string, NodeOutput> = {
            "in-image": { type: "image", handle: makeGpuHandle("src", 800, 600) },
        }
        const outputs = await tonemapNode.execute(
            { operator: "acesNarkowicz", exposure: 0, whitePoint: 4, linearize: true },
            makeContext(gpu, inputs),
        )
        expect(stats.shaderCalls[0].width).toBe(800)
        expect(stats.shaderCalls[0].height).toBe(600)
        expect(getImageOutput(outputs)!.handle.width).toBe(800)
    })
})

// Errors

describe("tonemap node: errors", () => {
    test("missing input waits and never dispatches", async () => {
        const { gpu, stats } = createMockGpu()
        const outputs = await tonemapNode.execute(
            { operator: "acesNarkowicz", exposure: 0, whitePoint: 4, linearize: true },
            makeContext(gpu, {}),
        )
        expect(isWaiting(outputs[0].output)).toBe(true)
        expect(stats.shaderCalls).toHaveLength(0)
    })

    test("shader failure with no readback surfaces as a node error", async () => {
        const { gpu } = createMockGpu({ shaderReturns: null })
        const outputs = await tonemapNode.execute(
            { operator: "acesNarkowicz", exposure: 0, whitePoint: 4, linearize: true },
            makeContext(gpu, gpuInputs()),
        )
        expect(outputs[0].output.type).toBe("error")
    })
})

// CPU-path math contract (gpu undefined)

describe("tonemap node: CPU math contract", () => {
    test("None + exposure 0 + linearize off is an exact identity", async () => {
        const out = await runPixel({ operator: "none", exposure: 0, whitePoint: 4, linearize: false }, 10, 128, 240, 200)
        expect(out[0]).toBe(10)
        expect(out[1]).toBe(128)
        expect(out[2]).toBe(240)
        expect(out[3]).toBe(200)  // alpha always preserved
    })

    test("None + exposure 0 + linearize on round-trips within rounding", async () => {
        const out = await runPixel({ operator: "none", exposure: 0, whitePoint: 4, linearize: true }, 40, 128, 220)
        expect(Math.abs(out[0] - 40)).toBeLessThanOrEqual(1)
        expect(Math.abs(out[1] - 128)).toBeLessThanOrEqual(1)
        expect(Math.abs(out[2] - 220)).toBeLessThanOrEqual(1)
    })

    test("Reinhard compresses a full-white channel below input", async () => {
        // linearize off so the math is direct: 1.0 -> 1/(1+1) = 0.5 -> ~128
        const out = await runPixel({ operator: "reinhard", exposure: 0, whitePoint: 4, linearize: false }, 255, 255, 255)
        expect(out[0]).toBeGreaterThan(120)
        expect(out[0]).toBeLessThan(135)
    })

    test("ACES (Narkowicz) maps linear 1.0 to ~205", async () => {
        // (1*(2.51+0.03)) / (1*(2.43+0.59)+0.14) = 2.54/3.16 = 0.8038 -> ~205
        const out = await runPixel({ operator: "acesNarkowicz", exposure: 0, whitePoint: 4, linearize: false }, 255, 255, 255)
        expect(Math.abs(out[0] - 205)).toBeLessThanOrEqual(2)
    })

    test("every compressive operator pulls a boosted highlight below clipping", async () => {
        // +2 stops pushes a bright pixel past 1.0 in linear; each operator must
        // rein it back below pure white (255). "none" is excluded — it only
        // clamps. White point is set above the boosted value so Reinhard
        // Extended (which intentionally clips anything brighter than white)
        // is judged on compression, not on its clip point.
        const ops = ["reinhard", "reinhardExtended", "acesNarkowicz", "acesHill", "hable", "agx"] as const
        for (const operator of ops) {
            const out = await runPixel({ operator, exposure: 2, whitePoint: 16, linearize: true }, 200, 200, 200)
            expect(out[0]).toBeLessThan(255)
            expect(out[0]).toBeGreaterThan(0)
        }
    })

    test("operators are monotonic across a brightness ramp", async () => {
        const ops = ["reinhard", "acesNarkowicz", "acesHill", "hable", "agx"] as const
        for (const operator of ops) {
            const dark = await runPixel({ operator, exposure: 0, whitePoint: 4, linearize: true }, 40, 40, 40)
            const mid = await runPixel({ operator, exposure: 0, whitePoint: 4, linearize: true }, 128, 128, 128)
            const bright = await runPixel({ operator, exposure: 0, whitePoint: 4, linearize: true }, 220, 220, 220)
            expect(dark[0]).toBeLessThanOrEqual(mid[0])
            expect(mid[0]).toBeLessThanOrEqual(bright[0])
        }
    })

    test("exposure brightens (more stops -> brighter mid-gray)", async () => {
        const lo = await runPixel({ operator: "none", exposure: -2, whitePoint: 4, linearize: true }, 128, 128, 128)
        const base = await runPixel({ operator: "none", exposure: 0, whitePoint: 4, linearize: true }, 128, 128, 128)
        const hi = await runPixel({ operator: "none", exposure: 2, whitePoint: 4, linearize: true }, 128, 128, 128)
        expect(lo[0]).toBeLessThan(base[0])
        expect(base[0]).toBeLessThan(hi[0])
    })
})

// Real Metal shader (compiles + runs the actual kernel; catches MSL errors the
// mock can't, and confirms GPU output matches the CPU contract). Opaque pixels
// throughout so premultiplied-alpha handling is a no-op.

function uniformRGBA(r: number, g: number, b: number, a: number, w: number, h: number): Uint8Array {
    const bytes = new Uint8Array(w * h * 4)
    for (let i = 0; i < w * h; i++) {
        bytes[i * 4] = r; bytes[i * 4 + 1] = g; bytes[i * 4 + 2] = b; bytes[i * 4 + 3] = a
    }
    return bytes
}

describeIf(isGPUAvailable(), "tonemap node: real Metal shader", () => {
    async function runGpu(
        gpu: GPUContext,
        params: Parameters<typeof tonemapNode.execute>[0],
        r: number, g: number, b: number, a = 255,
        w = 8, h = 8,
    ): Promise<string> {
        const inputId = gpu.createTextureFromRGBA(uniformRGBA(r, g, b, a, w, h), w, h)
        const inputs: Record<string, NodeOutput> = {
            "in-image": { type: "image", handle: makeGpuHandle(inputId, w, h) },
        }
        const outputs = await tonemapNode.execute(params, makeContext(gpu, inputs))
        const image = getImageOutput(outputs)
        expect(image).toBeTruthy()
        gpu.releaseTexture(inputId)
        return image!.handle.textureId!
    }

    test("None + linearize off is a pixel-exact identity (shader compiles + runs)", async () => {
        const gpu = createGPUContext()!
        const tex = await runGpu(gpu, { operator: "none", exposure: 0, whitePoint: 4, linearize: false }, 100, 150, 200)
        assertGPUPixel(tex, 4, 4, { r: 100, g: 150, b: 200, a: 255 }, 2)
    })

    test("Reinhard maps full white to ~half (matches CPU contract)", async () => {
        const gpu = createGPUContext()!
        const tex = await runGpu(gpu, { operator: "reinhard", exposure: 0, whitePoint: 4, linearize: false }, 255, 255, 255)
        assertGPUPixel(tex, 4, 4, { r: 128, g: 128, b: 128 }, 4)
    })

    test("ACES (Narkowicz) maps linear white to ~205 (matches CPU contract)", async () => {
        const gpu = createGPUContext()!
        const tex = await runGpu(gpu, { operator: "acesNarkowicz", exposure: 0, whitePoint: 4, linearize: false }, 255, 255, 255)
        assertGPUPixel(tex, 4, 4, { r: 205, g: 205, b: 205 }, 3)
    })

    test("sRGB linearize round-trips an opaque mid-gray (None, exposure 0)", async () => {
        const gpu = createGPUContext()!
        const tex = await runGpu(gpu, { operator: "none", exposure: 0, whitePoint: 4, linearize: true }, 128, 128, 128)
        assertGPUPixel(tex, 4, 4, { r: 128, g: 128, b: 128 }, 2)
    })
})
