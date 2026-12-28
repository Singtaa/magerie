// Convert-to-Subgraph Tests
//
// Pure tests for `convertSelectionToSubgraph` — the helper that replaces a
// node selection with a single Subgraph wrapper containing the selection as
// its interior. No GPU / no filesystem.

import { describe, test, expect } from "./framework"
import {
    convertSelectionToSubgraph,
    type SubgraphInternalGraph,
} from "../src/node-graph"
import { createGraphNode } from "../src/node-graph"
import type { Graph, GraphNode, PortType } from "../src/graph-model"
import { generateConnectionId } from "../src/document"
// Trigger node registration (registry is needed for createGraphNode + classifier)
import "../src/nodes"

// Helpers

function mkGraph(nodes: GraphNode[], connections: Graph["connections"]): Graph {
    return { nodes, connections }
}

function connect(from: GraphNode, fromPortId: string, to: GraphNode, toPortId: string) {
    return {
        id: generateConnectionId(),
        fromNodeId: from.id,
        fromPortId,
        toNodeId: to.id,
        toPortId,
    }
}

/** Find the subgraph wrapper in a graph (assumes there's exactly one). */
function getWrapper(graph: Graph): GraphNode {
    const wrappers = graph.nodes.filter(n => n.type === "subgraph")
    expect(wrappers.length).toBe(1)
    return wrappers[0]
}

function getInterior(wrapper: GraphNode): SubgraphInternalGraph {
    expect(wrapper.subgraph).toBeDefined()
    return wrapper.subgraph as SubgraphInternalGraph
}

// Validation / no-op cases

describe("convertSelectionToSubgraph: validation", () => {
    test("returns null for empty selection", () => {
        const filter = createGraphNode({ type: "invert", x: 0, y: 0 })
        const graph = mkGraph([filter], [])
        const result = convertSelectionToSubgraph(graph, new Set())
        expect(result).toBeNull()
    })

    test("returns null when no selected ids exist in the graph", () => {
        const filter = createGraphNode({ type: "invert", x: 0, y: 0 })
        const graph = mkGraph([filter], [])
        const result = convertSelectionToSubgraph(graph, new Set(["does-not-exist"]))
        expect(result).toBeNull()
    })

    test("single-node selection: its output becomes the wrapper's output, its open input nothing", () => {
        const filter = createGraphNode({ type: "invert", x: 50, y: 50 })
        const graph = mkGraph([filter], [])

        const result = convertSelectionToSubgraph(graph, new Set([filter.id]))
        expect(result).not.toBeNull()
        if (!result) return

        // Parent now has only the wrapper.
        expect(result.graph.nodes.length).toBe(1)
        const wrapper = getWrapper(result.graph)
        expect(wrapper.id).toBe(result.wrapperId)

        // Interior: the selected node and one output proxy fed by it.
        const interior = getInterior(wrapper)
        expect(interior.nodes.length).toBe(2)
        expect(interior.nodes[0].id).toBe(filter.id)
        expect(interior.connections.map(c => [c.fromNodeId, c.fromPortId])).toEqual([[filter.id, `${filter.id}-out-image`]])

        expect({ inputs: wrapper.inputs.map(p => p.name), outputs: wrapper.outputs.map(p => p.name) })
            .toEqual({ inputs: [], outputs: ["Image"] })
    })
})

// The last output: a Subgraph that nothing downstream fed
// came out with no Output slot, so it could feed nothing without stepping in.
// Its last node's output always becomes an Output slot; open inputs still
// get nothing.

