// Inside a clip-carried subgraph, the clip's media (audio or frames), exported
// as a `video` port: a subgraph's ports come from exported primitives, and
// none was video-typed (docs/signal-design.md). On the board it passes its
// input through, so the subgraph stays testable before it goes on a clip.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { ClipMediaParams } from "../../../node-types"

export const clipMediaNode: NodeDefinition<"clipMedia"> = {
    type: "clipMedia",
    displayName: "Clip Media",
    searchAliases: ["clip", "media", "audio in", "clip audio", "subgraph input", "signal"],
    description: "Inside a clip's subgraph, the media of that clip",
    category: "INPUT",
    family: "video",
    width: 200,
    bodyHint: "Drop this subgraph on a timeline clip to feed it.",

    ports: {
        inputs: [{ id: "in-media", name: "Media", type: "video" }],
        outputs: [{ id: "out-media", name: "Media", type: "video" }],
    },

    parameters: {},

    getDefaultParams(): ClipMediaParams {
        return {}
    },

    getExportablePortInfo() {
        return { inputPortId: "in-media", outputPortId: "out-media", portType: "video" }
    },

    async execute(_params: ClipMediaParams, context: ExecutionContext): Promise<PortOutput[]> {
        const input = context.getInput("in-media")
        if (input?.type === "video") return [{ portId: "out-media", output: input }]
        return [{ portId: "out-media", output: { type: "empty" } }]
    },
}
