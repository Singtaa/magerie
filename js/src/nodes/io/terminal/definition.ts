// A resizable PTY terminal on the board running the user's login shell in a
// native <magerie-terminal>. Sessions are never serialized; on load the node
// shows an idle Start state. No ports: wiring text in/out needs its own
// authorization design first (src/core/terminal/README.md).

import type { NodeDefinition } from "../../types"
import type { PortOutput } from "../../../pipeline"
import type { TerminalNodeParams } from "../../../node-types"

export const terminalNode: NodeDefinition<"terminal"> = {
    type: "terminal",
    displayName: "Terminal",
    searchAliases: ["shell", "console", "cli", "command line", "claude"],
    description: "A command-line terminal on the board.",
    category: "OUTPUT",
    width: 560,
    height: 360,
    minWidth: 240,
    minHeight: 140,
    capabilities: {
        sizing: { kind: "resizable" },
        sideFloatingPorts: true,
        autoHidePorts: true,
        userSized: true,
    },

    ports: {
        inputs: [],
        outputs: [],
    },

    // Fully custom body (TerminalNode.tsx).
    parameters: {},

    getDefaultParams(): TerminalNodeParams {
        return { fontSize: 13 }
    },

    async execute(): Promise<PortOutput[]> {
        return []
    },
}