describe("convertSelectionToSubgraph: the selection's last output", () => {
    test("a fed chain with nothing downstream exposes the last node's output, not the one before", () => {
        const source = createGraphNode({ type: "image", x: 0, y: 0 })
        const invert = createGraphNode({ type: "invert", x: 300, y: 0 })
        const blur = createGraphNode({ type: "blur", x: 600, y: 0 })
        const graph = mkGraph([source, invert, blur], [
            connect(source, `${source.id}-out-image`, invert, `${invert.id}-in-image`),
            connect(invert, `${invert.id}-out-image`, blur, `${blur.id}-in-image`),
        ])

        const result = convertSelectionToSubgraph(graph, new Set([invert.id, blur.id]))
        if (!result) throw new Error("no result")
        const wrapper = getWrapper(result.graph)
        const interior = getInterior(wrapper)
        const proxyIds = new Set(interior.nodes.filter(n => n.id !== invert.id && n.id !== blur.id).map(n => n.id))
        const intoProxies = interior.connections.filter(c => proxyIds.has(c.toNodeId)).map(c => c.fromNodeId)
        expect({ inputs: wrapper.inputs.length, outputs: wrapper.outputs.length, outputFrom: intoProxies })
            .toEqual({ inputs: 1, outputs: 1, outputFrom: [blur.id] })
    })

    test("an output already wired out stays one slot, and the unwired last node still gets its own", () => {
        const invert = createGraphNode({ type: "invert", x: 0, y: 0 })
        const blur = createGraphNode({ type: "blur", x: 300, y: 0 })
        const outside = createGraphNode({ type: "image", x: 300, y: 400 })
        const graph = mkGraph([invert, blur, outside], [
            connect(invert, `${invert.id}-out-image`, blur, `${blur.id}-in-image`),
            connect(invert, `${invert.id}-out-image`, outside, `${outside.id}-in-image`),
        ])

        const result = convertSelectionToSubgraph(graph, new Set([invert.id, blur.id]))
        if (!result) throw new Error("no result")
        const wrapper = getWrapper(result.graph)
        const interior = getInterior(wrapper)
        const proxyIds = new Set(interior.nodes.filter(n => n.id !== invert.id && n.id !== blur.id).map(n => n.id))
        const intoProxies = interior.connections.filter(c => proxyIds.has(c.toNodeId)).map(c => c.fromNodeId).sort()
        expect({ outputs: wrapper.outputs.length, outputFrom: intoProxies, outsideFed: result.graph.connections.filter(c => c.toNodeId === outside.id).length })
            .toEqual({ outputs: 2, outputFrom: [invert.id, blur.id].sort(), outsideFed: 1 })
    })

    test("a last node whose output is wired out keeps exactly that one slot", () => {
        const filter = createGraphNode({ type: "invert", x: 0, y: 0 })
        const sink = createGraphNode({ type: "image", x: 300, y: 0 })
        const graph = mkGraph([filter, sink], [connect(filter, `${filter.id}-out-image`, sink, `${sink.id}-in-image`)])

        const result = convertSelectionToSubgraph(graph, new Set([filter.id]))
        if (!result) throw new Error("no result")
        const wrapper = getWrapper(result.graph)
        expect({ outputs: wrapper.outputs.length, proxies: getInterior(wrapper).nodes.length - 1 }).toEqual({ outputs: 1, proxies: 1 })
    })
})

// Boundary connections — preservation

