// Enter loads `node.subgraph` into a runtime Graph; exit commits it back:
//   1. builds a port manifest from the internal graph's exported primitives
//   2. stamps the manifest onto the source node (+ any instances)
//   3. rebuilds port arrays and recomputes sizes on the affected nodes
//   4. writes the storage form to `node.subgraph` on the source
//   5. prunes parent connections that reference ports that no longer exist
//
// Stored SubgraphInternalGraph keeps positions in a `layout` map; runtime
// Graph keeps them on each node.

import type { Graph, GraphNode, Connection } from "../graph-model"
import type { NodeType } from "../document"
import type { MageGraph } from "../document/mage-format"
import type { ActionBarData } from "../action-bar"
import { runtimeGraphToSubgraph } from "../document"
import type { SubgraphInternalGraph } from "../document"
export { runtimeGraphToSubgraph }
export type { SubgraphInternalGraph }
import { reconcileSubgraphSlots } from "../board"
import { getNodeRegistry, keepsRotation } from "../nodes"
import { calculateNodeMinSize, createGraphNode, rebuildSubgraphPorts } from "./nodeFactory"
import { signalChannelRenames, renameSignalChannelInNodes } from "../video"

const finiteOr = (v: number | undefined, fallback: number): number =>
    typeof v === "number" && Number.isFinite(v) ? v : fallback

/** A stored interior wire's runtime id, from its ends (`seen` counts repeats). */
function interiorWireId(c: SubgraphInternalGraph["connections"][number], seen: Map<string, number>): string {
    const ends = `sgw-${c.fromNodeId}.${c.fromPortId}>${c.toNodeId}.${c.toPortId}`
    const n = seen.get(ends) ?? 0
    seen.set(ends, n + 1)
    return n === 0 ? ends : `${ends}#${n}`
}

export function subgraphToRuntimeGraph(stored: SubgraphInternalGraph): Graph {
    const nodes: GraphNode[] = stored.nodes.map(gNode => {
        // Sidecars from a since-fixed paste bug have x/y on the node (maybe
        // NaN) and no layout map: rescue them, non-finite as 0.
        const legacy = gNode as unknown as { x?: number; y?: number; rotation?: number }
        const pos: { x: number; y: number; width?: number; height?: number; rotation?: number } =
            stored.layout?.[gNode.id] ?? { x: legacy.x ?? 0, y: legacy.y ?? 0, rotation: legacy.rotation }
        const node = createGraphNode({
            type: gNode.type as NodeType,
            x: finiteOr(pos.x, 0),
            y: finiteOr(pos.y, 0),
            id: gNode.id,
            label: gNode.label,
            params: gNode.params,
            width: pos.width,
            height: pos.height,
            restoring: true,
        })
        const rotation = finiteOr(pos.rotation, 0)
        if (rotation && keepsRotation(node.type)) node.rotation = rotation
        if (gNode.subgraph) node.subgraph = gNode.subgraph
        if (gNode.exported) node.exported = true
        // The rest of the MageGraphNode shape round-trips too (Convert to
        // Subgraph must keep instance links and hidden flags).
        if (gNode.hidden) node.hidden = true
        if (gNode.minimal) {
            node.minimal = true
            // createGraphNode inflates a collapsed node to the un-collapsed
            // minimum; keep the stored dims, or side-floating ports drift
            // off the smaller body.
            if (pos.width  !== undefined) node.width  = pos.width
            if (pos.height !== undefined) node.height = pos.height
        }
        if (gNode.managedBy) node.managedBy = gNode.managedBy
        if (gNode.instanceOf) node.instanceOf = gNode.instanceOf
        return node
    })
    // The stored form keeps no wire ids, and this runs on every push (the
    // child graph's sync): a minted id would churn the child graph each push
    // and take ids off a replay's queue for the take's own wires. An id from
    // the wire's ends is the same every time.
    const seen = new Map<string, number>()
    const connections: Connection[] = stored.connections.map(c => ({
        id: interiorWireId(c, seen),
        fromNodeId: c.fromNodeId,
        fromPortId: c.fromPortId,
        toNodeId: c.toNodeId,
        toPortId: c.toPortId,
        ...(c.managed ? { managed: true } : {}),
    }))
    return { nodes, connections }
}

