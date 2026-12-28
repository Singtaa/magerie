// Gesture edges must not re-render NodeGraph's host body (#314).
//
// The interaction store moved selection / drag / z-order out of React state
// so pointer-down select and drag promotion only re-render the affected
// GraphNodeSlots + wire layers. This pins the host-render contract via the
// render count (getNodeGraphRenderCount): one per NodeGraph body call,
// bailouts included.
//
// Regression context: handleNodeSelect cleared connection/stroke selection
// with an unconditional `new Set()` — a fresh reference even when already
// empty — so every fresh click-select re-ran the ~7400-line render body
// inside the pointer-down handler (down=30ms in the 2026-06-10 Windows
// frame-log capture).

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, getText, pointerSequence } from "./framework"
import { getNodeGraphRenderCount } from "../src/node-graph"
import { NodeGraphWithProviders } from "./node-graph-utils"
import type { Graph } from "../src/node-graph/types"

function createGraph(): Graph {
    return {
        nodes: [
            {
                id: "node-a",
                type: "noise",
                x: 50,
                y: 50,
                width: 160,
                height: 80,
                label: "Node A",
                inputs: [],
                outputs: [{ id: "out", name: "Output", type: "image" }],
            },
            {
                id: "node-b",
                type: "filter",
                x: 300,
                y: 50,
                width: 160,
                height: 80,
                label: "Node B",
                inputs: [{ id: "in", name: "Input", type: "image" }],
                outputs: [{ id: "out", name: "Output", type: "image" }],
            },
        ],
        connections: [
            { id: "conn-ab", fromNodeId: "node-a", fromPortId: "out", toNodeId: "node-b", toPortId: "in" },
        ],
    }
}

function readRenderCount(): number {
    return getNodeGraphRenderCount()
}

function readSelectedNodes(): string[] {
    return JSON.parse(getText("debug-selected-nodes"))
}

function nodeCenter(nodeId: string): { x: number; y: number } {
    const el = magerie.findElementByTestId(`node-${nodeId}`)
    if (!el) throw new Error(`node-${nodeId} not found`)
    const rect = el.getScreenRect()
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
}

/** Park the pointer on a position and flush, so hover-enter state (still
 *  NodeGraph-owned) settles BEFORE the baseline read — the contract under
 *  test is the gesture edge, not hover. */
function settlePointerAt(x: number, y: number): void {
    pointerSequence([{ type: "move", x, y }])
}

describe("NodeGraph gesture-edge renders (#314)", () => {
    test("plain click-select of an unselected node does not re-render NodeGraph", () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={createGraph()} />)
        flushAll()

        const { x, y } = nodeCenter("node-b")
        settlePointerAt(x, y)
        const base = readRenderCount()

        pointerSequence([{ type: "down", x, y }])
        expect(readSelectedNodes().includes("node-b")).toBe(true)
        expect(readRenderCount()).toBe(base)

        pointerSequence([{ type: "up", x, y }])
        expect(readSelectedNodes().join(",")).toBe("node-b")
        expect(readRenderCount()).toBe(base)
    })

    test("drag promotion (first move past threshold) does not re-render NodeGraph", () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={createGraph()} />)
        flushAll()

        const { x, y } = nodeCenter("node-a")
        settlePointerAt(x, y)
        const base = readRenderCount()

        pointerSequence([{ type: "down", x, y }])
        // Past the drag threshold: promotion (setDragging + bumpZ) happens here.
        pointerSequence([{ type: "move", x: x + 12, y }])
        expect(getText("debug-drag-state")).toBe("nodes")
        expect(readRenderCount()).toBe(base)

        // Steady-state moves stay render-free too.
        pointerSequence([
            { type: "move", x: x + 40, y: y + 20 },
            { type: "move", x: x + 60, y: y + 30 },
        ])
        expect(readRenderCount()).toBe(base)

        // Release commits the document mutation — a host render here is
        // expected and accepted (the issue brief's one-slow-frame budget).
        pointerSequence([{ type: "up", x: x + 60, y: y + 30 }])
        expect(getText("debug-drag-state")).toBe("idle")
    })

    test("drag promotion brings the node to front immediately (native zIndex)", () => {
        // node-a and node-b overlap; node-b is later in document order so it
        // starts on top. Dragging node-a must raise it above node-b AT
        // PROMOTION (first move past threshold), not at release — stacking
        // rides the slot wrapper's native zIndex, so paint and hit-testing
        // flip with zero NodeGraph renders.
        const graph = createGraph()
        graph.nodes[0] = { ...graph.nodes[0], x: 50, y: 50, width: 160, height: 80 }
        graph.nodes[1] = { ...graph.nodes[1], x: 120, y: 50, width: 160, height: 80 }
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} />)
        flushAll()

        // Probe: node-b's input port sits on b's left edge, inside node-a's
        // area. While node-b's slot paints above node-a (document order),
        // the port owns the hit chain; once node-a is z-raised, node-a's
        // subtree must own it instead. hitTestPath gives the named elements
        // along the single root→deepest hit chain.
        const aRect = magerie.findElementByTestId("node-node-a")!.getScreenRect()
        const portRect = magerie.findElementByTestId("port-node-b-in")!.getScreenRect()
        const probeX = portRect.x + portRect.width / 2
        const probeY = portRect.y + portRect.height / 2
        // Sanity: the probe lies inside node-a's body (the overlap is real).
        expect(probeX > aRect.x && probeX < aRect.x + aRect.width).toBe(true)
        expect(probeY > aRect.y && probeY < aRect.y + aRect.height).toBe(true)
        expect(magerie.hitTestPath(probeX, probeY).includes("port-node-b-in")).toBe(true)

        // Grab node-a in its non-overlapping left part and promote the drag.
        const grabX = aRect.x + 20
        const grabY = aRect.y + aRect.height / 2
        settlePointerAt(grabX, grabY)
        const base = readRenderCount()
        pointerSequence([{ type: "down", x: grabX, y: grabY }])
        pointerSequence([{ type: "move", x: grabX + 12, y: grabY }])
        expect(getText("debug-drag-state")).toBe("nodes")

        // Mid-drag, before release: node-a (moved +12px, still covering the
        // probe) is now above node-b's slot — its subtree owns the chain.
        const during = magerie.hitTestPath(probeX, probeY)
        expect(during.includes("node-node-a")).toBe(true)
        expect(during.includes("port-node-b-in")).toBe(false)
        expect(readRenderCount()).toBe(base)

        pointerSequence([{ type: "up", x: grabX + 12, y: grabY }])

        // The stacking persists after release.
        const after = magerie.hitTestPath(probeX, probeY)
        expect(after.includes("node-node-a")).toBe(true)
        expect(after.includes("port-node-b-in")).toBe(false)
    })

    test("board click with nothing selected does not re-render NodeGraph", () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={createGraph()} />)
        flushAll()

        // Empty area well below the nodes.
        const graphEl = magerie.findElementByTestId("node-graph")!
        const rect = graphEl.getScreenRect()
        const x = rect.x + rect.width / 2
        const y = rect.y + rect.height - 40
        settlePointerAt(x, y)
        const base = readRenderCount()

        pointerSequence([
            { type: "down", x, y },
            { type: "up", x, y },
        ])
        expect(readSelectedNodes().length).toBe(0)
        expect(readRenderCount()).toBe(base)
    })
})
