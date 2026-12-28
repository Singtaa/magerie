import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { ResizeParams } from "../../../node-types"
import { createCPUImageHandle, createGPUImageHandle, cloneHandle } from "../../imageHandles"
import { defineFilterKernel } from "../../_kernel"
import { markTiles, edgeIndex } from "../../_edges"
import { waitingFor } from "../../_waiting"

// gpu.resizeTexture is always bilinear, so Nearest runs this instead.
export const NEAREST_RESIZE_KERNEL = defineFilterKernel({
    name: "resizeNearest",
    body: `
    uint srcW, srcH;
    INPUT_SIZE(srcW, srcH);
    uint sx = min(uint(round(float(gid.x) * float(srcW) / float(OUT_W))), srcW - 1);
    uint sy = min(uint(round(float(gid.y) * float(srcH) / float(OUT_H))), srcH - 1);
    WRITE_OUTPUT(READ_INPUT(uint2(sx, sy)));`,
})

// Resize scales the whole image, so a tiling input stays tiling. gpu.resizeTexture
// samples clamped at the edge, which smears the last column into a magnified
// border; for a tiling input this twin of its kernel (MetalRenderer.mm
// resizeTexture: one bilinear tap when magnifying, a box of taps when
// shrinking) reads through the repeat sampler instead.
const BILINEAR_RESIZE_KERNEL = defineFilterKernel({
    name: "resizeBilinear",
    edges: true,
    body: `
    uint srcWu, srcHu;
    INPUT_SIZE(srcWu, srcHu);
    float srcW = float(srcWu);
    float srcH = float(srcHu);
    float ratioX = srcW / float(OUT_W);
    float ratioY = srcH / float(OUT_H);
    if (ratioX <= 1.0 && ratioY <= 1.0) {
        WRITE_OUTPUT(SAMPLE_INPUT((float2(gid) + 0.5) / float2(OUT_W, OUT_H)));
        return;
    }
    int tapsX = clamp(int(ceil(ratioX)), 1, 16);
    int tapsY = clamp(int(ceil(ratioY)), 1, 16);
    float x0 = float(gid.x) * ratioX;
    float y0 = float(gid.y) * ratioY;
    float4 sum = float4(0.0, 0.0, 0.0, 0.0);
    LOOP for (int ty = 0; ty < tapsY; ty++) {
        float sy = y0 + (float(ty) + 0.5) * (ratioY / float(tapsY));
        LOOP for (int tx = 0; tx < tapsX; tx++) {
            float sx = x0 + (float(tx) + 0.5) * (ratioX / float(tapsX));
            sum += SAMPLE_INPUT(float2(sx / srcW, sy / srcH));
        }
    }
    WRITE_OUTPUT(sum / float(tapsX * tapsY));`,
})