describe("convertSelectionToSubgraph: boundary preservation", () => {
    test("incoming image connection becomes an input proxy + wrapper port", () => {
        const source = createGraphNode({ type: "image", x: 0, y: 0 })
        const filter = createGraphNode({ type: "invert", x: 300, y: 0 })
        const conn = connect(source, `${source.id}-out-image`, filter, `${filter.id}-in-image`)
        const graph = mkGraph([source, filter], [conn])

        const result = convertSelectionToSubgraph(graph, new Set([filter.id]))
        expect(result).not.toBeNull()
        if (!result) return

        // Parent: source + wrapper, with one connection from source to wrapper.
        expect(result.graph.nodes.map(n => n.id).sort()).toEqual([source.id, result.wrapperId].sort())
        expect(result.graph.connections.length).toBe(1)
        const parentConn = result.graph.connections[0]
        expect(parentConn.fromNodeId).toBe(source.id)
        expect(parentConn.fromPortId).toBe(`${source.id}-out-image`)
        expect(parentConn.toNodeId).toBe(result.wrapperId)
        // Wrapper port id format: <wrapperId>-in-<proxyId>
        expect(parentConn.toPortId.startsWith(`${result.wrapperId}-in-`)).toBe(true)

        // Interior: filter + image proxy, with proxy → filter connection,
        // and the filter's output proxy (the last output, always a slot).
        const interior = getInterior(getWrapper(result.graph))
        expect(interior.nodes.length).toBe(3)
        const proxy = interior.nodes.find(n => n.type === "image" && n.id !== source.id)
        expect(proxy).toBeDefined()
        expect(proxy?.exported).toBe(true)
        expect(interior.connections.length).toBe(2)
        const inner = interior.connections[0]
        expect(inner.fromNodeId).toBe(proxy?.id)
        expect(inner.toNodeId).toBe(filter.id)
        expect(inner.toPortId).toBe(`${filter.id}-in-image`)
    })

    test("outgoing image connection becomes an output proxy + wrapper port", () => {
        const filter = createGraphNode({ type: "invert", x: 0, y: 0 })
        const sink = createGraphNode({ type: "image", x: 300, y: 0 })
        const conn = connect(filter, `${filter.id}-out-image`, sink, `${sink.id}-in-image`)
        const graph = mkGraph([filter, sink], [conn])

        const result = convertSelectionToSubgraph(graph, new Set([filter.id]))
        expect(result).not.toBeNull()
        if (!result) return

        const wrapper = getWrapper(result.graph)
        expect(result.graph.connections.length).toBe(1)
        const parentConn = result.graph.connections[0]
        expect(parentConn.fromNodeId).toBe(wrapper.id)
        expect(parentConn.fromPortId.startsWith(`${wrapper.id}-out-`)).toBe(true)
        expect(parentConn.toNodeId).toBe(sink.id)

        const interior = getInterior(wrapper)
        const proxy = interior.nodes.find(n => n.type === "image" && n.id !== filter.id)
        expect(proxy).toBeDefined()
        expect(proxy?.exported).toBe(true)
        const inner = interior.connections.find(c => c.toNodeId === proxy?.id)
        expect(inner).toBeDefined()
        expect(inner?.fromNodeId).toBe(filter.id)
        expect(inner?.fromPortId).toBe(`${filter.id}-out-image`)
    })

    test("a single selected node with BOTH incoming and outgoing boundary edges gets one input + one output proxy", () => {
        const upstream = createGraphNode({ type: "image", x: 0, y: 0 })
        const filter = createGraphNode({ type: "invert", x: 300, y: 0 })
        const downstream = createGraphNode({ type: "image", x: 600, y: 0 })
        const cIn = connect(upstream, `${upstream.id}-out-image`, filter, `${filter.id}-in-image`)
        const cOut = connect(filter, `${filter.id}-out-image`, downstream, `${downstream.id}-in-image`)
        const graph = mkGraph([upstream, filter, downstream], [cIn, cOut])

        const result = convertSelectionToSubgraph(graph, new Set([filter.id]))
        expect(result).not.toBeNull()
        if (!result) return

        const wrapper = getWrapper(result.graph)
        // Parent has TWO connections — one upstream→wrapper, one wrapper→downstream.
        const parentConns = result.graph.connections
        expect(parentConns.length).toBe(2)
        const incoming = parentConns.find(c => c.fromNodeId === upstream.id)
        const outgoing = parentConns.find(c => c.toNodeId === downstream.id)
        expect(incoming?.toNodeId).toBe(wrapper.id)
        expect(outgoing?.fromNodeId).toBe(wrapper.id)
        // Incoming and outgoing must use DIFFERENT wrapper ports.
        expect(incoming?.toPortId).not.toBe(outgoing?.fromPortId)

        // Interior has filter + 2 proxies (one input, one output).
        const interior = getInterior(wrapper)
        expect(interior.nodes.length).toBe(3)
        const proxies = interior.nodes.filter(n => n.id !== filter.id)
        expect(proxies.length).toBe(2)
        expect(proxies.every(p => p.exported)).toBe(true)
    })

    test("internal connection between two selected nodes is preserved as-is", () => {
        const a = createGraphNode({ type: "invert", x: 0, y: 0 })
        const b = createGraphNode({ type: "invert", x: 300, y: 0 })
        const conn = connect(a, `${a.id}-out-image`, b, `${b.id}-in-image`)
        const graph = mkGraph([a, b], [conn])

        const result = convertSelectionToSubgraph(graph, new Set([a.id, b.id]))
        expect(result).not.toBeNull()
        if (!result) return

        // Parent has only the wrapper, no connections.
        expect(result.graph.nodes.length).toBe(1)
        expect(result.graph.connections.length).toBe(0)

        const interior = getInterior(getWrapper(result.graph))
        // No boundary: one proxy, b's output (the last output, always a slot).
        expect(interior.nodes.length).toBe(3)
        // Internal connection survives (id may have been regenerated by
        // runtimeGraphToSubgraph, but endpoints match).
        expect(interior.connections.length).toBe(2)
        const c = interior.connections[0]
        expect(c.fromNodeId).toBe(a.id)
        expect(c.toNodeId).toBe(b.id)
    })
})

// Boundary deduplication

