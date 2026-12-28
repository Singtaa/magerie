// Subgraph wrapper empty-state placeholder regression tests.
//
// When a subgraph wrapper has zero ports AND zero asset rows, it shows a
// "Double-click to Enter" placeholder. Otherwise the body renders just the
// port + asset rows (and double-click anywhere on the wrapper still enters).

import React from "react"
import { describe, test, expect, mountTestHarness, getRect, advanceFrames, elementExists, getText } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { createGraphNode } from "../src/node-graph"
import type { Graph, NodeType } from "../src/graph-model"
import { ThemeProvider } from "../src/theme"
import { SettingsProvider } from "../src/settings"
import { registerUiIcons, registerAppIcons } from "../src/components"

registerUiIcons()
registerAppIcons()

function mount(
    nodeType: NodeType,
    portSlots: Array<{ nodeId: string; label: string; type: "number"; direction: "input" | "output" }> = [],
) {
    const node = createGraphNode({
        type: nodeType,
        x: 120,
        y: 120,
        params: { portSlots, assetSlots: [] },
    })
    const graph: Graph = { nodes: [node], connections: [] }
    mountTestHarness(
        <SettingsProvider>
            <ThemeProvider>
                <NodeGraphTestWrapper initialGraph={graph} />
            </ThemeProvider>
        </SettingsProvider>
    )
    advanceFrames(3)
    return node
}

describe("subgraph wrapper — empty state placeholder", () => {
    test("port-less + asset-less wrapper shows the 'Double-click to Enter' label", () => {
        const node = mount("subgraph")
        expect(getText(`subgraph-empty-text-${node.id}`)).toBe("Double-click to Enter")
    })

    test("placeholder disappears once the wrapper has at least one port", () => {
        const node = mount("subgraph", [
            { nodeId: "a", label: "A", type: "number", direction: "input" },
        ])
        expect(elementExists(`subgraph-empty-text-${node.id}`)).toBe(false)
    })

    test("with one port: the port circle mounts at the right testID", () => {
        const node = mount("subgraph", [
            { nodeId: "a", label: "A", type: "number", direction: "input" },
        ])
        const portRect = getRect(`port-${node.id}-${node.id}-in-a`)
        expect(portRect.width).toBeGreaterThan(0)
    })

    test("port label is rendered as text in display mode", () => {
        const node = mount("subgraph", [
            { nodeId: "a", label: "Alpha", type: "number", direction: "input" },
        ])
        const portId = `${node.id}-in-a`
        expect(getText(`port-label-${portId}`)).toBe("Alpha")
    })
})
