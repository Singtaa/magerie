// Proxy-primitive helpers for Convert to Subgraph, plus "Export Open Ports":
// a type-matched, exported interface primitive per open primary port of the
// selection, wired on the side facing the port.
//
// Separate from Cmd+G so grouping never sprouts unasked-for interface nodes.
// Inside a subgraph the primitives become wrapper slots on commit
// (`reconcileSubgraphSlots`); run it BEFORE grouping to surface every open port.
//
// One-side wiring matters: an exported primitive classifies from its
// connections (`classifyExportedPrimitive`): wired toward an open INPUT it is
// an input, from an open OUTPUT an output, both or neither "ignored" and
// silently dropped.
//
// Pure: callers apply results in one `setGraph`, one undo step.

import type { Graph, GraphNode, Connection, PortType } from "../graph-model"
import { NODE_WIDTH, isPortVisibleForParams } from "../graph-model"
import { generateConnectionId } from "../document"
import { createGraphNode } from "./nodeFactory"
import { getPrimitivePortInfo } from "../board"

export const PROXY_COLUMN_CLEARANCE = 60
export const PROXY_VERTICAL_GAP = 40

// Null for port types with no exportable primitive (`video`, `renderer2d`,
// `material`, `any`); callers skip those with a warning.
const PROXY_SPEC: Partial<Record<PortType, { type: string; params?: Record<string, unknown> }>> = {
    image: { type: "image" },
    number: { type: "number", params: { mode: "scalar" } },
    vector2: { type: "number", params: { mode: "vec2" } },
    vector3: { type: "number", params: { mode: "vec3" } },
    vector4: { type: "number", params: { mode: "vec4" } },
    color: { type: "color" },
    text: { type: "text" },
}

/** Null when no primitive covers the type. Created at 0,0: callers lay out
 *  columns with the node's real created size (an Image primitive is 240 px
 *  tall, so fixed strides overlap). */
export function makeProxyNode(portType: PortType, label: string): GraphNode | null {
    const spec = PROXY_SPEC[portType]
    if (!spec) return null
    const node = createGraphNode({
        type: spec.type,
        x: 0,
        y: 0,
        label,
        params: spec.params,
    })
    node.exported = true
    return node
}

/** Mode-aware: a number primitive carries ALL its definition's ports (hidden
 *  ones too), so `inputs[0]`/`outputs[0]` is always the scalar pair, wrong
 *  for vec2/3/4. */
export function primitivePortId(proxy: GraphNode, direction: "in" | "out"): string | null {
    const info = getPrimitivePortInfo(proxy)
    if (info) return `${proxy.id}-${direction === "in" ? info.inputPortId : info.outputPortId}`
    return (direction === "in" ? proxy.inputs[0]?.id : proxy.outputs[0]?.id) ?? null
}

/** Real created sizes. `rightAt` right-aligns against that inner edge so
 *  mixed widths keep a straight edge toward the interior; `leftAt`
 *  left-aligns. */
export function layoutProxyColumn(nodes: GraphNode[], edge: { rightAt?: number; leftAt?: number }, startY: number): void {
    let y = startY
    for (const n of nodes) {
        const w = n.width ?? NODE_WIDTH
        n.x = edge.rightAt !== undefined ? edge.rightAt - w : (edge.leftAt ?? 0)
        n.y = y
        y += (n.height ?? 0) + PROXY_VERTICAL_GAP
    }
}

export interface ExportOpenPortsResult {
    /** Unchanged nodes and connections carried by reference. */
    graph: Graph
    /** Empty = nothing created. */
    createdIds: string[]
    /** E.g. open ports of types with no exportable primitive. */
    warnings: string[]
}

/** One direction's proxy names: each the port's name, with its node's label
 *  when several ports share the name, numbered when even that collides. */
export function proxyLabels(ports: readonly { nodeLabel: string; portName: string }[]): string[] {
    const nameCount = new Map<string, number>()
    for (const p of ports) nameCount.set(p.portName, (nameCount.get(p.portName) ?? 0) + 1)
    const seen = new Map<string, number>()
    return ports.map(p => {
        const base = (nameCount.get(p.portName) ?? 0) > 1 ? `${p.nodeLabel} ${p.portName}` : p.portName
        const nth = (seen.get(base) ?? 0) + 1
        seen.set(base, nth)
        return nth > 1 ? `${base} ${nth}` : base
    })
}