describe("convertSelectionToSubgraph: dedup", () => {
    test("one external source fanning into N selected ports collapses to ONE input proxy", () => {
        const ext = createGraphNode({ type: "image", x: 0, y: 0 })
        const a = createGraphNode({ type: "invert", x: 300, y: 0 })
        const b = createGraphNode({ type: "invert", x: 300, y: 200 })
        const c1 = connect(ext, `${ext.id}-out-image`, a, `${a.id}-in-image`)
        const c2 = connect(ext, `${ext.id}-out-image`, b, `${b.id}-in-image`)
        const graph = mkGraph([ext, a, b], [c1, c2])

        const result = convertSelectionToSubgraph(graph, new Set([a.id, b.id]))
        expect(result).not.toBeNull()
        if (!result) return

        // Exactly ONE parent connection from ext to wrapper (single input port).
        const parentConns = result.graph.connections
        expect(parentConns.length).toBe(1)
        expect(parentConns[0].fromNodeId).toBe(ext.id)

        const interior = getInterior(getWrapper(result.graph))
        // ONE input proxy (a proxy that feeds) + the two selected nodes; the
        // last output's proxy is fed, not feeding.
        const imageNodes = interior.nodes.filter(n => n.type === "image" && interior.connections.some(c => c.fromNodeId === n.id))
        expect(imageNodes.length).toBe(1)
        const proxy = imageNodes[0]
        // Proxy fans out to BOTH selected nodes inside.
        const innerFromProxy = interior.connections.filter(c => c.fromNodeId === proxy.id)
        expect(innerFromProxy.length).toBe(2)
        expect(new Set(innerFromProxy.map(c => c.toNodeId))).toEqual(new Set([a.id, b.id]))
    })

    test("one selected source fanning out to N external ports collapses to ONE output proxy", () => {
        const a = createGraphNode({ type: "invert", x: 0, y: 0 })
        const e1 = createGraphNode({ type: "image", x: 300, y: 0 })
        const e2 = createGraphNode({ type: "image", x: 300, y: 200 })
        const c1 = connect(a, `${a.id}-out-image`, e1, `${e1.id}-in-image`)
        const c2 = connect(a, `${a.id}-out-image`, e2, `${e2.id}-in-image`)
        const graph = mkGraph([a, e1, e2], [c1, c2])

        const result = convertSelectionToSubgraph(graph, new Set([a.id]))
        expect(result).not.toBeNull()
        if (!result) return

        const wrapper = getWrapper(result.graph)
        // TWO parent connections share the same wrapper output port.
        const fromWrapper = result.graph.connections.filter(c => c.fromNodeId === wrapper.id)
        expect(fromWrapper.length).toBe(2)
        const sharedOutPortId = fromWrapper[0].fromPortId
        expect(fromWrapper.every(c => c.fromPortId === sharedOutPortId)).toBe(true)
        expect(new Set(fromWrapper.map(c => c.toNodeId))).toEqual(new Set([e1.id, e2.id]))

        // Interior has ONE output proxy (image type).
        const interior = getInterior(wrapper)
        const proxies = interior.nodes.filter(n => n.type === "image")
        expect(proxies.length).toBe(1)
    })
})

// Slot names

/** The wrapper's slots as "<direction> <label>", sorted. */
function slotNames(graph: Graph): string[] {
    const slots = (getWrapper(graph).params as { portSlots: { label: string; direction: string }[] }).portSlots
    return slots.map(s => `${s.direction} ${s.label}`).sort()
}

describe("convertSelectionToSubgraph: slot names", () => {
    test("a slot takes the name of the inner port it stands for", () => {
        // Usability pass: Levels' Input and Output
        // came out of the wrapper as "In 1" and "Out 1".
        const source = createGraphNode({ type: "image", x: 0, y: 0 })
        const levels = createGraphNode({ type: "levels", x: 300, y: 0 })
        const sink = createGraphNode({ type: "image", x: 600, y: 0 })
        const graph = mkGraph([source, levels, sink], [
            connect(source, `${source.id}-out-image`, levels, `${levels.id}-in-image`),
            connect(levels, `${levels.id}-out-image`, sink, `${sink.id}-in-image`),
        ])
        const result = convertSelectionToSubgraph(graph, new Set([levels.id]))
        expect(result).not.toBeNull()
        if (!result) return
        expect(slotNames(result.graph)).toEqual(["input Image", "output Image"])
    })

    test("ports of one name take their node's name, then a number, as Export Open Ports names them", () => {
        const sources = [0, 1, 2].map(i => createGraphNode({ type: "image", x: 0, y: i * 300 }))
        const blurA = createGraphNode({ type: "blur", x: 300, y: 0 })
        const blurB = createGraphNode({ type: "blur", x: 300, y: 300 })
        const levels = createGraphNode({ type: "levels", x: 300, y: 600 })
        const inside = [blurA, blurB, levels]
        const graph = mkGraph([...sources, ...inside], inside.map((n, i) =>
            connect(sources[i], `${sources[i].id}-out-image`, n, `${n.id}-in-image`)))
        const result = convertSelectionToSubgraph(graph, new Set(inside.map(n => n.id)))
        expect(result).not.toBeNull()
        if (!result) return
        // Plus the last output: Levels, the lowest of the three.
        expect(slotNames(result.graph)).toEqual(["input Blur Image", "input Blur Image 2", "input Levels Image", "output Image"])
    })
})

