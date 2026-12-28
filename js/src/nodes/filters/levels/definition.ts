// Input/output black and white points with gamma.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { LevelsParams } from "../../../node-types"
import { createGPUImageHandle, cloneHandle } from "../../imageHandles"
import { waitingFor } from "../../_waiting"

export const levelsNode: NodeDefinition<"levels"> = {
    type: "levels",
    displayName: "Levels",
    description: "Sets the black point, white point and midtones, as in Photoshop's Levels",
    category: "FILTERS",
    family: "adjustments",
    // Reads only its own pixel: a tiling input stays tiling (keepsTiles).
    keepsTiles: true,
    // Cross-aliased so either search term finds both siblings.
    searchAliases: ["histogram range"],

    // The body draws the input luma histogram above the sliders with draggable
    // black/gamma/white handles: executor -> instance state "histogram" ->
    // HistogramStrip; handle drags write the mapped params.
    capabilities: {
        followsInput: true,
        inputHistogram: true,
        histogramHandles: { black: "inputBlack", gamma: "gamma", white: "inputWhite" },
    },

    ports: {
        inputs: [{ id: "in-image", name: "Image", type: "image" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        inputBlack: {
            animatable: true,
            type: "slider",
            label: "Input Black",
            description: "Everything this dark or darker becomes black. Raise it to deepen shadows and add contrast.",
            display: "percent",
            default: 0,
            min: 0,
            max: 1,
            step: 0.01,
        },
        inputWhite: {
            animatable: true,
            type: "slider",
            label: "Input White",
            description: "Everything this bright or brighter becomes white. Lower it to brighten the image and add contrast.",
            display: "percent",
            default: 1,
            min: 0,
            max: 1,
            step: 0.01,
        },
        gamma: {
            animatable: true,
            type: "slider",
            label: "Gamma",
            description: "Brightens or darkens the midtones without touching black and white. Below 1 darkens, above 1 brightens.",
            default: 1,
            min: 0.1,
            max: 10,
            step: 0.01,
        },
        outputBlack: {
            animatable: true,
            type: "slider",
            label: "Output Black",
            description: "The darkest the result can get. Raise it to lift the blacks to grey.",
            display: "percent",
            default: 0,
            min: 0,
            max: 1,
            step: 0.01,
        },
        outputWhite: {
            animatable: true,
            type: "slider",
            label: "Output White",
            description: "The brightest the result can get. Lower it to dim the whites.",
            display: "percent",
            default: 1,
            min: 0,
            max: 1,
            step: 0.01,
        },
    },

    getDefaultParams(): LevelsParams {
        return {
            inputBlack: 0,
            inputWhite: 1,
            gamma: 1,
            outputBlack: 0,
            outputWhite: 1,
        }
    },

    async execute(
        params: LevelsParams,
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
        const inputBlack = params.inputBlack ?? 0
        const inputWhite = params.inputWhite ?? 1
        const gamma = params.gamma ?? 1
        const outputBlack = params.outputBlack ?? 0
        const outputWhite = params.outputWhite ?? 1

        // Production never runs this: levels has a native executor
        // (ExecutorRegistry.cpp), so the histogram publish lives in
        // NativePipelineEngine.maybePublishInputHistogram, not here.
        if (context.gpu && inputHandle.isGPU && inputHandle.textureId) {
            const textureId = context.gpu.applyLevels(
                inputHandle.textureId, inputBlack, inputWhite, gamma, outputBlack, outputWhite
            )

            if (textureId && textureId.length > 0) {
                const handle = createGPUImageHandle("levels", textureId, inputHandle.width, inputHandle.height)
                return [{ portId: "out-image", output: { type: "image", handle } }]
            }
            // Fall through to CPU if the GPU failed.
        }

        // CPU fallback
        if (inputHandle.isGPU) {
            return [{ portId: "out-image", output: { type: "error", message: "Levels: GPU input but GPU path unavailable" } }]
        }
        const handle = cloneHandle("levels", inputHandle)

        {
            const inputRange = inputWhite - inputBlack
            const outputRange = outputWhite - outputBlack
            const invGamma = 1.0 / gamma

            for (let i = 0; i < handle.data.length; i += 4) {
                // RGB only, not alpha.
                for (let c = 0; c < 3; c++) {
                    let value = handle.data[i + c] / 255

                    if (inputRange > 0.001) {
                        value = (value - inputBlack) / inputRange
                    } else {
                        value = value > inputBlack ? 1 : 0
                    }
                    value = Math.max(0, Math.min(1, value))

                    value = Math.pow(value, invGamma)

                    value = outputBlack + value * outputRange
                    value = Math.max(0, Math.min(1, value))

                    handle.data[i + c] = Math.floor(value * 255)
                }
            }
        }

        return [{ portId: "out-image", output: { type: "image", handle } }]
    },
}
