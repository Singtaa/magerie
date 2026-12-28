// Drivability affordance UI (#505, follow-through on the 2026-07-28 audit).
//
// Three affordances make param-driving discoverable:
//   1. Param-driving input ports (alignWithParam) render as DIAMONDS - the
//      PortShape family reserve - so drivable rows carry a passive,
//      always-visible signal distinct from content inputs.
//   2. A wired (non-curve-driven) numeric control keeps its PLAIN label -
//      the read-only handle + mirrored value are the affordance. A "(wired)"
//      suffix shipped briefly and was removed on user feedback (crowded the
//      row, pushed the value text into the clip edge); curve-driven keeps
//      "(at playhead)" because THE-RULE write-through needs the callout.
//   3. Hovering a diamond port shows a tooltip naming the driven param and
//      surfacing the otherwise-invisible Alt-click Curve sugar.

import React from "react"
import {
    describe, test, expect, mountTestHarness, hover, getElement,
    elementExists, advanceFrames, flushAll, settle, getText,
} from "./framework"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph/types"
import { TooltipProvider, DWELL_DEFAULT_MS } from "../src/tooltip"

function blurGraph(connections: Graph["connections"] = [], extraNodes: Graph["nodes"] = []): Graph {
    const blur = createGraphNode({ type: "blur", x: 420, y: 140, id: "b1" })
    return { nodes: [blur, ...extraNodes], connections }
}

describe("drivability affordance: diamond ports (#505)", () => {
    test("param-driving input renders a diamond; content input stays a circle", async () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={blurGraph()} />)
        await settle("elementExists('port-b1-b1-in-param-radius')", () => elementExists("port-b1-b1-in-param-radius"))

        // The Path testID carries the resolved shape.
        expect(elementExists("port-b1-b1-in-param-radius-shape-diamond")).toBe(true)
        expect(elementExists("port-b1-b1-in-param-radius-shape-circle")).toBe(false)
        expect(elementExists("port-b1-b1-in-image-shape-circle")).toBe(true)
        expect(elementExists("port-b1-b1-in-image-shape-diamond")).toBe(false)

        // Ink pin: the diamond's center actually renders the numeric-family
        // fill (green-dominant), not background - shape swap must not lose
        // the dot visually.
        magerie.forceRender()
        const rect = getElement("port-b1-b1-in-param-radius")!.getScreenRect()
        const px = magerie.readPixel(Math.round(rect.x + rect.width / 2), Math.round(rect.y + rect.height / 2))
        expect(px).toBeTruthy()
        if (!px) return
        expect(px.g > px.b).toBe(true)
        expect(px.g > 80).toBe(true)
    })

    test("output ports never take the diamond, even on nodes with drivable params", async () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={blurGraph()} />)
        await settle("elementExists('port-b1-b1-out-image')", () => elementExists("port-b1-b1-out-image"))
        expect(elementExists("port-b1-b1-out-image-shape-circle")).toBe(true)
        expect(elementExists("port-b1-b1-out-image-shape-diamond")).toBe(false)
    })
})

describe("drivability affordance: wired numeric label (#505)", () => {
    test("a non-curve driver keeps the plain label (no suffix)", async () => {
        const math = createGraphNode({ type: "math", x: 80, y: 140, id: "m1" })
        const graph = blurGraph(
            [{
                id: "w1",
                fromNodeId: "m1", fromPortId: "m1-out-result",
                toNodeId: "b1", toPortId: "b1-in-param-radius",
            }],
            [math],
        )
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} />)
        await settle("elementExists('param-track-b1-radius-label')", () => elementExists("param-track-b1-radius-label"))
        expect(getText("param-track-b1-radius-label")).toBe("Radius")
    })

    test("unwired drivable params keep the plain label", async () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={blurGraph()} />)
        await settle("elementExists('param-track-b1-radius-label')", () => elementExists("param-track-b1-radius-label"))
        expect(getText("param-track-b1-radius-label")).toBe("Radius")
    })

    test("a curve driver keeps the (at playhead) label", async () => {
        const curve = createGraphNode({
            type: "curve", x: 80, y: 140, id: "c1",
            params: { points: [{ t: 0, v: 10 }], duration: 5, vMin: 0, vMax: 100 },
        })
        const graph = blurGraph(
            [{
                id: "w1",
                fromNodeId: "c1", fromPortId: "c1-out-value",
                toNodeId: "b1", toPortId: "b1-in-param-radius",
            }],
            [curve],
        )
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} />)
        await settle("elementExists('param-track-b1-radius-label')", () => elementExists("param-track-b1-radius-label"))
        expect(getText("param-track-b1-radius-label")).toBe("Radius (at playhead)")
    })
})

describe("drivability affordance: port tooltip (#505)", () => {
    test("hovering a diamond port shows the drives/alt-click hint after the dwell", async () => {
        mountTestHarness(
            <TooltipProvider>
                <NodeGraphWithProviders initialGraph={blurGraph()} />
            </TooltipProvider>,
        )
        await settle("elementExists('port-b1-b1-in-param-radius')", () => elementExists("port-b1-b1-in-param-radius"))

        hover("port-b1-b1-in-param-radius")
        magerie.advanceTime(DWELL_DEFAULT_MS + 220)
        flushAll()
        advanceFrames(2)
        expect(elementExists("tooltip")).toBe(true)
        expect(getText("tooltip-title")).toBe(`Drives "Radius"`)
        expect(elementExists("tooltip-shortcut")).toBe(true)
    })

    test("content input ports show no tooltip", async () => {
        mountTestHarness(
            <TooltipProvider>
                <NodeGraphWithProviders initialGraph={blurGraph()} />
            </TooltipProvider>,
        )
        await settle("elementExists('port-b1-b1-in-image')", () => elementExists("port-b1-b1-in-image"))

        hover("port-b1-b1-in-image")
        magerie.advanceTime(DWELL_DEFAULT_MS + 220)
        flushAll()
        advanceFrames(2)
        expect(elementExists("tooltip")).toBe(false)
        // Liveness: the same hover and dwell on a diamond port shows one.
        hover("port-b1-b1-in-param-radius")
        magerie.advanceTime(DWELL_DEFAULT_MS + 220)
        flushAll()
        advanceFrames(2)
        expect(elementExists("tooltip")).toBe(true)
    })
})
