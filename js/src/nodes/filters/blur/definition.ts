// Gaussian blur.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { BlurParams } from "../../../node-types"
import { createGPUImageHandle, cloneHandle } from "../../imageHandles"
import { EDGES_PARAM, EDGES_DEFAULT, resolveEdges, markTiles, edgeIndex } from "../../_edges"
import { waitingFor } from "../../_waiting"

// Matches IRenderer.h; shared with magerie.ops.blur. Ignored by the
// separable kernel, kept so existing scripts and documents do not error on
// the key.
export const BLUR_QUALITY_MAP: Record<string, number> = {
    low: 0,
    medium: 1,
    high: 2,
}

export const blurNode: NodeDefinition<"blur"> = {
    type: "blur",
    displayName: "Blur",
    searchAliases: ["gaussian", "soften", "defocus"],
    description: "Softens the image with a Gaussian blur",
    category: "FILTERS",
    capabilities: { followsInput: true },

    ports: {
        inputs: [{ id: "in-image", name: "Image", type: "image" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        radius: {
            type: "slider",
            label: "Radius",
            unit: "px",
            description: "How far the blur spreads, in pixels. A few pixels softens edges; 30 or more melts shapes together. Type a larger number for more than the slider allows",
            default: 5,
            min: 0,
            max: 100,
            step: 1,
            allowUnbounded: "above",
            animatable: true,
        },
        // Retired: the kernel is separable, so there is no stride to trade off.
        // `deprecated` keeps the key valid (saved documents carry it, the script API
        // validates option names against this table) without rendering a dead
        // control.
        quality: {
            type: "select",
            label: "Quality",
            description: "No longer used: the blur kernel is separable and always runs at full quality",
            deprecated: true,
            default: "medium",
            options: [
                { label: "Low", value: "low" },
                { label: "Medium", value: "medium" },
                { label: "High", value: "high" },
            ],
        },
        // Read natively too (ExecuteBlur, ResolveWrap).
        edges: EDGES_PARAM,
    },

    getDefaultParams(): BlurParams {
        return {
            radius: 5,
            // Kept so saved docs and the script API round-trip; the kernel ignores it.
            quality: "medium",
            edges: EDGES_DEFAULT,
        }
    },

    async execute(
        params: BlurParams,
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
        const radius = params.radius ?? 5
        const qualityNum = BLUR_QUALITY_MAP[params.quality ?? "medium"] ?? 1
        const wrap = resolveEdges(params.edges, inputHandle)

        if (context.gpu && inputHandle.isGPU && inputHandle.textureId
            && context.gpu.hasTexture(inputHandle.textureId)) {
            const textureId = context.gpu.applyBlur(inputHandle.textureId, radius, qualityNum, wrap)

            if (textureId && textureId.length > 0) {
                const handle = markTiles(createGPUImageHandle("blur", textureId, inputHandle.width, inputHandle.height), wrap)
                return [{ portId: "out-image", output: { type: "image", handle } }]
            }
            // Fall through to CPU if the GPU failed.
        }

        // CPU fallback needs a CPU input handle.
        if (inputHandle.isGPU) {
            return [{ portId: "out-image", output: { type: "error", message: "Blur: GPU input but GPU path unavailable" } }]
        }

        const handle = markTiles(cloneHandle("blur", inputHandle), wrap)

        // A box blur stand-in (tests only).
        if (radius > 0) {
            const { width, height } = handle
            const cpuRadius = Math.min(radius, 10) // capped for the CPU stand-in
            const src = new Uint8Array(handle.data)

            for (let y = 0; y < height; y++) {
                for (let x = 0; x < width; x++) {
                    let r = 0, g = 0, b = 0, count = 0

                    for (let dy = -cpuRadius; dy <= cpuRadius; dy++) {
                        for (let dx = -cpuRadius; dx <= cpuRadius; dx++) {
                            const nx = edgeIndex(x + dx, width, wrap)
                            const ny = edgeIndex(y + dy, height, wrap)
                            const i = (ny * width + nx) * 4
                            r += src[i]
                            g += src[i + 1]
                            b += src[i + 2]
                            count++
                        }
                    }

                    const i = (y * width + x) * 4
                    handle.data[i] = Math.floor(r / count)
                    handle.data[i + 1] = Math.floor(g / count)
                    handle.data[i + 2] = Math.floor(b / count)
                }
            }
        }

        return [{ portId: "out-image", output: { type: "image", handle } }]
    },
}
