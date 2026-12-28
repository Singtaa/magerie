// Signal (docs/signal-design.md): the OUTPUT primitive of a clip-carried
// subgraph and the only place a CHANNEL NAME lives. The exported `signal`
// port takes this node's label, so naming a channel is renaming this node.
//
// Clips whose subgraphs output the same name are ONE channel on the timeline,
// merged by max (`collectTimelineChannels` in js/src/video/). On the board it
// is a pass-through, like every exported primitive.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { SignalNodeParams } from "../../../node-types"
import { EMPTY_CHANNEL } from "../../../signal"

export const signalNode: NodeDefinition<"signal"> = {
    type: "signal",
    displayName: "Signal",
    searchAliases: ["signal", "channel", "output", "subgraph output", "narration"],
    description: "Names a signal channel. Rename it to rename the channel.",
    category: "OUTPUT",
    width: 200,

    ports: {
        inputs: [{ id: "in-signal", name: "Signal", type: "signal" }],
        outputs: [{ id: "out-signal", name: "Signal", type: "signal" }],
    },

    parameters: {},

    getDefaultParams(): SignalNodeParams {
        return {}
    },

    getExportablePortInfo() {
        return { inputPortId: "in-signal", outputPortId: "out-signal", portType: "signal" }
    },

    async execute(_params: SignalNodeParams, context: ExecutionContext): Promise<PortOutput[]> {
        const input = context.getInput("in-signal")
        if (input?.type === "signal") return [{ portId: "out-signal", output: input }]
        return [{ portId: "out-signal", output: { type: "signal", channel: EMPTY_CHANNEL } }]
    },
}
