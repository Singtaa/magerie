// Vector Frame Clip Tests
// The clipContents toggle clips a frame's member vectors to the frame rect on
// the board: clipping-frame members render inside a per-frame overflow:hidden
// box (testID vector-clip-<frameId>); non-clipping frames + wild paths render
// flat. Verified structurally (the member Path lives inside the clip box).

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, elementExists, expectElement } from "./framework"
import { NodeGraphWithProviders } from "./node-graph-utils"
import type { Graph, GraphNode, VectorPath, VectorGroup, VectorPathStyle } from "../src/graph-model"

const STYLE: VectorPathStyle = { fill: "none", stroke: "#33ccff", strokeWidth: 2 }

function frame(id: string, clipContents: boolean): GraphNode {
    return {
        id, type: "vectorFrame", x: 100, y: 100, label: id,
        inputs: [], outputs: [{ id: `${id}-out-image`, name: "Image", type: "image" }],
        width: 300, height: 300,
        params: { width: 300, height: 300, clipContents },
    }
}

// A member that extends beyond the frame (so clipping is meaningful).
function member(id: string, frameId?: string): VectorPath {
    return {
        id,
        anchors: [
            { x: 150, y: 150, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
            { x: 500, y: 500, inDx: 0, inDy: 0, outDx: 0, outDy: 0 }, // past the 100..400 frame
        ],
        closed: false,
        style: STYLE,
        ...(frameId ? { frameId } : {}),
    }
}

function mount(graph: Graph): void {
    mountTestHarness(<NodeGraphWithProviders initialGraph={graph} activeDesignTool={null} />)
    flushAll()
}

describe("vectorFrame clip - on-board clipping", () => {
    test("clipContents on: member renders inside the frame's clip box", () => {
        mount({
            nodes: [frame("vf1", true)],
            connections: [],
            annotations: { strokes: [], paths: [member("m1", "vf1")] },
        })
        expect(elementExists("vector-clip-vf1")).toBe(true)
        expect(elementExists("vector-path-m1")).toBe(true)
        expectElement("vector-path-m1").toBeInsideOf("vector-clip-vf1")
    })

    test("clipContents off: no clip box; member renders flat", () => {
        mount({
            nodes: [frame("vf1", false)],
            connections: [],
            annotations: { strokes: [], paths: [member("m1", "vf1")] },
        })
        expect(elementExists("vector-clip-vf1")).toBe(false)
        expect(elementExists("vector-path-m1")).toBe(true)
    })

    test("wild path (no frame) is never clipped", () => {
        mount({
            nodes: [frame("vf1", true)],
            connections: [],
            annotations: { strokes: [], paths: [member("w1")] },
        })
        expect(elementExists("vector-path-w1")).toBe(true)
        // The wild path is not inside any clip box.
        expect(elementExists("vector-clip-vf1")).toBe(false)
    })
})

describe("vectorFrame display - group visibility cascade", () => {
    function inGroup(id: string, groupId: string): VectorPath {
        return { ...member(id, "vf1"), parentId: groupId, order: 0 }
    }
    function grp(visible: boolean): VectorGroup {
        return { id: "g1", frameId: "vf1", order: 0, visible }
    }

    test("a member in a hidden group is not rendered on the board", () => {
        mount({
            nodes: [frame("vf1", false)], // no clip -> flat render path
            connections: [],
            annotations: { strokes: [], paths: [inGroup("m1", "g1")], groups: [grp(false)] },
        })
        expect(elementExists("vector-path-m1")).toBe(false)
    })

    test("a member in a visible group renders", () => {
        mount({
            nodes: [frame("vf1", false)],
            connections: [],
            annotations: { strokes: [], paths: [inGroup("m1", "g1")], groups: [grp(true)] },
        })
        expect(elementExists("vector-path-m1")).toBe(true)
    })
})
