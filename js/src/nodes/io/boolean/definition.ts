// A boolean as a number (0 or 1).

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { BooleanNodeParams } from "../../../node-types"

export const booleanNode: NodeDefinition<"boolean"> = {
    type: "boolean",
    displayName: "Boolean",
    description: "An on/off value (0 or 1)",
    category: "INPUT",

    ports: {
        inputs: [{ id: "in-value", name: "Value", type: "number" }],
        outputs: [{ id: "out-value", name: "Value", type: "number" }],
    },

    parameters: {
        value: {
            type: "toggle",
            label: "Value",
            default: false,
            hideLabel: true,
        },
    },

    getDefaultParams(): BooleanNodeParams {
        return { value: false }
    },

    getExportablePortInfo() {
        return { inputPortId: "in-value", outputPortId: "out-value", portType: "number" }
    },

    async execute(params: BooleanNodeParams, context: ExecutionContext): Promise<PortOutput[]> {
        const input = context.getInput("in-value")
        if (input?.type === "number") {
            return [{ portId: "out-value", output: input }]
        }
        return [{
            portId: "out-value",
            output: { type: "number", value: params.value ? 1 : 0 },
        }]
    },
}
