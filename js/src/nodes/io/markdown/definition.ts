// Display only, no params or output: the text lives on an upstream Text node
// (the Renderer2D pattern).

import type { NodeDefinition } from "../../types"
import type { PortOutput } from "../../../pipeline"

export const markdownNode: NodeDefinition<"markdown"> = {
    type: "markdown",
    // io uses bare nouns, and "Renderer" would collide with Renderer 2D.
    displayName: "Markdown",
    searchAliases: ["markdown renderer", "md", "notes"],
    description: "Shows text as formatted notes (Markdown)",
    category: "INPUT",
    width: 320,
    height: 400,
    capabilities: {
        // Floor is the generic header-and-ports height, not 320x400.
        sizing: { kind: "auto" },
        sideFloatingPorts: true,
        autoHidePorts: true,
        userSized: true,
    },

    ports: {
        inputs: [{ id: "in-text", name: "Text", type: "text" }],
        outputs: [],
    },

    parameters: {},

    getDefaultParams() {
        return {}
    },

    async execute(): Promise<PortOutput[]> {
        return []
    },
}