export function loadSubgraphInternalGraph(sourceNode: GraphNode): Graph {
    const stored = sourceNode.subgraph as SubgraphInternalGraph | undefined
    return stored ? subgraphToRuntimeGraph(stored) : { nodes: [], connections: [] }
}

/** Call with loadSubgraphInternalGraph on enter, so the bar comes back too. */
export function getSubgraphActionBar(sourceNode: GraphNode): ActionBarData | undefined {
    const stored = sourceNode.subgraph as SubgraphInternalGraph | undefined
    return stored?.actionBar
}

/** The steps in the module comment. */
export function commitSubgraph(
    parentGraph: Graph,
    sourceNodeId: string,
    internalGraph: Graph,
    actionBar?: ActionBarData,
): Graph {
    const affects = (n: GraphNode) => n.id === sourceNodeId || n.instanceOf === sourceNodeId

    // A signal output slot's label is the channel clips bind to, and both
    // ways of renaming it fold through this commit: the rewrite lives here
    // once (docs/signal-design.md).
    const channelRenames: Array<{ from: string; to: string }> = []

    const updatedNodes = parentGraph.nodes.map(n => {
        if (!affects(n)) return n

        // Against THIS wrapper's slots, so label edits and re-export toggles
        // survive, separately per instance.
        const prevParams = (n.params ?? {}) as { portSlots?: unknown; assetSlots?: unknown }
        const prevSlots = {
            portSlots: Array.isArray(prevParams.portSlots) ? (prevParams.portSlots as never) : [],
            assetSlots: Array.isArray(prevParams.assetSlots) ? (prevParams.assetSlots as never) : [],
        }
        const reconciled = reconcileSubgraphSlots(internalGraph, prevSlots)
        const updatedParams = { ...n.params, portSlots: reconciled.portSlots, assetSlots: reconciled.assetSlots }
        const updated: GraphNode = { ...n, params: updatedParams }
        if (updated.id === sourceNodeId) {
            channelRenames.push(...signalChannelRenames(prevParams.portSlots, reconciled.portSlots))
            updated.subgraph = runtimeGraphToSubgraph(internalGraph, actionBar)
        }
        rebuildSubgraphPorts(updated)
        const minSize = calculateNodeMinSize(n.type, updatedParams)
        updated.width = Math.max(updated.width ?? 0, minSize.width)
        updated.height = minSize.height
        return updated
    })

    const portIdsByNode = new Map<string, Set<string>>()
    for (const n of updatedNodes) {
        if (!affects(n)) continue
        portIdsByNode.set(
            n.id,
            new Set([...n.inputs.map(p => p.id), ...n.outputs.map(p => p.id)]),
        )
    }
    const prunedConnections = parentGraph.connections.filter(c => {
        const fromPorts = portIdsByNode.get(c.fromNodeId)
        if (fromPorts && !fromPorts.has(c.fromPortId)) return false
        const toPorts = portIdsByNode.get(c.toNodeId)
        if (toPorts && !toPorts.has(c.toPortId)) return false
        return true
    })

    let boundNodes = updatedNodes
    for (const r of channelRenames) {
        boundNodes = renameSignalChannelInNodes(boundNodes, prunedConnections, r.from, r.to)
    }

    // The rest of the level rides along: its annotations (a Frame's paths,
    // texts, images, groups and the pen strokes) are the board's, and the
    // board remounts on this graph (#894).
    return { ...parentGraph, nodes: boundNodes, connections: prunedConnections }
}

/** A stored inside, below a board: the graph at the end of a chain of
 *  Subgraph ids, and the frames `commitStoredInterior` folds back through. */
export interface StoredInterior {
    chain: Array<{ parent: Graph; nodeId: string }>
    graph: Graph
}

/** The inside `graphPath` (a chain of Subgraph ids) names below `root`, as
 *  stored, without entering it. Connection ids derive from their endpoints:
 *  loadSubgraphInternalGraph mints fresh ids per load, so one read's ids
 *  would never match the next. Null when the path names no Subgraph chain. */
export function resolveStoredInterior(root: Graph, graphPath: readonly string[]): StoredInterior | null {
    let g = root
    const chain: Array<{ parent: Graph; nodeId: string }> = []
    for (const sgId of graphPath) {
        const sg = g.nodes.find(n => n.id === sgId)
        if (!sg || sg.type !== "subgraph") return null
        chain.push({ parent: g, nodeId: sgId })
        const inside = loadSubgraphInternalGraph(sg)
        g = {
            ...inside,
            connections: inside.connections.map(c => ({
                ...c,
                id: `sconn-${c.fromNodeId}:${c.fromPortId}->${c.toNodeId}:${c.toPortId}`,
            })),
        }
    }
    return { chain, graph: g }
}

