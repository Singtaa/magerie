// Frame Contents follows the board's WHOLE member selection (#988): every
// Shift-picked row reaches Group, and so does a multi-select made on the
// board. The pins: click 4, Shift 5, 6, 7, Group holds all four; a Shift
// toggle takes a row back out; a plain click replaces the run.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, expectElement, getElement, click } from "./framework"
import { NodeGraphWithProviders, selectNode, showFrameContents } from "./node-graph-utils"
import type { NodeGraphAction, Graph } from "../src/node-graph/types"
import type { GraphNode, VectorPath } from "../src/graph-model"

const SHIFT = { modifiers: magerie.Modifier.Shift }

function frame(id: string, x: number, y: number, w: number, h: number): GraphNode {
    return {
        id, type: "vectorFrame", x, y, label: id,
        inputs: [], outputs: [{ id: `${id}-out-image`, name: "Image", type: "image" }],
        width: w, height: h, params: { width: w, height: h },
    }
}

function memberRect(id: string, x: number, y: number, size: number, frameId: string): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id,
        anchors: [a(x, y), a(x + size, y), a(x + size, y + size), a(x, y + size)],
        closed: true,
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 },
        frameId,
    }
}

function tapAt(x: number, y: number, shift = false) {
    magerie.injectPointerEvent("down", x, y, shift ? SHIFT : undefined)
    magerie.injectPointerEvent("up", x, y, shift ? SHIFT : undefined)
    flushAll()
}

function tapRow(id: string, shift = false) {
    const r = getElement(`vfrow-${id}`)!.getScreenRect()
    tapAt(r.x + r.width / 2, r.y + r.height / 2, shift)
}

/** Four paths in a row, the shape of the field report's Paths 4 to 7. */
const PATHS: [string, number][] = [["p4", 330], ["p5", 410], ["p6", 490], ["p7", 570]]

function mountFour(log: NodeGraphAction[]) {
    const graph: Graph = {
        // 300 px in, so Contents, left of the Frame, covers none of it.
        nodes: [frame("vf1", 300, 100, 360, 200)],
        connections: [],
        annotations: { strokes: [], paths: PATHS.map(([id, x]) => memberRect(id, x, 140, 50, "vf1")) },
    }
    magerie.setWindowSize?.(1000, 800)
    mountTestHarness(
        <NodeGraphWithProviders initialGraph={graph} onAction={(a: NodeGraphAction) => log.push(a)} activeDesignTool="pointer" />,
    )
    flushAll()
    expect(selectNode("vf1")).toBe(true)
    flushAll()
    showFrameContents()
    flushAll()
    expectElement("vfrow-p4").toHaveNonZeroSize()
}

function groupedPathIds(log: NodeGraphAction[]): string[] | undefined {
    const g = log.find(a => a.type === "createVectorGroup") as Extract<NodeGraphAction, { type: "createVectorGroup" }> | undefined
    return g ? [...g.childPathIds].sort() : undefined
}

describe("Frame Contents multi-select (#988)", () => {
    test("click a row, Shift-click three more, Group: the group holds all four", () => {
        const log: NodeGraphAction[] = []
        mountFour(log)
        tapRow("p4")
        tapRow("p5", true)
        tapRow("p6", true)
        tapRow("p7", true)
        // Liveness: the board really holds all four picks.
        for (const [id] of PATHS) expectElement(`vector-path-selection-${id}`).toHaveNonZeroSize()

        click("vector-frame-group-btn-vf1")
        flushAll()
        expect(groupedPathIds(log)).toEqual(["p4", "p5", "p6", "p7"])
    })

    test("a multi-select made on the BOARD is what Group groups", () => {
        const log: NodeGraphAction[] = []
        mountFour(log)
        tapAt(355, 165)
        tapAt(435, 165, true)
        tapAt(515, 165, true)
        expectElement("vector-path-selection-p6").toHaveNonZeroSize()
        expectElement("vfrow-p4").toHaveNonZeroSize()

        click("vector-frame-group-btn-vf1")
        flushAll()
        expect(groupedPathIds(log)).toEqual(["p4", "p5", "p6"])
    })

    test("a Shift-click on a picked row takes it back out of the group", () => {
        const log: NodeGraphAction[] = []
        mountFour(log)
        tapRow("p4")
        tapRow("p5", true)
        tapRow("p6", true)
        tapRow("p5", true)
        click("vector-frame-group-btn-vf1")
        flushAll()
        expect(groupedPathIds(log)).toEqual(["p4", "p6"])
    })

    test("a plain row click after a run replaces the selection", () => {
        const log: NodeGraphAction[] = []
        mountFour(log)
        tapRow("p4")
        tapRow("p5", true)
        tapRow("p7")
        click("vector-frame-group-btn-vf1")
        flushAll()
        expect(groupedPathIds(log)).toEqual(["p7"])
    })
})
