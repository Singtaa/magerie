// #508 finish: crop-rect editor, histogram backdrop opt-ins, colorPalette
// outputCount cleanup.
//
// Pins:
//   1. threshold/histogramScan/histogramRange declare inputHistogram (the
//      engine seam + strip render are generic and already pinned by the
//      levels suites); threshold additionally maps its black handle.
//   2. colorPalette outputCount is a numeric slider; v1 select strings
//      migrate; the executor tolerates both.
//   3. CropRectEditor: renders the window + dim + corners for the crop
//      capability; body drag moves all four edges preserving the span;
//      corner drag resizes its two edges with the min-span clamp.
//
// Interaction tests mount NodeParameters STANDALONE (the curve-node
// recipe).

import React from "react"
import {
    describe, test, expect, mountTestHarness, elementExists, getElement,
    pointerSequence, advanceFrames, settle,
} from "./framework"
import { actionLog, type ActionLog } from "./test-helpers"
import { nodeRegistry } from "../src/nodes"
import { colorPaletteNode } from "../src/nodes/filters/colorPalette"
import { NodeParameters } from "../src/node-graph/controls"

// 1. Backdrop opt-ins

describe("histogram backdrop opt-ins (#508)", () => {
    test("threshold/histogramScan/histogramRange declare inputHistogram", () => {
        for (const type of ["threshold", "histogramScan", "histogramRange"]) {
            expect(`${type}:${nodeRegistry.get(type)?.capabilities?.inputHistogram}`).toBe(`${type}:true`)
        }
    })

    test("threshold maps its black handle to the threshold param", () => {
        expect(nodeRegistry.get("threshold")?.capabilities?.histogramHandles?.black).toBe("threshold")
    })

    test("threshold renders the strip + black handle in the params body", () => {
        mountTestHarness(
            <NodeParameters
                nodeId="th1"
                nodeType="threshold"
                params={{ threshold: 0.5, smooth: false, smoothness: 0.05 }}
                onChange={() => {}}
            />,
        )
        advanceFrames(2)
        expect(elementExists("histogram-strip-th1")).toBe(true)
        expect(elementExists("histogram-handle-black-th1")).toBe(true)
        // No gamma/white roles mapped: no glyphs for them.
        expect(elementExists("histogram-handle-gamma-th1")).toBe(false)
        expect(elementExists("histogram-handle-white-th1")).toBe(false)
    })
})

// 2. colorPalette outputCount

describe("colorPalette numeric outputCount (#508)", () => {
    test("schema is a 1..12 slider; v1 select strings migrate", () => {
        const schema = colorPaletteNode.parameters.outputCount as { type: string; min?: number; max?: number }
        expect(schema.type).toBe("slider")
        expect(schema.min).toBe(1)
        expect(schema.max).toBe(12)
        expect(colorPaletteNode.migrateParams!(1, { outputCount: "7" }).outputCount).toBe(7)
        expect(colorPaletteNode.migrateParams!(1, { outputCount: "junk" }).outputCount).toBe(4)
        expect(colorPaletteNode.migrateParams!(1, {}).outputCount).toBe(4)
    })
})

// 3. Crop rect overlay (on the preview, the modern on-image control; full
// NodeGraph harness like the transform-gizmo tests)

import { NodeGraphWithProviders } from "./node-graph-utils"
import { createGraphNode } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"

function mountCrop() {
    const node = createGraphNode({ type: "crop", x: 200, y: 100, id: "cr1" })
    node.params = { left: 0.2, top: 0.2, right: 0.8, bottom: 0.8 }
    const graph: Graph = { nodes: [node], connections: [] }
    const actions = actionLog<NodeGraphAction>()
    mountTestHarness(
        <NodeGraphWithProviders
            initialGraph={graph}
            onAction={actions.push}
        />,
    )
    return actions
}