/** `root` with `interior` written back at the end of `stored`'s chain,
 *  through commitSubgraph at each level (boundary slots reconciled, stale
 *  parent wires pruned). One graph, so one setGraph and one undo step: an
 *  agent's edit inside, a Render that lives inside a Subgraph. */
export function commitStoredInterior(stored: StoredInterior, interior: Graph): Graph {
    let child = interior
    for (let i = stored.chain.length - 1; i >= 0; i--) {
        const { parent, nodeId } = stored.chain[i]
        const sgNode = parent.nodes.find(n => n.id === nodeId)
        child = commitSubgraph(parent, nodeId, child, sgNode ? getSubgraphActionBar(sgNode) : undefined)
    }
    return child
}

/** `level` with `params` merged into node `nodeId` of the inside `path`
 *  names below it (empty: `level` itself), committed back as one graph
 *  (#894). Null when the path or the node is not there. Pure. */
export function withNodeParamsAt(
    level: Graph,
    path: readonly string[],
    nodeId: string,
    params: Record<string, unknown>,
): Graph | null {
    const stored = resolveStoredInterior(level, path)
    if (!stored || !stored.graph.nodes.some(n => n.id === nodeId)) return null
    const interior: Graph = {
        ...stored.graph,
        nodes: stored.graph.nodes.map(n => n.id === nodeId ? { ...n, params: { ...n.params, ...params } } : n),
    }
    return path.length === 0 ? interior : commitStoredInterior(stored, interior)
}

/** One node's param edit, by its path from the root. */
export interface DocumentParamEdit {
    path: readonly string[]
    nodeId: string
    params: Record<string, unknown>
}

/** Where `edits` land when the user stands inside `frames` (the navigation
 *  frames, root first; empty at the root) with `level` on screen (#894):
 *  those on screen or below fold into `level` (one setGraph, one undo
 *  step), each above or aside it into the frame graph of the deepest level
 *  it shares with the user's path. `applied` counts the edits whose node
 *  was found. Pure. */
export function planDocumentParamEdits(
    level: Graph,
    frames: ReadonlyArray<{ nodeId: string; graph: Graph }>,
    edits: readonly DocumentParamEdit[],
): { level: Graph | null; frames: Map<number, Graph>; applied: number } {
    const here = frames.map(f => f.nodeId)
    let onScreen: Graph | null = null
    const frameGraphs = new Map<number, Graph>()
    let applied = 0
    for (const edit of edits) {
        let shared = 0
        while (shared < here.length && shared < edit.path.length && here[shared] === edit.path[shared]) shared++
        const rest = edit.path.slice(shared)
        if (shared === here.length) {
            const next = withNodeParamsAt(onScreen ?? level, rest, edit.nodeId, edit.params)
            if (next) { onScreen = next; applied++ }
        } else {
            // frames[shared].graph is the level at depth `shared`; the user
            // went on through here[shared], so `rest` never runs through it.
            const next = withNodeParamsAt(frameGraphs.get(shared) ?? frames[shared].graph, rest, edit.nodeId, edit.params)
            if (next) { frameGraphs.set(shared, next); applied++ }
        }
    }
    return { level: onScreen, frames: frameGraphs, applied }
}

/**
 * `frames[j].nodeId` is the subgraph entered from `frames[j].graph` (the
 * parent), whose bar is `frames[j].actionBar`. Walks deepest-first, so each
 * commitSubgraph folds the committed child in, writing the (j+1)-th level's
 * bar (`deepestActionBar` for the last). Empty `frames`: `deepestGraph`.
 * Pure.
 */
export function commitFramesWithActionBars(
    frames: ReadonlyArray<{ nodeId: string; graph: Graph; actionBar?: ActionBarData }>,
    deepestGraph: Graph,
    deepestActionBar: ActionBarData | undefined,
): Graph {
    let g = deepestGraph
    for (let j = frames.length - 1; j >= 0; j--) {
        const childBar = j === frames.length - 1 ? deepestActionBar : frames[j + 1].actionBar
        g = commitSubgraph(frames[j].graph, frames[j].nodeId, g, childBar)
    }
    return g
}
