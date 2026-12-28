// Frame follow-ups from the #619 deep read: #621 save gate, #622 orphan
// state overrides, #623 programmatic frame moves.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll } from "./framework"
import { useGraphActions, graphToDocumentGraph } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph"
import type { Graph, GraphNode, VectorPath, FrameImageElement, TextObject } from "../src/graph-model"
import type { VectorFrameParams } from "../src/node-types"

function frame(id: string, extra: Record<string, unknown> = {}): GraphNode {
    return {
        id, type: "vectorFrame", x: 100, y: 100, label: id,
        inputs: [], outputs: [{ id: `${id}-out-image`, name: "Image", type: "image" }],
        width: 200, height: 100, params: { width: 200, height: 100, ...extra },
    }
}
const a = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
const path = (id: string, frameId?: string): VectorPath => ({ id, anchors: [a(120, 120), a(150, 150)], closed: false, style: { fill: "none", stroke: "none", strokeWidth: 1 }, ...(frameId ? { frameId } : {}) })
const image = (id: string, frameId: string): FrameImageElement => ({ id, frameId, x: 140, y: 140, width: 40, height: 20, source: { kind: "asset", assetRef: "assets/x.png" } })
const text = (id: string, frameId: string): TextObject => ({ id, frameId, x: 110, y: 130, text: "hi", fontFamily: "", fontSize: 12, color: "none" })

let harness: { graph: Graph; dispatch: (a: NodeGraphAction) => void } | null = null
function ReducerHarness({ initial }: { initial: Graph }) {
    const { graph, handleAction } = useGraphActions(initial)
    harness = { graph, dispatch: handleAction }
    return null
}
const dispatch = (act: NodeGraphAction) => { harness!.dispatch(act); flushAll() }
const frameParams = (id = "vf1") => harness!.graph.nodes.find(n => n.id === id)!.params as unknown as VectorFrameParams

describe("#621 - the annotations save gate includes groups", () => {
    test("a document whose only annotation content is groups keeps them on save", () => {
        const graph: Graph = {
            nodes: [frame("vf1")],
            connections: [],
            annotations: { strokes: [], paths: [], groups: [{ id: "g1", frameId: "vf1", order: 0, name: "Layer" }] },
        }
        const doc = graphToDocumentGraph(graph)
        expect(doc.annotations?.groups).toHaveLength(1)
    })
})

describe("#622 - orphan state overrides are pruned when a member leaves the frame", () => {
    const states = () => [
        { id: "s0", holdSec: 0.5, overrides: {} },
        { id: "s1", holdSec: 0.5, overrides: {
            p1: { opacity: 0.5 }, p2: { opacity: 0.4 }, i1: { opacity: 0.3 }, t1: { opacity: 0.2 },
        } },
    ]
    const initial = (): Graph => ({
        nodes: [frame("vf1", { states: states() })],
        connections: [],
        annotations: { strokes: [], paths: [path("p1", "vf1"), path("p2", "vf1")], images: [image("i1", "vf1")], texts: [text("t1", "vf1")] },
    })
    const keys = () => Object.keys(frameParams().states![1].overrides).sort()

    test("removeVectorPath / removeVectorPaths", () => {
        mountTestHarness(<ReducerHarness initial={initial()} />)
        dispatch({ type: "removeVectorPath", pathId: "p1" })
        expect(keys()).toEqual(["i1", "p2", "t1"])
        dispatch({ type: "removeVectorPaths", pathIds: ["p2"] })
        expect(keys()).toEqual(["i1", "t1"])
    })

    test("removeFrameImage, removeTextObject(s), and releasing a path to the wild board", () => {
        mountTestHarness(<ReducerHarness initial={initial()} />)
        dispatch({ type: "removeFrameImage", elementId: "i1" })
        expect(keys()).toEqual(["p1", "p2", "t1"])
        dispatch({ type: "removeTextObjects", textIds: ["t1"] })
        expect(keys()).toEqual(["p1", "p2"])
        dispatch({ type: "setVectorPathFrame", pathId: "p1", frameId: null })
        expect(keys()).toEqual(["p2"])
        // Members that stay keep their overrides untouched.
        expect(frameParams().states![1].overrides.p2.opacity).toBe(0.4)
    })
})

describe("#623 - a programmatic moveNodes carries the frame's members", () => {
    test("moveNodes on a frame translates its paths, images and texts; wild paths stay", () => {
        const initial: Graph = {
            nodes: [frame("vf1")],
            connections: [],
            annotations: { strokes: [], paths: [path("p1", "vf1"), path("wild")], images: [image("i1", "vf1")], texts: [text("t1", "vf1")] },
        }
        mountTestHarness(<ReducerHarness initial={initial} />)
        dispatch({ type: "moveNodes", nodeIds: ["vf1"], dx: 10, dy: -5, interim: false })
        const g = harness!.graph
        expect(g.nodes[0].x).toBe(110)
        expect(g.annotations!.paths!.find(p => p.id === "p1")!.anchors[0]).toEqual(a(130, 115))
        expect(g.annotations!.paths!.find(p => p.id === "wild")!.anchors[0]).toEqual(a(120, 120))
        expect(g.annotations!.images![0].x).toBe(150)
        expect(g.annotations!.texts![0].y).toBe(125)
    })
    // #1080: a masked group's mask anchors are world space, like a path's.
    // A drag's moveSelection names the group and carries them; a programmatic
    // moveNodes left them behind, so the mask clipped where the Frame was.
    const masked = (frameId: string) => ({ id: "g1", frameId, order: 0, name: "Shadow", masks: [{ id: "mk1", mode: "add" as const, closed: true, anchors: [a(120, 120), a(160, 120), a(160, 160)] }] })
    const withMask = (): Graph => ({
        nodes: [frame("vf1")],
        connections: [],
        annotations: { strokes: [], paths: [path("p1", "vf1")], groups: [masked("vf1"), { ...masked("elsewhere"), id: "g2" }] },
    })
    const maskAt = (id: string) => harness!.graph.annotations!.groups!.find(g => g.id === id)!.masks![0].anchors[0]

    test("moveNodes on a frame carries its masks too; another Frame's mask stays (#1080)", () => {
        mountTestHarness(<ReducerHarness initial={withMask()} />)
        dispatch({ type: "moveNodes", nodeIds: ["vf1"], dx: 10, dy: -5, interim: false })
        expect(harness!.graph.annotations!.paths!.find(p => p.id === "p1")!.anchors[0]).toEqual(a(130, 115))
        expect(maskAt("g1")).toEqual(a(130, 115))
        expect(maskAt("g2")).toEqual(a(120, 120))
    })

    test("moveNodes, arrangeNodes and a drag's moveSelection put a Frame's members in the same place (#1080)", () => {
        const after: string[] = []
        for (const act of [
            { type: "moveNodes", nodeIds: ["vf1"], dx: 10, dy: -5, interim: false },
            { type: "arrangeNodes", moves: [{ nodeId: "vf1", dx: 10, dy: -5 }] },
            { type: "moveSelection", nodeIds: ["vf1"], strokeIds: [], pathIds: ["p1"], groupIds: ["g1"], dx: 10, dy: -5, interim: false },
        ] as NodeGraphAction[]) {
            mountTestHarness(<ReducerHarness initial={withMask()} />)
            dispatch(act)
            const g = harness!.graph
            after.push(JSON.stringify({ frame: [g.nodes[0].x, g.nodes[0].y], members: g.annotations!.paths, groups: g.annotations!.groups }))
        }
        expect(after[1]).toBe(after[0])
        expect(after[2]).toBe(after[0])
    })
})
