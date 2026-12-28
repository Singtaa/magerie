// Replaces a selection with one Subgraph wrapper, its interior. A wrapper's
// ports come ONLY from exported primitive nodes inside it, so each boundary
// edge gets a typed proxy (Image/Number/Color/Text) that reconcileSubgraphSlots
// turns into a port. An external port fanning into N selected inputs is ONE
// proxy (else N identical pins); likewise outputs.
//
// Open ports get nothing: grouping must not sprout interface nodes. "Export
// Open Ports" (openPortInterfaces.ts) does that explicitly. One exception: the
// selection's last output always gets an Output slot, or a
// Subgraph made where nothing downstream is wired yet could feed nothing
// without stepping in. Apply the result in one `setGraph`, so it is one undo
// step.

import type { Graph, GraphNode, Connection, PortType } from "../graph-model"
import { generateConnectionId } from "../document"
import { createGraphNode, rebuildSubgraphPorts, calculateNodeMinSize } from "./nodeFactory"
import { runtimeGraphToSubgraph } from "./graph-container"
import { reconcileSubgraphSlots } from "../board"
import { NODE_WIDTH, isCrossDocRef } from "../graph-model"
import { makeProxyNode, proxyLabels, primitivePortId, layoutProxyColumn, PROXY_COLUMN_CLEARANCE } from "./openPortInterfaces"
import { followsInput } from "../nodes"

export interface ConvertToSubgraphResult {
    graph: Graph
    wrapperId: string
    /** e.g. dropped boundary connections of an unsupported type. */
    warnings: string[]
}

/** The selection's last node's first typed output: a node with outputs that
 *  feeds no other selected node, the rightmost (then lowest) when several. */
function lastOutput(nodes: GraphNode[], internalConns: Connection[]): { nodeId: string; portId: string; type: PortType } | null {
    const feedsInside = new Set(internalConns.map(c => c.fromNodeId))
    let best: GraphNode | null = null
    for (const n of nodes) {
        if (feedsInside.has(n.id) || !n.outputs.some(p => p.type !== "any")) continue
        if (!best || n.x > best.x || (n.x === best.x && n.y > best.y)) best = n
    }
    const port = best?.outputs.find(p => p.type !== "any")
    return best && port ? { nodeId: best.id, portId: port.id, type: port.type } : null
}

