// Export Open Ports (#471) — pure tests for `createInterfacesForOpenPorts`,
// the standalone action behind Cmd+Shift+G: for every open primary port on
// the selection, create a type-matched interface primitive, wire it on the
// side facing the port, and mark it exported. Deliberately separate from
// Convert to Subgraph (plain Cmd+G stays plain). No GPU / no filesystem.

import { describe, test, expect } from "./framework"
import { createInterfacesForOpenPorts, createGraphNode } from "../src/node-graph"
import { reconcileSubgraphSlots } from "../src/board"
import type { Graph, GraphNode, PortType } from "../src/graph-model"
import { generateConnectionId } from "../src/document"
// Trigger node registration (registry is needed for createGraphNode + classifier)
import "../src/nodes"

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

describe("exportOpenPorts: creation + wiring", () => {
    test("single node: every open port gets a wired, exported interface primitive", () => {
        const filter = createGraphNode({ type: "invert", x: 100, y: 100 })
        const graph = mkGraph([filter], [])

        const result = createInterfacesForOpenPorts(graph, new Set([filter.id]))
        expect(result).not.toBeNull()
        if (!result) return

        expect(result.createdIds.length).toBe(2)
        expect(result.graph.nodes.length).toBe(3)
        // The original node is carried through untouched (same reference).
        expect(result.graph.nodes[0]).toBe(filter)

        const ifaces = result.graph.nodes.filter(n => result.createdIds.includes(n.id))
        expect(ifaces.every(n => n.type === "image" && n.exported === true)).toBe(true)

        // Wired on exactly the side facing the open port.
        expect(result.graph.connections.length).toBe(2)
        const intoFilter = result.graph.connections.find(c => c.toNodeId === filter.id)
        const outOfFilter = result.graph.connections.find(c => c.fromNodeId === filter.id)
        expect(intoFilter?.toPortId).toBe(`${filter.id}-in-image`)
        expect(outOfFilter?.fromPortId).toBe(`${filter.id}-out-image`)
    })

    test("connected ports are skipped; only open ones get interfaces", () => {
        const a = createGraphNode({ type: "invert", x: 0, y: 0 })
        const b = createGraphNode({ type: "invert", x: 300, y: 0 })
        const conn = connect(a, `${a.id}-out-image`, b, `${b.id}-in-image`)
        const graph = mkGraph([a, b], [conn])

        const result = createInterfacesForOpenPorts(graph, new Set([a.id, b.id]))
        expect(result).not.toBeNull()
        if (!result) return

        // Open: a.in-image + b.out-image. Connected a->b pair gets nothing.
        expect(result.createdIds.length).toBe(2)
        const intoA = result.graph.connections.find(c => c.toPortId === `${a.id}-in-image`)
        const outOfB = result.graph.connections.find(c => c.fromPortId === `${b.id}-out-image`)
        expect(intoA).toBeDefined()
        expect(outOfB).toBeDefined()
    })

    test("a fully-connected selection is a no-op (graph unchanged)", () => {
        const src = createGraphNode({ type: "image", x: 0, y: 0 })
        const filter = createGraphNode({ type: "invert", x: 300, y: 0 })
        const sink = createGraphNode({ type: "image", x: 600, y: 0 })
        const conns = [
            connect(src, `${src.id}-out-image`, filter, `${filter.id}-in-image`),
            connect(filter, `${filter.id}-out-image`, sink, `${sink.id}-in-image`),
        ]
        const graph = mkGraph([src, filter, sink], conns)

        const result = createInterfacesForOpenPorts(graph, new Set([filter.id]))
        expect(result).not.toBeNull()
        if (!result) return
        expect(result.createdIds.length).toBe(0)
        expect(result.graph).toBe(graph) // untouched by reference
    })

    test("returns null for an empty selection", () => {
        const filter = createGraphNode({ type: "invert", x: 0, y: 0 })
        expect(createInterfacesForOpenPorts(mkGraph([filter], []), new Set())).toBeNull()
        expect(createInterfacesForOpenPorts(mkGraph([filter], []), new Set(["nope"]))).toBeNull()
    })
})

describe("exportOpenPorts: exclusions", () => {
    test("param-driving (alignWithParam) ports are excluded", () => {
        // Noise: 3 aligned number inputs + one open out-image.
        const noise = createGraphNode({ type: "noise", x: 0, y: 0 })
        const result = createInterfacesForOpenPorts(mkGraph([noise], []), new Set([noise.id]))
        expect(result).not.toBeNull()
        if (!result) return
        expect(result.createdIds.length).toBe(1)
        const iface = result.graph.nodes.find(n => n.id === result.createdIds[0])
        expect(iface?.type).toBe("image")
    })

    test("visibleWhen-hidden ports are excluded (number node in scalar mode)", () => {
        const num = createGraphNode({ type: "number", x: 0, y: 0, params: { mode: "scalar", value: 5 } })
        const result = createInterfacesForOpenPorts(mkGraph([num], []), new Set([num.id]))
        expect(result).not.toBeNull()
        if (!result) return
        // Visible scalar pair only; vec2/3/4 ports get nothing.
        expect(result.createdIds.length).toBe(2)
        const ifaces = result.graph.nodes.filter(n => result.createdIds.includes(n.id))
        expect(ifaces.every(n => n.type === "number")).toBe(true)
        expect(ifaces.every(n => (n.params as { mode: string }).mode === "scalar")).toBe(true)
    })

    test("vector-typed open input gets a mode-correct Number interface", () => {
        const filter = createGraphNode({ type: "invert", x: 0, y: 0 })
        filter.inputs = filter.inputs.map(p => ({ ...p, type: "vector2" as PortType }))
        const graph = mkGraph([filter], [])

        const result = createInterfacesForOpenPorts(graph, new Set([filter.id]))
        expect(result).not.toBeNull()
        if (!result) return
        const numIface = result.graph.nodes.find(n => n.type === "number")
        expect(numIface).toBeDefined()
        expect((numIface?.params as { mode: string }).mode).toBe("vec2")
        const inner = result.graph.connections.find(c => c.fromNodeId === numIface?.id)
        expect(inner?.fromPortId).toBe(`${numIface?.id}-out-vec2`)
    })
})