// Type-matched proxies

describe("convertSelectionToSubgraph: typed proxies", () => {
    test("number boundary uses a Number proxy in scalar mode", () => {
        const num = createGraphNode({ type: "number", x: 0, y: 0, params: { mode: "scalar", value: 5 } })
        const math = createGraphNode({ type: "math", x: 300, y: 0 })
        const conn = connect(num, `${num.id}-out-value`, math, `${math.id}-in-param-a`)
        const graph = mkGraph([num, math], [conn])

        const result = convertSelectionToSubgraph(graph, new Set([math.id]))
        expect(result).not.toBeNull()
        if (!result) return

        const interior = getInterior(getWrapper(result.graph))
        // Filter to the proxy (the selected math node has no out-value port).
        const proxy = interior.nodes.find(n => n.type === "number")
        expect(proxy).toBeDefined()
        expect(proxy?.exported).toBe(true)
        expect((proxy?.params as { mode: string }).mode).toBe("scalar")
    })

    test("any-typed source port falls back to destination port type", () => {
        // Simulate a node with an "any"-typed output (e.g. a future debug
        // node) feeding into an image filter. The proxy should pick "image"
        // by reading the dest port's concrete type, not be dropped.
        const ext = createGraphNode({ type: "image", x: 0, y: 0 })
        ext.outputs[0] = { ...ext.outputs[0], type: "any" as PortType }
        const filter = createGraphNode({ type: "invert", x: 300, y: 0 })
        const conn = connect(ext, ext.outputs[0].id, filter, `${filter.id}-in-image`)
        const graph = mkGraph([ext, filter], [conn])

        const result = convertSelectionToSubgraph(graph, new Set([filter.id]))
        expect(result).not.toBeNull()
        if (!result) return
        const interior = getInterior(getWrapper(result.graph))
        const proxy = interior.nodes.find(n => n.exported)
        expect(proxy).toBeDefined()
        expect(proxy?.type).toBe("image")
        // No drop warning should have been emitted.
        expect(result.warnings.some(w => w.includes("Dropped"))).toBe(false)
    })

    test("both-ends-any drops the boundary connection with a warning", () => {
        const ext = createGraphNode({ type: "image", x: 0, y: 0 })
        ext.outputs[0] = { ...ext.outputs[0], type: "any" as PortType }
        const filter = createGraphNode({ type: "invert", x: 300, y: 0 })
        // Force the dest port to "any" too so neither end has a concrete type.
        filter.inputs = filter.inputs.map(p => ({ ...p, type: "any" as PortType }))
        const conn = connect(ext, ext.outputs[0].id, filter, filter.inputs[0].id)
        const graph = mkGraph([ext, filter], [conn])

        const result = convertSelectionToSubgraph(graph, new Set([filter.id]))
        expect(result).not.toBeNull()
        if (!result) return
        // No input proxy created; boundary connection silently dropped +
        // warned. (The filter's own output still gets its slot.)
        const interior = getInterior(getWrapper(result.graph))
        expect(interior.nodes.find(n => n.exported && interior.connections.some(c => c.fromNodeId === n.id))).toBeUndefined()
        expect(result.warnings.some(w => w.includes("Dropped"))).toBe(true)
    })

    test("color boundary uses a Color proxy", () => {
        const col = createGraphNode({ type: "color", x: 0, y: 0 })
        const filter = createGraphNode({ type: "colorAdjust", x: 300, y: 0 })
        // colorAdjust has a colorOverlay param — use a different node for the
        // sink. The portType is what matters here; colorAdjust accepts no color
        // input. Use a math node with no color port? Use color → number coerce
        // would need a color-typed input. Skip: test that color → color works
        // via two color nodes.
        const sink = createGraphNode({ type: "color", x: 300, y: 0 })
        const conn = connect(col, `${col.id}-out-color`, sink, `${sink.id}-in-color`)
        const graph2 = mkGraph([col, sink], [conn])

        const result = convertSelectionToSubgraph(graph2, new Set([sink.id]))
        expect(result).not.toBeNull()
        if (!result) return
        const interior = getInterior(getWrapper(result.graph))
        // Three color nodes: the moved sink, its input proxy, and its output's
        // proxy (the last output, always a slot).
        const colorNodes = interior.nodes.filter(n => n.type === "color")
        expect(colorNodes.length).toBe(3)
        const proxy = colorNodes.find(n => n.id !== sink.id && interior.connections.some(c => c.fromNodeId === n.id))
        expect(proxy?.exported).toBe(true)
    })
})

