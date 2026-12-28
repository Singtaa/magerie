// One canvas-sized mask per lasso pixel node the selection overlaps: the
// input the lift needs (copy texture × mask to the floating buffer, erase the
// source). Polygons go world -> node-local (translate, inverse-rotate about
// the centre) -> canvas (minus letterbox, / contain scale) before the native
// rasterizer, which then writes 1:1.
//
// Z-order matters: where nodes overlap only the top one's pixels are
// visible, so each higher node's extent is subtracted from a lower node's
// mask. `nodes` is in painter's order (later = higher, as rendered).

import type { GraphNode } from "../graph-model"
import { computeContainTransform, nodePaintableSize, NODE_WIDTH, NODE_HEIGHT } from "../graph-model"
import { computeOpsBbox } from "./polygonRasterize"
import { buildCanvasClipPolygon, computePolygonAABB, aabbsOverlap, isLassoPixelNodeType } from "./nodeClipping"
import type { Selection, Vec2, NodePerSelectionMask, NodeTransform, GetNodeCanvasDims } from "./types"

export function makeNodeTransform(node: GraphNode, canvasDims: { w: number; h: number }): NodeTransform {
    const nodeW = node.width ?? NODE_WIDTH
    const nodeH = node.height ?? NODE_HEIGHT
    const rotation = node.rotation ?? 0
    // Contain-fit into the PAINTABLE area (a Flipbook drops its bottom
    // chrome), which starts at node-local (0, 0). Rotation still pivots on the
    // FULL rect's centre: that is what the node View rotates around.
    const area = nodePaintableSize(node.type, nodeW, nodeH)
    const tx = computeContainTransform(area.w, area.h, canvasDims.w, canvasDims.h)
    return {
        nodeX: node.x,
        nodeY: node.y,
        nodeW,
        nodeH,
        centerX: nodeW * 0.5,
        centerY: nodeH * 0.5,
        rotation,
        cosR: Math.cos(rotation),
        sinR: Math.sin(rotation),
        offsetX: tx.offsetX,
        offsetY: tx.offsetY,
        scale: tx.scale,
    }
}

/** canvas × scale + letterbox -> node-local, rotate +rotation about the
 *  centre, + (nodeX, nodeY). */
export function canvasToWorld(canvasX: number, canvasY: number, t: NodeTransform): Vec2 {
    const localX = t.offsetX + canvasX * t.scale
    const localY = t.offsetY + canvasY * t.scale
    const tx = localX - t.centerX
    const ty = localY - t.centerY
    const rx = tx * t.cosR - ty * t.sinR + t.centerX
    const ry = tx * t.sinR + ty * t.cosR + t.centerY
    return { x: t.nodeX + rx, y: t.nodeY + ry }
}

/** The inverse of canvasToWorld. */
export function worldToCanvas(worldX: number, worldY: number, t: NodeTransform): Vec2 {
    const tx = worldX - t.nodeX - t.centerX
    const ty = worldY - t.nodeY - t.centerY
    const localX = tx * t.cosR + ty * t.sinR + t.centerX
    const localY = -tx * t.sinR + ty * t.cosR + t.centerY
    return {
        x: (localX - t.offsetX) / t.scale,
        y: (localY - t.offsetY) / t.scale,
    }
}

/**
 * Snaps a drag delta so pixels land coherently in canvas (no per-cycle drift)
 * AND display (no sub-pixel jump on commit). Floor-each-position-and-subtract
 * (Aseprite, Krita) gives integer canvas deltas, but at scale 0.5 an integer
 * canvas position can land on a half display pixel, and the renderer rounds
 * those inconsistently, so the preview snaps on commit.
 *
 *   - Axis-aligned, 1/scale an integer N: an integer world delta, so the
 *     canvas delta is a multiple of N and the display delta is integer.
 *   - Rotated or a fractional 1/scale: canvas-pixel snap against
 *     `anchorWorld` (the drag-start cursor). Display may jump a sub-pixel;
 *     canvas drift is still gone.
 */
export function snapDragDeltaToCanvas(
    rawDelta: { x: number; y: number },
    transform: NodeTransform,
    anchorWorld?: { x: number; y: number },
): { x: number; y: number } {
    const isAxisAligned = Math.abs(transform.sinR) < 1e-9
    if (isAxisAligned) {
        const invScale = 1 / transform.scale
        const invScaleInt = Math.round(invScale)
        if (Math.abs(invScale - invScaleInt) < 1e-6) {
            return { x: Math.round(rawDelta.x), y: Math.round(rawDelta.y) }
        }
    }
    // cosR/sinR are the forward rotation; the inverse is the transpose.
    let snappedCdx: number
    let snappedCdy: number
    if (anchorWorld) {
        // Floor each position, then subtract: invariant under a fixed anchor.
        const anchorCx = (anchorWorld.x * transform.cosR + anchorWorld.y * transform.sinR) / transform.scale
        const anchorCy = (-anchorWorld.x * transform.sinR + anchorWorld.y * transform.cosR) / transform.scale
        const currCx = ((anchorWorld.x + rawDelta.x) * transform.cosR + (anchorWorld.y + rawDelta.y) * transform.sinR) / transform.scale
        const currCy = (-(anchorWorld.x + rawDelta.x) * transform.sinR + (anchorWorld.y + rawDelta.y) * transform.cosR) / transform.scale
        snappedCdx = Math.floor(currCx) - Math.floor(anchorCx)
        snappedCdy = Math.floor(currCy) - Math.floor(anchorCy)
    } else {
        // Half-pixel ties can round inconsistently.
        const cdx = (rawDelta.x * transform.cosR + rawDelta.y * transform.sinR) / transform.scale
        const cdy = (-rawDelta.x * transform.sinR + rawDelta.y * transform.cosR) / transform.scale
        snappedCdx = Math.round(cdx)
        snappedCdy = Math.round(cdy)
    }
    const wdx = (snappedCdx * transform.cosR - snappedCdy * transform.sinR) * transform.scale
    const wdy = (snappedCdx * transform.sinR + snappedCdy * transform.cosR) * transform.scale
    return { x: wdx, y: wdy }
}

