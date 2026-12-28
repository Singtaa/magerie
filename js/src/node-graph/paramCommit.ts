// Which graph changes only their nodes' slots show (#960). A change the
// predicate passes is handed to the board as a patch (NodeGraph's shell,
// boardSlots.ts): the changed slots render, NodeGraph does not. Anything else
// renders the board as before, so the predicate errs toward "no": every
// condition below names a board-level reader of node params that a patch
// would leave stale.

import { getNodeRegistry, getCodeSource } from "../nodes"
import { isPortVisibleForParams } from "../graph-model"
import { isParamRowRendered } from "./nodeFactory"
import type { Graph, GraphNode } from "./types"

/** Kinds whose params the board reads beyond the node's own slot: layers and
 *  paint sessions (image, brush, flipbook), Frame members and clips, filter
 *  usage counts (frameBaker), interiors (subgraph), curve-driven params,
 *  video wiring and the fed render hash, a script's ports. */
const BOARD_READ_KINDS = new Set(["image", "brush", "flipbook", "vectorFrame", "frameBaker", "subgraph", "curve"])

/** Controls whose row height does not follow the value: a commit to one
 *  leaves every row, port and wire where it was. */
const FIXED_ROW_CONTROLS = new Set(["slider", "number", "select", "checkbox", "toggle", "color", "stepped"])

function boardReads(type: string): boolean {
    return BOARD_READ_KINDS.has(type) || type.startsWith("video") || !!getCodeSource(type)
}

/** The rows and ports a node shows: a change to either moves ports and wires. */
function sameRowsAndPorts(a: GraphNode, b: GraphNode): boolean {
    const def = getNodeRegistry().get(a.type as never)
    if (!def?.parameters) return false
    const pa = (a.params ?? {}) as Record<string, unknown>
    const pb = (b.params ?? {}) as Record<string, unknown>
    for (const [key, schema] of Object.entries(def.parameters)) {
        if (isParamRowRendered(key, schema, pa) !== isParamRowRendered(key, schema, pb)) return false
    }
    for (const port of [...a.inputs, ...a.outputs]) {
        if (isPortVisibleForParams(port, pa) !== isPortVisibleForParams(port, pb)) return false
    }
    return true
}

/** One node's change is its params alone, in fixed-height controls. */
function paramOnlyChange(a: GraphNode, b: GraphNode): boolean {
    if (a.id !== b.id || a.type !== b.type || boardReads(a.type) || a.exported || b.exported || a.instanceOf || b.instanceOf) return false
    for (const key of Object.keys(a) as (keyof GraphNode)[]) if (key !== "params" && a[key] !== b[key]) return false
    for (const key of Object.keys(b) as (keyof GraphNode)[]) if (key !== "params" && !(key in a)) return false
    const def = getNodeRegistry().get(a.type as never)
    const pa = (a.params ?? {}) as Record<string, unknown>
    const pb = (b.params ?? {}) as Record<string, unknown>
    const keys = new Set([...Object.keys(pa), ...Object.keys(pb)])
    for (const key of keys) {
        if (pa[key] === pb[key]) continue
        const schema = def?.parameters?.[key]
        if (!schema || !FIXED_ROW_CONTROLS.has(schema.type)) return false
    }
    return sameRowsAndPorts(a, b)
}

/**
 * The nodes `next` changes from `prev`, when the change is theirs alone: the
 * same graph otherwise (wires, annotations, node order), each changed node a
 * params-only change no other part of the board reads. Null: the board
 * renders `next` whole.
 */
export function slotLocalChange(prev: Graph, next: Graph): GraphNode[] | null {
    if (prev === next) return []
    for (const key of Object.keys(next) as (keyof Graph)[]) if (key !== "nodes" && next[key] !== prev[key]) return null
    for (const key of Object.keys(prev) as (keyof Graph)[]) if (key !== "nodes" && !(key in next)) return null
    const a = prev.nodes, b = next.nodes
    if (a.length !== b.length) return null
    let sources: Set<string> | null = null
    const changed: GraphNode[] = []
    for (let i = 0; i < b.length; i++) {
        if (a[i] === b[i]) continue
        if (!paramOnlyChange(a[i], b[i])) return null
        // A source's instances mirror its params (they render the source).
        sources ??= new Set(b.flatMap(n => (n.instanceOf ? [n.instanceOf] : [])))
        if (sources.has(b[i].id)) return null
        changed.push(b[i])
    }
    return changed
}

/** Downstream of `ids` through wires and Frame image sources, transitively:
 *  what may read their params (a timeline's clips, a render's hash, a Frame's
 *  stale cue). */
export function downstreamOf(graph: Graph, ids: Iterable<string>): Set<string> {
    const out = new Map<string, string[]>()
    for (const c of graph.connections) {
        let list = out.get(c.fromNodeId)
        if (!list) out.set(c.fromNodeId, list = [])
        list.push(c.toNodeId)
    }
    for (const img of graph.annotations?.images ?? []) {
        const src = (img as { source?: { kind?: string; nodeId?: string } }).source
        if (src?.kind === "node" && src.nodeId && img.frameId) {
            let list = out.get(src.nodeId)
            if (!list) out.set(src.nodeId, list = [])
            list.push(img.frameId)
        }
    }
    const seen = new Set<string>()
    const stack = [...ids]
    while (stack.length) {
        for (const to of out.get(stack.pop()!) ?? []) {
            if (!seen.has(to)) { seen.add(to); stack.push(to) }
        }
    }
    return seen
}
