// Not language-aware: code authoring lives on the code nodes (JavaScript,
// Plot, Shader).

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"

export const textNode: NodeDefinition<"text"> = {
    type: "text",
    displayName: "Text",
    description: "A text pad whose words other nodes can use",
    category: "INPUT",
    width: 280,
    height: 240,
    capabilities: {
        sizing: { kind: "resizable" },
        sideFloatingPorts: true,
        autoHidePorts: true,
        suppressAutoHeader: true,
        userSized: true,
    },

    ports: {
        inputs: [{ id: "in-text", name: "Text", type: "text" }],
        outputs: [{ id: "out-text", name: "Text", type: "text" }],
    },

    parameters: {
        text: {
            type: "text",
            label: "Text",
            default: "",
            multiline: true,
            hideLabel: true,
        },
    },

    getDefaultParams() {
        return { text: "" }
    },

    getExportablePortInfo() {
        return { inputPortId: "in-text", outputPortId: "out-text", portType: "text" }
    },

    async execute(params, context: ExecutionContext): Promise<PortOutput[]> {
        // A connected `in-text` replaces this value wholesale.
        const input = context.getInput("in-text")
        if (input?.type === "text") {
            return [{ portId: "out-text", output: input }]
        }
        return [{ portId: "out-text", output: { type: "text", value: params.text } }]
    },
}
