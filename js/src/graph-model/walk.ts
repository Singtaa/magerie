import type { DeepNode } from "./types"
// Every node of a document, subgraph interiors included (#821): the save
// bakes, the asset GC and the library index share this walk. A subgraph node
// keeps its interior as `subgraph.nodes`, nested to any depth.

/**
 * Visit every node in `nodes` and, depth first, every node of each
 * subgraph interior: a node, then its interior, then its next sibling. An
 * interior without a `nodes` array is skipped. `visit` returning `false`
 * skips that node's interior (a node already walked through another graph
 * that shares it, or one that is not a node at all).
 */
export function forEachNodeDeep<N extends DeepNode>(nodes: readonly N[], visit: (node: N) => void | false): void {
    for (const node of nodes) {
        if (visit(node) === false) continue
        const inner = node.subgraph as { nodes?: unknown } | null | undefined
        if (inner && Array.isArray(inner.nodes)) forEachNodeDeep(inner.nodes as N[], visit)
    }
}

/**
 * Visit `level` and every subgraph interior under it, to any depth, each
 * with its PATH: the chain of Subgraph ids from `level` down to it (empty
 * for `level` itself), as engine.getInteriorOutput and resolveStoredInterior
 * take it (#894). What reads or syncs the document walks this, not the level
 * on screen. An interior is visited in the shape it is stored in (`nodes`,
 * `connections`); one without a `nodes` array is skipped.
 */
export function forEachLevel<L extends { nodes: ReadonlyArray<DeepNode & { id: string }> }>(
    level: L,
    visit: (level: L, path: readonly string[]) => void,
    path: readonly string[] = [],
): void {
    visit(level, path)
    for (const node of level.nodes) {
        const inner = node.subgraph as L | null | undefined
        if (!inner || !Array.isArray(inner.nodes)) continue
        forEachLevel(inner, visit, [...path, node.id])
    }
}

/**
 * Visit each subgraph interior under `nodes`, to any depth, as the list of
 * its own nodes: a level, for what resolves against its siblings (a layer's
 * filter node, a clip's signal graph). `nodes` itself is not visited.
 */
export function forEachInteriorLevel<N extends DeepNode>(nodes: readonly N[], visit: (level: readonly N[]) => void): void {
    for (const node of nodes) {
        const inner = node.subgraph as { nodes?: unknown } | null | undefined
        if (!inner || !Array.isArray(inner.nodes)) continue
        visit(inner.nodes as N[])
        forEachInteriorLevel(inner.nodes as N[], visit)
    }
}
