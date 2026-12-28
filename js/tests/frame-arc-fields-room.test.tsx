// Arc's Start, Sweep and Ratio have room, not crammed on a single line: Start
// and Sweep share a row as X and Y do, Ratio has its own as Opacity does, and
// at the panel's width every label and value fits with a gap between them,
// the widest values typed: a Start of 359.5, a Sweep of -180 and a Ratio of
// 100%.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, click, getRect, getTextTruncation } from "./framework"
import { selectNode, showFrameContents } from "./node-graph-utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import type { GraphNode, VectorPath } from "../src/graph-model"
import { arcAnchors, type EllipseArc } from "../src/vector"

function frame(): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 300, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 300, height: 300, clipContents: false },
    }
}

/** A red ellipse of radius 80 about (250, 250), cut to `arc` as its fields leave it. */
const disc = (arc: EllipseArc): VectorPath => ({
    id: "e1", ...arcAnchors({ cx: 250, cy: 250, rx: 80, ry: 80 }, arc),
    style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1", arc,
})

function mountArc(arc: EllipseArc): void {
    magerie.setWindowSize?.(1100, 900)
    mountTestHarness(<NodeGraphTestWrapper initialGraph={{ nodes: [frame()], connections: [], annotations: { strokes: [], paths: [disc(arc)] } }}
        activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />)
    flushAll()
    expect(selectNode("vf1")).toBe(true)
    flushAll()
    showFrameContents()
    flushAll()
    click("vfrow-e1")
    flushAll()
    flushAll()
}

const FIELDS = ["start", "sweep", "ratio"]

describe("Arc's fields have room", () => {
    test("Start and Sweep share a row; Ratio is on the next", () => {
        mountArc({ start: 359.5, sweep: -180, ratio: 1 })
        const [s, w, r] = FIELDS.map(f => getRect(`frame-arc-${f}-vf1`))
        expect(Math.abs(s.y - w.y)).toBeLessThan(1)
        expect(r.y).toBeGreaterThan(s.y + s.height)
    })

    test("each label and its value fit, with a gap, at the widest values", () => {
        mountArc({ start: 359.5, sweep: -180, ratio: 1 })
        const box = getRect("frame-arc-fields-vf1")
        for (const f of FIELDS) {
            const id = `frame-arc-${f}-vf1`
            const label = getRect(`${id}-label`), value = getRect(id)
            expect(getTextTruncation(id).isTruncated).toBe(false)
            expect(getTextTruncation(`${id}-label`).isTruncated).toBe(false)
            expect(value.x - (label.x + label.width)).toBeGreaterThan(8)
            expect(value.x + value.width).toBeLessThanOrEqual(box.x + box.width)
        }
    })
})
