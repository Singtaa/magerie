// Colour balance in shadows, midtones and highlights independently.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { ColorBalanceParams } from "../../../node-types"
import { cloneHandle, createGPUImageHandle } from "../../imageHandles"
import { defineFilterKernel } from "../../_kernel"
import { waitingFor } from "../../_waiting"

export const COLOR_BALANCE_KERNEL = defineFilterKernel({
    name: "colorBalance",
    prelude: `
float3 unpackRGB(float packed) {
    int ip = int(packed);
    float r = float((ip >> 16) & 0xFF) / 255.0 * 2.0 - 1.0;
    float g = float((ip >> 8) & 0xFF) / 255.0 * 2.0 - 1.0;
    float b = float(ip & 0xFF) / 255.0 * 2.0 - 1.0;
    return float3(r, g, b);
}`,
    body: `
    float3 shadow = unpackRGB(params.x);
    float3 midtone = unpackRGB(params.y);
    float3 highlight = unpackRGB(params.z);
    float preserveLum = params.w;

    float4 color = READ_INPUT(gid);
    float L = dot(color.rgb, float3(0.2126, 0.7152, 0.0722));

    float shadows = saturate(1.0 - L * 2.0);
    float highlights = saturate(L * 2.0 - 1.0);
    float midtones = 1.0 - shadows - highlights;

    float3 adjust = shadow * shadows + midtone * midtones + highlight * highlights;
    float3 result = saturate(color.rgb + adjust);

    if (preserveLum > 0.5) {
        float newL = dot(result, float3(0.2126, 0.7152, 0.0722));
        if (newL > 0.001) {
            result *= L / newL;
            result = saturate(result);
        }
    }

    WRITE_OUTPUT(float4(result, color.a));`,
})

function packRGB(r: number, g: number, b: number): number {
    const ri = Math.round((r + 1) * 0.5 * 255)
    const gi = Math.round((g + 1) * 0.5 * 255)
    const bi = Math.round((b + 1) * 0.5 * 255)
    return ri * 65536 + gi * 256 + bi
}