/** Null when nothing in the selection converts. */
export function convertSelectionToSubgraph(
    graph: Graph,
    selectedIds: ReadonlySet<string>,
): ConvertToSubgraphResult | null {
    const warnings: string[] = []

    const selectedNodes: GraphNode[] = []
    for (const n of graph.nodes) {
        if (selectedIds.has(n.id)) selectedNodes.push(n)
    }
    if (selectedNodes.length === 0) return null

    // A managed node goes only with its manager.
    const selectedSet = new Set(selectedNodes.map(n => n.id))
    const movableNodes = selectedNodes.filter(n => {
        if (!n.managedBy) return true
        if (selectedSet.has(n.managedBy)) return true
        warnings.push(`Skipping managed node ${n.id} - its manager ${n.managedBy} isn't in the selection.`)
        return false
    })
    if (movableNodes.length === 0) return null
    const movableSet = new Set(movableNodes.map(n => n.id))

    // Indexed so the partition stays linear in graph size.
    const nodesById = new Map<string, GraphNode>()
    for (const n of graph.nodes) nodesById.set(n.id, n)

    // An instance whose local source stays outside would silently break
    // (rename/sync don't traverse nested subgraphs): release it, as Release
    // Instances does. Cross-doc refs (mal:/userLib:) resolve globally and stay.
    const releasedNodes = movableNodes.map(n => {
        if (!n.instanceOf) return n
        if (isCrossDocRef(n.instanceOf)) return n
        if (movableSet.has(n.instanceOf)) return n  // the source moves too
        const source = nodesById.get(n.instanceOf)
        if (!source) return n  // already dangling
        const released: GraphNode = { ...n, instanceOf: undefined }
        if (source.subgraph !== undefined) {
            released.subgraph = JSON.parse(JSON.stringify(source.subgraph))
        }
        warnings.push(`Released instance ${n.id} from external source ${source.id}.`)
        return released
    })

    const internalConns: Connection[] = []
    const incomingConns: Connection[] = []   // external → selected
    const outgoingConns: Connection[] = []   // selected → external
    const otherConns: Connection[] = []      // both ends external
    for (const c of graph.connections) {
        const fromIn = movableSet.has(c.fromNodeId)
        const toIn = movableSet.has(c.toNodeId)
        if (fromIn && toIn) internalConns.push(c)
        else if (!fromIn && toIn) incomingConns.push(c)
        else if (fromIn && !toIn) outgoingConns.push(c)
        else otherConns.push(c)
    }

    const portTypeOf = (nodeId: string, portId: string, isOutput: boolean): PortType | null => {
        const node = nodesById.get(nodeId)
        if (!node) return null
        const port = (isOutput ? node.outputs : node.inputs).find(p => p.id === portId)
        return port?.type ?? null
    }

    // Past an "any" end, take the other end's type; both "any" drops the
    // connection with a warning. A wire into a node that follows its input
    // takes that port's type (#1060): a video into Levels makes an image
    // slot, so the Subgraph follows its input as Levels did.
    const concreteType = (c: Connection): PortType | null => {
        const from = portTypeOf(c.fromNodeId, c.fromPortId, true)
        const to = portTypeOf(c.toNodeId, c.toPortId, false)
        const consumer = nodesById.get(c.toNodeId)
        if (movableSet.has(c.toNodeId) && consumer && followsInput(consumer.type) && to && to !== "any") return to
        if (from && from !== "any") return from
        if (to && to !== "any") return to
        return from ?? to ?? null
    }

    // One proxy per unique source (node, port), external for inputs,
    // internal for outputs.
    interface InputProxyGroup {
        externalNodeId: string
        externalPortId: string
        portType: PortType
        consumers: Connection[]
    }
    interface OutputProxyGroup {
        selectedNodeId: string
        selectedPortId: string
        portType: PortType
        targets: Connection[]
    }

    // Keyed by type too: a video into a follower and into a video port is
    // two slots, an image one and a video one.
    const inputGroups = new Map<string, InputProxyGroup>()
    for (const c of incomingConns) {
        const t = concreteType(c)
        if (!t) continue
        const key = `${c.fromNodeId}|${c.fromPortId}|${t}`
        const existing = inputGroups.get(key)
        if (existing) {
            existing.consumers.push(c)
        } else {
            inputGroups.set(key, {
                externalNodeId: c.fromNodeId,
                externalPortId: c.fromPortId,
                portType: t,
                consumers: [c],
            })
        }
    }

    const outputGroups = new Map<string, OutputProxyGroup>()
    for (const c of outgoingConns) {
        const t = concreteType(c)
        if (!t) continue
        const key = `${c.fromNodeId}|${c.fromPortId}`
        const existing = outputGroups.get(key)
        if (existing) {
            existing.targets.push(c)
        } else {
            outputGroups.set(key, {
                selectedNodeId: c.fromNodeId,
                selectedPortId: c.fromPortId,
                portType: t,
                targets: [c],
            })
        }
    }

    // The last output: the first output of the selection's last node (one
    // whose outputs feed nothing inside it; the rightmost when several),
    // exposed even when nothing outside is wired to it yet.
    const last = lastOutput(releasedNodes, internalConns)
    if (last && !outputGroups.has(`${last.nodeId}|${last.portId}`)) {
        outputGroups.set(`${last.nodeId}|${last.portId}`, {
            selectedNodeId: last.nodeId,
            selectedPortId: last.portId,
            portType: last.type,
            targets: [],
        })
    }

    // Parent space.
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const n of releasedNodes) {
        const w = n.width ?? NODE_WIDTH
        const h = n.height ?? 0
        if (n.x < minX) minX = n.x
        if (n.y < minY) minY = n.y
        if (n.x + w > maxX) maxX = n.x + w
        if (n.y + h > maxY) maxY = n.y + h
    }

    // Each proxy, so its slot, is named for the inner port it stands for (an
    // input for the first port it feeds), as Export Open Ports names them.
    const innerPort = (nodeId: string, portId: string, isOutput: boolean) => {
        const node = nodesById.get(nodeId)
        const port = node ? (isOutput ? node.outputs : node.inputs).find(p => p.id === portId) : undefined
        return { nodeLabel: node ? node.label ?? node.type : "", portName: port?.name ?? (isOutput ? "Out" : "In") }
    }
    const inputGroupList = Array.from(inputGroups.values())
    const outputGroupList = Array.from(outputGroups.values())
    const inputLabels = proxyLabels(inputGroupList.map(g => innerPort(g.consumers[0]!.toNodeId, g.consumers[0]!.toPortId, false)))
    const outputLabels = proxyLabels(outputGroupList.map(g => innerPort(g.selectedNodeId, g.selectedPortId, true)))

    // Laid out below by their REAL sizes: an Image primitive is 240 px tall,
    // so a fixed stride overlaps.
    const inputProxies = inputGroupList.map((group, i) => {
        const proxy = makeProxyNode(group.portType, inputLabels[i]!)
        if (!proxy) {
            warnings.push(`Dropped incoming connection of type "${group.portType}" - no exportable primitive available.`)
        }
        return { group, proxy }
    })

    const outputProxies = outputGroupList.map((group, i) => {
        const proxy = makeProxyNode(group.portType, outputLabels[i]!)
        if (!proxy) {
            warnings.push(`Dropped outgoing connection of type "${group.portType}" - no exportable primitive available.`)
        }
        return { group, proxy }
    })

    layoutProxyColumn(
        inputProxies.map(p => p.proxy).filter((n): n is GraphNode => n !== null),
        { rightAt: minX - PROXY_COLUMN_CLEARANCE },
        minY,
    )
    layoutProxyColumn(
        outputProxies.map(p => p.proxy).filter((n): n is GraphNode => n !== null),
        { leftAt: maxX + PROXY_COLUMN_CLEARANCE },
        minY,
    )

    // Positions kept, so the layout survives the round trip.
    const interiorNodes: GraphNode[] = [...releasedNodes]
    const interiorConnections: Connection[] = [...internalConns]

    for (const { group, proxy } of inputProxies) {
        if (!proxy) continue
        interiorNodes.push(proxy)
        const proxyOutputPortId = primitivePortId(proxy, "out")
        if (!proxyOutputPortId) continue
        for (const consumer of group.consumers) {
            interiorConnections.push({
                id: generateConnectionId(),
                fromNodeId: proxy.id,
                fromPortId: proxyOutputPortId,
                toNodeId: consumer.toNodeId,
                toPortId: consumer.toPortId,
            })
        }
    }

    for (const { group, proxy } of outputProxies) {
        if (!proxy) continue
        interiorNodes.push(proxy)
        const proxyInputPortId = primitivePortId(proxy, "in")
        if (!proxyInputPortId) continue
        interiorConnections.push({
            id: generateConnectionId(),
            fromNodeId: group.selectedNodeId,
            fromPortId: group.selectedPortId,
            toNodeId: proxy.id,
            toPortId: proxyInputPortId,
        })
    }

    const interiorGraph: Graph = { nodes: interiorNodes, connections: interiorConnections }

    // The commitSubgraph path, so the wrapper matches one made by editing.
    const reconciled = reconcileSubgraphSlots(interiorGraph, { portSlots: [], assetSlots: [] })
    const wrapperParams: Record<string, unknown> = {
        portSlots: reconciled.portSlots,
        assetSlots: reconciled.assetSlots,
    }
    const wrapperSize = calculateNodeMinSize("subgraph", wrapperParams)

    const centerX = (minX + maxX) / 2
    const centerY = (minY + maxY) / 2
    const wrapper = createGraphNode({
        type: "subgraph",
        x: centerX - wrapperSize.width / 2,
        y: centerY - wrapperSize.height / 2,
        params: wrapperParams,
    })
    wrapper.subgraph = runtimeGraphToSubgraph(interiorGraph)
    rebuildSubgraphPorts(wrapper)

    const remainingNodes = graph.nodes.filter(n => !movableSet.has(n.id))
    const newConnections: Connection[] = [...otherConns]

    for (const { group, proxy } of inputProxies) {
        if (!proxy) continue
        // As portSlotsToPorts: <wrapperId>-in-<proxyId>
        newConnections.push({
            id: generateConnectionId(),
            fromNodeId: group.externalNodeId,
            fromPortId: group.externalPortId,
            toNodeId: wrapper.id,
            toPortId: `${wrapper.id}-in-${proxy.id}`,
        })
    }

    for (const { group, proxy } of outputProxies) {
        if (!proxy) continue
        for (const target of group.targets) {
            newConnections.push({
                id: generateConnectionId(),
                fromNodeId: wrapper.id,
                fromPortId: `${wrapper.id}-out-${proxy.id}`,
                toNodeId: target.toNodeId,
                toPortId: target.toPortId,
            })
        }
    }

    return {
        graph: {
            ...graph,
            nodes: [...remainingNodes, wrapper],
            connections: newConnections,
        },
        wrapperId: wrapper.id,
        warnings,
    }
}
