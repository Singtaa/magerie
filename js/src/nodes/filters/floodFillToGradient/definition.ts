// Per FloodFill component, a grayscale gradient across its bounding box at a
// random angle: per-blade sun direction, per-stone streak orientation.
//   1. bbox per RGB key.
//   2. per key, hash (seed, key) -> angle; project the bbox corners onto it
//      for the span.
//   3. per FG pixel, (x*cosA + y*sinA - gradMin) / gradSpan.
// On the GPU all three steps run in gpu.applyKeyRegions (#1306,
// _floodFillRegions.ts), the angle and span in float; the CPU path below is
// for tests without a GPU.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { FloodFillToGradientParams } from "../../../node-types"
import { createCPUImageHandle, uploadCPUHandleToGPU } from "../../imageHandles"
import { mulberry32 } from "../../../utils"
import { KEY_REGIONS_GRADIENT, gradientSeedTerm, cpuPixels, runKeyRegions } from "../../_floodFillRegions"
import { waitingFor } from "../../_waiting"

interface BBox {
    minX: number
    maxX: number
    minY: number
    maxY: number
}

interface GradInfo {
    cosA: number
    sinA: number
    gradMin: number
    gradSpan: number  // >= 1: no divide by zero on 1-pixel components
}

export const floodFillToGradientNode: NodeDefinition<"floodFillToGradient"> = {
    type: "floodFillToGradient",
    displayName: "Flood Fill to Gradient",
    description: "Fills each separate shape with its own randomly angled gradient",
    category: "FILTERS",
    family: "floodFill",
    capabilities: { followsInput: true },

    ports: {
        inputs: [{ id: "in-image", name: "Flood Fill", type: "image" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        seed: {
            type: "number",
            label: "Seed",
            description: "Random seed for the per-component gradient orientation.",
            default: 42,
            min: 0,
            max: 99999,
            step: 1,
        },
    },

    getDefaultParams(): FloodFillToGradientParams {
        return {
            seed: 42,
        }
    },

    async execute(
        params: FloodFillToGradientParams,
        context: ExecutionContext,
    ): Promise<PortOutput[]> {
        if (context.isCancelled()) {
            return [{ portId: "out-image", output: { type: "empty" } }]
        }

        const input = context.getInput("in-image")
        if (!input || input.type !== "image") {
            return waitingFor("in-image")
        }

        const handle = input.handle
        const w = handle.width
        const h = handle.height

        const seed = params.seed ?? 42
        const gpuOut = await runKeyRegions(context, handle, KEY_REGIONS_GRADIENT, gradientSeedTerm(seed), "Flood Fill to Gradient", "ffGradient")
        if (gpuOut) return gpuOut

        // No GPU op (unit tests) or it failed: the CPU path.
        const src = cpuPixels(context, handle)
        if (!src) {
            return [{
                portId: "out-image",
                output: { type: "error", message: "FloodFillToGradient could not access input pixels" },
            }]
        }

        const bboxes = new Map<number, BBox>()
        for (let y = 0; y < h; y++) {
            if ((y & 63) === 0 && context.isCancelled()) {
                return [{ portId: "out-image", output: { type: "empty" } }]
            }
            for (let x = 0; x < w; x++) {
                const i = (y * w + x) * 4
                if (src[i + 3] === 0) continue
                const key = (src[i] << 16) | (src[i + 1] << 8) | src[i + 2]
                let b = bboxes.get(key)
                if (!b) {
                    b = { minX: x, maxX: x, minY: y, maxY: y }
                    bboxes.set(key, b)
                } else {
                    if (x < b.minX) b.minX = x
                    if (x > b.maxX) b.maxX = x
                    if (y < b.minY) b.minY = y
                    if (y > b.maxY) b.maxY = y
                }
            }
        }

        const grads = new Map<number, GradInfo>()
        for (const [key, b] of bboxes) {
            const rand = mulberry32((seed * 0xF3A1) ^ (key * 0x9E3779B1))
            rand()
            const angle = rand() * Math.PI * 2
            const cosA = Math.cos(angle)
            const sinA = Math.sin(angle)
            const projs = [
                b.minX * cosA + b.minY * sinA,
                b.maxX * cosA + b.minY * sinA,
                b.minX * cosA + b.maxY * sinA,
                b.maxX * cosA + b.maxY * sinA,
            ]
            const gradMin = Math.min(...projs)
            const gradMax = Math.max(...projs)
            grads.set(key, {
                cosA,
                sinA,
                gradMin,
                gradSpan: Math.max(1, gradMax - gradMin),
            })
        }

        const out = createCPUImageHandle("floodFillToGradient", w, h)
        const outData = out.data!
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                const i = (y * w + x) * 4
                if (src[i + 3] === 0) {
                    outData[i] = 0
                    outData[i + 1] = 0
                    outData[i + 2] = 0
                    outData[i + 3] = 0
                    continue
                }
                const key = (src[i] << 16) | (src[i + 1] << 8) | src[i + 2]
                const g = grads.get(key)!
                const proj = x * g.cosA + y * g.sinA
                const t = (proj - g.gradMin) / g.gradSpan
                const v = Math.round(Math.max(0, Math.min(1, t)) * 255)
                outData[i] = v
                outData[i + 1] = v
                outData[i + 2] = v
                outData[i + 3] = 255
            }
        }

        return [{ portId: "out-image", output: { type: "image", handle: uploadCPUHandleToGPU("ffGradient", out, context.gpu) } }]
    },
}
