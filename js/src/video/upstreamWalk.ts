import type { WalkConn, WalkEntry, WalkLookup, WalkNode, WalkOptions } from "./types"
// Upstream walk (#870)
//
// THE walk for "what feeds this node": the node, then everything that feeds
// it, nearest first, entering each Subgraph on the way at any depth. A wire out
// of a Subgraph reads one exported node inside it (`<wrapperId>-out-<innerId>`),
// so the walk carries on from that node inside the interior. A wire into a
// Subgraph feeds one exported node inside too (`<wrapperId>-in-<innerId>`), so
// the walk reaches it only from that node (#873): what feeds another input of
// the Subgraph is not upstream of this output. A question about what feeds a
// node (a script's length, whether a dropped picture moves, which node holds a
// dropped video) asks this walk, so none stops at a Subgraph's edge. Leaf
// module, like graphHash.ts.

interface WalkGraph {
    byId: Map<string, WalkNode>
    feeders: Map<string, WalkConn[]>
    lookup: WalkLookup
}

interface Step {
    graph: WalkGraph
    /** The Subgraph path down to `graph` ("" on the board). */
    scope: string
    id: string
    /** The output port the walk came through, for a Subgraph's entry. */
    via?: string
    entry: WalkEntry
    /** For a node inside a Subgraph: the Subgraph's own step, whose inputs
     *  feed the exported nodes inside. */
    parent?: Step
}

function indexGraph(nodes: ReadonlyArray<WalkNode>, connections: ReadonlyArray<WalkConn>): WalkGraph {
    const byId = new Map<string, WalkNode>(nodes.map(n => [n.id, n]))
    const feeders = new Map<string, WalkConn[]>()
    for (const c of connections) {
        const list = feeders.get(c.toNodeId)
        if (list) list.push(c)
        else feeders.set(c.toNodeId, [c])
    }
    return { byId, feeders, lookup: (id) => byId.get(id) }
}

function interiorOf(n: WalkNode): { nodes: ReadonlyArray<WalkNode>; connections: ReadonlyArray<WalkConn> } | null {
    const sg = n.subgraph as { nodes?: unknown; connections?: unknown } | undefined
    if (!sg || typeof sg !== "object" || !Array.isArray(sg.nodes)) return null
    return { nodes: sg.nodes as WalkNode[], connections: Array.isArray(sg.connections) ? sg.connections as WalkConn[] : [] }
}

/** The interior node a Subgraph port reads (direction "out") or feeds
 *  ("in"), or undefined when the port names none. */
function boundaryId(wrapper: WalkNode, portId: string | undefined, direction: "in" | "out", inner: WalkGraph): string | undefined {
    if (!portId) return undefined
    for (const prefix of [`${wrapper.id}-${direction}-`, `${direction}-`]) {
        if (portId.startsWith(prefix) && inner.byId.has(portId.slice(prefix.length))) return portId.slice(prefix.length)
    }
    return undefined
}

/** The interior node an output port reads, or every interior node when the
 *  port is unknown or names none. */
function entryIds(wrapper: WalkNode, via: string | undefined, inner: WalkGraph): string[] {
    const id = boundaryId(wrapper, via, "out", inner)
    return id ? [id] : [...inner.byId.keys()]
}

/** Visits `start.nodeId` and then every node feeding it, level by level
 *  (nearest first, each level in sorted order, so array order never matters),
 *  entering Subgraph interiors at any depth. `start.portId` names the output
 *  the question is about, when the start node is a Subgraph. `visit` gets the
 *  node, a lookup in its own graph, its WalkEntry and the chain of Subgraph
 *  ids from the board down to its level (empty on the board); returning true
 *  stops the walk. */
export function walkUpstream(
    start: { nodeId: string; portId?: string },
    nodes: ReadonlyArray<WalkNode>,
    connections: ReadonlyArray<WalkConn>,
    visit: (node: WalkNode, lookup: WalkLookup, entry: WalkEntry, path: readonly string[]) => boolean | void,
    options: WalkOptions = {},
): void {
    const board = indexGraph(nodes, connections)
    const interiors = new Map<string, WalkGraph>()
    const seen = new Set<string>()
    let frontier: Step[] = [{ graph: board, scope: "", id: start.nodeId, via: start.portId, entry: null }]
    while (frontier.length > 0) {
        frontier.sort((a, b) => (a.scope === b.scope ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.scope < b.scope ? -1 : 1))
        const next: Step[] = []
        for (const step of frontier) {
            const n = step.graph.byId.get(step.id)
            if (!n) continue
            const key = `${step.scope}/${step.id}`
            const inner = interiorOf(n)
            let graph = inner ? interiors.get(key) : undefined
            if (inner && !graph) interiors.set(key, graph = indexGraph(inner.nodes, inner.connections))
            if (!seen.has(key)) {
                seen.add(key)
                if (visit(n, step.graph.lookup, step.entry, step.scope.split("/").filter(Boolean))) return
                const pushFeeder = (from: Step, c: WalkConn, to: WalkNode) => {
                    if (options.follow && !options.follow(c, to)) return
                    next.push({ graph: from.graph, scope: from.scope, id: c.fromNodeId, via: c.fromPortId, entry: from.entry, parent: from.parent })
                }
                for (const c of step.graph.feeders.get(step.id) ?? []) {
                    // Feeds an exported node inside: reached from there.
                    if (graph && boundaryId(n, c.toPortId, "in", graph)) continue
                    pushFeeder(step, c, n)
                }
                // An exported node inside: the wire into its Subgraph input.
                const parent = step.parent
                const wrapper = parent?.graph.byId.get(parent.id)
                if (parent && wrapper) {
                    const wrapperGraph = interiors.get(`${parent.scope}/${parent.id}`)
                    for (const c of parent.graph.feeders.get(parent.id) ?? []) {
                        if (wrapperGraph && boundaryId(wrapper, c.toPortId, "in", wrapperGraph) === step.id) pushFeeder(parent, c, wrapper)
                    }
                }
            }
            if (!inner || !graph) continue
            // Per port: two wires out of one Subgraph read two nodes inside.
            const entry = step.entry ?? { nodeId: n.id, portId: step.via }
            for (const id of entryIds(n, step.via, graph)) {
                if (!seen.has(`${key}/${id}`)) next.push({ graph, scope: key, id, entry, parent: step })
            }
        }
        frontier = next
    }
}
