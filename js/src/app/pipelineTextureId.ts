// Getting it wrong is quiet: a CPU handle's id is a texture the GPU cannot
// encode.

import type { NodeOutput } from "../pipeline"

export type NodeOutputGetter = (nodeId: string, portId: string) => NodeOutput | null | undefined

/** Non-image and CPU-handle outputs resolve to undefined. */
export function makePipelineTextureIdGetter(getNodeOutput: NodeOutputGetter) {
    return (nodeId: string, portId: string): string | undefined => {
        const output = getNodeOutput(nodeId, portId)
        if (!output || output.type !== "image") return undefined
        return output.handle.isGPU ? output.handle.textureId : undefined
    }
}
