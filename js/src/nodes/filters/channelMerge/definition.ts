// Combines separate channel images into one RGBA image.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext, ImageHandle } from "../../../pipeline"
import type { ChannelMergeParams } from "../../../node-types"
import { createGPUImageHandle } from "../../imageHandles"
import { fitInputs } from "../../_mixSize"
import { waitingFor } from "../../_waiting"

export const channelMergeNode: NodeDefinition<"channelMerge"> = {
    type: "channelMerge",
    displayName: "Channel Merge",
    description: "Builds one color image from separate grayscale channel images",
    category: "FILTERS",
    family: "channels",
    capabilities: { followsInput: true },
    // Reads only its own pixel: a tiling input stays tiling (keepsTiles).
    keepsTiles: true,

    ports: {
        inputs: [
            { id: "in-r", name: "R", type: "image" },
            { id: "in-g", name: "G", type: "image" },
            { id: "in-b", name: "B", type: "image" },
            { id: "in-a", name: "A", type: "image" },
        ],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {},

    getDefaultParams(): ChannelMergeParams {
        return {}
    },

    async execute(
        _params: ChannelMergeParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        if (context.isCancelled()) {
            return [{ portId: "out-image", output: { type: "empty" } }]
        }

        if (context.gpu) {
            const gpu = context.gpu
            const fit = fitInputs((["in-r", "in-g", "in-b", "in-a"] as const).map(port => {
                const inp = context.getInput(port)
                return inp && inp.type === "image" ? inp.handle : null
            }), gpu)
            if (!fit) {
                return waitingFor(["in-r", "in-g", "in-b", "in-a"])
            }
            // CPU-handle channels upload on demand, released after the merge.
            const tempIds: string[] = []
            const texIdOf = (h: ImageHandle | null): string => {
                if (!h) return ""
                if (h.isGPU) return h.textureId || ""
                const uploaded = gpu.createTextureFromRGBA(h.data, h.width, h.height)
                if (uploaded && uploaded.length > 0) {
                    tempIds.push(uploaded)
                    return uploaded
                }
                return ""
            }
            const [rTexId, gTexId, bTexId, aTexId] = fit.handles.map(texIdOf)
            const textureId = gpu.mergeChannels(rTexId, gTexId, bTexId, aTexId, fit.width, fit.height)
            for (const id of tempIds) gpu.releaseTexture(id)
            fit.release()
            if (textureId && textureId.length > 0) {
                const handle = createGPUImageHandle("chMerge", textureId, fit.width, fit.height)
                return [{ portId: "out-image", output: { type: "image", handle } }]
            }
        }

        return [{
            portId: "out-image",
            output: { type: "error", message: "GPU unavailable for channel merge" },
        }]
    },
}
