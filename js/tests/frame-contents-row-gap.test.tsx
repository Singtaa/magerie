// A Contents row's colour square sits as far from its name as an Image
// node's layer thumbnail does from the layer's name. Every row kind shares
// the leading slot, so the names line up, and the rename field opens where
// the name was.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, getRect, elementExists } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { selectNode, showFrameContents, doubleClickRowName } from "./node-graph-utils"
import { AppOverlayProvider } from "../src/components"
import { LayersPopover } from "../src/node-graph/LayersPopover"
import type { Graph, GraphNode, VectorPath, TextObject } from "../src/graph-model"
import type { Layer } from "../src/nodes/io/image/layers"

const settle = () => { flushAll(); advanceFrames(2); flushAll() }

function frame(): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false },
    }
}

const square = (id: string, x: number, y: number): VectorPath => {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return { id, anchors: [a(x, y), a(x + 60, y), a(x + 60, y + 40), a(x, y + 40)], closed: true, style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1" }
}
const TEXT = { id: "t", frameId: "vf1", x: 300, y: 150, text: "Hello", fontFamily: "", fontSize: 14, color: "#000000" } as TextObject

function mountContents(): void {
    magerie.setWindowSize(1100, 900)
    const graph: Graph = { nodes: [frame()], connections: [], annotations: { strokes: [], paths: [square("a", 130, 140)], texts: [TEXT] } }
    mountTestHarness(
        <AppOverlayProvider>
            <NodeGraphTestWrapper initialGraph={graph} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />
        </AppOverlayProvider>,
    )
    flushAll()
    expect(selectNode("vf1")).toBe(true)
    flushAll()
    showFrameContents()
    settle()
}

/** An Image node's layer row: from its thumbnail's right edge to its name. */
function layersGap(): number {
    const layer: Layer = { id: "l1", name: "Layer 1", visible: true, opacity: 1, blendMode: "normal", locked: false, alphaLock: false, clippingMask: false }
    mountTestHarness(<LayersPopover layers={[layer]} activeLayerId="l1" onAction={() => {}} />)
    flushAll()
    const thumb = getRect("layer-thumb-target-l1")
    return getRect("layer-name-l1").x - (thumb.x + thumb.width)
}

describe("a Contents row's colour square and its name", () => {
    test("the gap is the Image layers' thumbnail-to-name gap", () => {
        const want = layersGap()
        expect(want).toBeGreaterThan(0)
        mountContents()
        const sq = getRect("vfrow-swatch-a")
        const gap = getRect("vfrow-label-a").x - (sq.x + sq.width)
        expect(Math.abs(gap - want)).toBeLessThan(0.5)
    })

    test("a text row's name starts where a path row's does", () => {
        mountContents()
        expect(Math.abs(getRect("vfrow-label-t").x - getRect("vfrow-label-a").x)).toBeLessThan(0.5)
    })

    test("the rename field opens where the name was", () => {
        mountContents()
        const label = getRect("vfrow-label-a")
        doubleClickRowName("vfrow-label-a")
        settle()
        expect(elementExists("vfrow-name-input-a")).toBe(true)
        const input = getRect("vfrow-name-input-a")
        expect(Math.abs(input.x - label.x)).toBeLessThan(0.5)
        expect(Math.abs((input.y + input.height / 2) - (label.y + label.height / 2))).toBeLessThan(1)
    })
})
