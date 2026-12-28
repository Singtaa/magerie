import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext, ImageHandle } from "../../../pipeline"
import type { BlendParams } from "../../../node-types"
import { createCPUImageHandle, createGPUImageHandle, cloneHandle } from "../../imageHandles"
import { BLEND_MODE_MAP, blendChannel } from "../blendUtils"
import { fitInputs } from "../../_mixSize"
import { waitingFor } from "../../_waiting"

/** A picture whose brightness weighs the blend per pixel, times the dial. */
const MASK_IN = "in-mask"

/** blendTexturesMasked's mode that reads the mask's luma, not its alpha. */
const MASK_BY_LUMA = 2

export const blendNode: NodeDefinition<"blend"> = {
    type: "blend",
    displayName: "Blend",
    searchAliases: ["mix", "combine", "overlay", "multiply", "screen"],
    description: "Mixes two images with a blend mode, like layer modes in Photoshop",
    category: "BLEND",
    capabilities: { followsInput: true },
    // Reads only its own pixel: a tiling input stays tiling (keepsTiles).
    keepsTiles: true,

    ports: {
        inputs: [
            { id: "in-a", name: "A", type: "image" },
            { id: "in-b", name: "B", type: "image" },
            // Opacity per pixel: white blends fully, black keeps A.
            { id: "in-mask", name: "Mask", type: "image" },
        ],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        mode: {
            type: "select",
            label: "Mode",
            description: "How B combines with A. Multiply darkens (great for grain and shadows), Screen lightens (glows, sprays), Overlay adds contrast; the rest are the Photoshop set.",
            default: "normal",
            options: [
                { label: "Normal", value: "normal" },
                { label: "Multiply", value: "multiply" },
                { label: "Screen", value: "screen" },
                { label: "Overlay", value: "overlay" },
                { label: "Soft Light", value: "softLight" },
                { label: "Hard Light", value: "hardLight" },
                { label: "Add", value: "add" },
                { label: "Darken", value: "darken" },
                { label: "Lighten", value: "lighten" },
                { label: "Color Dodge", value: "colorDodge" },
                { label: "Color Burn", value: "colorBurn" },
                { label: "Linear Burn", value: "linearBurn" },
                { label: "Vivid Light", value: "vividLight" },
                { label: "Linear Light", value: "linearLight" },
                { label: "Pin Light", value: "pinLight" },
                { label: "Difference", value: "difference" },
                { label: "Exclusion", value: "exclusion" },
                { label: "Subtract", value: "subtract" },
                { label: "Hue", value: "hue" },
                { label: "Saturation", value: "saturation" },
                { label: "Color", value: "color" },
                { label: "Luminosity", value: "luminosity" },
            ],
        },
        opacity: {
            type: "slider",
            label: "Opacity",
            description: "How strongly B shows through. 0 is A alone; 100% is the full blend. A picture wired to Mask sets it per pixel (white full, black A alone), times this.",
            display: "percent",
            default: 1,
            min: 0,
            max: 1,
            step: 0.01,
            // A progress-driven Blend is the standard custom transition.
            animatable: true,
        },
    },

    getDefaultParams(): BlendParams {
        return {
            mode: "normal",
            opacity: 1,
        }
    },

    async execute(
        params: BlendParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        const inputA = context.getInput("in-a")
        const inputB = context.getInput("in-b")

        if ((!inputA || inputA.type !== "image") &&
            (!inputB || inputB.type !== "image")) {
            return waitingFor(["in-a", "in-b"])
        }

        if (context.isCancelled()) {
            return [{ portId: "out-image", output: { type: "empty" } }]
        }

        // One input: an identity blend makes an OWNED copy. Returning the
        // upstream texture would be freed under it on eviction.
        if (!inputA || inputA.type !== "image") {
            const imgB = inputB as Extract<typeof inputB, { type: "image" }>
            const handleB = imgB.handle
            if (context.gpu && handleB.isGPU) {
                const textureId = context.gpu.blendTextures(
                    handleB.textureId, handleB.textureId, 0, 0
                )
                if (textureId && textureId.length > 0) {
                    const handle = createGPUImageHandle("blend", textureId, handleB.width, handleB.height)
                    return [{ portId: "out-image", output: { type: "image", handle } }]
                }
            }
            if (!handleB.isGPU) {
                const handle = cloneHandle("blend", handleB)
                return [{ portId: "out-image", output: { type: "image", handle } }]
            }
            return [{ portId: "out-image", output: { type: "empty" } }]
        }
        if (!inputB || inputB.type !== "image") {
            const handleA = inputA.handle
            if (context.gpu && handleA.isGPU) {
                const textureId = context.gpu.blendTextures(
                    handleA.textureId, handleA.textureId, 0, 0
                )
                if (textureId && textureId.length > 0) {
                    const handle = createGPUImageHandle("blend", textureId, handleA.width, handleA.height)
                    return [{ portId: "out-image", output: { type: "image", handle } }]
                }
            }
            if (!handleA.isGPU) {
                const handle = cloneHandle("blend", handleA)
                return [{ portId: "out-image", output: { type: "image", handle } }]
            }
            return [{ portId: "out-image", output: { type: "empty" } }]
        }

        const maskIn = context.getInput(MASK_IN)
        const mask = maskIn?.type === "image" ? maskIn.handle : null
        const fit = fitInputs(mask ? [inputA.handle, inputB.handle, mask] : [inputA.handle, inputB.handle], context.gpu)!
        try {
            return blendFitted(fit.handles[0]!, fit.handles[1]!, fit.handles[2] ?? null, fit.width, fit.height, params, context)
        } finally {
            fit.release()
        }
    },
}