// plot is the only cheap node with a renderer2d output, which is the one port
// type with no exportable primitive.
describe("exportOpenPorts: exclusions - renderer2d ports", () => {
    test("open ports with no exportable primitive are skipped with a warning", () => {
        const plot = createGraphNode({ type: "plot", x: 0, y: 0 })
        const result = createInterfacesForOpenPorts(mkGraph([plot], []), new Set([plot.id]))
        expect(result).not.toBeNull()
        if (!result) return
        expect(result.createdIds.length).toBe(0)
        expect(result.warnings.some(w => w.includes("Skipped open output") && w.includes("renderer2d"))).toBe(true)
    })
})

describe("exportOpenPorts: naming + layout", () => {
    // Unique within a direction; an input and an output may share a name, as
    // a node's Image in and Image out do (port review B2).
    test("labels disambiguate colliding port names within each direction", () => {
        const a = createGraphNode({ type: "invert", x: 0, y: 0 })
        const b = createGraphNode({ type: "invert", x: 0, y: 400 })
        const result = createInterfacesForOpenPorts(mkGraph([a, b], []), new Set([a.id, b.id]))
        expect(result).not.toBeNull()
        if (!result) return
        expect(result.createdIds.length).toBe(4)
        const created = result.graph.nodes.filter(n => result.createdIds.includes(n.id))
        const feedsTheSelection = (id: string) => result.graph.connections.some(c => c.fromNodeId === id)
        const inputs = created.filter(n => feedsTheSelection(n.id)).map(n => n.label).sort()
        const outputs = created.filter(n => !feedsTheSelection(n.id)).map(n => n.label).sort()
        expect({ inputs, outputs }).toEqual({ inputs: ["Invert Image", "Invert Image 2"], outputs: ["Invert Image", "Invert Image 2"] })
    })

    test("interfaces column left/right of the selection without overlaps", () => {
        const a = createGraphNode({ type: "invert", x: 0, y: 0 })
        const b = createGraphNode({ type: "invert", x: 0, y: 400 })
        const graph = mkGraph([a, b], [])
        const result = createInterfacesForOpenPorts(graph, new Set([a.id, b.id]))
        expect(result).not.toBeNull()
        if (!result) return

        const created = result.graph.nodes.filter(n => result.createdIds.includes(n.id))
        // Inputs sit fully left of the selection; outputs fully right.
        for (const n of created) {
            const isInputIface = result.graph.connections.some(c => c.fromNodeId === n.id)
            if (isInputIface) expect(n.x + (n.width ?? 0) <= a.x).toBe(true)
            else expect(n.x >= a.x + (a.width ?? 0)).toBe(true)
        }
        // Pairwise non-overlap across created + selected nodes.
        const rects = [...created, a, b].map(n => ({ x: n.x, y: n.y, w: n.width ?? 0, h: n.height ?? 0 }))
        for (let i = 0; i < rects.length; i++) {
            for (let j = i + 1; j < rects.length; j++) {
                const r1 = rects[i]
                const r2 = rects[j]
                const overlap = r1.x < r2.x + r2.w && r2.x < r1.x + r1.w && r1.y < r2.y + r2.h && r2.y < r1.y + r1.h
                expect(overlap).toBe(false)
            }
        }
    })
})

describe("exportOpenPorts: subgraph slot integration", () => {
    test("created interfaces classify into wrapper slots via reconcileSubgraphSlots", () => {
        // Simulates running the action INSIDE a subgraph interior: on commit,
        // the standard reconcile pass must pick the interfaces up as one
        // exported input slot + one exported output slot.
        const filter = createGraphNode({ type: "invert", x: 0, y: 0 })
        const graph = mkGraph([filter], [])
        const result = createInterfacesForOpenPorts(graph, new Set([filter.id]))
        expect(result).not.toBeNull()
        if (!result) return

        const { portSlots } = reconcileSubgraphSlots(result.graph, { portSlots: [], assetSlots: [] })
        expect(portSlots.length).toBe(2)
        expect(portSlots.filter(s => s.direction === "input").length).toBe(1)
        expect(portSlots.filter(s => s.direction === "output").length).toBe(1)
        expect(portSlots.every(s => result.createdIds.includes(s.nodeId))).toBe(true)
    })
})
