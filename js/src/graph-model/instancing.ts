// The instanceOf relationship between nodes.

import type { Connection, GraphNode, FrameImageElement } from "./types"
import { parseRef } from "./assetRef"

/**
 * Repairs loaded instanceOf refs (hand edits, old migrations, bugs): clears
 * self and dangling refs, breaks cycles, and flattens chains (A → B → C
 * becomes A → C). Only nodes ON a cycle lose their ref; a lead-in that
 * pointed INTO one keeps it and is flattened to the new root. Cycles are
 * found in full before any is broken, so the result doesn't depend on node
 * order.
 *
 * Mutates in place (the load path) and returns the same array.
 */
export function validateInstanceOfReferences(nodes: GraphNode[]): GraphNode[] {
    const byId = new Map(nodes.map(n => [n.id, n]))
    let changed = 0

    // Cross-doc refs ("mal:<sourceId>") point outside the local graph on
    // purpose.
    for (const n of nodes) {
        if (!n.instanceOf) continue
        if (isCrossDocRef(n.instanceOf)) continue
        if (n.instanceOf === n.id) {
            console.warn(`[instancing] node "${n.id}" references itself - clearing instanceOf`)
            n.instanceOf = undefined
            changed++
            continue
        }
        if (!byId.has(n.instanceOf)) {
            console.warn(`[instancing] "${n.id}" references missing source "${n.instanceOf}" - clearing`)
            n.instanceOf = undefined
            changed++
        }
    }

    // A node is on a cycle iff its instanceOf chain leads back to itself.
    const onCycle = new Set<string>()
    for (const n of nodes) {
        if (!n.instanceOf || onCycle.has(n.id)) continue
        const path: string[] = [n.id]
        const seen = new Set<string>([n.id])
        let curId: string | undefined = n.instanceOf
        while (curId !== undefined) {
            if (curId === n.id) {
                for (const id of path) onCycle.add(id)
                break
            }
            if (seen.has(curId)) break  // cycle not involving n; n is lead-in
            seen.add(curId)
            path.push(curId)
            const target = byId.get(curId)
            if (!target?.instanceOf) break  // reached root
            curId = target.instanceOf
        }
    }

    for (const id of onCycle) {
        const n = byId.get(id)
        if (n && n.instanceOf) {
            console.warn(`[instancing] node "${n.id}" is on an instanceOf cycle - clearing`)
            n.instanceOf = undefined
            changed++
        }
    }

    for (const n of nodes) {
        if (!n.instanceOf) continue
        let rootId = n.instanceOf
        // No cycle guard: cycles are broken above.
        while (true) {
            const target = byId.get(rootId)
            if (!target?.instanceOf) break
            rootId = target.instanceOf
        }
        if (n.instanceOf !== rootId) {
            n.instanceOf = rootId
            changed++
        }
    }

    if (changed > 0) {
        console.warn(`[instancing] normalized ${changed} instanceOf reference(s) on load`)
    }
    return nodes
}

/**
 * Cross-doc refs are `<scheme>:<payload>` ("mal:<sourceId>",
 * "userLib:<libId>|<sourceId>"); a local ref is a bare id, which fails to
 * parse as an AssetRef. Null for a local or unparseable ref.
 *
 * A literal union, not `LibraryKind`: `library` imports types from this
 * module, so importing back would make a cycle.
 */
export function crossDocLibraryKind(
    instanceOf: string | undefined | null,
): "mal" | "userLib" | null {
    if (!instanceOf) return null
    const ref = parseRef(instanceOf)
    if (ref?.kind === "mal") return "mal"
    if (ref?.kind === "userLib") return "userLib"
    return null
}

export function isCrossDocRef(instanceOf: string): boolean {
    return crossDocLibraryKind(instanceOf) !== null
}

/**
 * Renames a source node and its local instances; unchanged nodes keep their
 * identity. NodeGraph's local `setNodes` and `useGraphActions`'s reducer
 * both call it, so the live view and the document can't disagree.
 */
export function renameNodeAndInstances(
    nodes: GraphNode[],
    sourceId: string,
    label: string,
): GraphNode[] {
    return nodes.map(n => {
        if (n.id === sourceId) return { ...n, label }
        if (n.instanceOf === sourceId) return { ...n, label }
        return n
    })
}