export const resizeNode: NodeDefinition<"resize"> = {
    type: "resize",
    displayName: "Resize",
    searchAliases: ["scale", "downscale", "upscale"],
    description: "Changes the image's resolution",
    category: "FILTERS",
    capabilities: { followsInput: true },

    ports: {
        inputs: [{ id: "in-image", name: "Image", type: "image" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        mode: {
            type: "select",
            label: "Mode",
            description: "How width/height are interpreted",
            default: "pixels",
            options: [
                { label: "Pixels", value: "pixels" },
                { label: "Percentage", value: "percentage" },
            ],
        },
        width: {
            type: "number",
            label: "Width",
            description: "Target width in pixels",
            default: 512,
            min: 1,
            max: 8192,
            step: 1,
            visibleWhen: { param: "mode", values: ["pixels"] },
        },
        height: {
            type: "number",
            label: "Height",
            description: "Target height in pixels",
            default: 512,
            min: 1,
            max: 8192,
            step: 1,
            // Hidden under lockAspect: an editable but ignored field is a trap.
            visibleWhen: [
                { param: "mode", values: ["pixels"] },
                { param: "lockAspect", values: [false] },
            ],
            rowWith: "width",
        },
        percentage: {
            type: "slider",
            label: "Scale",
            description: "Scale percentage",
            default: 100,
            min: 1,
            max: 400,
            step: 1,
            visibleWhen: { param: "mode", values: ["percentage"] },
        },
        lockAspect: {
            type: "checkbox",
            label: "Lock Aspect Ratio",
            description: "Maintain aspect ratio",
            default: true,
        },
        filter: {
            type: "select",
            label: "Filter",
            description: "Resampling filter",
            default: "bilinear",
            options: [
                { label: "Bilinear", value: "bilinear" },
                { label: "Nearest", value: "nearest" },
            ],
        },
    },

    getDefaultParams(): ResizeParams {
        return {
            mode: "pixels",
            width: 512,
            height: 512,
            percentage: 100,
            lockAspect: true,
            filter: "bilinear",
        }
    },

    async execute(
        params: ResizeParams,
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
        const srcW = inputHandle.width
        const srcH = inputHandle.height
        const mode = params.mode ?? "pixels"
        const lockAspect = params.lockAspect ?? true
        const filterMode = params.filter ?? "bilinear"
        // The whole image scales, so a tiling input's output tiles too.
        const tiles = inputHandle.tiles === true

        let targetW: number
        let targetH: number

        if (mode === "percentage") {
            const pct = params.percentage ?? 100
            targetW = Math.round(srcW * pct / 100)
            targetH = Math.round(srcH * pct / 100)
        } else {
            targetW = params.width ?? 512
            if (lockAspect && srcW > 0) {
                targetH = Math.round(targetW * (srcH / srcW))
            } else {
                targetH = params.height ?? 512
            }
        }

        targetW = Math.max(1, Math.min(8192, targetW))
        targetH = Math.max(1, Math.min(8192, targetH))

        if (targetW === srcW && targetH === srcH) {
            if (inputHandle.isGPU) {
                // Through blendTextures, so the output is owned.
                if (context.gpu) {
                    const dupId = context.gpu.blendTextures(inputHandle.textureId, inputHandle.textureId, 0, 0)
                    if (dupId && dupId.length > 0) {
                        const handle = markTiles(createGPUImageHandle("resize", dupId, targetW, targetH), tiles)
                        return [{ portId: "out-image", output: { type: "image", handle } }]
                    }
                }
                return [{ portId: "out-image", output: { type: "error", message: "Resize: GPU identity copy failed" } }]
            }
            const handle = cloneHandle("resize", inputHandle)
            return [{ portId: "out-image", output: { type: "image", handle } }]
        }

        if (context.gpu && inputHandle.isGPU && inputHandle.textureId) {
            if (filterMode === "nearest" && context.gpu.compileAndRunShader) {
                const result = context.gpu.compileAndRunShader(
                    NEAREST_RESIZE_KERNEL.forPlatform(), inputHandle.textureId, targetW, targetH, 0, 0, 0, 0
                )
                if (result && result.textureId && result.textureId.length > 0) {
                    const handle = markTiles(createGPUImageHandle("resize", result.textureId, targetW, targetH), tiles)
                    return [{ portId: "out-image", output: { type: "image", handle } }]
                }
            }
            if (tiles && context.gpu.compileAndRunShader) {
                const result = context.gpu.compileAndRunShader(
                    BILINEAR_RESIZE_KERNEL.forPlatform(true), inputHandle.textureId, targetW, targetH, 0, 0, 0, 0
                )
                if (result && result.textureId && result.textureId.length > 0) {
                    const handle = markTiles(createGPUImageHandle("resize", result.textureId, targetW, targetH), true)
                    return [{ portId: "out-image", output: { type: "image", handle } }]
                }
            }
            const newId = context.gpu.resizeTexture(inputHandle.textureId, targetW, targetH)
            if (newId && newId.length > 0) {
                const handle = markTiles(createGPUImageHandle("resize", newId, targetW, targetH), tiles)
                return [{ portId: "out-image", output: { type: "image", handle } }]
            }
        }

        if (inputHandle.isGPU) {
            return [{ portId: "out-image", output: { type: "error", message: "Resize: GPU input but GPU path unavailable" } }]
        }
        const handle = markTiles(createCPUImageHandle("resize", targetW, targetH), tiles)
        const srcData = inputHandle.data

        {
            if (filterMode === "nearest") {
                for (let oy = 0; oy < targetH; oy++) {
                    const sy = Math.min(Math.round(oy * srcH / targetH), srcH - 1)
                    for (let ox = 0; ox < targetW; ox++) {
                        const sx = Math.min(Math.round(ox * srcW / targetW), srcW - 1)
                        const srcIdx = (sy * srcW + sx) * 4
                        const dstIdx = (oy * targetW + ox) * 4
                        handle.data[dstIdx] = srcData[srcIdx]
                        handle.data[dstIdx + 1] = srcData[srcIdx + 1]
                        handle.data[dstIdx + 2] = srcData[srcIdx + 2]
                        handle.data[dstIdx + 3] = srcData[srcIdx + 3]
                    }
                }
            } else {
                for (let oy = 0; oy < targetH; oy++) {
                    const sy = oy * (srcH / targetH)
                    const y0 = Math.floor(sy)
                    const y1 = edgeIndex(y0 + 1, srcH, tiles)
                    const fy = sy - y0

                    for (let ox = 0; ox < targetW; ox++) {
                        const sx = ox * (srcW / targetW)
                        const x0 = Math.floor(sx)
                        const x1 = edgeIndex(x0 + 1, srcW, tiles)
                        const fx = sx - x0

                        const i00 = (y0 * srcW + x0) * 4
                        const i10 = (y0 * srcW + x1) * 4
                        const i01 = (y1 * srcW + x0) * 4
                        const i11 = (y1 * srcW + x1) * 4

                        const dstIdx = (oy * targetW + ox) * 4

                        for (let c = 0; c < 4; c++) {
                            const top = srcData[i00 + c] * (1 - fx) + srcData[i10 + c] * fx
                            const bot = srcData[i01 + c] * (1 - fx) + srcData[i11 + c] * fx
                            handle.data[dstIdx + c] = Math.round(top * (1 - fy) + bot * fy)
                        }
                    }
                }
            }
        }

        return [{ portId: "out-image", output: { type: "image", handle } }]
    },
}