// Identity preservation

describe("convertSelectionToSubgraph: identity", () => {
    test("selected nodes keep their original IDs (paint state survives)", () => {
        const filter = createGraphNode({ type: "invert", x: 0, y: 0 })
        const graph = mkGraph([filter], [])

        const result = convertSelectionToSubgraph(graph, new Set([filter.id]))
        expect(result).not.toBeNull()
        if (!result) return

        const interior = getInterior(getWrapper(result.graph))
        expect(interior.nodes.find(n => n.id === filter.id)).toBeDefined()
    })

    test("non-selected external nodes pass through with same id", () => {
        const ext = createGraphNode({ type: "image", x: 0, y: 0 })
        const filter = createGraphNode({ type: "invert", x: 300, y: 0 })
        const graph = mkGraph([ext, filter], [])
        const result = convertSelectionToSubgraph(graph, new Set([filter.id]))
        expect(result).not.toBeNull()
        if (!result) return
        expect(result.graph.nodes.find(n => n.id === ext.id)).toBeDefined()
    })

    test("connections between two non-selected nodes are preserved unchanged", () => {
        const a = createGraphNode({ type: "image", x: 0, y: 0 })
        const b = createGraphNode({ type: "image", x: 300, y: 0 })
        const filter = createGraphNode({ type: "invert", x: 0, y: 300 })
        const c = connect(a, `${a.id}-out-image`, b, `${b.id}-in-image`)
        const graph = mkGraph([a, b, filter], [c])

        const result = convertSelectionToSubgraph(graph, new Set([filter.id]))
        expect(result).not.toBeNull()
        if (!result) return

        // The a→b connection in the parent is untouched.
        const survivor = result.graph.connections.find(x => x.id === c.id)
        expect(survivor).toBeDefined()
        expect(survivor?.fromNodeId).toBe(a.id)
        expect(survivor?.toNodeId).toBe(b.id)
    })
})

// Wrapper placement

describe("convertSelectionToSubgraph: wrapper placement", () => {
    test("wrapper is centered on the selection's bounding box centroid", () => {
        const a = createGraphNode({ type: "invert", x: 100, y: 100 })
        const b = createGraphNode({ type: "invert", x: 300, y: 300 })
        const graph = mkGraph([a, b], [])

        const result = convertSelectionToSubgraph(graph, new Set([a.id, b.id]))
        expect(result).not.toBeNull()
        if (!result) return

        const wrapper = getWrapper(result.graph)
        const aw = a.width ?? 0
        const ah = a.height ?? 0
        const bw = b.width ?? 0
        const bh = b.height ?? 0
        const expectedCenterX = (a.x + (b.x + bw)) / 2
        const expectedCenterY = (a.y + (b.y + bh)) / 2
        // We accept some tolerance for size rounding.
        const wrapperCenterX = wrapper.x + (wrapper.width ?? 0) / 2
        const wrapperCenterY = wrapper.y + (wrapper.height ?? 0) / 2
        expect(Math.abs(wrapperCenterX - expectedCenterX)).toBeLessThan(20)
        expect(Math.abs(wrapperCenterY - expectedCenterY)).toBeLessThan(20)

        // Avoid unused-var noise.
        void aw
        void ah
    })
})

// Annotations preservation

describe("convertSelectionToSubgraph: annotations", () => {
    test("pen strokes on the input graph survive the conversion", () => {
        const filter = createGraphNode({ type: "invert", x: 0, y: 0 })
        const stroke = {
            id: "stroke-1",
            color: "#fff",
            size: 3,
            points: [{ x: 10, y: 10 }, { x: 20, y: 20 }],
        }
        const graph: Graph = {
            nodes: [filter],
            connections: [],
            annotations: { strokes: [stroke] },
        }

        const result = convertSelectionToSubgraph(graph, new Set([filter.id]))
        expect(result).not.toBeNull()
        if (!result) return
        expect(result.graph.annotations?.strokes.length).toBe(1)
        expect(result.graph.annotations?.strokes[0].id).toBe("stroke-1")
    })

    test("missing annotations don't crash and don't synthesize an empty list", () => {
        const filter = createGraphNode({ type: "invert", x: 0, y: 0 })
        const graph = mkGraph([filter], [])  // no annotations
        const result = convertSelectionToSubgraph(graph, new Set([filter.id]))
        expect(result).not.toBeNull()
        if (!result) return
        expect(result.graph.annotations).toBeUndefined()
    })
})