export const colorBalanceNode: NodeDefinition<"colorBalance"> = {
    type: "colorBalance",
    displayName: "Color Balance",
    description: "Shifts the colors of the shadows, midtones and highlights separately",
    category: "FILTERS",
    family: "adjustments",
    capabilities: { followsInput: true },
    // Reads only its own pixel: a tiling input stays tiling (keepsTiles).
    keepsTiles: true,

    ports: {
        inputs: [{ id: "in-image", name: "Image", type: "image" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        shadowR: {
            type: "slider",
            label: "Cyan / Red",
            description: "Shadows: Cyan ↔ Red",
            default: 0,
            min: -1,
            max: 1,
            step: 0.01,
            group: "Shadows",
        },
        shadowG: {
            type: "slider",
            label: "Magenta / Green",
            description: "Shadows: Magenta ↔ Green",
            default: 0,
            min: -1,
            max: 1,
            step: 0.01,
            group: "Shadows",
        },
        shadowB: {
            type: "slider",
            label: "Yellow / Blue",
            description: "Shadows: Yellow ↔ Blue",
            default: 0,
            min: -1,
            max: 1,
            step: 0.01,
            group: "Shadows",
        },
        midtoneR: {
            type: "slider",
            label: "Cyan / Red",
            description: "Midtones: Cyan ↔ Red",
            default: 0,
            min: -1,
            max: 1,
            step: 0.01,
            group: "Midtones",
        },
        midtoneG: {
            type: "slider",
            label: "Magenta / Green",
            description: "Midtones: Magenta ↔ Green",
            default: 0,
            min: -1,
            max: 1,
            step: 0.01,
            group: "Midtones",
        },
        midtoneB: {
            type: "slider",
            label: "Yellow / Blue",
            description: "Midtones: Yellow ↔ Blue",
            default: 0,
            min: -1,
            max: 1,
            step: 0.01,
            group: "Midtones",
        },
        highlightR: {
            type: "slider",
            label: "Cyan / Red",
            description: "Highlights: Cyan ↔ Red",
            default: 0,
            min: -1,
            max: 1,
            step: 0.01,
            group: "Highlights",
        },
        highlightG: {
            type: "slider",
            label: "Magenta / Green",
            description: "Highlights: Magenta ↔ Green",
            default: 0,
            min: -1,
            max: 1,
            step: 0.01,
            group: "Highlights",
        },
        highlightB: {
            type: "slider",
            label: "Yellow / Blue",
            description: "Highlights: Yellow ↔ Blue",
            default: 0,
            min: -1,
            max: 1,
            step: 0.01,
            group: "Highlights",
        },
        preserveLuminosity: {
            type: "checkbox",
            label: "Preserve Luminosity",
            description: "Preserve original luminosity after color shifts",
            default: true,
            group: "Options",
        },
    },

    getDefaultParams(): ColorBalanceParams {
        return {
            shadowR: 0,
            shadowG: 0,
            shadowB: 0,
            midtoneR: 0,
            midtoneG: 0,
            midtoneB: 0,
            highlightR: 0,
            highlightG: 0,
            highlightB: 0,
            preserveLuminosity: true,
        }
    },

    async execute(
        params: ColorBalanceParams,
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
        const shadowR = params.shadowR ?? 0
        const shadowG = params.shadowG ?? 0
        const shadowB = params.shadowB ?? 0
        const midtoneR = params.midtoneR ?? 0
        const midtoneG = params.midtoneG ?? 0
        const midtoneB = params.midtoneB ?? 0
        const highlightR = params.highlightR ?? 0
        const highlightG = params.highlightG ?? 0
        const highlightB = params.highlightB ?? 0
        const preserveLuminosity = params.preserveLuminosity ?? true

        if (context.gpu && inputHandle.isGPU && inputHandle.textureId) {
            const result = context.gpu.compileAndRunShader(
                COLOR_BALANCE_KERNEL.forPlatform(),
                inputHandle.textureId,
                inputHandle.width,
                inputHandle.height,
                packRGB(shadowR, shadowG, shadowB),
                packRGB(midtoneR, midtoneG, midtoneB),
                packRGB(highlightR, highlightG, highlightB),
                preserveLuminosity ? 1.0 : 0.0
            )

            if (result && result.textureId && result.textureId.length > 0) {
                const handle = createGPUImageHandle("colorBalance", result.textureId, inputHandle.width, inputHandle.height)
                return [{ portId: "out-image", output: { type: "image", handle } }]
            }
        }

        if (inputHandle.isGPU) {
            return [{ portId: "out-image", output: { type: "error", message: "ColorBalance: GPU input but GPU path unavailable" } }]
        }
        const handle = cloneHandle("colorBalance", inputHandle)

        {
            for (let i = 0; i < handle.data.length; i += 4) {
                let r = handle.data[i] / 255
                let g = handle.data[i + 1] / 255
                let b = handle.data[i + 2] / 255

                // Rec. 709 luminance.
                const L = 0.2126 * r + 0.7152 * g + 0.0722 * b

                const shadows = Math.max(0, Math.min(1, 1 - L * 2))
                const highlights = Math.max(0, Math.min(1, L * 2 - 1))
                const midtones = 1 - shadows - highlights

                const adjustR = shadowR * shadows + midtoneR * midtones + highlightR * highlights
                const adjustG = shadowG * shadows + midtoneG * midtones + highlightG * highlights
                const adjustB = shadowB * shadows + midtoneB * midtones + highlightB * highlights

                let newR = Math.max(0, Math.min(1, r + adjustR))
                let newG = Math.max(0, Math.min(1, g + adjustG))
                let newB = Math.max(0, Math.min(1, b + adjustB))

                // Preserve luminosity: rescale RGB to the original luminance.
                if (preserveLuminosity) {
                    const newL = 0.2126 * newR + 0.7152 * newG + 0.0722 * newB
                    if (newL > 0.001) {
                        const ratio = L / newL
                        newR = Math.max(0, Math.min(1, newR * ratio))
                        newG = Math.max(0, Math.min(1, newG * ratio))
                        newB = Math.max(0, Math.min(1, newB * ratio))
                    }
                }

                handle.data[i] = Math.floor(newR * 255)
                handle.data[i + 1] = Math.floor(newG * 255)
                handle.data[i + 2] = Math.floor(newB * 255)
            }
        }

        return [{ portId: "out-image", output: { type: "image", handle } }]
    },
}
