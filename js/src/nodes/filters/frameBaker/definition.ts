// Runs an ordered chain of filter subgraphs (as the Image node's layers use)
// over each frame of an input IMAGE ARRAY, bakes each result as an
// in-document PNG, then acts as an image-array SOURCE over the baked assets.
//
// The bake is App-side (useFrameBake); this executor is pure + instant.
// Un-baked (no resultRefs) = empty output and the Bake empty state.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { FrameBakerParams } from "../../../node-types"
import type { ImageArrayDesc } from "../../../image-array"

export const frameBakerNode: NodeDefinition<"frameBaker"> = {
    type: "frameBaker",
    displayName: "Frame Baker",
    description: "Runs a filter subgraph on every frame of a frame sequence",
    category: "FILTERS",
    family: "frames",
    capabilities: {
        sizing: { kind: "filterChain" },
        sideFloatingPorts: true,
        autoHidePorts: true,
    },
    // Height grows with the filter count (calculateNodeMinSize ->
    // frameBakerHeight). Empty-state fallbacks below.
    width: 240,
    height: 140,
    minWidth: 200,
    minHeight: 140,

    ports: {
        inputs: [
            { id: "in-frames", name: "Frames", type: "imageArray" },
        ],
        outputs: [
            { id: "out-frames", name: "Frames", type: "imageArray" },
        ],
    },

    // Fully custom body (FrameBakerNode.tsx).
    parameters: {},

    agentSurface: {
        params: {
            filters: { type: "text", label: "Filters", description: "Ordered subgraph node ids applied per frame (each must satisfy the filter contract: 1 image out, <=1 image in).", default: [] },
        },
        buttons: [
            {
                key: "bakeButton",
                label: "Bake",
                description: "Materialize each input frame, run the filter chain, and bake the results as in-document frame assets. Asynchronous: params resultRefs/bakeGraphHash/lastBakeAt update on finish.",
                completion: { kind: "param-change", paramKey: "lastBakeAt" },
            },
        ],
    },

    getDefaultParams(): FrameBakerParams {
        return {
            filters: [],
            resultRefs: [],
            resultHolds: [],
            width: 0,
            height: 0,
            bakeSourceRevision: 0,
            bakeUpstreamId: "",
            bakeGraphHash: "",
            lastBakeAt: 0,
        }
    },

    async execute(
        params: FrameBakerParams,
        _context: ExecutionContext,
    ): Promise<PortOutput[]> {
        // The input array is read only by the BAKE loop, never here.
        const refs = params.resultRefs ?? []
        if (refs.length === 0 || params.width <= 0 || params.height <= 0) {
            return [{ portId: "out-frames", output: { type: "empty" } }]
        }
        const holds = params.resultHolds ?? []
        const descriptor: ImageArrayDesc = {
            width: params.width,
            height: params.height,
            // A fresh lastBakeAt per bake re-keys downstream even if the ref list
            // looks unchanged.
            revision: params.lastBakeAt || 0,
            frames: refs.map((assetRef, i) => ({
                assetRef,
                ...(holds[i] > 1 ? { hold: holds[i] } : {}),
            })),
        }
        return [{ portId: "out-frames", output: { type: "imageArray", descriptor } }]
    },
}