// Nested subgraph (selected node has its own `subgraph` sidecar)

describe("convertSelectionToSubgraph: nested subgraph", () => {
    test("selected subgraph node's interior sidecar is preserved", () => {
        // Build an inner subgraph wrapper with a nontrivial sidecar.
        const innerInner = createGraphNode({ type: "invert", x: 0, y: 0 })
        const innerWrapper = createGraphNode({
            type: "subgraph",
            x: 0,
            y: 0,
            params: { portSlots: [], assetSlots: [] },
        })
        innerWrapper.subgraph = { nodes: [innerInner], connections: [], layout: {} }

        const sibling = createGraphNode({ type: "invert", x: 300, y: 0 })
        const graph = mkGraph([innerWrapper, sibling], [])

        const result = convertSelectionToSubgraph(graph, new Set([innerWrapper.id, sibling.id]))
        expect(result).not.toBeNull()
        if (!result) return

        const outer = getInterior(getWrapper(result.graph))
        const movedWrapper = outer.nodes.find(n => n.id === innerWrapper.id)
        expect(movedWrapper).toBeDefined()
        expect(movedWrapper?.subgraph).toBeDefined()
        // The inner-inner node id should still be reachable through the
        // preserved sidecar — we don't lose nesting depth.
        const innerStored = movedWrapper?.subgraph as SubgraphInternalGraph
        expect(innerStored.nodes.find(n => n.id === innerInner.id)).toBeDefined()
    })
})

// Instance release semantics

describe("convertSelectionToSubgraph: instances", () => {
    test("instance whose source is also selected keeps its instanceOf link", () => {
        const source = createGraphNode({ type: "invert", x: 0, y: 0 })
        const inst = createGraphNode({ type: "invert", x: 200, y: 0 })
        inst.instanceOf = source.id
        const graph = mkGraph([source, inst], [])

        const result = convertSelectionToSubgraph(graph, new Set([source.id, inst.id]))
        expect(result).not.toBeNull()
        if (!result) return
        const interior = getInterior(getWrapper(result.graph))
        const movedInst = interior.nodes.find(n => n.id === inst.id)
        expect(movedInst?.instanceOf).toBe(source.id)
    })

    test("instance whose source is OUTSIDE the selection is released (subgraph copied, instanceOf cleared)", () => {
        const source = createGraphNode({
            type: "subgraph",
            x: 0,
            y: 0,
            params: { portSlots: [], assetSlots: [] },
        })
        source.subgraph = { nodes: [], connections: [], layout: {} }

        const inst = createGraphNode({
            type: "subgraph",
            x: 400,
            y: 0,
            params: { portSlots: [], assetSlots: [] },
        })
        inst.instanceOf = source.id
        const graph = mkGraph([source, inst], [])

        const result = convertSelectionToSubgraph(graph, new Set([inst.id]))
        expect(result).not.toBeNull()
        if (!result) return
        // A warning should mention the release.
        expect(result.warnings.some(w => w.includes("Released instance"))).toBe(true)

        // The result has TWO subgraph nodes (the unselected source AND the
        // new wrapper) — disambiguate by id rather than by type.
        const wrapper = result.graph.nodes.find(n => n.id === result.wrapperId)
        const outerInterior = wrapper?.subgraph as SubgraphInternalGraph
        const movedInst = outerInterior.nodes.find(n => n.id === inst.id)
        expect(movedInst?.instanceOf).toBeUndefined()
        // It carries its own copy of the source's interior now.
        expect(movedInst?.subgraph).toBeDefined()
    })

    test("cross-doc instanceOf (mal:) is left intact — boundary doesn't matter", () => {
        const inst = createGraphNode({ type: "invert", x: 0, y: 0 })
        inst.instanceOf = "mal:some-library-asset"
        const graph = mkGraph([inst], [])

        const result = convertSelectionToSubgraph(graph, new Set([inst.id]))
        expect(result).not.toBeNull()
        if (!result) return
        const interior = getInterior(getWrapper(result.graph))
        const moved = interior.nodes.find(n => n.id === inst.id)
        expect(moved?.instanceOf).toBe("mal:some-library-asset")
    })
})

// Round-trip / immutability

