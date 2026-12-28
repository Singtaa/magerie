import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { RemapParams } from "../../../node-types"
import { remapChannel } from "../../../signal"

export const remapNode: NodeDefinition<"remap"> = {
    type: "remap",
    displayName: "Remap",
    description: "Remaps a value from one range to another",
    category: "GENERATORS",
    family: "numbers",

    ports: {
        inputs: [
            { id: "in-param-value", formerIds: ["in-value"], name: "Value", type: "number", alignWithParam: "value" },
            // The same math over a channel: Remap adapts a 0..1 driver to a
            // param's range, so it must take the driver's own type too.
            { id: "in-signal", name: "Signal", type: "signal" },
        ],
        outputs: [
            { id: "out-result", name: "Result", type: "number" },
            { id: "out-signal", name: "Signal", type: "signal" },
        ],
    },

    parameters: {
        // So an unwired Remap can be tested by hand.
        value: {
            type: "number",
            label: "Value",
            description: "Input value (used if the Value port is not connected)",
            default: 0,
        },
        // Drivable bounds, each on its own row (no rowWith): two aligned
        // ports on one row would overlap.
        inputMin: {
            type: "number",
            label: "In Min",
            description: "Input range minimum",
            default: 0,
            animatable: true,
        },
        inputMax: {
            type: "number",
            label: "In Max",
            description: "Input range maximum",
            default: 1,
            animatable: true,
        },
        outputMin: {
            type: "number",
            label: "Out Min",
            description: "Output range minimum",
            default: 0,
            animatable: true,
        },
        outputMax: {
            type: "number",
            label: "Out Max",
            description: "Output range maximum",
            default: 1,
            animatable: true,
        },
        clamp: {
            type: "checkbox",
            label: "Clamp",
            description: "Clamp output to output range",
            default: true,
        },
    },

    getDefaultParams(): RemapParams {
        return {
            value: 0,
            inputMin: 0,
            inputMax: 1,
            outputMin: 0,
            outputMax: 1,
            clamp: true,
        }
    },

    async execute(
        params: RemapParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        // A wire into in-param-value is in the params already (the native merge).
        const inputValue = params.value ?? 0

        const inputMin = params.inputMin ?? 0
        const inputMax = params.inputMax ?? 1
        const outputMin = params.outputMin ?? 0
        const outputMax = params.outputMax ?? 1
        const clamp = params.clamp ?? true

        const inputRange = inputMax - inputMin
        const outputRange = outputMax - outputMin

        let normalized = inputRange !== 0
            ? (inputValue - inputMin) / inputRange
            : 0

        if (clamp) {
            normalized = Math.max(0, Math.min(1, normalized))
        }

        const result = outputMin + normalized * outputRange

        const signalInput = context.getInput("in-signal")
        if (signalInput?.type === "signal") {
            const channel = remapChannel(signalInput.channel, inputMin, inputMax, outputMin, outputMax, clamp)
            return [
                { portId: "out-result", output: { type: "number", value: result } },
                { portId: "out-signal", output: { type: "signal", channel } },
            ]
        }

        return [{ portId: "out-result", output: { type: "number", value: result } }]
    },
}
