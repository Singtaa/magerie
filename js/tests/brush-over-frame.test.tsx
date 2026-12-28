// Painting an Image node that overlaps a Frame (field 2026-09-12).
//
// "if I have an Image node on top of a Frame node, and I draw on the Image
// node with the brush tool, it actually moves the Frame node instead of
// drawing on the Image node."
//
// Every other node kind stands its interaction down while a paint tool is
// active (`disableInteraction`) so the stroke reaches the canvas underneath.
// The Frame node never got that prop, so its body was the one live drag target
// on the board: the pointer fell through the Image node's disabled body and
// straight into a frame drag.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, getText, pointerSequence } from "./framework"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { createGraphNode } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph"
import type { Graph, GraphNode } from "../src/graph-model"

function frame(id: string, x: number, y: number, w: number, h: number): GraphNode {
    return {
        id, type: "vectorFrame", x, y, width: w, height: h, label: id,
        inputs: [], outputs: [{ id: `${id}-out`, name: "Image", type: "image" }],
        params: { width: w, height: h, clipContents: true, backgroundColor: "#ffffff" },
    }
}
function image(id: string, x: number, y: number): GraphNode {
    return {
        id, type: "image", x, y, width: 200, height: 200, label: id,
        inputs: [{ id: `${id}-in`, name: "Input", type: "image" }],
        outputs: [{ id: `${id}-out`, name: "Image", type: "image" }],
        params: { width: 200, height: 200 },
    }
}

const moves = (log: NodeGraphAction[]) =>
    log.filter(a => a.type === "moveNodes" || a.type === "moveSelection")

describe("brush over a Frame - the Frame does not steal the stroke", () => {
    test("painting an Image node that sits over a Frame moves nothing", () => {
        const log: NodeGraphAction[] = []
        // The Frame is FIRST in the document, the Image after it, so the Image
        // is the one on top - exactly the reported arrangement.
        const graph: Graph = {
            nodes: [frame("vf1", 100, 100, 400, 400), image("img1", 200, 200)],
            connections: [],
        }
        magerie.setWindowSize(900, 800)
        mountTestHarness(
            <NodeGraphWithProviders initialGraph={graph} onAction={(a) => log.push(a)} toolMode="brush" activeDesignTool={null} />,
        )
        flushAll()
        // Drive the stroke by hand so the paint target can be read mid-stroke:
        // it is cleared on pointer-up, and painting does not emit a graph
        // action, so "a stroke happened" has to be observed while it runs.
        const r = magerie.findElementByTestId("node-img1")!.getScreenRect()
        const cx = r.x + r.width / 2, cy = r.y + r.height / 2
        pointerSequence([{ type: "down", x: cx - 30, y: cy }])
        const target = getText("debug-paint-target")
        for (let i = 1; i <= 8; i++) { pointerSequence([{ type: "move", x: cx - 30 + i * 8, y: cy }]) }
        pointerSequence([{ type: "up", x: cx + 34, y: cy }])
        // Liveness: the stroke reached the Image node's paint engine.
        expect(target).toContain("img1")
        // ...and the Frame did not move.
        expect(moves(log)).toHaveLength(0)
    })
})

// The same steal on every other node kind (#912): only Image, Flipbook, Frame
// and Brush nodes stood their body down, so painting an Image over a Noise
// node's preview painted the Image AND dragged the Noise (61 board units in
// the real app). The body stands down; its controls keep their press, so a
// value can still be set with a paint tool on.
describe("brush over any node - a node's body does not steal the stroke (#912)", () => {
    test("painting an Image node that sits over a Noise node moves nothing; the Noise's slider still sets its value", () => {
        const log: NodeGraphAction[] = []
        const graph: Graph = {
            nodes: [
                createGraphNode({ type: "noise", id: "n1", x: 100, y: 100 }),
                // Over the Noise's preview, clear of its controls.
                createGraphNode({ type: "image", id: "img1", x: 130, y: 120, width: 120, height: 120 }),
            ],
            connections: [],
        }
        magerie.setWindowSize(900, 800)
        mountTestHarness(
            <NodeGraphWithProviders initialGraph={graph} onAction={(a) => log.push(a)} toolMode="brush" activeDesignTool={null} />,
        )
        flushAll()
        const r = magerie.findElementByTestId("node-img1")!.getScreenRect()
        const cx = r.x + r.width / 2, cy = r.y + r.height / 2
        // Liveness: the Noise is what lies under the stroke.
        expect(magerie.hitTestPath(cx, cy).some(id => id.endsWith("-n1"))).toBe(true)
        pointerSequence([{ type: "down", x: cx - 20, y: cy }])
        const target = getText("debug-paint-target")
        for (let i = 1; i <= 5; i++) { pointerSequence([{ type: "move", x: cx - 20 + i * 8, y: cy }]) }
        pointerSequence([{ type: "up", x: cx + 20, y: cy }])
        expect(target).toContain("img1")
        expect(moves(log)).toHaveLength(0)

        const t = magerie.findElementByTestId("param-track-n1-scale")!.getScreenRect()
        magerie.injectDrag(t.x + 4, t.y + t.height / 2, t.x + t.width / 2, t.y + t.height / 2, { steps: 6 })
        flushAll()
        expect(log.some(a => a.type === "paramChange" && a.nodeId === "n1" && a.paramKey === "scale")).toBe(true)
    })
})
