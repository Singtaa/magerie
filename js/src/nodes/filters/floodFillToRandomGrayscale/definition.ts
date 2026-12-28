// Consumes a FloodFill output and gives each component a deterministic random
// brightness in [bias - range/2, bias + range/2]: the input RGB is the key
// (FloodFill's same-RGB = same-component contract), hashed with the seed
// through Mulberry32. Background (alpha 0) is transparent black. Per-blade
// grass tone, per-stone brightness, per-tile bevel height.
//
// Production runs `gpu.applyFloodFillRandomGrayscale`; the CPU path is for
// tests with `gpu: undefined`. Visually equivalent, not bit-identical.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { FloodFillToRandomGrayscaleParams } from "../../../node-types"
import { createCPUImageHandle, createGPUImageHandle, uploadCPUHandleToGPU } from "../../imageHandles"
import { mulberry32 } from "../../../utils"
import { waitingFor } from "../../_waiting"

export const floodFillToRandomGrayscaleNode: NodeDefinition<"floodFillToRandomGrayscale"> = {
    type: "floodFillToRandomGrayscale",
    displayName: "Flood Fill to Random Grayscale",
    description: "Fills each separate shape with its own random gray",
    category: "FILTERS",
    family: "floodFill",
    capabilities: { followsInput: true },

    ports: {
        inputs: [{ id: "in-image", name: "Flood Fill", type: "image" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        bias: {
            type: "slider",
            label: "Bias",
            description: "Centre of the output brightness range, 0..1.",
            default: 0.5,
            min: 0,
            max: 1,
            step: 0.01,
        },
        range: {
            type: "slider",
            label: "Range",
            description: "Width of the output brightness range. Each component is drawn from [bias - range/2, bias + range/2], clamped to 0..1.",
            default: 1,
            min: 0,
            max: 1,
            step: 0.01,
        },
        seed: {
            type: "number",
            label: "Seed",
            description: "Random seed for the per-component hash.",
            default: 42,
            min: 0,
            max: 99999,
            step: 1,
        },
    },

    getDefaultParams(): FloodFillToRandomGrayscaleParams {
        return {
            bias: 0.5,
            range: 1,
            seed: 42,
        }
    },

    async execute(
        params: FloodFillToRandomGrayscaleParams,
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

        const bias = Math.max(0, Math.min(1, params.bias ?? 0.5))
        const range = Math.max(0, Math.min(1, params.range ?? 1))
        const seed = params.seed ?? 42

        // One dispatch, no readback.
        if (context.gpu && handle.isGPU && handle.textureId) {
            const outId = context.gpu.applyFloodFillRandomGrayscale(handle.textureId, bias, range, seed)
            if (outId) {
                return [{
                    portId: "out-image",
                    output: { type: "image", handle: createGPUImageHandle("ffRandomGrayscale", outId, w, h) },
                }]
            }
            // Shader failed: fall through to CPU.
        }

        // CPU fallback (tests).
        if (handle.isGPU) {
            return [{
                portId: "out-image",
                output: { type: "error", message: "FloodFillToRandomGrayscale could not access input pixels" },
            }]
        }
        const src = handle.data
        if (!src) {
            return [{
                portId: "out-image",
                output: { type: "error", message: "FloodFillToRandomGrayscale could not access input pixels" },
            }]
        }

        const lo = bias - range / 2
        const span = range

        // Key = packed RGB; value = 0..255.
        const cache = new Map<number, number>()
        const out = createCPUImageHandle("floodFillToRandomGrayscale", w, h)
        const outData = out.data!

        for (let y = 0; y < h; y++) {
            if ((y & 63) === 0 && context.isCancelled()) {
                return [{ portId: "out-image", output: { type: "empty" } }]
            }
            for (let x = 0; x < w; x++) {
                const i = (y * w + x) * 4
                const a = src[i + 3]
                if (a === 0) {
                    outData[i] = 0
                    outData[i + 1] = 0
                    outData[i + 2] = 0
                    outData[i + 3] = 0
                    continue
                }
                const key = (src[i] << 16) | (src[i + 1] << 8) | src[i + 2]
                let v = cache.get(key)
                if (v === undefined) {
                    const rand = mulberry32((seed * 0xF3A1) ^ (key * 0x9E3779B1))
                    rand()
                    const sample = lo + rand() * span
                    const clamped = Math.max(0, Math.min(1, sample))
                    v = Math.round(clamped * 255)
                    cache.set(key, v)
                }
                outData[i] = v
                outData[i + 1] = v
                outData[i + 2] = v
                outData[i + 3] = 255
            }
        }

        return [{ portId: "out-image", output: { type: "image", handle: uploadCPUHandleToGPU("ffRandomGrayscale", out, context.gpu) } }]
    },
}