/**
 * The synthetic wire, injected at pipeline submission, that makes an image
 * instance mirror its source: source `out-image` to instance `in-image`.
 * `_phantom:` keeps the id clear of user connections, and `managed: true`
 * blocks deletion in case one ever reaches the UI.
 *
 * Null unless both are local image nodes: cross-doc sources resolve through
 * the library, not the pipeline graph.
 */
export function getInstancePhantomConnection(
    node: GraphNode,
    nodesById: Map<string, GraphNode>,
): Connection | null {
    if (node.type !== "image") return null
    if (!node.instanceOf || isCrossDocRef(node.instanceOf)) return null
    const source = nodesById.get(node.instanceOf)
    if (!source || source.type !== "image") return null
    return {
        id: `_phantom:${node.id}`,
        fromNodeId: source.id,
        fromPortId: "out-image",
        toNodeId: node.id,
        toPortId: "in-image",
        managed: true,
    }
}

export function getInstancePhantomConnections(nodes: GraphNode[]): Connection[] {
    const byId = new Map(nodes.map(n => [n.id, n]))
    const phantoms: Connection[] = []
    for (const n of nodes) {
        const phantom = getInstancePhantomConnection(n, byId)
        if (phantom) phantoms.push(phantom)
    }
    return phantoms
}

/**
 * A NODE-SOURCE frame image member (#541 P5b): the source's `out-image`
 * feeds a synthetic `in-image-<elementId>` on the frame, so dirty
 * propagation mirrors it live (paint the source, the frame's raster follows).
 * Null for an asset source or an absent node.
 */
export function getFrameImagePhantomConnection(
    element: Pick<FrameImageElement, "id" | "frameId" | "source">,
    nodesById: Map<string, GraphNode>,
): Connection | null {
    if (element.source.kind !== "node" || !element.source.nodeId) return null
    const source = nodesById.get(element.source.nodeId)
    if (!source) return null
    if (!nodesById.has(element.frameId)) return null
    return {
        id: `_phantomImg:${element.id}`,
        fromNodeId: source.id,
        fromPortId: "out-image",
        toNodeId: element.frameId,
        toPortId: `in-image-${element.id}`,
        managed: true,
    }
}

export function getFrameImagePhantomConnections(
    nodes: GraphNode[],
    images: ReadonlyArray<Pick<FrameImageElement, "id" | "frameId" | "source">> | undefined,
): Connection[] {
    if (!images || images.length === 0) return []
    const byId = new Map(nodes.map(n => [n.id, n]))
    const phantoms: Connection[] = []
    for (const el of images) {
        const phantom = getFrameImagePhantomConnection(el, byId)
        if (phantom) phantoms.push(phantom)
    }
    return phantoms
}

/** The engine's edge set, a fresh array: the board's wires plus both phantom
 *  kinds (an image instance's feed, a node-sourced Frame member). A question
 *  about what reaches a node (the Timeline drop's time walk, #863) asks this
 *  graph, the one the pipeline runs. */
export function pipelineConnections(
    nodes: GraphNode[],
    connections: ReadonlyArray<Connection>,
    images: ReadonlyArray<Pick<FrameImageElement, "id" | "frameId" | "source">> | undefined,
): Connection[] {
    return [...connections, ...getInstancePhantomConnections(nodes), ...getFrameImagePhantomConnections(nodes, images)]
}

/**
 * Folds filter USAGES into `counts` (keyed by source subgraph id), after
 * the caller has seeded the instanceOf tally. A filter subgraph used by an
 * Image layer (`layer.filterNodeId`) or a Frame Baker (`params.filters[]`)
 * is no instance, but it counts on its link badge like one (#440). The
 * delete confirmation counts instances only. The stored ids are already canonical (finishInstanceDrag and
 * setFilter dereference `instanceOf`).
 */
export function addFilterUsageCounts(nodes: readonly GraphNode[], counts: Map<string, number>): void {
    const bump = (id: unknown) => {
        if (typeof id === "string" && id) counts.set(id, (counts.get(id) ?? 0) + 1)
    }
    for (const n of nodes) {
        const params = n.params as Record<string, unknown> | undefined
        if (!params) continue
        if (n.type === "image") {
            const layers = params.layers as Array<{ filterNodeId?: string }> | undefined
            if (Array.isArray(layers)) for (const l of layers) bump(l?.filterNodeId)
        } else if (n.type === "frameBaker") {
            const filters = params.filters
            if (Array.isArray(filters)) for (const fid of filters) bump(fid)
        }
    }
}
