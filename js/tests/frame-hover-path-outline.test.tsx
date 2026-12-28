// The hover outline of a path is the path's own shape, not its box (#1011,
// Figma), in a 1 pt line at any zoom: on a diamond it runs along the edges
// and leaves the box's corners empty; on a ring it traces the hole's edge
// and nothing fills the hole; at zoom 4 the line is still about 1 pt wide.
// Read in pixels: the accent where the outline is, and not where it isn't.
//
// Board at scale 1 (or 4), origin 0. Frame vf1 at (100, 100), 400 x 300,
// white. Shapes are black, so the accent (blue well above red) stands out.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, elementExists, advanceFrames, pointerSequence, pixelAt } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph"
import type { Graph, GraphNode, VectorPath, VectorAnchor } from "../src/graph-model"

function frame(): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false, snap: { shapes: false, frame: false, pixels: false, distances: false } },
    }
}

const a = (x: number, y: number, newSubpath?: boolean): VectorAnchor =>
    ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0, ...(newSubpath ? { newSubpath: true } : {}) })

function shape(id: string, anchors: VectorAnchor[], order: number, evenodd?: boolean): VectorPath {
    return {
        id, anchors, closed: true, order, frameId: "vf1",
        // eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
        style: { fill: "#000000", stroke: "none", strokeWidth: 0, ...(evenodd ? { fillRule: "evenodd" as const } : {}) },
    }
}

// A diamond round (200, 250), radius 50: its box is 150..250 x 200..300.
const DIAMOND = shape("d1", [a(200, 200), a(250, 250), a(200, 300), a(150, 250)], 0)
// A square ring: outer 330..430 x 180..280, the hole 360..400 x 210..250.
const RING = shape("r1", [
    a(330, 180), a(430, 180), a(430, 280), a(330, 280),
    a(360, 210, true), a(400, 210), a(400, 250), a(360, 250),
], 1, true)
// A plain square for the zoom read: 130..170 x 140..180.
const SQUARE = shape("s1", [a(130, 140), a(170, 140), a(170, 180), a(130, 180)], 2)

function RoundTrip({ initial, scale }: { initial: Graph; scale: number }) {
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    return (
        <NodeGraphTestWrapper
            initialGraph={graph}
            actionLog={actionLog}
            onAction={(act: NodeGraphAction) => handleAction(act)}
            activeDesignTool="pointer"
            initialViewport={{ x: 0, y: 0, scale }}
        />
    )
}

function mount(scale = 1) {
    magerie.injectModifierState(0)
    magerie.setWindowSize(1100, 900)
    const annotations = { strokes: [], paths: [DIAMOND, RING, SQUARE], groups: [] }
    mountTestHarness(<RoundTrip initial={{ nodes: [frame()], connections: [], annotations }} scale={scale} />)
    flushAll()
}

/** The pointer at (x, y), no button down. */
function point(x: number, y: number) {
    pointerSequence([{ type: "move", x, y, buttons: 0 }])
    advanceFrames(1)
}

/** The accent's blue stands well above its red; black, white and grey don't. */
function accentAt(x: number, y: number): boolean {
    const p = pixelAt(x, y)
    return p.b - p.r > 60
}

describe("frame hover outline: a path's own shape", () => {
    test("a diamond: the line runs on its edges, the box's corners stay empty", () => {
        mount()
        point(200, 250)
        // Liveness: the diamond is the one outlined.
        expect(elementExists("frame-hover-d1")).toBe(true)
        expect(accentAt(225, 225), "on the top-right edge").toBe(true)
        expect(accentAt(174, 225), "on the top-left edge").toBe(true)
        // Where a box would run: its left edge and top edge, off the diamond.
        expect(accentAt(149, 210), "the box's left edge").toBe(false)
        expect(accentAt(160, 199), "the box's top edge").toBe(false)
    })

    test("a ring: the hole's edge is traced and nothing fills the hole", () => {
        mount()
        point(340, 230)
        expect(elementExists("frame-hover-r1")).toBe(true)
        expect(accentAt(359, 230) || accentAt(360, 230), "on the hole's left edge").toBe(true)
        const hole = pixelAt(380, 230)
        expect(hole.r > 240 && hole.g > 240 && hole.b > 240, "the hole is the Frame's white").toBe(true)
    })

    test("at zoom 4 the line is still about 1 pt wide", () => {
        mount(4)
        // The square's left edge is at x 520 on screen.
        point(600, 640)
        expect(elementExists("frame-hover-s1")).toBe(true)
        let run = 0
        for (let x = 512; x <= 528; x++) if (accentAt(x, 640)) run++
        // Liveness: the edge is drawn at all.
        expect(run, "accent pixels across the edge").toBeGreaterThan(0)
        // A line that scaled with the board would be 4 pt here.
        expect(run, "accent pixels across the edge").toBeLessThanOrEqual(2)
    })
})
