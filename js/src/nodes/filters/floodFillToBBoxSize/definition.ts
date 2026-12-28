// Each FloodFill component's pixels carry its bounding box size: R = width,
// G = height, normalized to the image. Drives size-based selection (gate
// through Levels) or per-instance scale. On the GPU: gpu.applyKeyRegions
// (#1306, _floodFillRegions.ts); the CPU path is for tests without a GPU.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { FloodFillToBBoxSizeParams } from "../../../node-types"
import { createCPUImageHandle, uploadCPUHandleToGPU } from "../../imageHandles"
import { KEY_REGIONS_BBOX_SIZE, cpuPixels, runKeyRegions } from "../../_floodFillRegions"
import { waitingFor } from "../../_waiting"

interface BBox {
    minX: number
    maxX: number
    minY: number
    maxY: number
}

export const floodFillToBBoxSizeNode: NodeDefinition<"floodFillToBBoxSize"> = {
    type: "floodFillToBBoxSize",
    displayName: "Flood Fill to Bounding Box",
    searchAliases: ["bbox", "flood fill to bbox size"],
    description: "Colors each separate shape by its size, to vary shapes by how big they are",
    category: "FILTERS",
    family: "floodFill",
    capabilities: { followsInput: true },

    ports: {
        inputs: [{ id: "in-image", name: "Flood Fill", type: "image" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {},

    getDefaultParams(): FloodFillToBBoxSizeParams {
        return {}
    },

    async execute(
        _params: FloodFillToBBoxSizeParams,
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

        const gpuOut = await runKeyRegions(context, handle, KEY_REGIONS_BBOX_SIZE, 0, "Flood Fill to Bounding Box", "ffBBoxSize")
        if (gpuOut) return gpuOut

        // No GPU op (unit tests) or it failed: the CPU path.
        const src = cpuPixels(context, handle)
        if (!src) {
            return [{
                portId: "out-image",
                output: { type: "error", message: "FloodFillToBBoxSize could not access input pixels" },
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

        const sizes = new Map<number, [number, number]>()
        const invW = w > 0 ? 1 / w : 0
        const invH = h > 0 ? 1 / h : 0
        for (const [key, b] of bboxes) {
            const bw = (b.maxX - b.minX + 1) * invW
            const bh = (b.maxY - b.minY + 1) * invH
            sizes.set(key, [
                Math.round(Math.max(0, Math.min(1, bw)) * 255),
                Math.round(Math.max(0, Math.min(1, bh)) * 255),
            ])
        }

        const out = createCPUImageHandle("floodFillToBBoxSize", w, h)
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
                const s = sizes.get(key)!
                outData[i] = s[0]
                outData[i + 1] = s[1]
                outData[i + 2] = 0
                outData[i + 3] = 255
            }
        }

        return [{ portId: "out-image", output: { type: "image", handle: uploadCPUHandleToGPU("ffBBoxSize", out, context.gpu) } }]
    },
}
