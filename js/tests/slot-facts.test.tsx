// buildSlotFacts: one facts object per node, reused while unchanged (#793).
//
// A node slot re-renders when its facts object changes, so the contract has
// two halves and each needs pinning: a graph change hands an UNTOUCHED node
// the same object (or every slot re-renders again, the #793 cost), and a
// change that alters what a node shows hands THAT node a new object with the
// new value (or its slot goes stale). Each case below changes one thing and
// checks both halves.

import type React from "react"
import { describe, test, expect } from "./framework"
import { buildSlotFacts, createGraphNode, type UseSlotFactsOptions, type SlotFacts } from "../src/node-graph"
import type { GraphNode, Connection } from "../src/node-graph/types"

function options(nodes: GraphNode[], connections: Connection[], extra: Partial<UseSlotFactsOptions> = {}): UseSlotFactsOptions {
    const instanceCountByNode = new Map<string, number>()
    for (const n of nodes) if (n.instanceOf) instanceCountByNode.set(n.instanceOf, (instanceCountByNode.get(n.instanceOf) ?? 0) + 1)
    return {
        nodes,
        connections,
        shownConnections: connections,
        nodeMap: new Map(nodes.map(n => [n.id, n])),
        exportClassifications: new Map(),
        instanceCountByNode,
        validDropTargetsByNode: new Map(),
        hoveredPort: null,
        layersPopoverNodeIds: new Set(),
        memoizedLayersPopovers: new Map(),
        historyPopoverNodeId: null,
        generationStatuses: undefined,
        codeRuntimeErrors: undefined,
        nodeErrors: undefined,
        kindStamps: new Map(),
        renameTarget: null,
        filterDropTarget: null,
        timelineDropTarget: null,
        timelineDropRequest: null,
        signalBindRequest: null,
        transitionDropRequest: null,
        transitionDragActive: false,
        historyPreview: null,
        lassoTransformActive: false,
        lassoOverlaysByNodeId: new Map(),
        floatingOverlaysByNodeId: new Map(),
        paintOverlayVersion: 0,
        ...extra,
    }
}

function wire(from: GraphNode, to: GraphNode, id: string, toPort = 0): Connection {
    return { id, fromNodeId: from.id, fromPortId: from.outputs[0].id, toNodeId: to.id, toPortId: to.inputs[toPort].id }
}

const withParams = (n: GraphNode, params: Record<string, unknown>): GraphNode =>
    ({ ...n, params: { ...(n.params as Record<string, unknown>), ...params } })

