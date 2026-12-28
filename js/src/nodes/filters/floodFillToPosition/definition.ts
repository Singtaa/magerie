// Consumes a FloodFill output (per-component RGB) and writes each
// component's centroid: R = centroid X, G = centroid Y (0..1 of the image),
// B = 0, A = 255. The "vary by position" driver (sun-bleached grass tips,
// dune crest gradients, brick weathering down a wall).
//
// On the GPU: gpu.applyKeyRegions (#1306, _floodFillRegions.ts), the same
// bytes rounded exactly, half up, in integers (the doubles below round a
// rare .5 tie down). The CPU path is for tests without a GPU.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { FloodFillToPositionParams } from "../../../node-types"
import { createCPUImageHandle, uploadCPUHandleToGPU } from "../../imageHandles"
import { KEY_REGIONS_POSITION, cpuPixels, runKeyRegions } from "../../_floodFillRegions"
import { waitingFor } from "../../_waiting"

interface Acc {
    sumX: number
    sumY: number
    count: number
}

export const floodFillToPositionNode: NodeDefinition<"floodFillToPosition"> = {
    type: "floodFillToPosition",
    displayName: "Flood Fill to Position",
    description: "Colors each separate shape by where it sits, to vary shapes by position",
    category: "FILTERS",
    family: "floodFill",
    capabilities: { followsInput: true },

    ports: {
        inputs: [{ id: "in-image", name: "Flood Fill", type: "image" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {},

    getDefaultParams(): FloodFillToPositionParams {
        return {}
    },

    async execute(
        _params: FloodFillToPositionParams,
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

        const gpuOut = await runKeyRegions(context, handle, KEY_REGIONS_POSITION, 0, "Flood Fill to Position", "ffPosition")
        if (gpuOut) return gpuOut

        // No GPU op (unit tests) or it failed: the CPU path.
        const src = cpuPixels(context, handle)
        if (!src) {
            return [{
                portId: "out-image",
                output: { type: "error", message: "FloodFillToPosition could not access input pixels" },
            }]
        }

        const accum = new Map<number, Acc>()
        for (let y = 0; y < h; y++) {
            if ((y & 63) === 0 && context.isCancelled()) {
                return [{ portId: "out-image", output: { type: "empty" } }]
            }
            for (let x = 0; x < w; x++) {
                const i = (y * w + x) * 4
                if (src[i + 3] === 0) continue
                const key = (src[i] << 16) | (src[i + 1] << 8) | src[i + 2]
                let a = accum.get(key)
                if (!a) {
                    a = { sumX: 0, sumY: 0, count: 0 }
                    accum.set(key, a)
                }
                a.sumX += x
                a.sumY += y
                a.count += 1
            }
        }

        // Centroid in 0..255.
        const centroid = new Map<number, [number, number]>()
        const invW = w > 1 ? 1 / (w - 1) : 0
        const invH = h > 1 ? 1 / (h - 1) : 0
        for (const [key, a] of accum) {
            const cx = (a.sumX / a.count) * invW
            const cy = (a.sumY / a.count) * invH
            centroid.set(key, [
                Math.round(Math.max(0, Math.min(1, cx)) * 255),
                Math.round(Math.max(0, Math.min(1, cy)) * 255),
            ])
        }

        const out = createCPUImageHandle("floodFillToPosition", w, h)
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
                const c = centroid.get(key)!
                outData[i] = c[0]
                outData[i + 1] = c[1]
                outData[i + 2] = 0
                outData[i + 3] = 255
            }
        }

        return [{ portId: "out-image", output: { type: "image", handle: uploadCPUHandleToGPU("ffPosition", out, context.gpu) } }]
    },
}