function blendFitted(
    handleA: ImageHandle,
    handleB: ImageHandle,
    mask: ImageHandle | null,
    width: number,
    height: number,
    params: BlendParams,
    context: ExecutionContext,
): PortOutput[] {
    const mode = params.mode ?? "normal"
    const opacity = params.opacity ?? 1
    const blendModeNum = BLEND_MODE_MAP[mode] ?? 0

    if (context.gpu && handleA.isGPU && handleB.isGPU && (!mask || mask.isGPU)) {
        const textureId = mask?.isGPU
            ? context.gpu.blendTexturesMasked(handleA.textureId, handleB.textureId, mask.textureId, blendModeNum, opacity, MASK_BY_LUMA)
            : context.gpu.blendTextures(handleA.textureId, handleB.textureId, blendModeNum, opacity)

        if (textureId && textureId.length > 0) {
            const handle = createGPUImageHandle("blend", textureId, width, height)
            return [{ portId: "out-image", output: { type: "image", handle } }]
        }
    }

    const handle = createCPUImageHandle("blend", width, height)

    if (!handleA.isGPU && !handleB.isGPU && (!mask || !mask.isGPU)) {
        const dataA = handleA.data
        const dataB = handleB.data
        const dataM = mask && !mask.isGPU ? mask.data : null

        for (let i = 0; i < handle.data.length; i += 4) {
            const weight = dataM
                ? opacity * (0.299 * dataM[i] + 0.587 * dataM[i + 1] + 0.114 * dataM[i + 2]) / 255
                : opacity
            const blendedR = blendChannel(dataA[i], dataB[i], mode)
            const blendedG = blendChannel(dataA[i + 1], dataB[i + 1], mode)
            const blendedB = blendChannel(dataA[i + 2], dataB[i + 2], mode)

            handle.data[i] = Math.floor(dataA[i] + (blendedR - dataA[i]) * weight)
            handle.data[i + 1] = Math.floor(dataA[i + 1] + (blendedG - dataA[i + 1]) * weight)
            handle.data[i + 2] = Math.floor(dataA[i + 2] + (blendedB - dataA[i + 2]) * weight)
            handle.data[i + 3] = Math.max(dataA[i + 3], dataB[i + 3])
        }
    }

    return [{ portId: "out-image", output: { type: "image", handle } }]
}
