// Samples a signal at the driving clock into a number, which can drive any
// animatable param through `in-param-*` (docs/signal-design.md). A node, not a
// coercion: a scalar needs a sampling TIME, and the native merge seam has no
// clock.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { SampleSignalParams } from "../../../node-types"
import { sampleChannel } from "../../../signal"

export const sampleSignalNode: NodeDefinition<"sampleSignal"> = {
    type: "sampleSignal",
    displayName: "Sample Signal",
    searchAliases: ["sample", "signal", "read", "value at time", "chop"],
    description: "Reads a signal's value at the current time so it can drive a parameter",
    category: "GENERATORS",
    family: "signals",
    width: 220,
    capabilities: {
        timeDependent: true,
    },

    ports: {
        inputs: [
            { id: "in-signal", name: "Signal", type: "signal" },
            { id: "in-time", name: "Time", type: "number" },
        ],
        outputs: [{ id: "out-value", name: "Value", type: "number" }],
    },

    parameters: {
        fallback: {
            type: "number",
            label: "Fallback",
            description: "The value to emit while nothing is connected, or before an audio signal has finished decoding.",
            default: 0,
            step: 0.1,
        },
    },

    getDefaultParams(): SampleSignalParams {
        return { fallback: 0 }
    },

    async execute(
        params: SampleSignalParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        // Same clock rule as Animation Curve: no isPlaying gate.
        const timeInput = context.getInput("in-time")
        const t = timeInput?.type === "number" ? timeInput.value : (context.time ?? 0)
        const fallback = params.fallback ?? 0

        const input = context.getInput("in-signal")
        const v = input?.type === "signal" ? sampleChannel(input.channel, t, fallback) : fallback

        // Mirrored into the read-only param displays.
        context.setState?.("currentOutput", v)

        return [{ portId: "out-value", output: { type: "number", value: v } }]
    },
}
