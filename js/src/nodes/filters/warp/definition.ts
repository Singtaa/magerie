// Displaces pixels by a displacement map: R drives X, G drives Y.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { WarpParams } from "../../../node-types"
import { createGPUImageHandle, cloneHandle } from "../../imageHandles"
import { EDGES_PARAM, EDGES_DEFAULT, resolveEdges, markTiles } from "../../_edges"
import { waitingFor } from "../../_waiting"

export const warpNode: NodeDefinition<"warp"> = {
    type: "warp",
    displayName: "Warp",
    searchAliases: ["distort", "displace"],
    description: "Distorts the image, pushing its pixels by a second image",
    category: "FILTERS",
    family: "warp",
    capabilities: { followsInput: true },

    ports: {
        inputs: [
            { id: "in-image", name: "Image", type: "image" },
            { id: "in-displacement", name: "Displacement", type: "image" },
        ],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        strength: {
            animatable: true,
            type: "slider",
            label: "Strength",
            description: "Displacement strength in pixels",
            default: 10,
            min: 0,
            max: 100,
            step: 0.1,
            allowUnbounded: "above",
        },
        edges: EDGES_PARAM,
    },

    getDefaultParams(): WarpParams {
        return {
            strength: 10,
            edges: EDGES_DEFAULT,
        }
    },

    async execute(
        params: WarpParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        const inputSource = context.getInput("in-image")
        const inputDisplacement = context.getInput("in-displacement")

        if ((!inputSource || inputSource.type !== "image") &&
            (!inputDisplacement || inputDisplacement.type !== "image")) {
            return waitingFor(["in-image", "in-displacement"])
        }

        if (!inputSource || inputSource.type !== "image") {
            return waitingFor("in-image")
        }

        if (context.isCancelled()) {
            return [{ portId: "out-image", output: { type: "empty" } }]
        }

        // No displacement: pass through an owned copy.
        if (!inputDisplacement || inputDisplacement.type !== "image") {
            const srcHandle = inputSource.handle
            if (context.gpu && srcHandle.isGPU && srcHandle.textureId) {
                const textureId = context.gpu.blendTextures(
                    srcHandle.textureId, srcHandle.textureId, 0, 0
                )
                if (textureId && textureId.length > 0) {
                    // A copy: it tiles when the source does.
                    const handle = markTiles(createGPUImageHandle("warp", textureId, srcHandle.width, srcHandle.height), srcHandle.tiles === true)
                    return [{ portId: "out-image", output: { type: "image", handle } }]
                }
            }
            if (srcHandle.isGPU) {
                return [{ portId: "out-image", output: { type: "error", message: "Warp: GPU input but GPU path unavailable" } }]
            }
            const handle = cloneHandle("warp", srcHandle)
            return [{ portId: "out-image", output: { type: "image", handle } }]
        }

        const strength = params.strength ?? 10
        const srcHandle = inputSource.handle
        const dispHandle = inputDisplacement.handle
        // The source decides Auto: a pixel pushed off one side of a tiling
        // source comes back from the other.
        const wrap = resolveEdges(params.edges, srcHandle)

        if (context.gpu && srcHandle.isGPU && srcHandle.textureId &&
            dispHandle.isGPU && dispHandle.textureId) {
            const textureId = context.gpu.applyWarp(srcHandle.textureId, dispHandle.textureId, strength, wrap)
            if (textureId && textureId.length > 0) {
                const handle = markTiles(createGPUImageHandle("warp", textureId, srcHandle.width, srcHandle.height), wrap)
                return [{ portId: "out-image", output: { type: "image", handle } }]
            }
        }

        return [{
            portId: "out-image",
            output: { type: "error", message: "GPU unavailable for warp processing" },
        }]
    },
}
