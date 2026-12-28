// A number driven by time during playback, or set manually.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { TimeParams } from "../../../node-types"

export const timeNode: NodeDefinition<"time"> = {
    type: "time",
    displayName: "Time",
    searchAliases: ["clock", "animate"],
    description: "A number that follows time during playback, or one you set",
    category: "GENERATORS",
    family: "numbers",
    capabilities: {
        timeDependent: true,
    },

    ports: {
        inputs: [],
        outputs: [{ id: "out-value", name: "Value", type: "number" }],
    },

    parameters: {
        value: {
            type: "number",
            label: "Value",
            description: "Output value (manually set, or driven by time during playback)",
            default: 0,
            step: 0.01,
        },
        speed: {
            animatable: true,
            type: "number",
            label: "Speed",
            description: "Time scale factor during playback",
            default: 1,
            step: 0.1,
        },
    },

    getDefaultParams(): TimeParams {
        return { value: 0, speed: 1 }
    },

    async execute(
        params: TimeParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        const output = context.isPlaying
            ? (context.time ?? 0) * (params.speed ?? 1)
            : (params.value ?? 0)

        // For the driven-param display.
        context.setState?.("currentOutput", output)

        return [{ portId: "out-value", output: { type: "number", value: output } }]
    },
}
