import type { Graph, GraphNode } from "../graph-model"
import { NODE_WIDTH, NODE_HEIGHT } from "../graph-model"
import { nearestFreeSpot, withNameTag, NAME_TAG_BAND } from "../node-graph"
import type { NodePlacementRect, NodePlacementView } from "./types"

const PLACEMENT_GAP = 12

/** Clamp the requested position into the view, then find the closest spot
 *  that fits the whole node and clears the blockers. No spot exists if the
 *  view is full or too small. Work in top-left coordinates: each blocker
 *  forbids a rectangle expanded by the new node's size and the gap. A closest
 *  point can only lie at the requested x or on one of those rectangles' edges. */
export function visibleFreeSpot(rect: NodePlacementRect, occupied: readonly NodePlacementRect[], view: NodePlacementRect): { x: number; y: number } | null {
    const minX = view.x
    const minY = view.y
    const maxX = view.x + view.width - rect.width
    const maxY = view.y + view.height - rect.height
    if (maxX < minX || maxY < minY) return null

    const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(n, max))
    const x = clamp(rect.x, minX, maxX)
    const y = clamp(rect.y, minY, maxY)
    const blockers = occupied.map(o => ({
        left: o.x - rect.width - PLACEMENT_GAP, right: o.x + o.width + PLACEMENT_GAP,
        // Its name tag (spawnPlacement) keeps clear of what lies below it;
        // `occupied` nodes come with theirs (withNameTag).
        top: o.y - rect.height - NAME_TAG_BAND - PLACEMENT_GAP, bottom: o.y + o.height + PLACEMENT_GAP,
    })).filter(b => b.left < maxX && b.right > minX && b.top < maxY && b.bottom > minY)
        .sort((a, b) => a.top - b.top)

    const columns = new Set([x])
    for (const b of blockers) {
        if (b.left >= minX && b.left <= maxX) columns.add(b.left)
        if (b.right >= minX && b.right <= maxX) columns.add(b.right)
    }
    let best: { x: number; y: number } | null = null
    let closest = Infinity
    for (const left of [...columns].sort((a, b) => Math.abs(a - x) - Math.abs(b - x))) {
        const dx = (left - x) ** 2
        if (dx >= closest) break
        const consider = (top: number, bottom: number) => {
            if (top > bottom) return
            const at = clamp(y, top, bottom)
            const distance = dx + (at - y) ** 2
            if (distance < closest) {
                closest = distance
                best = { x: left, y: at }
            }
        }
        // Sweep the blocked intervals down this column, trying each gap.
        let top = minY
        for (const b of blockers) {
            if (left <= b.left || left >= b.right || b.bottom <= top) continue
            consider(top, Math.min(b.top, maxY))
            top = Math.max(top, b.bottom)
            if (top > maxY) break
        }
        consider(top, maxY)
    }
    return best
}

/** Automatic placement prefers the usual row to the right of existing
 *  nodes. Fit the node on the live board when a clear spot is available;
 *  a full view or a node larger than the view can still use the row. */
export function placeUnpositionedNode(graph: Graph, node: GraphNode, placement?: NodePlacementView | null, preferred?: { x: number; y: number }): string | undefined {
    const x = graph.nodes.reduce((right, n) => Math.max(right, n.x + (n.width ?? NODE_WIDTH) + 80), 0)
    const occupied = placement ? graph.nodes.map(n => withNameTag({
        x: n.x, y: n.y, width: n.width ?? NODE_WIDTH, height: n.height ?? NODE_HEIGHT,
    })) : []
    const spot = placement ? visibleFreeSpot(
        { x: preferred?.x ?? x, y: preferred?.y ?? 0, width: node.width ?? NODE_WIDTH, height: node.height ?? NODE_HEIGHT },
        [...occupied, ...placement.obstacles], placement.view,
    ) : null
    node.x = spot?.x ?? x
    node.y = spot?.y ?? 0
    return placement && !spot ? "No clear spot fits this node in the visible board. Added to the right of the existing nodes." : undefined
}

/** CLI import prefers the centre and can frame the result when the view is too small. */
export function placeImportedImageInView(graph: Graph, node: GraphNode, view: NodePlacementRect, placement?: NodePlacementView | null): void {
    const width = node.width ?? NODE_WIDTH
    const height = node.height ?? NODE_HEIGHT
    const asked = { x: view.x + view.width / 2 - width / 2, y: view.y + view.height / 2 - height / 2, width, height }
    if (!placement || placeUnpositionedNode(graph, node, placement, asked)) {
        const occupied = graph.nodes.map(n => ({ x: n.x, y: n.y, width: n.width ?? NODE_WIDTH, height: n.height ?? NODE_HEIGHT }))
        const spot = nearestFreeSpot(asked, occupied, view)
        node.x = Math.round(spot.x)
        node.y = Math.round(spot.y)
    }
}
