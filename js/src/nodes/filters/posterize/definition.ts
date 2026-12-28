// Reduces the colour levels per channel.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { PosterizeParams } from "../../../node-types"
import { cloneHandle, createGPUImageHandle } from "../../imageHandles"
import { defineFilterKernel } from "../../_kernel"
import { waitingFor } from "../../_waiting"

export const POSTERIZE_KERNEL = defineFilterKernel({
    name: "posterize",
    body: `
    float levels = params.x;
    float4 color = READ_INPUT(gid);
    float levelsM1 = levels - 1.0;
    color.rgb = round(color.rgb * levelsM1) / levelsM1;
    WRITE_OUTPUT(color);`,
})

export const posterizeNode: NodeDefinition<"posterize"> = {
    type: "posterize",
    displayName: "Posterize",
    searchAliases: ["reduce colors"],
    description: "Reduces the number of tones per color, for flat poster colors",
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
        levels: {
            animatable: true,
            type: "slider",
            label: "Levels",
            description: "Number of color levels per channel",
            default: 4,
            min: 2,
            max: 32,
            step: 1,
        },
    },

    getDefaultParams(): PosterizeParams {
        return {
            levels: 4,
        }
    },

    async execute(
        params: PosterizeParams,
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
        const levels = params.levels ?? 4

        if (context.gpu && context.gpu.compileAndRunShader && inputHandle.isGPU && inputHandle.textureId) {
            const result = context.gpu.compileAndRunShader(
                POSTERIZE_KERNEL.forPlatform(), inputHandle.textureId,
                inputHandle.width, inputHandle.height,
                levels, 0, 0, 0
            )
            if (result && result.textureId && result.textureId.length > 0) {
                const handle = createGPUImageHandle("posterize", result.textureId, inputHandle.width, inputHandle.height)
                return [{ portId: "out-image", output: { type: "image", handle } }]
            }
            // GPU failed: fall through to CPU.
        }

        if (inputHandle.isGPU) {
            return [{ portId: "out-image", output: { type: "error", message: "Posterize: GPU input but GPU path unavailable" } }]
        }

        const handle = cloneHandle("posterize", inputHandle)

        for (let i = 0; i < handle.data.length; i += 4) {
            // Alpha unchanged.
            for (let c = 0; c < 3; c++) {
                const value = handle.data[i + c] / 255
                const quantized = Math.round(value * (levels - 1)) / (levels - 1)
                handle.data[i + c] = Math.round(quantized * 255)
            }
        }

        return [{ portId: "out-image", output: { type: "image", handle } }]
    },
}
