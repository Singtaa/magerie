// Exponential smoothing of an input value or signal.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { SmoothParams } from "../../../node-types"
import { smoothChannel } from "../../../signal"

export const smoothNode: NodeDefinition<"smooth"> = {
    type: "smooth",
    displayName: "Smooth",
    description: "Smooths a changing number so it eases instead of jumping",
    category: "GENERATORS",
    family: "numbers",

    // Stateful: output moves tick over tick under a constant input, so playback
    // must re-dirty it via invalidateTimeNodes or the smoothing freezes.
    capabilities: {
        timeDependent: true,
    },

    ports: {
        inputs: [
            { id: "in-param-value", formerIds: ["in-value"], name: "Value", type: "number", alignWithParam: "value" },
            // Signal overload (docs/signal-design.md): the scalar EMA depends on which
            // way you scrubbed into a frame; the signal path is a pure forward pass and
            // cannot. Same `factor` on both.
            { id: "in-signal", name: "Signal", type: "signal" },
        ],
        outputs: [
            { id: "out-result", name: "Result", type: "number" },
            { id: "out-signal", name: "Signal", type: "signal" },
        ],
    },

    parameters: {
        // An unwired Smooth gets a hand-testable input, like math's param fallback.
        value: {
            type: "number",
            label: "Value",
            description: "Input value (used if the Value port is not connected)",
            default: 0,
        },
        factor: {
            animatable: true,
            type: "slider",
            label: "Smoothing",
            description: "Smoothing factor (higher = slower response)",
            default: 0.1,
            min: 0.01,
            max: 0.99,
            step: 0.01,
        },
    },

    getDefaultParams(): SmoothParams {
        return {
            value: 0,
            factor: 0.1,
        }
    },

    async execute(
        params: SmoothParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        // A wired channel is smoothed whole; the scalar output falls back to the
        // param so a signal-only wiring does not drag the EMA along.
        const signalInput = context.getInput("in-signal")
        if (signalInput?.type === "signal") {
            const channel = smoothChannel(signalInput.channel, params.factor ?? 0.1)
            return [
                { portId: "out-signal", output: { type: "signal", channel } },
                { portId: "out-result", output: { type: "number", value: params.value ?? 0 } },
            ]
        }

        // A wire into in-param-value is in the params already (the native merge).
        const inputValue = params.value ?? 0
        const factor = Math.max(0.01, Math.min(0.99, params.factor ?? 0.1))

        const prevOutput = context.getState<number>("prevOutput") ?? inputValue

        // Higher factor = slower response.
        const smoothingRate = 1 - factor
        const result = prevOutput + (inputValue - prevOutput) * smoothingRate

        context.setState("prevOutput", result)

        return [{ portId: "out-result", output: { type: "number", value: result } }]
    },
}