/** Skips instances, hidden nodes and nodes without canvas dims. */
export function buildPerNodeMasks(
    selection: Selection | null,
    nodes: ReadonlyArray<GraphNode>,
    getNodeCanvasDims: GetNodeCanvasDims,
): NodePerSelectionMask[] {
    if (!selection) return []
    const ops = selection.ops.filter(op => op.polygon.length >= 3)
    if (ops.length === 0) return []

    const selBbox = computeOpsBbox(ops)
    if (!selBbox) return []

    // Each survivor's extent polygon is both its AABB filter and the
    // subtract shape for the nodes below it.
    interface EligibleNode {
        node: GraphNode
        canvasDims: { w: number; h: number }
        worldClipPolygon: Vec2[]
    }
    const eligible: EligibleNode[] = []
    for (const node of nodes) {
        if (!isLassoPixelNodeType(node.type)) continue
        if (node.instanceOf) continue
        if (node.hidden) continue
        const canvasDims = getNodeCanvasDims(node)
        if (!canvasDims || canvasDims.w <= 0 || canvasDims.h <= 0) continue
        const worldClipPolygon = buildCanvasClipPolygon(node, canvasDims)
        const aabb = computePolygonAABB(worldClipPolygon)
        if (!aabb || !aabbsOverlap(aabb, selBbox)) continue
        eligible.push({ node, canvasDims, worldClipPolygon })
    }
    if (eligible.length === 0) return []

    const out: NodePerSelectionMask[] = []
    for (let i = 0; i < eligible.length; i++) {
        const target = eligible[i]
        const t = makeNodeTransform(target.node, target.canvasDims)

        const canvasOps: Array<{
            type: "replace" | "union" | "subtract" | "intersect"
            polygon: Vec2[]
        }> = []

        for (const op of ops) {
            canvasOps.push({
                type: op.type,
                polygon: op.polygon.map(p => worldToCanvas(p.x, p.y, t)),
            })
        }

        for (let j = i + 1; j < eligible.length; j++) {
            const higher = eligible[j]
            canvasOps.push({
                type: "subtract",
                polygon: higher.worldClipPolygon.map(p => worldToCanvas(p.x, p.y, t)),
            })
        }

        const mask = magerie.lasso.rasterizeOpsToMask(
            canvasOps,
            0, 0,
            1,
            target.canvasDims.w, target.canvasDims.h,
        )

        // Binarized: AA edge pixels get partly lifted, partly cut and partly
        // restored, leaving a 1-px ghost border over repeated drags. 128 is
        // the native marching-squares threshold, so the edge matches the ants.
        for (let i = 0; i < mask.length; i++) {
            mask[i] = mask[i] >= 128 ? 255 : 0
        }

        out.push({
            nodeId: target.node.id,
            canvasW: target.canvasDims.w,
            canvasH: target.canvasDims.h,
            mask,
        })
    }
    return out
}

/**
 * The mask brush dabs clip against. Unlike buildPerNodeMasks: one node, and
 * NO higher-node subtraction (a stroke on A still paints under an occluding B,
 * and moving B shows it). Null when the selection has no area on the node:
 * the caller skips painting.
 */
export function buildBrushClipMask(
    selection: Selection | null,
    node: GraphNode,
    canvasDims: { w: number; h: number },
): Uint8Array | null {
    if (!selection) return null
    const ops = selection.ops.filter(op => op.polygon.length >= 3)
    if (ops.length === 0) return null
    if (canvasDims.w <= 0 || canvasDims.h <= 0) return null
    if (!isLassoPixelNodeType(node.type)) return null
    if (node.instanceOf) return null

    const worldClipPolygon = buildCanvasClipPolygon(node, canvasDims)
    const aabb = computePolygonAABB(worldClipPolygon)
    if (!aabb) return null
    const selBbox = computeOpsBbox(ops)
    if (!selBbox) return null
    if (!aabbsOverlap(aabb, selBbox)) return null

    const t = makeNodeTransform(node, canvasDims)

    const canvasOps: Array<{
        type: "replace" | "union" | "subtract" | "intersect"
        polygon: Vec2[]
    }> = ops.map(op => ({
        type: op.type,
        polygon: op.polygon.map(p => worldToCanvas(p.x, p.y, t)),
    }))

    const mask = magerie.lasso.rasterizeOpsToMask(
        canvasOps,
        0, 0,
        1,
        canvasDims.w, canvasDims.h,
    )

    // 128, as above, so the clip matches the ants exactly.
    for (let i = 0; i < mask.length; i++) {
        mask[i] = mask[i] >= 128 ? 255 : 0
    }
    return mask
}
