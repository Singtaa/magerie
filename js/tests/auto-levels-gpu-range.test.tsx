// Auto Levels on an 8-bit input keeps its stats on the GPU (#1305): no
// histogram readback on the drag path, and the same pixels as the readback
// path it replaced. The readback (gpu.computeHistogram, a synchronous map)
// was most of a drag's frame on a composed Windows window.

import { describeIf, test, expect, readTexture } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import type { GPUContext, NodeOutput, PortOutput } from "../src/pipeline"
import { autoLevelsNode } from "../src/nodes/filters/autoLevels"
import { createMockContext } from "./test-helpers"

const W = 24
const H = 8

/** Premultiplied colours, a narrow range so the stretch moves every pixel,
 *  with a transparent column and two partly transparent ones. */
function inputBytes(): Uint8Array {
    const bytes = new Uint8Array(W * H * 4)
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const a = x === 0 ? 0 : x < 3 ? 140 : 255
            const straight = [70 + x * 3, 120 + ((x * 5) % 40), 90 + y * 6]
            const i = (y * W + x) * 4
            for (let c = 0; c < 3; c++) bytes[i + c] = Math.round(straight[c] * a / 255)
            bytes[i + 3] = a
        }
    }
    return bytes
}

/** `withRange` false: the GPU context as a binding without
 *  computeHistogramRange sees it, so the executor takes the readback path. */
function countingGPU(real: GPUContext, withRange: boolean): { gpu: GPUContext; histograms: () => number } {
    let n = 0
    const gpu: GPUContext = {
        ...real,
        computeHistogram: (id: string, channel?: number) => { n++; return real.computeHistogram(id, channel) },
        computeHistogramRange: withRange ? real.computeHistogramRange : undefined,
    }
    return { gpu, histograms: () => n }
}

async function run(gpu: GPUContext, textureId: string, mode: "luminance" | "perChannel"): Promise<Uint8Array> {
    const input: NodeOutput = { type: "image", handle: { id: `in-${textureId}`, isGPU: true, textureId, width: W, height: H, refCount: 1 } }
    const outputs: PortOutput[] = await autoLevelsNode.execute({ mode }, createMockContext({
        gpu, getInput: (portId: string) => portId === "in-image" ? input : null,
    }))
    const out = outputs[0]?.output
    if (!out || out.type !== "image" || !out.handle.isGPU || !out.handle.textureId) {
        throw new Error(`Auto Levels gave no GPU image: ${JSON.stringify(out)}`)
    }
    const pixels = new Uint8Array(readTexture(out.handle.textureId).data)
    gpu.releaseTexture(out.handle.textureId)
    return pixels
}

describeIf(isGPUAvailable(), "Auto Levels: stats on the GPU, no histogram readback (#1305)", () => {
    for (const mode of ["luminance", "perChannel"] as const) {
        test(`${mode}: no computeHistogram call, and the readback path's exact bytes`, async () => {
            const real = createGPUContext()!
            expect(typeof real.computeHistogramRange).toBe("function")
            const texId = real.createTextureFromRGBA(inputBytes(), W, H)
            try {
                const gpuPath = countingGPU(real, true)
                const live = await run(gpuPath.gpu, texId, mode)
                expect(gpuPath.histograms()).toBe(0)

                const readbackPath = countingGPU(real, false)
                const reference = await run(readbackPath.gpu, texId, mode)
                // Liveness: the reference really took the readback path.
                expect(readbackPath.histograms()).toBe(mode === "luminance" ? 1 : 3)

                // The stretch moved pixels (a pass-through would match too).
                const src = inputBytes()
                expect(reference.some((v, i) => v !== src[i])).toBe(true)
                expect(live.length).toBe(reference.length)
                let diffs = 0
                for (let i = 0; i < live.length; i++) if (live[i] !== reference[i]) diffs++
                expect(diffs).toBe(0)
            } finally {
                real.releaseTexture(texId)
            }
        })
    }
})
