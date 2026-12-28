// A click outside the board's open dropdown list closes the list and does
// nothing else, a click on its trigger included: the board never reads it
// as a press on empty board. The bug: a second click on the Blend mode field
// de-selected the item and the inspector went empty.

import React from "react"
import { describe, test, expect, expectElement, mountTestHarness, flushAll, advanceFrames, elementExists, click, getRect, pointerSequence, settle } from "./framework"
import { showFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { createGraphNode, useGraphActions } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorPath } from "../src/graph-model"
import { TooltipProvider } from "../src/tooltip"

const hasRect = (id: string) => { try { return getRect(id).width > 0 } catch { return false } }
const A = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })

function frame(): GraphNode {
    return { id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame", inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }], params: { width: 400, height: 300, clipContents: false } }
}
const bar = (id: string, x: number, y: number): VectorPath =>
    ({ id, anchors: [A(x, y), A(x + 100, y), A(x + 100, y + 40), A(x, y + 40)], closed: true, style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, order: 0, frameId: "vf1" })

function Board({ initial }: { initial: Graph }) {
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    return (
        <TooltipProvider>
            <NodeGraphTestWrapper initialGraph={graph} actionLog={actionLog} onAction={(a: NodeGraphAction) => handleAction(a)}
                activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />
        </TooltipProvider>
    )
}

/** m1 in vf1 at (150..250, 150..190), picked, at the report's window size,
 *  with the Frame's Contents open, where its Blend is. */
function mountPickedMember(): void {
    mountTestHarness(<Board initial={{ nodes: [frame()], connections: [], annotations: { strokes: [], paths: [bar("m1", 150, 150)] } }} />)
    magerie.setWindowSize(1920, 1080)
    advanceFrames(2)
    flushAll()
    pointerSequence([{ type: "down", x: 200, y: 170 }, { type: "up", x: 200, y: 170 }])
    magerie.forceRender(); flushAll()
    advanceFrames(2)
    showFrameContents()
    flushAll()
    advanceFrames(2)
}

const BLEND = "frame-blend-mode-vf1-toggle"

async function openList(trigger: string): Promise<void> {
    click(trigger)
    await settle("hasRect('node-dropdown')", () => hasRect("node-dropdown"))
}

describe("a second click on an open dropdown's trigger", () => {
    test("the Frame's Blend: the list closes, the member stays picked", async () => {
        mountPickedMember()
        // Liveness: the tap picked m1 and Contents shows its Blend.
        expect(elementExists("vector-path-selection-m1")).toBe(true)
        expectElement(BLEND).toBeVisible()
        await openList(BLEND)
        // The open list's backdrop lies over the trigger and takes the press.
        click(BLEND, { allowMiss: true })
        flushAll()
        advanceFrames(2)
        expect(hasRect("node-dropdown")).toBe(false)
        expect(elementExists("vector-path-selection-m1")).toBe(true)
        expectElement(BLEND).toBeVisible()
    })

    test("an Image node's Layers blend: the list closes, the popover and the node stay", async () => {
        magerie.setWindowSize(1280, 800)
        const img = createGraphNode({ type: "image", id: "img1", x: 200, y: 60 })
        img.width = 240
        img.height = 240
        mountTestHarness(<NodeGraphTestWrapper initialGraph={{ nodes: [img], connections: [] }} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />)
        flushAll()
        click("node-img1")
        await settle("hasRect('node-layers-badge-img1')", () => hasRect("node-layers-badge-img1"))
        click("node-layers-badge-img1")
        await settle("hasRect('layers-blend-mode')", () => hasRect("layers-blend-mode"))
        await openList("layers-blend-mode")
        click("layers-blend-mode", { allowMiss: true })
        flushAll()
        advanceFrames(2)
        expect(hasRect("node-dropdown")).toBe(false)
        expect(hasRect("layers-blend-mode")).toBe(true)
        expect(hasRect("node-layers-badge-img1")).toBe(true)
    })
})

describe("a click on the empty board while a list is open", () => {
    test("closes the list and keeps the member picked", async () => {
        mountPickedMember()
        await openList(BLEND)
        // Empty board: right of the Frame, clear of the panel south of it.
        pointerSequence([{ type: "down", x: 1500, y: 200 }, { type: "up", x: 1500, y: 200 }])
        magerie.forceRender(); flushAll()
        advanceFrames(2)
        expect(hasRect("node-dropdown")).toBe(false)
        expect(elementExists("vector-path-selection-m1")).toBe(true)
    })

    test("held out: with no list open, the same click lets go of the member", () => {
        mountPickedMember()
        expect(elementExists("vector-path-selection-m1")).toBe(true)
        pointerSequence([{ type: "down", x: 1500, y: 200 }, { type: "up", x: 1500, y: 200 }])
        magerie.forceRender(); flushAll()
        advanceFrames(2)
        expect(elementExists("vector-path-selection-m1")).toBe(false)
    })
})
