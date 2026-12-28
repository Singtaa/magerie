// Parameter-aligned rows measure themselves (#793): every animatable param
// has an aligned in-param-<key> port, and its row's onLayout reports the row
// centre so the port dot and its wire sit on the row. That report must not
// re-render the whole NodeGraph body: in the real app it fired once per new
// row (690 callbacks, ~1.9 s of JS while an agent added 160 nodes in four
// batches) and twice per node added from the menu (~12 ms each add).
//
// The render count (getNodeGraphRenderCount) pins the cost; the port-dot
// and wire-endpoint assertions pin that the measurement still lands.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, getPathBounds } from "./framework"
import { NodeGraph, createGraphNode, getNodeGraphRenderCount } from "../src/node-graph"
import { getPortCenter } from "./node-graph-utils"
import type { Graph } from "../src/graph-model"
import "../src/nodes"

const renderCount = () => getNodeGraphRenderCount()

function blurs(count: number): Graph {
    const nodes = []
    for (let i = 0; i < count; i++) {
        nodes.push(createGraphNode({ type: "blur", x: 80 + (i % 4) * 260, y: 80 + Math.floor(i / 4) * 320, id: `pl-blur-${i}` }))
    }
    return { nodes, connections: [] }
}

function mountedRenders(graph: Graph): number {
    const before = renderCount()
    mountTestHarness(<NodeGraph initialGraph={graph} />)
    flushAll()
    return renderCount() - before
}

describe("param-row layout (#793): measured without re-rendering NodeGraph", () => {
    test("mounting eight nodes with aligned rows renders NodeGraph as often as mounting one", () => {
        magerie.setWindowSize(1280, 800)
        const one = mountedRenders(blurs(1))
        const eight = mountedRenders(blurs(8))
        // Liveness: the rows are mounted and their aligned port dots exist.
        expect(getPortCenter("pl-blur-7", "pl-blur-7-in-param-radius")).not.toBe(null)
        expect(one).toBeGreaterThan(0)
        console.log(`[param-layout] NodeGraph renders mounting 1 node: ${one}, 8 nodes: ${eight}`)
        // Each node's row report used to add a NodeGraph render.
        expect(eight - one).toBeLessThanOrEqual(1)
    })

    test("the aligned port dot and its wire endpoint sit on the measured row", () => {
        magerie.setWindowSize(1280, 800)
        // Two wires into one blur: a control into its image input (a fixed
        // port row) and one into its aligned radius port (a measured row).
        // Sources sit above the blur, so each wire's lowest point is its
        // target end (horizontal tangents: the bezier's y extent is its ends).
        const noise = createGraphNode({ type: "noise", x: 60, y: 20, id: "pl-noise" })
        const num = createGraphNode({ type: "number", x: 60, y: 40, id: "pl-num" })
        const blur = createGraphNode({ type: "blur", x: 520, y: 220, id: "pl-blur" })
        const alignedPort = blur.inputs.find(p => p.alignWithParam === "radius")
        const imagePort = blur.inputs.find(p => !p.alignWithParam)
        expect(alignedPort).not.toBe(undefined)
        expect(imagePort).not.toBe(undefined)
        const graph: Graph = {
            nodes: [noise, num, blur],
            connections: [
                { id: "pl-ctl", fromNodeId: noise.id, fromPortId: noise.outputs[0].id, toNodeId: blur.id, toPortId: imagePort!.id },
                { id: "pl-conn", fromNodeId: num.id, fromPortId: num.outputs[0].id, toNodeId: blur.id, toPortId: alignedPort!.id },
            ],
        }
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        flushAll()

        // Where the wire's bounds end below its target dot (they include the
        // stroke, so a correct wire still overhangs by a pixel or two).
        const overhang = (conn: string, port: string): number => {
            const dot = getPortCenter(blur.id, port)
            const wire = getPathBounds(`connection-${conn}`)
            expect(dot).not.toBe(null)
            expect(wire).not.toBe(null)
            return wire!.y + wire!.height - dot!.y
        }
        // The dot sits on its slider track (the measured row), not the estimate...
        const dot = getPortCenter(blur.id, alignedPort!.id)!
        const track = magerie.findElementByTestId("param-track-pl-blur-radius")
        expect(track).not.toBe(undefined)
        const t = track!.getScreenRect()
        expect(dot.y).toBeGreaterThan(t.y - 8)
        expect(dot.y).toBeLessThan(t.y + t.height + 8)
        // ...and its wire ends on it. Measured on the Mac: the aligned wire
        // overhangs its dot by 2.5 px, the control by 2.0 (the bounds carry
        // the 2 px stroke plus antialiasing). Relative to the control within
        // 1 px, and absolutely within the stroke plus 1 px, so a shift both
        // wires share still fails.
        const aligned = overhang("pl-conn", alignedPort!.id)
        expect(Math.abs(aligned - overhang("pl-ctl", imagePort!.id))).toBeLessThanOrEqual(1)
        expect(aligned).toBeGreaterThanOrEqual(0)
        expect(aligned).toBeLessThanOrEqual(3)
    })
})
