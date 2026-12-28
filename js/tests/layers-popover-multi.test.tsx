// Multiple Simultaneous Layers Popovers
// Verifies that opening the Layers popover on a second image node does not close
// the first — each node owns its own popover and they can coexist.

import React from "react"
import { describe, test, expect, mountTestHarness, elementExists, expectElement, flushAll, click, advanceFrames, pointerSequence } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import type { Graph, GraphNode, NodeGraphAction } from "../src/node-graph/types"
import type { Layer } from "../src/nodes/io/image/layers"

// Helpers

function makeLayer(id: string, name: string): Layer {
    return {
        id,
        name,
        visible: true,
        opacity: 1,
        blendMode: "normal",
        locked: false,
        alphaLock: false,
        clippingMask: false,
    }
}

function makeImageNode(id: string, x: number, y: number, layerIdPrefix: string): GraphNode {
    // Pre-populate the layers array so the toggle doesn't have to run the
    // GPU-backed migration path (which needs a real texture we don't have here).
    const layers = [makeLayer(`${layerIdPrefix}-A`, "Layer 1")]
    return {
        id,
        type: "image",
        x,
        y,
        width: 200,
        height: 200,
        label: id,
        inputs: [{ id: "in-image", name: "Input", type: "image" }],
        outputs: [{ id: "out-image", name: "Output", type: "image" }],
        params: {
            assetRef: "",
            layers,
            activeLayerId: layers[0].id,
            canvasWidth: 512,
            canvasHeight: 512,
        },
    } as GraphNode
}

function createTwoImageGraph(): Graph {
    return {
        nodes: [
            makeImageNode("img1", 100, 100, "img1-layer"),
            makeImageNode("img2", 500, 100, "img2-layer"),
        ],
        connections: [],
    }
}

// Tests

describe("Multiple Layers popovers can coexist", () => {
    test("opening Layers on a second node does not close the first", () => {
        mountTestHarness(
            <NodeGraphTestWrapper initialGraph={createTwoImageGraph()} />
        )
        advanceFrames(2)

        // Select first image node and open its Layers popover
        click("node-img1")
        flushAll()
        expectElement("node-title-pill-img1").toBeVisible()
        click("node-layers-badge-img1")
        flushAll()
        expectElement("layer-row-img1-layer-A").toBeVisible()

        // Select second image node — first popover stays open because the bar
        // is kept visible whenever its node has an open popover.
        click("node-img2")
        flushAll()
        expectElement("node-title-pill-img2").toBeVisible()
        // Popover 1 must still be present after clicking node 2
        expectElement("layer-row-img1-layer-A").toBeVisible()

        // Open Layers on the second node
        click("node-layers-badge-img2")
        flushAll()

        // Both popovers must now be visible simultaneously
        expectElement("layer-row-img1-layer-A").toBeVisible()
        expectElement("layer-row-img2-layer-A").toBeVisible()
    })

    test("closing one popover leaves the other open", () => {
        mountTestHarness(
            <NodeGraphTestWrapper initialGraph={createTwoImageGraph()} />
        )
        advanceFrames(2)

        // Open both popovers
        click("node-img1")
        flushAll()
        click("node-layers-badge-img1")
        flushAll()
        click("node-img2")
        flushAll()
        click("node-layers-badge-img2")
        flushAll()
        expectElement("layer-row-img1-layer-A").toBeVisible()
        expectElement("layer-row-img2-layer-A").toBeVisible()

        // Close popover 2 by toggling its button again
        click("node-layers-badge-img2")
        flushAll()

        // Popover 2 closed, popover 1 still open
        expect(elementExists("layer-row-img2-layer-A")).toBe(false)
        expectElement("layer-row-img1-layer-A").toBeVisible()
    })

    test("Delete key on a node with an open popover removes its popover and keeps the others", () => {
        const capturedActions: NodeGraphAction[] = []
        mountTestHarness(
            <NodeGraphTestWrapper
                initialGraph={createTwoImageGraph()}
                onAction={(a) => capturedActions.push(a)}
            />
        )
        advanceFrames(2)

        // Open both popovers
        click("node-img1")
        flushAll()
        click("node-layers-badge-img1")
        flushAll()
        click("node-img2")
        flushAll()
        click("node-layers-badge-img2")
        flushAll()
        expectElement("layer-row-img1-layer-A").toBeVisible()
        expectElement("layer-row-img2-layer-A").toBeVisible()

        // Re-select only img1. Click on the header area (y + 15) so the pointer
        // doesn't land on interior handles or interactive children.
        const nodeEl = magerie.findElementByTestId("node-img1")
        if (!nodeEl) throw new Error("node-img1 not found")
        const rect = nodeEl.getScreenRect()
        const hx = rect.x + rect.width / 2
        const hy = rect.y + 15
        pointerSequence([
            { type: "down", x: hx, y: hy },
            { type: "up", x: hx, y: hy },
        ])
        advanceFrames(1)

        // Focus the graph so the Delete keybinding dispatches, then press Delete.
        magerie.setFocusByTestId("node-graph")
        magerie.injectKey("Delete", "Delete", {})
        flushAll()
        advanceFrames(2)

        // img1 is gone — both the node and its popover row.
        expect(elementExists("node-img1")).toBe(false)
        expect(elementExists("layer-row-img1-layer-A")).toBe(false)

        // img2's popover survived the delete.
        expectElement("layer-row-img2-layer-A").toBeVisible()

        // The real delete path dispatched a removeNodes action for img1.
        const removed = capturedActions.find(a => a.type === "removeNodes")
        expect(removed).toBeDefined()
        if (removed && "nodeIds" in removed) {
            expect((removed.nodeIds as string[]).includes("img1")).toBe(true)
        }
    })
})