function finalOf(actions: ActionLog<NodeGraphAction>, key: string) {
    return actions.ofType("paramChange").filter(a => a.paramKey === key && !a.interim)
        .map(a => a.value as number).pop()
}

describe("crop rect overlay (#508)", () => {
    test("renders the window and corner handles over the preview", async () => {
        mountCrop()
        await settle("elementExists('crop-rect-cr1')", () => elementExists("crop-rect-cr1"))
        expect(elementExists("crop-rect-window-cr1")).toBe(true)
        expect(elementExists("crop-rect-corner-cr1")).toBe(true)
    })

    test("body drag moves the window, preserving the span", async () => {
        const actions = mountCrop()
        await settle("elementExists('crop-rect-cr1')", () => elementExists("crop-rect-cr1"))
        const r = getElement("crop-rect-cr1")!.getScreenRect()
        const sx = r.x + r.width * 0.5
        const sy = r.y + r.height * 0.5
        pointerSequence([
            { type: "down", x: sx, y: sy },
            { type: "move", x: sx + r.width * 0.05, y: sy + r.height * 0.05 },
            { type: "move", x: sx + r.width * 0.1, y: sy + r.height * 0.1 },
            { type: "up", x: sx + r.width * 0.1, y: sy + r.height * 0.1 },
        ])
        const left = finalOf(actions, "left")
        const right = finalOf(actions, "right")
        const top = finalOf(actions, "top")
        const bottom = finalOf(actions, "bottom")
        expect(left !== undefined && right !== undefined && top !== undefined && bottom !== undefined).toBe(true)
        if (left === undefined || right === undefined || top === undefined || bottom === undefined) return
        expect(Math.abs(left - 0.3) <= 0.03).toBe(true)
        expect(Math.abs((right - left) - 0.6) <= 0.02).toBe(true)
        expect(Math.abs((bottom - top) - 0.6) <= 0.02).toBe(true)
        expect(actions.ofType("paramChange").some(a => a.paramKey === "left" && a.interim)).toBe(true)
    })

    test("corner drag resizes its two edges only, with the min-span clamp", async () => {
        const actions = mountCrop()
        await settle("elementExists('crop-rect-corner-cr1')", () => elementExists("crop-rect-corner-cr1"))
        const corner = getElement("crop-rect-corner-cr1")!.getScreenRect()
        const r = getElement("crop-rect-cr1")!.getScreenRect()
        const kx = corner.x + corner.width / 2
        const ky = corner.y + corner.height / 2
        // Drag the top-left corner to (0.1, 0.3) of the overlay.
        pointerSequence([
            { type: "down", x: kx, y: ky },
            { type: "move", x: r.x + r.width * 0.1, y: r.y + r.height * 0.3 },
            { type: "up", x: r.x + r.width * 0.1, y: r.y + r.height * 0.3 },
        ])
        const left = finalOf(actions, "left")
        const top = finalOf(actions, "top")
        expect(left !== undefined && top !== undefined).toBe(true)
        if (left === undefined || top === undefined) return
        expect(Math.abs(left - 0.1) <= 0.03).toBe(true)
        expect(Math.abs(top - 0.3) <= 0.03).toBe(true)
        expect(finalOf(actions, "right")).toBe(undefined)
        expect(finalOf(actions, "bottom")).toBe(undefined)
        // Clamp: a second drag far past the opposite corner stops at min span.
        const corner2 = getElement("crop-rect-corner-cr1")!.getScreenRect()
        pointerSequence([
            { type: "down", x: corner2.x + corner2.width / 2, y: corner2.y + corner2.height / 2 },
            { type: "move", x: r.x + r.width * 0.98, y: r.y + r.height * 0.98 },
            { type: "up", x: r.x + r.width * 0.98, y: r.y + r.height * 0.98 },
        ])
        const left2 = finalOf(actions, "left")
        expect(left2 !== undefined && left2 <= 0.78 + 0.001).toBe(true)
    })
})
