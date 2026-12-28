// Frame Keyframes K-P0 (#631): THE RULE driven through the PRODUCTION
// handler chain (a body drag on a member), no panel yet - the playhead is
// seeded as a param. Mirrors frame-states-e2e's body-drag pin so the two
// modes are provably the same gesture with a different destination.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, getPathBounds, pointerSequence } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorPath } from "../src/graph-model"
import type { FrameKeyframes } from "../src/node-types"

function frame(id: string, x: number, y: number, w: number, h: number, extraParams: Record<string, unknown> = {}): GraphNode {
    return {
        id, type: "vectorFrame", x, y, width: w, height: h, label: "Frame",
        inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }],
        params: { width: w, height: h, clipContents: false, ...extraParams },
    }
}

/** A closed, FILLED square member - unambiguous hit target for drag tests. */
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

function lastParamChange(log: NodeGraphAction[], key: string) {
    for (let i = log.length - 1; i >= 0; i--) {
        const a = log[i]
        if (a.type === "paramChange" && a.paramKey === key) return a
    }
    return undefined
}

function mountWith(playhead: number, log: NodeGraphAction[]) {
    const graph: Graph = {
        nodes: [frame("vf1", 100, 100, 300, 300, { keyframes: { tracks: {}, playhead } })],
        connections: [],
        annotations: { strokes: [], paths: [memberRect("m1", 150, 150, 100, "vf1")] },
    }
    // IDENTITY viewport: see frame-states-e2e for why (pointer dispatch does
    // not invert the vector layer's sharedTransform; bounds queries do).
    mountTestHarness(
        <NodeGraphTestWrapper
            initialGraph={graph}
            onAction={(a: NodeGraphAction) => log.push(a)}
            activeDesignTool="pointer"
            initialViewport={{ x: 0, y: 0, scale: 1 }}
        />,
    )
    flushAll()
}

/** One-motion body drag at the member's raw-world centre (harness quirk:
 *  the vector layer's hit region sits at raw world coords). */
function dragMember(dx: number, dy: number) {
    const sx = 200
    const sy = 200
    expect(magerie.hitTestPath(sx, sy).includes("vector-path-m1")).toBe(true)
    pointerSequence([
        { type: "down", x: sx, y: sy },
        { type: "move", x: sx + dx, y: sy + dy },
    ])
    const mid = getPathBounds("vector-path-m1")
    pointerSequence([{ type: "up", x: sx + dx, y: sy + dy }])
    return mid
}

describe("frame keyframes e2e - THE RULE through a body drag", () => {
    test("playhead past 0 with no keys: the drag writes TWO translate keys, never base geometry", () => {
        const log: NodeGraphAction[] = []
        mountWith(1.0, log)
        const rest = getPathBounds("vector-path-m1")
        const mid = dragMember(40, 20)

        const write = lastParamChange(log, "keyframes")
        expect(write).toBeTruthy()
        expect(write!.interim).toBe(false)
        const kf = write!.value as FrameKeyframes
        const keys = kf.tracks.m1.translate!
        expect(keys.length).toBe(2)
        expect(keys[0].t).toBe(0)
        expect(keys[0].v).toEqual({ x: 0, y: 0 })
        expect(keys[1].t).toBe(1)
        // Screen deltas divide by board scale in the gesture, so assert the
        // scale-agnostic facts: a positive translate with the 2:1 drag ratio.
        expect(keys[1].v.x > 0).toBe(true)
        expect(keys[1].v.y > 0).toBe(true)
        expect(Math.abs(keys[1].v.x / keys[1].v.y - 2) < 0.01).toBe(true)
        // The playhead rode along untouched, and base geometry was NEVER touched.
        expect(kf.playhead).toBe(1.0)
        // LIVE FOLLOW: the displayed member moved before release.
        expect(mid).toBeTruthy()
        expect(Math.abs(mid!.x - rest!.x) > 1).toBe(true)
        expect(log.some(a => a.type === "updateVectorPath")).toBe(false)
        expect(log.some(a => a.type === "paramChange" && a.paramKey === "states")).toBe(false)
    })

    test("playhead at 0 with no keys: the drag is a plain base edit (no key)", () => {
        const log: NodeGraphAction[] = []
        mountWith(0, log)
        dragMember(40, 20)
        expect(log.some(a => a.type === "updateVectorPath")).toBe(true)
        expect(lastParamChange(log, "keyframes")).toBe(undefined)
    })
})
