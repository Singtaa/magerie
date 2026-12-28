// Colour negative.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { InvertParams } from "../../../node-types"
import { cloneHandle, createGPUImageHandle } from "../../imageHandles"
import { waitingFor } from "../../_waiting"

// Shared with magerie.ops.invert.
export const INVERT_CHANNEL_MAP: Record<string, number> = { rgb: 0, r: 1, g: 2, b: 3 }

export const invertNode: NodeDefinition<"invert"> = {
    type: "invert",
    displayName: "Invert",
    searchAliases: ["negative"],
    description: "Inverts the colors to make a negative",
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
        channels: {
            type: "select",
            label: "Channels",
            description: "Which color channels to invert",
            default: "rgb",
            options: [
                { label: "RGB", value: "rgb" },
                { label: "Red", value: "r" },
                { label: "Green", value: "g" },
                { label: "Blue", value: "b" },
            ],
        },
    },

    getDefaultParams(): InvertParams {
        return {
            channels: "rgb",
        }
    },

    async execute(
        params: InvertParams,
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
        const channels = params.channels ?? "rgb"

        if (context.gpu && inputHandle.isGPU && inputHandle.textureId) {
            const textureId = context.gpu.applyInvert(
                inputHandle.textureId,
                INVERT_CHANNEL_MAP[channels] ?? 0
            )
            if (textureId && textureId.length > 0) {
                const handle = createGPUImageHandle("invert", textureId, inputHandle.width, inputHandle.height)
                return [{ portId: "out-image", output: { type: "image", handle } }]
            }
        }

        // CPU fallback needs a CPU input handle.
        if (inputHandle.isGPU) {
            return [{ portId: "out-image", output: { type: "error", message: "Invert: GPU input but GPU path unavailable" } }]
        }

        const handle = cloneHandle("invert", inputHandle)

        const invertR = channels === "rgb" || channels === "r"
        const invertG = channels === "rgb" || channels === "g"
        const invertB = channels === "rgb" || channels === "b"

        for (let i = 0; i < handle.data.length; i += 4) {
            if (invertR) handle.data[i] = 255 - handle.data[i]
            if (invertG) handle.data[i + 1] = 255 - handle.data[i + 1]
            if (invertB) handle.data[i + 2] = 255 - handle.data[i + 2]
        }

        return [{ portId: "out-image", output: { type: "image", handle } }]
    },
}
