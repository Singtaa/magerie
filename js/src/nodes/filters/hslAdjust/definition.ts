import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { HslAdjustParams } from "../../../node-types"
import { createGPUImageHandle, cloneHandle } from "../../imageHandles"
import { waitingFor } from "../../_waiting"

export const hslAdjustNode: NodeDefinition<"hslAdjust"> = {
    type: "hslAdjust",
    displayName: "HSL Adjust",
    searchAliases: ["hue", "saturation", "lightness"],
    description: "Adjusts hue, saturation and lightness, for every color or just one",
    category: "FILTERS",
    family: "adjustments",
    // Reads only its own pixel: a tiling input stays tiling (keepsTiles).
    keepsTiles: true,

    // A hue spectrum with center/range handles above the targeting sliders
    // (Photoshop's Hue/Saturation), so those numbers have context.
    capabilities: {
        followsInput: true,
        hueBand: { hue: "targetHue", range: "targetRange", falloff: "targetFalloff" },
    },

    ports: {
        inputs: [{ id: "in-image", name: "Image", type: "image" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        hue: {
            animatable: true,
            type: "slider",
            label: "Hue",
            description: "Hue rotation in degrees (-180 to 180)",
            default: 0,
            min: -180,
            max: 180,
            step: 1,
        },
        saturation: {
            animatable: true,
            type: "slider",
            label: "Saturation",
            description: "Saturation adjustment (-1 to 1, negative desaturates)",
            default: 0,
            min: -1,
            max: 1,
            step: 0.01,
        },
        lightness: {
            animatable: true,
            type: "slider",
            label: "Lightness",
            description: "Lightness adjustment (-1 to 1)",
            default: 0,
            min: -1,
            max: 1,
            step: 0.01,
        },
        targetHue: {
            type: "slider",
            label: "Target Hue",
            description: "Center of targeted hue range (0-360 degrees)",
            default: 0,
            min: 0,
            max: 360,
            step: 1,
        },
        targetRange: {
            type: "slider",
            label: "Target Range",
            description: "Degrees either side of the target hue (180 = all hues)",
            default: 180,
            min: 0,
            max: 180,
            step: 1,
        },
        targetFalloff: {
            type: "slider",
            label: "Target Falloff",
            description: "Edge softness of hue range (0-1)",
            default: 0.5,
            min: 0,
            max: 1,
            step: 0.01,
        },
    },

    getDefaultParams(): HslAdjustParams {
        return {
            hue: 0,
            saturation: 0,
            lightness: 0,
            targetHue: 0,
            targetRange: 180,
            targetFalloff: 0.5,
        }
    },

    async execute(
        params: HslAdjustParams,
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
        const hueShift = params.hue ?? 0
        const satAdj = params.saturation ?? 0
        const lightAdj = params.lightness ?? 0
        const targetHue = params.targetHue ?? 0
        const targetRange = params.targetRange ?? 180
        const targetFalloff = params.targetFalloff ?? 0.5

        // No adjustment: an owned copy.
        if (hueShift === 0 && satAdj === 0 && lightAdj === 0) {
            if (context.gpu && inputHandle.isGPU && inputHandle.textureId) {
                const textureId = context.gpu.blendTextures(
                    inputHandle.textureId, inputHandle.textureId, 0, 0
                )
                if (textureId && textureId.length > 0) {
                    const handle = createGPUImageHandle("hslAdj", textureId, inputHandle.width, inputHandle.height)
                    return [{ portId: "out-image", output: { type: "image", handle } }]
                }
            }
            if (inputHandle.isGPU) {
                return [{ portId: "out-image", output: { type: "error", message: "HSLAdjust: GPU input but GPU path unavailable" } }]
            }
            const handle = cloneHandle("hslAdj", inputHandle)
            return [{ portId: "out-image", output: { type: "image", handle } }]
        }

        if (context.gpu && inputHandle.isGPU && inputHandle.textureId) {
            const textureId = context.gpu.applyHSLAdjust(
                inputHandle.textureId,
                hueShift, satAdj, lightAdj,
                targetHue, targetRange, targetFalloff
            )
            if (textureId && textureId.length > 0) {
                const handle = createGPUImageHandle("hslAdj", textureId, inputHandle.width, inputHandle.height)
                return [{ portId: "out-image", output: { type: "image", handle } }]
            }
        }

        return [{
            portId: "out-image",
            output: { type: "error", message: "GPU unavailable for HSL processing" },
        }]
    },
}
