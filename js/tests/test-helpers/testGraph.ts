// Board graph via createGraphNode: registry ports and defaults (audit M13).
// Replaces local makeNode / makeImageNode / makeGraph / connect. A port the
// node lacks throws; a hand-written one connected nothing.
//
//   const graph = testGraph()
//       .node("img", "image", { params: { width: 256 } })
//       .node("blur", "blur")
//       .connect("img.out-image", "blur.in-image")
//       .build()

import { createGraphNode } from "../../src/node-graph"
import type { Graph, GraphNode, Connection } from "../../src/graph-model"

export interface TestNodeOptions {
    params?: Record<string, unknown>
    /** Default: a row, 260 apart. */
    x?: number
    y?: number
    label?: string
    width?: number
    height?: number
    minimal?: boolean
}

export interface TestGraphBuilder {
    node(id: string, type: string, options?: TestNodeOptions): TestGraphBuilder
    /** Port names as the type declares them: "out-image", not "img-out-image". */
    connect(from: string, to: string): TestGraphBuilder
    build(): Graph
}

function endpoint(nodes: Map<string, GraphNode>, ref: string, side: "output" | "input"): { node: GraphNode; portId: string } {
    const dot = ref.indexOf(".")
    if (dot <= 0) throw new Error(`testGraph: "${ref}" is not "<node>.<port>"`)
    const node = nodes.get(ref.slice(0, dot))
    if (!node) throw new Error(`testGraph: no node "${ref.slice(0, dot)}" (have ${[...nodes.keys()].join(", ") || "none"})`)
    const ports = side === "output" ? node.outputs : node.inputs
    const portId = `${node.id}-${ref.slice(dot + 1)}`
    if (!ports.some(p => p.id === portId)) {
        const names = ports.map(p => p.id.slice(node.id.length + 1)).join(", ") || "none"
        throw new Error(`testGraph: ${node.type} "${node.id}" has no ${side} "${ref.slice(dot + 1)}" (its ${side}s: ${names})`)
    }
    return { node, portId }
}

export function testGraph(): TestGraphBuilder {
    const nodes = new Map<string, GraphNode>()
    const connections: Connection[] = []
    const builder: TestGraphBuilder = {
        node(id, type, options = {}) {
            if (nodes.has(id)) throw new Error(`testGraph: node "${id}" twice`)
            nodes.set(id, createGraphNode({
                type, id,
                x: options.x ?? 80 + nodes.size * 260,
                y: options.y ?? 80,
                params: options.params, label: options.label,
                width: options.width, height: options.height, minimal: options.minimal,
            }))
            return builder
        },
        connect(from, to) {
            const a = endpoint(nodes, from, "output")
            const b = endpoint(nodes, to, "input")
            connections.push({
                id: `${a.node.id}:${a.portId}->${b.node.id}:${b.portId}`,
                fromNodeId: a.node.id, fromPortId: a.portId,
                toNodeId: b.node.id, toPortId: b.portId,
            })
            return builder
        },
        build() {
            return { nodes: [...nodes.values()], connections: [...connections] }
        },
    }
    return builder
}
