// The demo recorder's graph -> pipeline bridge (js/tests/video/pipelineBridge).
//
// The recorder suite itself only registers under MAGERIE_RECORD=1, so nothing
// in a normal run ever exercised the Stage's action mirror. That is how a
// missing `layerOp` case survived: layer adds reached the canvas (which the
// node previews from the native paint session) but never reached the
// pipeline's param copy, so `executeWithLayers` composited a one-layer stack
// while two layers were on screen. An ink measurement taken off the cached
// out-image then read far below what a viewer sees - and `verifyOutputs`
// cannot catch it, because an incomplete composite is not a uniform one.
//
// These tests run in the normal suite and cover the mirror, not the take.

import { describe, test, expect } from "./framework"
import { applyActionToPipeline, buildFrameFixture } from "./video"
import type { RecorderPipelineSink } from "./video"
import type { Graph, NodeGraphAction } from "../src/node-graph"
import type { Layer } from "../src/nodes"

const EMPTY_GRAPH = { nodes: [], connections: [], annotations: [] } as unknown as Graph

function makeLayer(id: string, over: Partial<Layer> = {}): Layer {
    return {
        id, name: id,
        visible: true, opacity: 1, blendMode: "normal",
        locked: false, alphaLock: false, clippingMask: false,
        ...over,
    }
}

function makeSink() {
    const paramWrites: Array<{ nodeId: string; params: Record<string, unknown> }> = []
    const added: unknown[] = []
    const connected: unknown[] = []
    const replaced: Array<{ nodes: unknown[]; connections: unknown[] }> = []
    const sink: RecorderPipelineSink = {
        addNode: (node) => { added.push(node) },
        addConnection: (c) => { connected.push(c) },
        setGraph: (nodes, connections) => { replaced.push({ nodes, connections }) },
        updateNodeParams: (nodeId, params) => { paramWrites.push({ nodeId, params }) },
        getNodeInstanceState: () => undefined,
        setNodeInstanceState: () => {},
    }
    return { sink, paramWrites, added, connected, replaced }
}

