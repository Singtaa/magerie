import type { FilterChainNode, GraphHashConn, GraphHashNode, PortSigner } from "./types"
// Upstream graph-content hash (#419 V2 leg 2)
//
// A stable content hash over the TRANSITIVE upstream subgraph feeding a Video
// Render node's in-image port. Used to know when the baked video is stale because
// the upstream graph CONTENT changed (params edited, nodes added/removed inside
// the feed chain) - not just the connection/duration/fps. JS-only + cheap.
//
// Leaf module (self-contained fnv1a, no pipeline import) so both the node
// component and the App-level bake hook can share it. The hash EXCLUDES volatile
// non-semantic fields (node x/y/label live on the node object, not params; and
// internal "_"-prefixed params) and is INVARIANT to the order of the nodes /
// connections arrays.
//
// Every hash here signs a node through nodeContentSignature, which reaches into
// a Subgraph's interior at any depth (#867): an interior is a sidecar, not a
// param, so a signature built on params alone missed every edit inside one.
//
// A wire signs each end by its port's first id (PortSigner, nodes'
// signingPortId): a port renamed since signs as it did, so the rename a load
// makes (formerIds) does not stale a bake saved before it.

function fnv1a(str: string): string {
    let h = 0x811c9dc5
    for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i)
        h = Math.imul(h, 0x01000193)
    }
    return (h >>> 0).toString(16)
}

/** Sorted semantic-params signature (drops internal "_"-prefixed keys). */
function paramsSig(params?: Record<string, unknown>): string {
    if (!params) return ""
    return Object.keys(params)
        .filter(k => !k.startsWith("_"))
        .sort()
        .map(k => `${k}=${canonicalJson(params[k])}`)
        .join(",")
}

/** JSON with every object's keys sorted, at any depth: equal content signs
 *  equal whatever order its keys were written in (#868: grouping and leaving a
 *  Subgraph write a port slot's keys in different orders). Arrays keep their
 *  order. A value with no nested object is plain JSON.stringify. */
function canonicalJson(value: unknown): string {
    return JSON.stringify(value, (_key, v: unknown) => {
        if (!v || typeof v !== "object" || Array.isArray(v)) return v
        const o = v as Record<string, unknown>
        const sorted: Record<string, unknown> = {}
        for (const k of Object.keys(o).sort()) sorted[k] = o[k]
        return sorted
    })
}

interface InteriorGraph {
    nodes?: ReadonlyArray<GraphHashNode>
    connections?: ReadonlyArray<GraphHashConn>
}

/** THE content signature of one node: its type, its semantic params and, for a
 *  node with an interior (a Subgraph), that interior at any depth. No id,
 *  position or label. A node with no interior signs `type|params` exactly as
 *  before #867, so a bake saved earlier stays fresh. */
export function nodeContentSignature(n: GraphHashNode, sign: PortSigner): string {
    const base = `${n.type}|${paramsSig(n.params)}`
    const inner = interiorSignature(n.subgraph, sign)
    return inner === null ? base : `${base}|{${inner}}`
}

/** An interior's nodes (by content) and wiring, order-invariant. null when
 *  `sg` is not an interior. */
function interiorSignature(sg: unknown, sign: PortSigner): string | null {
    if (!sg || typeof sg !== "object") return null
    const { nodes, connections } = sg as InteriorGraph
    const nodeSigs = (nodes ?? []).map(n => nodeContentSignature(n, sign)).sort()
    const byId = new Map((nodes ?? []).map(n => [n.id, n]))
    const connSigs = (connections ?? [])
        .map(c => `${c.fromNodeId}.${sign(byId.get(c.fromNodeId) ?? { id: c.fromNodeId }, c.fromPortId)}->${c.toNodeId}.${sign(byId.get(c.toNodeId) ?? { id: c.toNodeId }, c.toPortId)}`).sort()
    return `${nodeSigs.join(",")}#${connSigs.join(",")}`
}

