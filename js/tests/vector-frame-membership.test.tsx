// Vector Frame Membership Tests (Phase 1: data model)
// Verifies the frameId membership tag on VectorPath: the setVectorPathFrame
// reducer (assign / clear / no-op), that addVectorPath preserves a pre-tagged
// path, the undo classification + label, and that frameId rides through the
// runtime -> DocumentGraph bridge and a JSON round-trip.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll } from "./framework"
import { useGraphActions, graphToDocumentGraph, isUndoableAction, getActionLabel } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph"
import type { Graph, VectorPath } from "../src/graph-model"

// Fixtures + a bare hook harness (no NodeGraph needed for pure reducer logic).

function makePath(over: Partial<VectorPath> = {}): VectorPath {
    return {
        id: "p1",
        anchors: [
            { x: 10, y: 20, inDx: 0, inDy: 0, outDx: 12, outDy: 4 },
            { x: 80, y: 60, inDx: -10, inDy: -6, outDx: 0, outDy: 0 },
        ],
        closed: false,
        style: { fill: "none", stroke: "#33ccff", strokeWidth: 2 },
        ...over,
    }
}

function graphWith(paths: VectorPath[]): Graph {
    return { nodes: [], connections: [], annotations: { strokes: [], paths } }
}

let harness: { graph: Graph; dispatch: (a: NodeGraphAction) => void } | null = null

function ReducerHarness({ initial }: { initial: Graph }) {
    const { graph, handleAction } = useGraphActions(initial)
    // Capture the latest graph + dispatcher each render so tests read post-
    // dispatch state after a flush.
    harness = { graph, dispatch: handleAction }
    return null
}

function dispatch(action: NodeGraphAction): void {
    harness!.dispatch(action)
    flushAll()
}

function currentPaths(): VectorPath[] {
    return harness!.graph.annotations?.paths ?? []
}

// Reducer: setVectorPathFrame

describe("vectorFrame membership - reducer", () => {
    test("assigns frameId to a wild path", () => {
        mountTestHarness(<ReducerHarness initial={graphWith([makePath()])} />)
        expect(currentPaths()[0].frameId).toBe(undefined)

        dispatch({ type: "setVectorPathFrame", pathId: "p1", frameId: "vf1" })
        expect(currentPaths()[0].frameId).toBe("vf1")
    })

    test("null releases the path (drops the frameId key entirely)", () => {
        mountTestHarness(<ReducerHarness initial={graphWith([makePath({ frameId: "vf1" })])} />)
        expect(currentPaths()[0].frameId).toBe("vf1")

        dispatch({ type: "setVectorPathFrame", pathId: "p1", frameId: null })
        const p = currentPaths()[0]
        expect(p.frameId).toBe(undefined)
        expect(Object.prototype.hasOwnProperty.call(p, "frameId")).toBe(false)
    })

    test("re-tags between frames", () => {
        mountTestHarness(<ReducerHarness initial={graphWith([makePath({ frameId: "vf1" })])} />)
        dispatch({ type: "setVectorPathFrame", pathId: "p1", frameId: "vf2" })
        expect(currentPaths()[0].frameId).toBe("vf2")
    })

    test("only the targeted path changes", () => {
        const a = makePath({ id: "a" })
        const b = makePath({ id: "b", frameId: "vf9" })
        mountTestHarness(<ReducerHarness initial={graphWith([a, b])} />)
        dispatch({ type: "setVectorPathFrame", pathId: "a", frameId: "vf1" })
        const paths = currentPaths()
        expect(paths.find(p => p.id === "a")?.frameId).toBe("vf1")
        expect(paths.find(p => p.id === "b")?.frameId).toBe("vf9")
    })

    test("no-op when membership is unchanged (same graph reference)", () => {
        mountTestHarness(<ReducerHarness initial={graphWith([makePath({ frameId: "vf1" })])} />)
        const before = harness!.graph
        dispatch({ type: "setVectorPathFrame", pathId: "p1", frameId: "vf1" })
        // Reducer returns the same graph object when nothing changed.
        expect(harness!.graph).toBe(before)
    })
})

// addVectorPath preserves a pre-tagged path (auto-capture-on-draw path)

describe("vectorFrame membership - addVectorPath", () => {
    test("a path committed already carrying frameId keeps it", () => {
        mountTestHarness(<ReducerHarness initial={graphWith([])} />)
        dispatch({ type: "addVectorPath", path: makePath({ id: "drawn", frameId: "vf1" }) })
        const p = currentPaths().find(p => p.id === "drawn")
        expect(p?.frameId).toBe("vf1")
    })
})

// Undo classification + label

describe("vectorFrame membership - action metadata", () => {
    test("setVectorPathFrame is undoable", () => {
        expect(isUndoableAction({ type: "setVectorPathFrame", pathId: "p1", frameId: "vf1" })).toBe(true)
        expect(isUndoableAction({ type: "setVectorPathFrame", pathId: "p1", frameId: null })).toBe(true)
    })

    test("label distinguishes add vs remove", () => {
        expect(getActionLabel({ type: "setVectorPathFrame", pathId: "p1", frameId: "vf1" })).toBe("Add to frame")
        expect(getActionLabel({ type: "setVectorPathFrame", pathId: "p1", frameId: null })).toBe("Remove from frame")
    })
})

// Round-trip: frameId rides through the document bridge + JSON

describe("vectorFrame membership - round-trip", () => {
    test("graphToDocumentGraph preserves frameId on members", () => {
        const doc = graphToDocumentGraph(graphWith([makePath({ frameId: "vf1" }), makePath({ id: "wild" })]))
        const paths = doc.annotations?.paths ?? []
        expect(paths.find(p => p.id === "p1")?.frameId).toBe("vf1")
        expect(paths.find(p => p.id === "wild")?.frameId).toBe(undefined)
    })

    test("frameId survives JSON serialize/deserialize", () => {
        const json = JSON.stringify(graphWith([makePath({ frameId: "vf1" })]))
        const restored = JSON.parse(json) as Graph
        expect(restored.annotations?.paths?.[0].frameId).toBe("vf1")
    })
})
