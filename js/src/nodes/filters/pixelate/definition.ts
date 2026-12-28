// Mosaic: averages blocks of pixels.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext, GPUContext } from "../../../pipeline"
import type { PixelateParams } from "../../../node-types"
import type { GPUOpInput, GPUOpResult } from "../../types"
import { gpuOpOutputs } from "../../_gpuOp"
import { createCPUImageHandle, createGPUImageHandle } from "../../imageHandles"
import { defineFilterKernel } from "../../_kernel"
import { waitingFor } from "../../_waiting"

export const PIXELATE_KERNEL = defineFilterKernel({
    name: "pixelate",
    body: `
    float blockSize = params.x;

    // Find block center
    float bx = floor(float(gid.x) / blockSize) * blockSize + blockSize * 0.5;
    float by = floor(float(gid.y) / blockSize) * blockSize + blockSize * 0.5;

    // Clamp to image bounds
    bx = min(bx, float(OUT_W) - 0.5);
    by = min(by, float(OUT_H) - 0.5);

    // Sample at block center (normalized coords)
    float2 uv = float2(bx, by) / float2(OUT_W, OUT_H);
    WRITE_OUTPUT(SAMPLE_INPUT(uv));`,
})

/** The GPU path, shared by the executor and the script API. */
export function runPixelateGPU(gpu: GPUContext, input: GPUOpInput, params: Partial<PixelateParams>): GPUOpResult {
    const result = gpu.compileAndRunShader(
        PIXELATE_KERNEL.forPlatform(), input.textureId,
        input.width, input.height,
        params.blockSize ?? 8, 0, 0, 0,
    )
    if (!result || !result.textureId) return { error: result?.error || "Pixelate shader failed" }
    // Blocks start at the top-left, so they cross the edge: no tiling.
    return { textureId: result.textureId, width: input.width, height: input.height, tiles: false }
}

export const pixelateNode: NodeDefinition<"pixelate"> = {
    type: "pixelate",
    displayName: "Pixelate",
    searchAliases: ["mosaic", "pixel art", "8-bit"],
    description: "Turns the image into big square pixels, for mosaics and pixel art",
    category: "FILTERS",
    capabilities: { followsInput: true },

    ports: {
        inputs: [{ id: "in-image", name: "Image", type: "image" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        blockSize: {
            type: "slider",
            label: "Block Size",
            description: "Size of each block in pixels. The slider stops at 64; type a bigger value for slab-sized blocks (256 on a 512 image gives 2 x 2)",
            default: 8,
            min: 2,
            max: 64,
            allowUnbounded: "above",
            step: 1,
            animatable: true,
        },
    },

    getDefaultParams(): PixelateParams {
        return {
            blockSize: 8,
        }
    },

    async execute(
        params: PixelateParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        const input = context.getInput("in-image")

        if (!input || input.type !== "image") {
            return waitingFor("in-image")
        }

        if (context.isCancelled()) {
            return [{ portId: "out-image", output: { type: "empty" } }]
        }

        const inputHandle = input.handle
        const size = params.blockSize ?? 8

        if (context.gpu && inputHandle.isGPU && inputHandle.textureId) {
            const r = runPixelateGPU(context.gpu, inputHandle, params)
            if (!("error" in r)) return gpuOpOutputs("pixelate", r)
        }

        if (inputHandle.isGPU) {
            return [{
                portId: "out-image",
                output: { type: "error", message: "No image data available" },
            }]
        }
        const srcData = inputHandle.data

        if (!srcData) {
            return [{
                portId: "out-image",
                output: { type: "error", message: "No image data available" },
            }]
        }

        const { width, height } = inputHandle
        const handle = createCPUImageHandle("pixelate", width, height)
        const outData = handle.data!

        for (let by = 0; by < height; by += size) {
            for (let bx = 0; bx < width; bx += size) {
                const bw = Math.min(size, width - bx)
                const bh = Math.min(size, height - by)
                const count = bw * bh

                let sumR = 0, sumG = 0, sumB = 0, sumA = 0
                for (let y = by; y < by + bh; y++) {
                    for (let x = bx; x < bx + bw; x++) {
                        const i = (y * width + x) * 4
                        sumR += srcData[i]
                        sumG += srcData[i + 1]
                        sumB += srcData[i + 2]
                        sumA += srcData[i + 3]
                    }
                }

                const avgR = Math.round(sumR / count)
                const avgG = Math.round(sumG / count)
                const avgB = Math.round(sumB / count)
                const avgA = Math.round(sumA / count)

                for (let y = by; y < by + bh; y++) {
                    for (let x = bx; x < bx + bw; x++) {
                        const i = (y * width + x) * 4
                        outData[i] = avgR
                        outData[i + 1] = avgG
                        outData[i + 2] = avgB
                        outData[i + 3] = avgA
                    }
                }
            }
        }

        return [{ portId: "out-image", output: { type: "image", handle } }]
    },
}
