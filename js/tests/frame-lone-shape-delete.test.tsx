// Delete on a lone selected shape removes the shape, never its Frame
// (#1026). A lone framed shape in its box has no path editor until its
// points open, so the members' Delete takes the key; before, it fell to the
// board's Delete, which took the selected Frame node with it. With the
// points open the path editor's Delete still goes first.
//
// Board at scale 1, origin 0: world = window px. Frame vf1 at (100, 100),
// 400 x 300; p1 loose at (130, 140), 60 x 60; p2 loose beside it.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, clickAt, pointerSequence } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { hideFrameContents } from "./node-graph-utils"
import { scopesForTests } from "../src/keybindings/testing"
import { useGraphActions } from "../src/node-graph"
import type { NodeGraphAction, Graph, GraphNode } from "../src/node-graph"
import type { VectorPath } from "../src/graph-model"

function frame(): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false, snap: { shapes: false, frame: false, pixels: false, distances: false } },
    }
}

function rect(id: string, x: number, y: number, w: number, h: number, order: number): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id, anchors: [a(x, y), a(x + w, y), a(x + w, y + h), a(x, y + h)], closed: true, order,
        // eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1",
    }
}

let board: Graph = { nodes: [], connections: [] }

function Board() {
    const initial: Graph = { nodes: [frame()], connections: [], annotations: { strokes: [], paths: [rect("p1", 130, 140, 60, 60, 0), rect("p2", 330, 140, 40, 40, 1)] } }
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    board = graph
    return (
        <NodeGraphTestWrapper
            initialGraph={graph}
            actionLog={actionLog}
            onAction={(a: NodeGraphAction) => handleAction(a)}
            activeDesignTool="pointer"
            initialViewport={{ x: 0, y: 0, scale: 1 }}
        />
    )
}

function mount() {
    magerie.setWindowSize(1200, 900)
    mountTestHarness(<Board />)
    flushAll()
    advanceFrames(3)
    // Contents, left of a Frame this near the board's edge, would cover it.
    hideFrameContents()
}

/** Press the Frame's own body, the way a person selects it. */
function selectFrame() {
    const r = magerie.findElementByTestId("node-vf1")!.getScreenRect()
    pointerSequence([{ type: "down", x: r.x + 20, y: r.y + 20 }, { type: "up", x: r.x + 20, y: r.y + 20 }])
    flushAll()
    advanceFrames(2)
}

function tap(x: number, y: number) {
    clickAt(x, y)
    advanceFrames(1)
}

function key(k: string) {
    magerie.injectKey(k, k)
    flushAll()
    advanceFrames(2)
}

const what = () => {
    const p1 = board.annotations?.paths?.find(p => p.id === "p1")
    return `nodes ${board.nodes.map(n => n.id).join(",")}, p1 ${p1 ? `${p1.anchors.length} anchors` : "gone"}, paths ${board.annotations?.paths?.length ?? 0}`
}

describe("Delete on a lone selected shape (#1026)", () => {
    test("Frame selected, then a shape: Delete removes the shape and keeps the Frame", () => {
        mount()
        selectFrame()
        tap(160, 170)
        expect(scopesForTests()).toContain("node:vectorFrame")
        expect(scopesForTests()).toContain("members")
        key("Delete")
        expect(what()).toBe("nodes vf1, p1 gone, paths 1")
    })

    test("a shape alone: Delete removes the shape", () => {
        mount()
        tap(160, 170)
        expect(scopesForTests()).toContain("members")
        key("Delete")
        expect(what()).toBe("nodes vf1, p1 gone, paths 1")
    })

    test("points open, a point selected: Delete removes the point, not the shape", () => {
        mount()
        selectFrame()
        tap(160, 170)
        key("Enter")
        tap(130, 140)
        key("Delete")
        expect(what()).toBe("nodes vf1, p1 3 anchors, paths 2")
    })

    test("points open, no point selected: Delete removes the shape and keeps the Frame", () => {
        mount()
        selectFrame()
        tap(160, 170)
        key("Enter")
        expect(scopesForTests()).toContain("edit:path")
        key("Delete")
        expect(what()).toBe("nodes vf1, p1 gone, paths 1")
    })

    test("the Frame selected alone: Delete removes the Frame", () => {
        mount()
        selectFrame()
        expect(scopesForTests()).not.toContain("members")
        key("Delete")
        expect(board.nodes.map(n => n.id)).toEqual([])
    })
})
