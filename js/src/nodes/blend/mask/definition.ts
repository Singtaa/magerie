// Modulates an image's alpha by a grayscale mask.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext, ImageHandle } from "../../../pipeline"
import type { MaskParams } from "../../../node-types"
import { createCPUImageHandle, createGPUImageHandle, cloneHandle } from "../../imageHandles"
import { computeLuminance } from "../../colorUtils"
import { fitInputs } from "../../_mixSize"
import { waitingFor } from "../../_waiting"

export const maskNode: NodeDefinition<"mask"> = {
    type: "mask",
    displayName: "Mask",
    searchAliases: ["alpha", "cutout", "stencil"],
    description: "Cuts an image with a grayscale mask: white shows, black hides",
    category: "BLEND",
    capabilities: { followsInput: true },
    // Reads only its own pixel: a tiling input stays tiling (keepsTiles).
    keepsTiles: true,

    ports: {
        inputs: [
            { id: "in-image", name: "Image", type: "image" },
            { id: "in-mask", name: "Mask", type: "image" },
        ],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        invert: {
            type: "checkbox",
            label: "Invert",
            description: "Invert the mask (white becomes transparent)",
            default: false,
        },
    },

    getDefaultParams(): MaskParams {
        return {
            invert: false,
        }
    },

    async execute(
        params: MaskParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        const inputImage = context.getInput("in-image")
        const inputMask = context.getInput("in-mask")

        if (!inputImage || inputImage.type !== "image") {
            return waitingFor("in-image")
        }

        if (!inputMask || inputMask.type !== "image") {
            // No mask: an identity blend gives an owned texture. NEVER pass upstream
            // through: cache eviction would free the upstream node's texture under us.
            const imgHandle = inputImage.handle
            if (context.gpu && imgHandle.isGPU) {
                const textureId = context.gpu.blendTextures(
                    imgHandle.textureId, imgHandle.textureId, 0, 0
                )
                if (textureId && textureId.length > 0) {
                    const handle = createGPUImageHandle("mask", textureId, imgHandle.width, imgHandle.height)
                    return [{ portId: "out-image", output: { type: "image", handle } }]
                }
            }
            // CPU: clone rather than share upstream ownership.
            if (!imgHandle.isGPU) {
                const handle = cloneHandle("mask", imgHandle)
                return [{ portId: "out-image", output: { type: "image", handle } }]
            }
            return [{ portId: "out-image", output: inputImage }]
        }

        if (context.isCancelled()) {
            return [{ portId: "out-image", output: { type: "empty" } }]
        }

        const fit = fitInputs([inputImage.handle, inputMask.handle], context.gpu)!
        try {
            return maskFitted(fit.handles[0]!, fit.handles[1]!, params.invert ?? false, context)
        } finally {
            fit.release()
        }
    },
}

function maskFitted(imageHandle: ImageHandle, maskHandle: ImageHandle, invert: boolean, context: ExecutionContext): PortOutput[] {
    if (context.gpu && imageHandle.isGPU && maskHandle.isGPU) {
        const textureId = context.gpu.applyMask(
            imageHandle.textureId,
            maskHandle.textureId,
            invert
        )

        if (textureId && textureId.length > 0) {
            const handle = createGPUImageHandle("mask", textureId, imageHandle.width, imageHandle.height)
            return [{ portId: "out-image", output: { type: "image", handle } }]
        }
        // Fall through to CPU if the GPU failed.
    }

    // CPU fallback needs CPU data on both inputs.
    const handle = createCPUImageHandle("mask", imageHandle.width, imageHandle.height)

    if (!imageHandle.isGPU && !maskHandle.isGPU) {
        const { width, height } = imageHandle

        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const i = (y * width + x) * 4

                const maskR = maskHandle.data[i]
                const maskG = maskHandle.data[i + 1]
                const maskB = maskHandle.data[i + 2]
                const maskA = maskHandle.data[i + 3]
                let luminance = computeLuminance(maskR, maskG, maskB) / 255

                luminance *= maskA / 255

                if (invert) {
                    luminance = 1 - luminance
                }

                handle.data[i] = imageHandle.data[i]
                handle.data[i + 1] = imageHandle.data[i + 1]
                handle.data[i + 2] = imageHandle.data[i + 2]
                handle.data[i + 3] = Math.floor(imageHandle.data[i + 3] * luminance)
            }
        }
    }

    return [{ portId: "out-image", output: { type: "image", handle } }]
}