/** Stable content hash of everything transitively feeding `nodeId`. Empty string
 *  when nothing feeds it (unconnected). Same graph -> same hash regardless of the
 *  order of the `nodes` / `connections` arrays; a node position/label move does
 *  not change it, an upstream param edit / add / remove / rewire does. */
export function computeUpstreamGraphHash(
    nodeId: string,
    nodes: ReadonlyArray<GraphHashNode>,
    connections: ReadonlyArray<GraphHashConn>,
    sign: PortSigner,
): string {
    const byId = new Map(nodes.map(n => [n.id, n]))
    // BFS the transitive upstream (follow connections INTO the frontier).
    const upstream = new Set<string>()
    const frontier: string[] = [nodeId]
    const seen = new Set<string>([nodeId])
    while (frontier.length) {
        const cur = frontier.pop()!
        for (const c of connections) {
            if (c.toNodeId !== cur) continue
            upstream.add(c.fromNodeId)
            if (!seen.has(c.fromNodeId)) { seen.add(c.fromNodeId); frontier.push(c.fromNodeId) }
        }
    }
    if (upstream.size === 0) return ""
    // Per-node signature: content (type | params | interior) | sorted
    // input-connection tuples. No node id in the signature (content, not
    // identity); the input tuples carry the structure. Sort the node
    // signatures so array order does not matter.
    const parts: string[] = []
    for (const id of upstream) {
        const n = byId.get(id)
        if (!n) { parts.push(`${id}|missing`); continue }
        const inConns = connections
            .filter(c => c.toNodeId === id)
            .map(c => `${c.fromNodeId}.${sign(byId.get(c.fromNodeId) ?? { id: c.fromNodeId }, c.fromPortId)}->${sign(n, c.toPortId)}`)
            .sort()
            .join(";")
        parts.push(`${nodeContentSignature(n, sign)}|${inConns}`)
    }
    parts.sort()
    return fnv1a(parts.join("\n"))
}

/** Order-sensitive content hash of a filter chain: WHICH filters,
 *  in what ORDER, AND each filter subgraph's INTERIOR content at any depth
 *  (nodeContentSignature: node types + semantic params + internal wiring). Editing a filter's internals (a Tonemap
 *  curve, an animated Time node's params) changes the hash, so the Frame Baker's
 *  stale cue fires (#440). Invariant to subgraph node array order + node
 *  position/label; NOT to chain order (filters apply in sequence). "" for an
 *  empty chain. */
export function computeFilterChainHash(
    filterIds: ReadonlyArray<string>,
    nodes: ReadonlyArray<FilterChainNode>,
    sign: PortSigner,
): string {
    if (filterIds.length === 0) return ""
    const byId = new Map(nodes.map(n => [n.id, n]))
    const parts = filterIds.map(fid => {
        const entry = byId.get(fid)
        if (!entry) return `${fid}:missing`
        // A filter Subgraph signs its interior alone; addon model nodes (A1)
        // have none, so their identity is the node type + params.
        const inner = interiorSignature(entry.subgraph, sign)
        if (inner !== null) return `${fid}:${fnv1a(inner)}`
        return `${fid}:${fnv1a(nodeContentSignature({ id: fid, type: entry.type ?? "?", params: entry.params as Record<string, unknown> | undefined }, sign))}`
    })
    return fnv1a(parts.join("|"))
}

/** The full stale-cue signature a Frame Baker persists at bake time and the node
 *  compares live: the transitive upstream feed hash PLUS the filter-chain content
 *  hash. One canonical function so the persist side (useFrameBake) and the live
 *  side (the node body) can't drift. */
export function computeFilterBakeHash(
    nodeId: string,
    nodes: ReadonlyArray<GraphHashNode & FilterChainNode>,
    connections: ReadonlyArray<GraphHashConn>,
    filterIds: ReadonlyArray<string>,
    sign: PortSigner,
): string {
    return `${computeUpstreamGraphHash(nodeId, nodes, connections, sign)}#${computeFilterChainHash(filterIds, nodes, sign)}`
}
