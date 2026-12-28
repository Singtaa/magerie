// Node Content Demo
// Demonstrates the node content rendering system with parameter controls

import React, { useMemo } from "react"
import { createApp, View, Text } from "magerie-react"
import { NodeGraph, createGraphNode, type Graph } from "../../node-graph"
import { ActionLog } from "../../actions"

// Create initial graph with nodes that have parameters
function createInitialGraph(): Graph {
    return {
        nodes: [
            createGraphNode({
                type: "blur",
                x: 50,
                y: 50,
                width: 200,
                height: 160,
            }),
            createGraphNode({
                type: "levels",
                x: 300,
                y: 50,
                width: 200,
                height: 200,
            }),
            createGraphNode({
                type: "hslAdjust",
                x: 550,
                y: 50,
                width: 200,
                height: 180,
            }),
            createGraphNode({
                type: "noise",
                x: 50,
                y: 280,
                width: 160,
                height: 100,
            }),
            createGraphNode({
                type: "export",
                x: 550,
                y: 280,
                width: 160,
                height: 100,
            }),
        ],
        connections: [],
    }
}

function NodeContentDemo() {
    const actionLog = useMemo(() => new ActionLog(), [])
    return (
        <View style={{ flex: 1, backgroundColor: "#0d0d1a" }}>
            {/* Header */}
            <View
                style={{
                    padding: 16,
                    borderColor: "#2a2a3e",
                }}
            >
                <Text style={{ color: "#ffffff", fontSize: 18, fontWeight: "bold" }}>
                    Node Content Demo
                </Text>
                <Text style={{ color: "#aaaaaa", fontSize: 12, marginTop: 4 }}>
                    Demonstrates parameter controls inside nodes. Drag sliders to adjust values.
                    Press Cmd+Shift+F to show FPS counter.
                </Text>
            </View>

            {/* Node Graph */}
            <View style={{ flex: 1 }}>
                <NodeGraph initialGraph={createInitialGraph()} actionLog={actionLog} />
            </View>

            {/* Footer */}
            <View
                style={{
                    padding: 12,
                    borderColor: "#2a2a3e",
                    flexDirection: "row",
                    gap: 24,
                }}
            >
                <Text style={{ color: "#888888", fontSize: 11 }}>
                    Pan: Drag background | Zoom: Pinch | Select: Click node | Multi-select: Cmd+Click | Delete: Backspace
                </Text>
            </View>
        </View>
    )
}

createApp(<NodeContentDemo />, { nativeTitlebar: true })
