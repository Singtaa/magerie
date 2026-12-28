// Vector Frame Lifecycle Tests (Phase 6)
// - Delete cascade: deleting a frame deletes its members with it (paths,
//   groups, images, texts), coalesced into the same delete entry.
// - Undo coalescing: a whole-path drag into/out of a frame is ONE
//   updateVectorPath action carrying the membership change.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll } from "./framework"
import { useGraphActions, getActionLabel } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph"
import type { Graph, GraphNode, VectorPath, VectorPathStyle } from "../src/graph-model"

const STYLE: VectorPathStyle = { fill: "#fff", stroke: "none", strokeWidth: 1 }

function frame(id: string): GraphNode {
    return {
        id, type: "vectorFrame", x: 0, y: 0, label: id,
        inputs: [], outputs: [{ id: `${id}-out-image`, name: "Image", type: "image" }],
        width: 300, height: 300, params: { width: 300, height: 300 },
    }
}
function path(id: string, frameId?: string): VectorPath {
    return {
        id,
        anchors: [{ x: 10, y: 10, inDx: 0, inDy: 0, outDx: 0, outDy: 0 }],
        closed: false, style: STYLE,
        ...(frameId ? { frameId } : {}),
    }
}

let harness: { graph: Graph; dispatch: (a: NodeGraphAction) => void } | null = null
function ReducerHarness({ initial }: { initial: Graph }) {
    const { graph, handleAction } = useGraphActions(initial)
    harness = { graph, dispatch: handleAction }
    return null
}
function dispatch(a: NodeGraphAction): void {
    harness!.dispatch(a)
    flushAll()
}
const paths = () => harness!.graph.annotations?.paths ?? []
const findPath = (id: string) => paths().find(p => p.id === id)!

// Orphan cascade

describe("vectorFrame lifecycle - delete cascade", () => {
    test("deleting a frame deletes its members; other frames' members and wild paths untouched", () => {
        const initial: Graph = {
            nodes: [frame("vf1"), frame("vf2")],
            connections: [],
            annotations: { strokes: [], paths: [path("m1", "vf1"), path("m2", "vf2"), path("w1")] },
        }
        mountTestHarness(<ReducerHarness initial={initial} />)

        dispatch({ type: "removeNodes", nodeIds: ["vf1"] })

        // vf1 gone, vf2 still present.
        expect(harness!.graph.nodes.find(n => n.id === "vf1")).toBe(undefined)
        expect(harness!.graph.nodes.find(n => n.id === "vf2")).toBeTruthy()
        // m1 is gone with its frame (field 2026-09-10: releasing it read as
        // "the shapes were left behind"); m2 keeps its (still-live) frame.
        expect(paths().find(p => p.id === "m1")).toBe(undefined)
        expect(findPath("m2").frameId).toBe("vf2")
        expect(findPath("w1").frameId).toBe(undefined)
    })

    test("deleting a non-frame node leaves annotations untouched (same ref)", () => {
        const initial: Graph = {
            nodes: [frame("vf1"), { id: "img", type: "image", x: 0, y: 0, label: "img", inputs: [], outputs: [], width: 100, height: 100 }],
            connections: [],
            annotations: { strokes: [], paths: [path("m1", "vf1")] },
        }
        mountTestHarness(<ReducerHarness initial={initial} />)
        const beforeAnnotations = harness!.graph.annotations
        dispatch({ type: "removeNodes", nodeIds: ["img"] })
        expect(harness!.graph.annotations).toBe(beforeAnnotations) // unchanged ref
        expect(findPath("m1").frameId).toBe("vf1")
    })
})

// Undo coalescing: updateVectorPath carries the membership change

describe("vectorFrame lifecycle - drag-in coalesced into updateVectorPath", () => {
    const movedAnchors = [{ x: 50, y: 50, inDx: 0, inDy: 0, outDx: 0, outDy: 0 }]

    test("setFrameId captures the path while moving it (one action)", () => {
        const initial: Graph = { nodes: [frame("vf1")], connections: [], annotations: { strokes: [], paths: [path("w1")] } }
        mountTestHarness(<ReducerHarness initial={initial} />)

        dispatch({ type: "updateVectorPath", pathId: "w1", anchors: movedAnchors, setFrameId: "vf1" })
        const p = findPath("w1")
        expect(p.anchors[0].x).toBe(50)   // moved
        expect(p.frameId).toBe("vf1")     // captured, same action
    })

    test("setFrameId null releases while moving (drops the key)", () => {
        const initial: Graph = { nodes: [frame("vf1")], connections: [], annotations: { strokes: [], paths: [path("m1", "vf1")] } }
        mountTestHarness(<ReducerHarness initial={initial} />)

        dispatch({ type: "updateVectorPath", pathId: "m1", anchors: movedAnchors, setFrameId: null })
        const p = findPath("m1")
        expect(p.anchors[0].x).toBe(50)
        expect(p.frameId).toBe(undefined)
        expect(Object.prototype.hasOwnProperty.call(p, "frameId")).toBe(false)
    })

    test("omitting setFrameId leaves membership unchanged (anchor edit)", () => {
        const initial: Graph = { nodes: [frame("vf1")], connections: [], annotations: { strokes: [], paths: [path("m1", "vf1")] } }
        mountTestHarness(<ReducerHarness initial={initial} />)

        dispatch({ type: "updateVectorPath", pathId: "m1", anchors: movedAnchors })
        const p = findPath("m1")
        expect(p.anchors[0].x).toBe(50)
        expect(p.frameId).toBe("vf1") // unchanged
    })

    test("label reflects the membership change", () => {
        expect(getActionLabel({ type: "updateVectorPath", pathId: "w1", anchors: [], setFrameId: "vf1" })).toBe("Add to frame")
        expect(getActionLabel({ type: "updateVectorPath", pathId: "w1", anchors: [], setFrameId: null })).toBe("Remove from frame")
        expect(getActionLabel({ type: "updateVectorPath", pathId: "w1", anchors: [] })).toBe("Edit path")
    })
})
