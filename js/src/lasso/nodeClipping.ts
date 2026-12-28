// World-space footprints of lasso pixel nodes. They feed invert (the
// complement build and canInvertSelection), not the default path: the ants
// and the selection mask resolve with no clip polygons, so a selection is
// never clipped to node bounds. Z-order doesn't matter for a union of
// footprints; per-node ownership lives in perNodeMask.

import type { GraphNode } from "../graph-model"
import type { Vec2, GetNodeCanvasDims, OpsBbox } from "./types"
import { computeContainTransform, nodePaintableSize, NODE_WIDTH, NODE_HEIGHT } from "../graph-model"
import { computeOpsBbox } from "./polygonRasterize"
import { isSelectionFullyInsideClips } from "./selectionState"
import type { Selection } from "./types"

/** A Flipbook's ACTIVE frame acts as an Image node's single layer. Call sites
 *  still check `instanceOf` / `hidden`. */
export function isLassoPixelNodeType(type: string | undefined): boolean {
    return type === "image" || type === "flipbook"
}

/** Excludes the `contain` letterbox when dims are known; rotates around the
 *  display-rect centre. */
export function buildCanvasClipPolygon(
    node: GraphNode,
    canvasDims: { w: number; h: number } | undefined,
): Vec2[] {
    const nodeW = node.width ?? NODE_WIDTH
    const nodeH = node.height ?? NODE_HEIGHT
    const rotation = node.rotation ?? 0
    // Flipbook: the node minus its bottom chrome. Same box as the stamp plan.
    const area = nodePaintableSize(node.type, nodeW, nodeH)

    let lx0 = 0, ly0 = 0, lx1 = area.w, ly1 = area.h
    if (canvasDims && canvasDims.w > 0 && canvasDims.h > 0) {
        const tx = computeContainTransform(area.w, area.h, canvasDims.w, canvasDims.h)
        lx0 = tx.offsetX
        ly0 = tx.offsetY
        lx1 = tx.offsetX + tx.visibleWidth
        ly1 = tx.offsetY + tx.visibleHeight
    }

    const cx = nodeW * 0.5
    const cy = nodeH * 0.5
    const cosR = Math.cos(rotation)
    const sinR = Math.sin(rotation)
    const transform = (lx: number, ly: number): Vec2 => {
        const rx = lx - cx
        const ry = ly - cy
        const wx = node.x + cx + rx * cosR - ry * sinR
        const wy = node.y + cy + rx * sinR + ry * cosR
        return { x: wx, y: wy }
    }

    return [
        transform(lx0, ly0),
        transform(lx1, ly0),
        transform(lx1, ly1),
        transform(lx0, ly1),
    ]
}

export function computePolygonAABB(polygon: ReadonlyArray<Vec2>): OpsBbox | null {
    if (polygon.length === 0) return null
    let minX = polygon[0].x, minY = polygon[0].y
    let maxX = minX, maxY = minY
    for (let i = 1; i < polygon.length; i++) {
        const p = polygon[i]
        if (p.x < minX) minX = p.x
        else if (p.x > maxX) maxX = p.x
        if (p.y < minY) minY = p.y
        else if (p.y > maxY) maxY = p.y
    }
    return { minX, minY, maxX, maxY }
}

/** Touching edges overlap. */
export function aabbsOverlap(a: OpsBbox, b: OpsBbox): boolean {
    return a.minX <= b.maxX && a.maxX >= b.minX
        && a.minY <= b.maxY && a.maxY >= b.minY
}

/**
 * One polygon per lasso pixel node whose footprint's AABB touches the
 * selection's bbox. Skips instances (paint goes to the source) and hidden
 * nodes. So invert is bounded to the nodes the drawn shape overlaps: an
 * unrelated node elsewhere on the board never joins the complement.
 */
export function getClipPolygonsForSelection(
    selection: Selection | null,
    nodes: ReadonlyArray<GraphNode>,
    getNodeCanvasDims?: GetNodeCanvasDims,
): Vec2[][] {
    if (!selection) return []
    const ops = selection.ops.filter(op => op.polygon.length >= 3)
    if (ops.length === 0) return []

    const selBbox = computeOpsBbox(ops)
    if (!selBbox) return []

    const out: Vec2[][] = []
    for (const node of nodes) {
        if (!isLassoPixelNodeType(node.type)) continue
        if (node.instanceOf) continue
        if (node.hidden) continue

        // The polygon first, so the AABB includes rotation.
        const dims = getNodeCanvasDims?.(node)
        const polygon = buildCanvasClipPolygon(node, dims)
        const nodeAABB = computePolygonAABB(polygon)
        if (!nodeAABB || !aabbsOverlap(nodeAABB, selBbox)) continue

        out.push(polygon)
    }
    return out
}

/** The whole shape must lie inside lasso pixel nodes: over empty board there
 *  is no bounded region to complement. */
export function canInvertSelection(
    selection: Selection | null,
    nodes: ReadonlyArray<GraphNode>,
    getNodeCanvasDims?: GetNodeCanvasDims,
): boolean {
    if (!selection) return false
    const clipPolygons = getClipPolygonsForSelection(selection, nodes, getNodeCanvasDims)
    return isSelectionFullyInsideClips(selection, clipPolygons)
}
