// Omni Menu Demo
// Demonstrates the Omni Menu feature for adding nodes and running commands

import React, { useMemo } from "react"
import { createApp, View, Text } from "magerie-react"
import { NodeGraph } from "../../node-graph"
import type { Graph } from "../../node-graph"
import { ActionLog } from "../../actions"

// Start with a simple graph
const initialGraph: Graph = {
    nodes: [
        {
            id: "canvas-1",
            type: "noise",
            x: 100,
            y: 150,
            label: "Canvas",
            inputs: [],
            outputs: [{ id: "canvas-1-out-image", name: "Image", type: "image" }],
        },
        {
            id: "export-1",
            type: "export",
            x: 400,
            y: 150,
            label: "Export",
            inputs: [{ id: "export-1-in-image", name: "Input", type: "image" }],
            outputs: [],
        },
    ],
    connections: [
        {
            id: "conn-1",
            fromNodeId: "canvas-1",
            fromPortId: "canvas-1-out-image",
            toNodeId: "export-1",
            toPortId: "export-1-in-image",
        },
    ],
}

function OmniMenuDemo() {
    const actionLog = useMemo(() => new ActionLog(), [])
    return (
        <View style={{ flex: 1, flexDirection: "column", backgroundColor: "#0a0a1e" }}>
            {/* Header with instructions */}
            <View
                style={{
                    padding: 16,
                    backgroundColor: "#1a1a2e",
                }}
            >
                <Text style={{ fontSize: 16, fontWeight: "bold", color: "#ffffff" }}>
                    Omni Menu Demo
                </Text>
                <Text style={{ fontSize: 13, color: "#888888", marginTop: 8 }}>
                    Press Tab or double-click on empty canvas to open the Omni menu.
                    Type to filter, use arrow keys to navigate, Enter to select, Escape to close.
                </Text>
            </View>

            {/* Node graph */}
            <NodeGraph initialGraph={initialGraph} actionLog={actionLog} />
        </View>
    )
}

createApp(<OmniMenuDemo />, { nativeTitlebar: true })