describe("convertSelectionToSubgraph: immutability", () => {
    test("input graph object is not mutated", () => {
        const a = createGraphNode({ type: "invert", x: 0, y: 0 })
        const b = createGraphNode({ type: "invert", x: 300, y: 0 })
        const conn = connect(a, `${a.id}-out-image`, b, `${b.id}-in-image`)
        const inputNodes = [a, b]
        const inputConns = [conn]
        const graph = mkGraph(inputNodes, inputConns)

        const beforeNodeCount = graph.nodes.length
        const beforeConnCount = graph.connections.length
        const beforeNodeRef = graph.nodes
        const beforeConnRef = graph.connections

        convertSelectionToSubgraph(graph, new Set([a.id, b.id]))

        // Input arrays must not have been mutated in place. (A new graph object
        // was returned; the original arrays remain untouched.) The setGraph
        // reducer relies on this — undo restores the prior reference.
        expect(graph.nodes.length).toBe(beforeNodeCount)
        expect(graph.connections.length).toBe(beforeConnCount)
        expect(graph.nodes).toBe(beforeNodeRef)
        expect(graph.connections).toBe(beforeConnRef)
    })
})

// Proxy layout + mode-correct wiring (kept from the #471 rework)

describe("convertSelectionToSubgraph: proxy layout + typed wiring", () => {
    test("boundary proxies stack without overlapping (real node sizes)", () => {
        // Two input proxies (Image primitives, 240px tall) + one output proxy
        // share the columns — a fixed vertical stride would overlap them.
        const e1 = createGraphNode({ type: "image", x: -600, y: 0 })
        const e2 = createGraphNode({ type: "image", x: -600, y: 400 })
        const sink = createGraphNode({ type: "image", x: 600, y: 0 })
        const a = createGraphNode({ type: "invert", x: 0, y: 0 })
        const b = createGraphNode({ type: "invert", x: 0, y: 400 })
        const conns = [
            connect(e1, `${e1.id}-out-image`, a, `${a.id}-in-image`),
            connect(e2, `${e2.id}-out-image`, b, `${b.id}-in-image`),
            connect(a, `${a.id}-out-image`, sink, `${sink.id}-in-image`),
        ]
        const graph = mkGraph([e1, e2, sink, a, b], conns)

        const result = convertSelectionToSubgraph(graph, new Set([a.id, b.id]))
        expect(result).not.toBeNull()
        if (!result) return

        const interior = getInterior(getWrapper(result.graph))
        expect(interior.nodes.length).toBe(6) // a, b, 2 input proxies, a's output proxy, b's (the last output)
        const rects = interior.nodes.map(n => {
            const l = interior.layout[n.id]
            expect(l).toBeDefined()
            return { x: l.x, y: l.y, w: l.width ?? 0, h: l.height ?? 0 }
        })
        for (let i = 0; i < rects.length; i++) {
            for (let j = i + 1; j < rects.length; j++) {
                const r1 = rects[i]
                const r2 = rects[j]
                const overlap = r1.x < r2.x + r2.w && r2.x < r1.x + r1.w && r1.y < r2.y + r2.h && r2.y < r1.y + r1.h
                expect(overlap).toBe(false)
            }
        }
    })

    test("vector-typed boundary connection wires the mode-correct proxy port", () => {
        // A vec2-mode Number proxy carries ALL def ports on the instance, so
        // outputs[0] is the SCALAR port — the wiring must use out-vec2.
        const ext = createGraphNode({ type: "image", x: 0, y: 0 })
        ext.outputs[0] = { ...ext.outputs[0], type: "vector2" as PortType }
        const filter = createGraphNode({ type: "invert", x: 300, y: 0 })
        filter.inputs = filter.inputs.map(p => ({ ...p, type: "vector2" as PortType }))
        const conn = connect(ext, ext.outputs[0].id, filter, filter.inputs[0].id)
        const graph = mkGraph([ext, filter], [conn])

        const result = convertSelectionToSubgraph(graph, new Set([filter.id]))
        expect(result).not.toBeNull()
        if (!result) return

        const interior = getInterior(getWrapper(result.graph))
        const proxy = interior.nodes.find(n => n.type === "number")
        expect(proxy).toBeDefined()
        expect((proxy?.params as { mode: string }).mode).toBe("vec2")
        const inner = interior.connections.find(c => c.fromNodeId === proxy?.id)
        expect(inner?.fromPortId).toBe(`${proxy?.id}-out-vec2`)
        expect(inner?.toNodeId).toBe(filter.id)
    })
})