describe("demo recorder — graph→pipeline bridge", () => {
    test("layerOp mirrors the WHOLE stack and the active id into the pipeline", () => {
        const { sink, paramWrites } = makeSink()
        const layers = [makeLayer("layer-1"), makeLayer("layer-2")]

        const handled = applyActionToPipeline({
            type: "layerOp",
            nodeId: "img-1",
            layers,
            activeLayerId: "layer-2",
        } as NodeGraphAction, EMPTY_GRAPH, sink)

        // Liveness first: the bridge claimed the action rather than
        // silently declining it.
        expect(handled).toBe(true)
        expect(paramWrites).toHaveLength(1)
        expect(paramWrites[0].nodeId).toBe("img-1")
        // Both layers, in order — a one-layer mirror is the exact defect
        // this pins, and it is what the pipeline would composite.
        const mirrored = paramWrites[0].params.layers as Layer[]
        expect(mirrored).toHaveLength(2)
        expect(mirrored[0].id).toBe("layer-1")
        expect(mirrored[1].id).toBe("layer-2")
        expect(paramWrites[0].params.activeLayerId).toBe("layer-2")
    })

    test("layerOp carries visibility and opacity, not just membership", () => {
        const { sink, paramWrites } = makeSink()
        const layers = [
            makeLayer("layer-1"),
            makeLayer("layer-2", { visible: false, opacity: 0.25 }),
        ]

        applyActionToPipeline({
            type: "layerOp", nodeId: "img-1", layers, activeLayerId: "layer-1",
        } as NodeGraphAction, EMPTY_GRAPH, sink)

        const mirrored = paramWrites[0].params.layers as Layer[]
        expect(mirrored[1].visible).toBe(false)
        expect(mirrored[1].opacity).toBe(0.25)
    })

    test("paramChange and addConnection still mirror", () => {
        const { sink, paramWrites, connected } = makeSink()

        expect(applyActionToPipeline({
            type: "paramChange", nodeId: "n1", paramKey: "radius", value: 7, interim: false,
        } as NodeGraphAction, EMPTY_GRAPH, sink)).toBe(true)
        expect(paramWrites[0]).toEqual({ nodeId: "n1", params: { radius: 7 } })

        expect(applyActionToPipeline({
            type: "addConnection",
            connection: { id: "c1", fromNodeId: "n1", fromPortId: "out-image", toNodeId: "n2", toPortId: "in-image" },
        } as NodeGraphAction, EMPTY_GRAPH, sink)).toBe(true)
        expect(connected).toHaveLength(1)
    })

    test("addNodeWithConnection carries the node AND its wire", () => {
        // The Alt-click curve sugar's action. Dropped, the Curve drew on the
        // board, wired into Blur's Radius, and drove nothing: the pipeline
        // never had the node. Measured on the first `animation` take as
        // MIRROR-DROPPED(addNodeWithConnectionx1).
        const { sink, added, connected } = makeSink()
        const node = { id: "curve1", type: "curve", x: 0, y: 0, params: {}, inputs: [], outputs: [] }
        const connection = { id: "c9", fromNodeId: "curve1", fromPortId: "curve1-out-value", toNodeId: "blur", toPortId: "blur-in-param-radius" }
        expect(applyActionToPipeline(
            { type: "addNodeWithConnection", node, connection } as unknown as NodeGraphAction,
            { nodes: [node], connections: [connection] } as unknown as Graph, sink,
        )).toBe(true)
        expect(added).toHaveLength(1)
        expect(connected).toEqual([connection])
    })

    test("addNodes carries every node and the wires grouped with them", () => {
        // A Library brush drop: the Brush node plus its shape image, wired.
        const { sink, added, connected } = makeSink()
        const nodes = [
            { id: "b1", type: "brush", x: 0, y: 0, params: {}, inputs: [], outputs: [] },
            { id: "s1", type: "image", x: 0, y: 0, params: {}, inputs: [], outputs: [] },
        ]
        const connections = [{ id: "c1", fromNodeId: "s1", fromPortId: "s1-out-image", toNodeId: "b1", toPortId: "b1-in-shape" }]
        expect(applyActionToPipeline(
            { type: "addNodes", nodes, connections } as unknown as NodeGraphAction,
            { nodes, connections } as unknown as Graph, sink,
        )).toBe(true)
        expect(added).toHaveLength(2)
        expect(connected).toHaveLength(1)
    })

    test("flipbookOp mirrors the frame list and the active frame", () => {
        const { sink, paramWrites } = makeSink()
        const frames = [{ id: "f1" }, { id: "f2" }]
        expect(applyActionToPipeline(
            { type: "flipbookOp", nodeId: "fb", frames, activeFrame: 1 } as unknown as NodeGraphAction,
            EMPTY_GRAPH, sink,
        )).toBe(true)
        expect(paramWrites[0]).toEqual({ nodeId: "fb", params: { frames, activeFrame: 1 } })
    })

    test("setGraph replaces the pipeline graph wholesale (Cmd+G)", () => {
        const { sink, replaced } = makeSink()
        const graph = {
            nodes: [{ id: "sg", type: "subgraph", x: 0, y: 0, params: {}, inputs: [], outputs: [] }],
            connections: [],
        } as unknown as Graph
        expect(applyActionToPipeline({ type: "setGraph", graph } as unknown as NodeGraphAction, graph, sink)).toBe(true)
        expect(replaced).toHaveLength(1)
        expect(replaced[0].nodes).toHaveLength(1)
    })

    test("a vector member action re-rasters every Frame with fresh _members (#688)", () => {
        // A take's R-drag commits an `addVectorPath`. Declined, the shape
        // drew on the board while the frame's cached raster stayed the bare
        // artboard: MIRROR-DROPPED(addVectorPathx2) on `frames`.
        const { sink, paramWrites } = makeSink()
        const fx = buildFrameFixture({ id: "fr", x: 100, y: 40 })
        const drawn = { ...fx.ellipse, id: "drawn", order: 2 }
        // The fixture graph leaves the Frame out (a shot adds it through
        // `addNode`); by the time a member is drawn it is on the board.
        const graph = {
            ...fx.graph,
            nodes: [fx.node],
            annotations: { ...fx.graph.annotations, paths: [...(fx.graph.annotations?.paths ?? []), drawn] },
        } as Graph
        expect(applyActionToPipeline(
            { type: "addVectorPath", path: drawn } as unknown as NodeGraphAction, graph, sink,
        )).toBe(true)
        expect(paramWrites).toHaveLength(1)
        expect(paramWrites[0].nodeId).toBe("fr")
        const members = paramWrites[0].params._members as Array<{ id: string; anchors: Array<{ x: number }> }>
        // The drawn path joins the fixture's two members, in frame-local units.
        expect(members.map(m => m.id).sort()).toEqual(["drawn", "fr-ellipse", "fr-text"])
        const local = members.find(m => m.id === "drawn")!
        expect(local.anchors[0].x).toBeCloseTo(drawn.anchors[0].x - 100, 3)
    })

    test("a text member action re-rasters too, and a board without Frames writes nothing", () => {
        const withFrame = makeSink()
        const fx = buildFrameFixture({ id: "fr" })
        expect(applyActionToPipeline(
            { type: "updateTextObject", textId: "fr-text", text: "Hi" } as unknown as NodeGraphAction,
            { ...fx.graph, nodes: [fx.node] }, withFrame.sink,
        )).toBe(true)
        expect(withFrame.paramWrites.map(w => w.nodeId)).toEqual(["fr"])

        const bare = makeSink()
        expect(applyActionToPipeline(
            { type: "addVectorPath", path: fx.ellipse } as unknown as NodeGraphAction,
            EMPTY_GRAPH, bare.sink,
        )).toBe(true)
        expect(bare.paramWrites).toHaveLength(0)
    })

    test("an action the bridge does not carry reports false rather than passing quietly", () => {
        const { sink, paramWrites } = makeSink()
        // `deleteNode` is genuinely out of the recorder's scope (shots build
        // up, they don't tear down). The contract being pinned is that an
        // uncarried action is VISIBLE to the caller — the silent `default:`
        // is what cost a take.
        expect(applyActionToPipeline({
            type: "deleteNode", nodeId: "n1",
        } as unknown as NodeGraphAction, EMPTY_GRAPH, sink)).toBe(false)
        expect(paramWrites).toHaveLength(0)
    })
})
