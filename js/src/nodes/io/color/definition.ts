import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { ColorNodeParams } from "../../../node-types"
import { hexToRgba } from "../../../utils"

export const colorNode: NodeDefinition<"color"> = {
    type: "color",
    displayName: "Color",
    searchAliases: ["swatch", "rgb", "picker"],
    description: "A color you pick",
    category: "INPUT",

    ports: {
        inputs: [{ id: "in-color", name: "Color", type: "color" }],
        outputs: [{ id: "out-color", name: "Color", type: "color" }],
    },

    parameters: {
        color: {
            type: "color",
            label: "Color",
            default: "#808080",
            hideLabel: true,
        },
    },

    getDefaultParams(): ColorNodeParams {
        return { color: "#808080" }
    },

    getExportablePortInfo() {
        return { inputPortId: "in-color", outputPortId: "out-color", portType: "color" }
    },

    async execute(params: ColorNodeParams, context: ExecutionContext): Promise<PortOutput[]> {
        const input = context.getInput("in-color")
        if (input?.type === "color") {
            return [{ portId: "out-color", output: input }]
        }
        const { r, g, b, a } = hexToRgba(params.color ?? "#808080")
        return [{
            portId: "out-color",
            output: { type: "color", r, g, b, a },
        }]
    },
}
