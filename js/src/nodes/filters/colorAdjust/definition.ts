// Brightness/Contrast (type id stays "colorAdjust"). Hue + saturation
// duplicated HSL Adjust, so they live on, still FUNCTIONAL, in a collapsed
// group: saved docs render the same. They are not animatable (aligned drive
// ports cannot live in a collapsed group); drive hue/sat on HSL Adjust.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { ColorAdjustParams } from "../../../node-types"
import { createCPUImageHandle, createGPUImageHandle, cloneHandle } from "../../imageHandles"
import { rgbToHsl, hslToRgb } from "../../../utils"
import type { HSL, RGB } from "../../../utils"
import { waitingFor } from "../../_waiting"

export const colorAdjustNode: NodeDefinition<"colorAdjust"> = {
    type: "colorAdjust",
    displayName: "Brightness/Contrast",
    description: "Adjusts brightness and contrast. For hue and saturation, use HSL Adjust",
    category: "FILTERS",
    family: "adjustments",
    capabilities: { followsInput: true },
    // Reads only its own pixel: a tiling input stays tiling (keepsTiles).
    keepsTiles: true,
    searchAliases: ["color adjust", "hue", "saturation"],

    ports: {
        inputs: [{ id: "in-image", name: "Image", type: "image" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        brightness: {
            animatable: true,
            type: "slider",
            label: "Brightness",
            description: "Brightness adjustment (-1 to 1)",
            default: 0,
            min: -1,
            max: 1,
            step: 0.01,
        },
        contrast: {
            animatable: true,
            type: "slider",
            label: "Contrast",
            description: "Contrast multiplier (0 to 2)",
            default: 1,
            min: 0,
            max: 2,
            step: 0.01,
        },
        saturation: {
            type: "slider",
            label: "Saturation",
            description: "Saturation multiplier (0 to 2). Prefer HSL Adjust for hue/saturation work.",
            default: 1,
            min: 0,
            max: 2,
            step: 0.01,
            group: "Legacy",
        },
        hue: {
            type: "slider",
            label: "Hue",
            description: "Hue rotation in degrees (-180 to 180). Prefer HSL Adjust for hue/saturation work.",
            default: 0,
            min: -180,
            max: 180,
            step: 1,
            group: "Legacy",
        },
    },

    parameterGroups: {
        Legacy: { collapsed: true },
    },

    getDefaultParams(): ColorAdjustParams {
        return {
            brightness: 0,
            contrast: 1,
            saturation: 1,
            hue: 0,
        }
    },

    async execute(
        params: ColorAdjustParams,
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
        const brightness = params.brightness ?? 0
        const contrast = params.contrast ?? 1
        const saturation = params.saturation ?? 1
        const hue = params.hue ?? 0

        if (context.gpu && inputHandle.isGPU && inputHandle.textureId) {
            const textureId = context.gpu.applyColorAdjust(
                inputHandle.textureId, brightness, contrast, saturation, hue
            )

            if (textureId && textureId.length > 0) {
                const handle = createGPUImageHandle("colorAdj", textureId, inputHandle.width, inputHandle.height)
                return [{ portId: "out-image", output: { type: "image", handle } }]
            }
            // Fall through to CPU if the GPU failed.
        }

        // CPU fallback needs a CPU input handle.
        if (inputHandle.isGPU) {
            return [{ portId: "out-image", output: { type: "error", message: "ColorAdjust: GPU input but GPU path unavailable" } }]
        }

        const handle = cloneHandle("colorAdj", inputHandle)
        const hsl: HSL = { h: 0, s: 0, l: 0 }
        const rgb: RGB = { r: 0, g: 0, b: 0 }

        // The GPU kernel's model (brightness add, contrast around 0.5, then HSL hue
        // shift + saturation scale), not bit-exact.
        for (let i = 0; i < handle.data.length; i += 4) {
            let r = handle.data[i] / 255
            let g = handle.data[i + 1] / 255
            let b = handle.data[i + 2] / 255

            r = (r + brightness - 0.5) * contrast + 0.5
            g = (g + brightness - 0.5) * contrast + 0.5
            b = (b + brightness - 0.5) * contrast + 0.5

            r = Math.max(0, Math.min(1, r))
            g = Math.max(0, Math.min(1, g))
            b = Math.max(0, Math.min(1, b))

            rgbToHsl(r, g, b, hsl)
            // Any number of turns (#1199), as the kernel's fract.
            let hh = hsl.h + hue / 360
            hh -= Math.floor(hh)
            const ss = Math.max(0, Math.min(1, hsl.s * saturation))
            hslToRgb(hh, ss, hsl.l, rgb)

            handle.data[i] = Math.max(0, Math.min(255, Math.round(rgb.r * 255)))
            handle.data[i + 1] = Math.max(0, Math.min(255, Math.round(rgb.g * 255)))
            handle.data[i + 2] = Math.max(0, Math.min(255, Math.round(rgb.b * 255)))
        }

        return [{ portId: "out-image", output: { type: "image", handle } }]
    },
}
