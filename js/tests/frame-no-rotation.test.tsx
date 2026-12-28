// A Frame has no rotation (#999). Only a node type whose body draws a
// rotation keeps one (`capabilities.rotates`: the image node). Every load
// path drops a hand-written Frame's rotation and rotateNode leaves a Frame as
// it is, so its body, its ports, capture and Frame space all read the same
// straight Frame. #999 links the design, should turned Frames ever be
// wanted.

import React from "react"
import { View } from "magerie-react"
import { describe, test, expect, flushAll, advanceFrames } from "./framework"
import { mountTestHarness, getRect } from "./framework/utils"
import { NodeGraph, applyGraphAction, documentNodesToGraphNodes, findFrameAtPoint, subgraphToRuntimeGraph } from "../src/node-graph"
import { importPackage, packageFromNodes, runtimeGraphToSubgraph, type AnyDocumentNode } from "../src/document"
import { elementFrameBounds } from "../src/frame-hierarchy"
import type { Graph, GraphNode, VectorPath } from "../src/graph-model"

const TURN = Math.PI / 2

// Hand-written, as only a hand-edited file can turn a Frame: 400 x 300 at
// (100, 100), turned a quarter about its centre (300, 250). Turned, it would
// cover x 150..450, y 50..450.
const frameDoc = (id: string, x: number, rotation?: number) => ({
    id, type: "vectorFrame", label: id, x, y: 100, width: 400, height: 300,
    ...(rotation !== undefined ? { rotation } : {}),
    params: { width: 400, height: 300 },
}) as unknown as AnyDocumentNode
const imageDoc = (rotation: number) => ({
    id: "img", type: "image", label: "img", x: 700, y: 100, width: 200, height: 200, rotation, params: {},
}) as unknown as AnyDocumentNode

/** A square stored at world 130..190 x 140..200: Frame-local 30..90 x 40..100. */
const SQUARE: VectorPath = {
    id: "p1", frameId: "vf1", closed: true, style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 },
    anchors: [[130, 140], [190, 140], [190, 200], [130, 200]].map(([x, y]) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })),
}

const rotationOf = (nodes: readonly GraphNode[], id: string) => nodes.find(n => n.id === id)?.rotation ?? 0

describe("a Frame has no rotation (#999): every way in", () => {
    test("a document drops a hand-written Frame's rotation and keeps an image node's", () => {
        const nodes = documentNodesToGraphNodes([frameDoc("vf1", 100, TURN), imageDoc(0.5)])
        expect(rotationOf(nodes, "vf1")).toBe(0)
        expect(rotationOf(nodes, "img")).toBe(0.5)
    })

    test("a subgraph's layout drops it too, and keeps the image node's", () => {
        const inner = documentNodesToGraphNodes([frameDoc("vf1", 100), imageDoc(0.5)])
        const stored = runtimeGraphToSubgraph({ nodes: inner, connections: [] })
        stored.layout.vf1 = { ...stored.layout.vf1, rotation: TURN }
        const back = subgraphToRuntimeGraph(stored).nodes
        expect(rotationOf(back, "vf1")).toBe(0)
        expect(rotationOf(back, "img")).toBe(0.5)
    })

    test("a pasted package drops it too, and keeps the image node's", () => {
        const nodes = documentNodesToGraphNodes([frameDoc("vf1", 100), imageDoc(0.5)]).map(n => n.id === "vf1" ? { ...n, rotation: TURN } : n)
        const r = importPackage(packageFromNodes({ nodes, connections: [], selectedNodeIds: ["vf1", "img"] }))
        expect(r.nodes.find(n => n.type === "vectorFrame")?.rotation ?? 0).toBe(0)
        expect(r.nodes.find(n => n.type === "image")?.rotation ?? 0).toBe(0.5)
    })

    test("rotateNode leaves a Frame as it is and turns an image node", () => {
        const graph: Graph = { nodes: documentNodesToGraphNodes([frameDoc("vf1", 100), imageDoc(0)]), connections: [] }
        const a = applyGraphAction(graph, { type: "rotateNode", nodeId: "vf1", rotation: TURN, interim: false })
        expect(rotationOf(a.nodes, "vf1")).toBe(0)
        const b = applyGraphAction(graph, { type: "rotateNode", nodeId: "img", rotation: TURN, interim: false })
        expect(rotationOf(b.nodes, "img")).toBe(TURN)
    })
})

describe("a Frame has no rotation (#999): a hand-written turned Frame reads straight", () => {
    // vf1 was written turned; vf2 is its straight twin 600 to the right.
    const nodes = () => documentNodesToGraphNodes([frameDoc("vf1", 100, TURN), frameDoc("vf2", 700)])

    test("its body and its port sit as its straight twin's do", () => {
        // A Frame's port hides until hovered, selected or wired: wire both.
        const sinks = documentNodesToGraphNodes([
            { id: "inv1", type: "invert", label: "inv1", x: 100, y: 500, params: {} },
            { id: "inv2", type: "invert", label: "inv2", x: 700, y: 500, params: {} },
        ] as unknown as AnyDocumentNode[])
        const wire = (n: string) => ({ id: `c${n}`, fromNodeId: `vf${n}`, fromPortId: `vf${n}-out-image`, toNodeId: `inv${n}`, toPortId: `inv${n}-in-image` })
        const graph: Graph = { nodes: [...nodes(), ...sinks], connections: [wire("1"), wire("2")], annotations: { strokes: [], paths: [SQUARE] } }
        mountTestHarness(<View style={{ flex: 1 }}><NodeGraph initialGraph={graph} /></View>)
        for (let i = 0; i < 6; i++) { advanceFrames(1); flushAll() }
        const bodyAndPort = (id: string) => ({ body: getRect(`node-${id}`), port: getRect(`port-${id}-${id}-out-image`) })
        const a = bodyAndPort("vf1"), b = bodyAndPort("vf2")
        expect([a.body.width, a.body.height]).toEqual([b.body.width, b.body.height])
        expect([a.port.x - a.body.x, a.port.y - a.body.y]).toEqual([b.port.x - b.body.x, b.port.y - b.body.y])
    })

    test("capture and drops find it where it is drawn", () => {
        // Inside the straight body, outside where a turn would put it.
        expect(findFrameAtPoint(nodes(), 120, 120)).toBe("vf1")
        expect(findFrameAtPoint(nodes(), 300, 60)).toBe(null)
    })

    test("Frame space (snapping, align, the group box) is its straight space", () => {
        const frame = nodes().find(n => n.id === "vf1")!
        const b = elementFrameBounds({ frame, paths: [SQUARE], groups: [], images: [], texts: [] }, "p1")
        expect(b && [b.minX, b.minY, b.maxX, b.maxY]).toEqual([30, 40, 90, 100])
    })
})