interface OpenPort {
    nodeId: string
    nodeLabel: string
    portId: string
    portName: string
    portType: PortType
}

/**
 * Inputs column left of the selection, outputs right.
 *
 * Excluded: param-driving ports (`alignWithParam`: one per animatable param
 * would flood the result), visibleWhen-hidden ports, `any` ports (no type to
 * resolve), connected ports, and managed nodes. Null when the selection
 * resolves to no nodes.
 */
export function createInterfacesForOpenPorts(
    graph: Graph,
    selectedIds: ReadonlySet<string>,
): ExportOpenPortsResult | null {
    const warnings: string[] = []
    const selectedNodes = graph.nodes.filter(n => selectedIds.has(n.id) && !n.managedBy)
    if (selectedNodes.length === 0) return null

    const connectedPortIds = new Set<string>()
    for (const c of graph.connections) {
        connectedPortIds.add(c.fromPortId)
        connectedPortIds.add(c.toPortId)
    }

    const openInputs: OpenPort[] = []
    const openOutputs: OpenPort[] = []
    for (const n of selectedNodes) {
        const nodeLabel = n.label ?? n.type
        const collect = (ports: GraphNode["inputs"], into: OpenPort[]) => {
            for (const p of ports) {
                if (p.alignWithParam) continue
                if (!isPortVisibleForParams(p, n.params)) continue
                if (connectedPortIds.has(p.id)) continue
                if (p.type === "any") continue
                into.push({ nodeId: n.id, nodeLabel, portId: p.id, portName: p.name, portType: p.type })
            }
        }
        collect(n.inputs, openInputs)
        collect(n.outputs, openOutputs)
    }

    const inputLabels = proxyLabels(openInputs)
    const outputLabels = proxyLabels(openOutputs)

    let minX = Infinity, minY = Infinity, maxX = -Infinity
    for (const n of selectedNodes) {
        const w = n.width ?? NODE_WIDTH
        if (n.x < minX) minX = n.x
        if (n.y < minY) minY = n.y
        if (n.x + w > maxX) maxX = n.x + w
    }

    const createdNodes: GraphNode[] = []
    const newConnections: Connection[] = []
    const spawn = (port: OpenPort, label: string, direction: "input" | "output"): void => {
        const iface = makeProxyNode(port.portType, label)
        if (!iface) {
            warnings.push(`Skipped open ${direction} "${port.portName}" on ${port.nodeLabel} - no exportable primitive for type "${port.portType}".`)
            return
        }
        createdNodes.push(iface)
        const ifacePortId = primitivePortId(iface, direction === "input" ? "out" : "in")
        if (!ifacePortId) return
        newConnections.push(
            direction === "input"
                ? { id: generateConnectionId(), fromNodeId: iface.id, fromPortId: ifacePortId, toNodeId: port.nodeId, toPortId: port.portId }
                : { id: generateConnectionId(), fromNodeId: port.nodeId, fromPortId: port.portId, toNodeId: iface.id, toPortId: ifacePortId },
        )
    }

    const inputColumnStart = createdNodes.length
    openInputs.forEach((port, j) => spawn(port, inputLabels[j], "input"))
    const outputColumnStart = createdNodes.length
    openOutputs.forEach((port, j) => spawn(port, outputLabels[j], "output"))

    layoutProxyColumn(createdNodes.slice(inputColumnStart, outputColumnStart), { rightAt: minX - PROXY_COLUMN_CLEARANCE }, minY)
    layoutProxyColumn(createdNodes.slice(outputColumnStart), { leftAt: maxX + PROXY_COLUMN_CLEARANCE }, minY)

    return {
        graph: createdNodes.length === 0
            ? graph
            : { ...graph, nodes: [...graph.nodes, ...createdNodes], connections: [...graph.connections, ...newConnections] },
        createdIds: createdNodes.map(n => n.id),
        warnings,
    }
}
