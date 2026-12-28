import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { ThresholdParams } from "../../../node-types"
import { cloneHandle, createGPUImageHandle } from "../../imageHandles"
import { computeLuminance } from "../../colorUtils"
import { waitingFor } from "../../_waiting"

export const thresholdNode: NodeDefinition<"threshold"> = {
    type: "threshold",
    displayName: "Threshold",
    description: "Turns the image into pure black and white at a brightness cutoff",
    category: "FILTERS",
    family: "adjustments",
    // Reads only its own pixel: a tiling input stays tiling (keepsTiles).
    keepsTiles: true,
    // Kept apart from Histogram Scan; either search term finds both.
    searchAliases: ["histogram scan"],

    // A cut point means nothing without the tones behind it. The black handle
    // IS the threshold (both 0..1 on the same axis).
    capabilities: {
        followsInput: true,
        inputHistogram: true,
        histogramHandles: { black: "threshold" },
    },

    ports: {
        inputs: [{ id: "in-image", name: "Image", type: "image" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        threshold: {
            animatable: true,
            type: "slider",
            label: "Threshold",
            description: "Brightness cutoff (0-1)",
            default: 0.5,
            min: 0,
            max: 1,
            step: 0.01,
        },
        smooth: {
            type: "checkbox",
            label: "Smooth",
            description: "Enable anti-aliased transition",
            default: false,
        },
        smoothness: {
            type: "slider",
            label: "Smoothness",
            description: "Width of smooth transition zone",
            default: 0.02,
            min: 0,
            max: 0.2,
            step: 0.001,
            visibleWhen: { param: "smooth", values: [true] },
        },
    },

    getDefaultParams(): ThresholdParams {
        return {
            threshold: 0.5,
            smooth: false,
            smoothness: 0.02,
        }
    },

    async execute(
        params: ThresholdParams,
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
        const threshold = params.threshold ?? 0.5
        const smooth = params.smooth ?? false
        const smoothness = smooth ? (params.smoothness ?? 0.02) : 0

        if (context.gpu && inputHandle.isGPU && inputHandle.textureId) {
            const textureId = context.gpu.applyThreshold(
                inputHandle.textureId,
                threshold,
                smoothness
            )
            if (textureId && textureId.length > 0) {
                const handle = createGPUImageHandle("threshold", textureId, inputHandle.width, inputHandle.height)
                return [{ portId: "out-image", output: { type: "image", handle } }]
            }
        }

        if (inputHandle.isGPU) {
            return [{ portId: "out-image", output: { type: "error", message: "Threshold: GPU input but GPU path unavailable" } }]
        }
        const handle = cloneHandle("threshold", inputHandle)

        {
            for (let i = 0; i < handle.data.length; i += 4) {
                const r = handle.data[i]
                const g = handle.data[i + 1]
                const b = handle.data[i + 2]

                const luminance = computeLuminance(r, g, b) / 255

                let value: number
                if (smoothness > 0) {
                    const edge0 = threshold - smoothness
                    const edge1 = threshold + smoothness
                    const t = Math.max(0, Math.min(1, (luminance - edge0) / (edge1 - edge0)))
                    value = t * t * (3 - 2 * t)
                } else {
                    value = luminance >= threshold ? 1 : 0
                }

                const pixelValue = Math.floor(value * 255)
                handle.data[i] = pixelValue
                handle.data[i + 1] = pixelValue
                handle.data[i + 2] = pixelValue
            }
        }

        return [{ portId: "out-image", output: { type: "image", handle } }]
    },
}