describe("buildSlotFacts reuses an untouched node's facts (#793)", () => {
    const text = withParams(createGraphNode({ type: "text", id: "t", x: 0, y: 0 }), { text: "hello" })
    const md = createGraphNode({ type: "markdown", id: "md", x: 300, y: 0 })
    const a = createGraphNode({ type: "math", id: "a", x: 0, y: 200 })
    const b = createGraphNode({ type: "math", id: "b", x: 300, y: 200 })
    const img = createGraphNode({ type: "image", id: "img", x: 0, y: 400 })
    const nodes = [text, md, a, b, img]
    const conns = [wire(text, md, "c-md")]

    function rebuild(prev: Map<string, SlotFacts>, nextNodes: GraphNode[], nextConns: Connection[], extra?: Partial<UseSlotFactsOptions>) {
        return buildSlotFacts(options(nextNodes, nextConns, extra), prev)
    }
    const kept = (prev: Map<string, SlotFacts>, next: Map<string, SlotFacts>) =>
        [...next.keys()].filter(id => prev.get(id) === next.get(id)).sort().join(",")

    test("a node moved: every node keeps its facts object", () => {
        const first = buildSlotFacts(options(nodes, conns), new Map())
        const moved = nodes.map(n => (n.id === "a" ? { ...n, x: n.x + 50 } : n))
        const next = rebuild(first, moved, conns)
        expect(kept(first, next)).toBe("a,b,img,md,t")
    })

    test("the upstream Text renamed its text: only the Markdown node's facts change", () => {
        const first = buildSlotFacts(options(nodes, conns), new Map())
        expect(first.get("md")!.upstreamText).toBe("hello")
        const edited = nodes.map(n => (n.id === "t" ? withParams(n, { text: "world" }) : n))
        const next = rebuild(first, edited, conns)
        expect(next.get("md")!.upstreamText).toBe("world")
        expect(kept(first, next)).toBe("a,b,img,t")
    })

    test("a wire added: both ends change, with the new port connected", () => {
        const first = buildSlotFacts(options(nodes, conns), new Map())
        const ab = wire(a, b, "c-ab")
        const next = rebuild(first, nodes, [...conns, ab])
        expect(kept(first, next)).toBe("img,md,t")
        expect(next.get("b")!.hasInput).toBe(true)
        expect(next.get("b")!.connectedPorts.has(ab.toPortId)).toBe(true)
        expect(next.get("a")!.connectedPorts.has(ab.fromPortId)).toBe(true)
    })

    test("a source hidden: its wire still counts as connected, and shows no port at the other end", () => {
        const ab = wire(a, b, "c-ab")
        const all = [...conns, ab]
        const first = buildSlotFacts(options(nodes, all), new Map())
        expect(first.get("b")!.shownWirePorts.has(ab.toPortId)).toBe(true)
        const next = rebuild(first, nodes, all, { shownConnections: conns })
        expect(next.get("b")!.shownWirePorts.size).toBe(0)
        expect(next.get("b")!.connectedPorts.has(ab.toPortId)).toBe(true)
        expect(kept(first, next)).toBe("img,md,t")
    })

    test("an instance added: the source's count changes, its neighbours keep theirs", () => {
        const first = buildSlotFacts(options(nodes, conns), new Map())
        const inst = { ...createGraphNode({ type: "image", id: "img2", x: 300, y: 400 }), instanceOf: "img" }
        const next = rebuild(first, [...nodes, inst], conns)
        expect(next.get("img")!.instanceCount).toBe(1)
        expect(kept(first, next)).toBe("a,b,md,t")
    })

    test("a connection drag: only nodes with drop ports, and the hovered one, change", () => {
        const first = buildSlotFacts(options(nodes, conns), new Map())
        const port = b.inputs[0].id
        const dragging = rebuild(first, nodes, conns, { validDropTargetsByNode: new Map([["b", new Set([port])]]), hoveredPort: { nodeId: "b", portId: port } })
        expect(kept(first, dragging)).toBe("a,img,md,t")
        expect(dragging.get("b")!.validDropPorts.has(port)).toBe(true)
        expect(dragging.get("b")!.hoveredPortId).toBe(port)
        // The drag ends: b goes back, the rest stay put.
        const after = rebuild(dragging, nodes, conns)
        expect(kept(dragging, after)).toBe("a,img,md,t")
        expect(after.get("b")!.validDropPorts.size).toBe(0)
    })

    test("a code runtime error: only the node it names changes", () => {
        const first = buildSlotFacts(options(nodes, conns), new Map())
        const next = rebuild(first, nodes, conns, { codeRuntimeErrors: new Map([["a", "boom"]]) })
        expect(next.get("a")!.runtimeError).toBe("boom")
        expect(kept(first, next)).toBe("b,img,md,t")
    })

    test("F2 on one node: only that node's facts carry the rename target", () => {
        const first = buildSlotFacts(options(nodes, conns), new Map())
        const target = { nodeId: "b", nonce: 1 }
        const next = rebuild(first, nodes, conns, { renameTarget: target })
        expect(next.get("b")!.renameTarget).toBe(target)
        expect(kept(first, next)).toBe("a,img,md,t")
    })

    test("a committed stroke: only the paint-reading kinds follow the paint version", () => {
        const first = buildSlotFacts(options(nodes, conns), new Map())
        const next = rebuild(first, nodes, conns, { paintOverlayVersion: 1 })
        expect(next.get("img")!.paintVersion).toBe(1)
        expect(kept(first, next)).toBe("a,b,md,t")
    })

    test("a History scrub preview: only the previewed image changes", () => {
        const first = buildSlotFacts(options(nodes, conns), new Map())
        const next = rebuild(first, nodes, conns, { historyPreview: { nodeId: "img", textureId: "tex_9" } })
        expect(next.get("img")!.historyPreviewTextureId).toBe("tex_9")
        expect(kept(first, next)).toBe("a,b,md,t")
    })

    test("a run that failed (#881): that node gets the error, the ones after it the mark, the rest skip", () => {
        const chain = [...conns, wire(a, b, "c-ab")]
        const first = buildSlotFacts(options(nodes, chain), new Map())
        const next = rebuild(first, nodes, chain, { nodeErrors: new Map([["a", "executor threw: Error: Radius must be at least 1"]]) })
        expect(next.get("a")!.nodeError).toBe("Radius must be at least 1")
        expect([next.get("a")!.upstreamError, next.get("b")!.upstreamError, next.get("b")!.nodeError]).toEqual([false, true, undefined])
        expect(kept(first, next)).toBe("img,md,t")
        // It runs again: both clear, and the same two change back.
        const cleared = rebuild(next, nodes, chain, { nodeErrors: new Map() })
        expect([cleared.get("a")!.nodeError, cleared.get("b")!.upstreamError]).toEqual([undefined, false])
        expect(kept(next, cleared)).toBe("img,md,t")
    })

    test("a Subgraph whose inside failed (#882) names the node that failed, without the engine's wording", () => {
        const first = buildSlotFacts(options(nodes, conns), new Map())
        const next = rebuild(first, nodes, conns, { nodeErrors: new Map([["a", "Fails: executor rejected: Error: Radius must be at least 1"]]) })
        expect(next.get("a")!.nodeError).toBe("Fails: Radius must be at least 1")
    })

    test("an open Layers popover: that image follows every graph change, the rest skip", () => {
        const el = { marker: "popover" } as unknown as React.ReactNode
        const extra = { layersPopoverNodeIds: new Set(["img"]), memoizedLayersPopovers: new Map([["img", el]]) }
        const first = buildSlotFacts(options(nodes, conns, extra), new Map())
        expect(first.get("img")!.layersPopover).toBe(el)
        const moved = nodes.map(n => (n.id === "a" ? { ...n, x: n.x + 50 } : n))
        const next = rebuild(first, moved, conns, extra)
        expect(kept(first, next)).toBe("a,b,md,t")
    })
})
