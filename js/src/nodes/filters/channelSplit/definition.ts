// Splits R, G, B, A into separate grayscale images.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { ChannelSplitParams } from "../../../node-types"
import { createGPUImageHandle } from "../../imageHandles"
import { waitingFor } from "../../_waiting"

export const channelSplitNode: NodeDefinition<"channelSplit"> = {
    type: "channelSplit",
    displayName: "Channel Split",
    description: "Splits an image into its red, green, blue and alpha channels",
    category: "FILTERS",
    family: "channels",
    capabilities: { followsInput: true },
    // Reads only its own pixel: a tiling input stays tiling (keepsTiles).
    keepsTiles: true,

    ports: {
        inputs: [{ id: "in-image", name: "Image", type: "image" }],
        outputs: [
            { id: "out-r", name: "R", type: "image" },
            { id: "out-g", name: "G", type: "image" },
            { id: "out-b", name: "B", type: "image" },
            { id: "out-a", name: "A", type: "image" },
        ],
    },

    parameters: {},

    getDefaultParams(): ChannelSplitParams {
        return {}
    },

    async execute(
        _params: ChannelSplitParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        const input = context.getInput("in-image")

        if (!input || input.type !== "image") {
            return waitingFor("in-image", ["out-r", "out-g", "out-b", "out-a"])
        }

        if (context.isCancelled()) {
            return [
                { portId: "out-r", output: { type: "empty" } },
                { portId: "out-g", output: { type: "empty" } },
                { portId: "out-b", output: { type: "empty" } },
                { portId: "out-a", output: { type: "empty" } },
            ]
        }

        const inputHandle = input.handle
        const width = inputHandle.width
        const height = inputHandle.height

        if (context.gpu && inputHandle.isGPU && inputHandle.textureId) {
            const result = context.gpu.splitChannels(inputHandle.textureId)
            if (result) {
                return [
                    { portId: "out-r", output: { type: "image", handle: createGPUImageHandle("chSplit", result.r, width, height) } },
                    { portId: "out-g", output: { type: "image", handle: createGPUImageHandle("chSplit", result.g, width, height) } },
                    { portId: "out-b", output: { type: "image", handle: createGPUImageHandle("chSplit", result.b, width, height) } },
                    { portId: "out-a", output: { type: "image", handle: createGPUImageHandle("chSplit", result.a, width, height) } },
                ]
            }
        }

        const errMsg = "GPU unavailable for channel split processing"
        return [
            { portId: "out-r", output: { type: "error", message: errMsg } },
            { portId: "out-g", output: { type: "error", message: errMsg } },
            { portId: "out-b", output: { type: "error", message: errMsg } },
            { portId: "out-a", output: { type: "error", message: errMsg } },
        ]
    },
}
