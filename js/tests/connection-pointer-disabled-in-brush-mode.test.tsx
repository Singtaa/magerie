import React from "react"
import { describe, test, expect, mountTestHarness } from "./framework"
import { NodeGraph } from "../src/node-graph"
import type { Graph } from "../src/node-graph/types"
import { clickConnection, getNodeGraphDebugState, NodeGraphWithProviders } from "./node-graph-utils"

// Regression: a connection wire renders BEHIND nodes, but with pointerEvents:auto
// + hitSlop it used to intercept paint strokes that fell through a brush node's
// pointerEvents:none body in brush mode — hijacking brush-preview painting.
// In brush/eraser/smudge mode connections must be pointer-transparent so the
// stroke reaches the paint surface instead of selecting the wire.

const createGraph = (): Graph => ({
    nodes: [
        {
            id: "source",
            type: "noise",
            x: 50,
            y: 100,
            label: "Noise",
            inputs: [],
            outputs: [{ id: "out-image", name: "Image", type: "image" }],
        },
        {
            id: "filter",
            type: "filter",
            x: 320,
            y: 100,
            label: "Blur",
            inputs: [{ id: "in-image", name: "Input", type: "image" }],
            outputs: [{ id: "out-image", name: "Output", type: "image" }],
        },
    ],
    connections: [
        {
            id: "conn1",
            fromNodeId: "source",
            fromPortId: "out-image",
            toNodeId: "filter",
            toPortId: "in-image",
        },
    ],
})

describe("Connection pointer-transparency in brush mode", () => {
    test("clicking a wire selects it in pointer mode (control)", () => {
        mountTestHarness(<NodeGraph initialGraph={createGraph()} />)
        magerie.flushLayout()

        expect(clickConnection("connection-conn1")).toBe(true)
        expect(getNodeGraphDebugState().selectedConnectionIds).toContain("conn1")
    })

    test("clicking a wire does NOT select it in brush mode (pointer-transparent)", () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={createGraph()} toolMode="brush" />)
        magerie.flushLayout()

        // The wire still renders (midpoint resolvable), but the click passes
        // through it because pointerEvents is "none" in brush mode.
        clickConnection("connection-conn1")
        expect(getNodeGraphDebugState().selectedConnectionIds).not.toContain("conn1")
    })
})
