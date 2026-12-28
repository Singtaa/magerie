// Pure dab-routing geometry for usePainting (#503 P0-B).
//
// The solo fast path and the fallback walk both need conservative node-extent
// tests that are rotation-safe and allocation-light at dab-fire rates
// (~20k/s with catch-up re-fires). Everything here is a pure function of
// GraphNode data so it can be unit-tested without mounting the hook.

import type { GraphNode } from "../types"
import { NODE_WIDTH, NODE_HEIGHT } from "../types"
import type { ContainTransform } from "../../graph-model"
import { computeContainTransform, nodePaintableSize } from "../../graph-model"
import type { BrushSettings, Dab } from "../../brush"
import type { NativeStrokeSession } from "../../canvas"

/** A node's resolved stamp plan for one stroke (usePainting's
 *  strokeStampPlansRef, #248); `null` = skip the node this stroke. */
export type ImageStampPlan = {
    activeLayerKey: string
    canvasW: number
    canvasH: number
    tx: ContainTransform
    effSettings: BrushSettings
    lassoMaskId: string
    // #503 brush P1: session cached after the first successful dab; the
    // full path re-runs only if the engine leaves the active set.
    fast?: { trackingKey: string; session: NativeStrokeSession }
} | null

/** A dab's texture-space radius. The Pixel brush's size is a diameter in
 *  canvas pixels, so it skips the node's fit (the native router's
 *  `pixelSized`). */
export function dabTexSize(tx: ContainTransform, dab: Dab, settings: BrushSettings): number {
    return settings.pixelShape ? dab.size / 2 : tx.containerSizeToTexture(dab.size)
}

/** Board units one canvas pixel spans on the topmost canvas (an Image or a
 *  Flipbook) under a board point; null off every canvas. For the Pixel
 *  brush's ring: its size counts canvas pixels. */
export function canvasPixelAt(
    worldX: number,
    worldY: number,
    nodes: readonly GraphNode[],
    canvasSize: (node: GraphNode) => { w: number; h: number },
): number | null {
    for (let i = nodes.length - 1; i >= 0; i--) {
        const node = nodes[i]
        if ((node.type !== "image" && node.type !== "flipbook") || node.hidden) continue
        if (!dabOverlapsNode(worldX, worldY, 0, node)) continue
        const size = canvasSize(node)
        const box = nodePaintableSize(node.type, node.width ?? NODE_WIDTH, node.height ?? NODE_HEIGHT)
        return computeContainTransform(box.w, box.h, size.w, size.h).scale
    }
    return null
}

/** Where a dab of radius `dabRadius` lands in a node's local (unrotated)
 *  frame, or null when it misses the node's rect grown by the radius. The
 *  native router ports this byte for byte (src/core/stroke/DabRouter.cpp). */
export function dabOverlapsNode(dabX: number, dabY: number, dabRadius: number, node: GraphNode): {
    localX: number
    localY: number
} | null {
    const nodeW = node.width ?? NODE_WIDTH
    const nodeH = node.height ?? NODE_HEIGHT

    let localX = dabX - node.x
    let localY = dabY - node.y

    const rotation = node.rotation ?? 0
    if (rotation !== 0) {
        const cx = nodeW / 2
        const cy = nodeH / 2
        const dx = localX - cx
        const dy = localY - cy
        const cos = Math.cos(-rotation)
        const sin = Math.sin(-rotation)
        localX = cx + dx * cos - dy * sin
        localY = cy + dx * sin + dy * cos
    }

    if (localX >= -dabRadius && localX <= nodeW + dabRadius
        && localY >= -dabRadius && localY <= nodeH + dabRadius) {
        return { localX, localY }
    }
    return null
}

/** Cache for the per-stroke walk list; invalidated on any source identity
 *  change (nodes array, paintable set, recording brush target). */
export interface StrokeWalkCache {
    src: readonly GraphNode[] | null
    paintable: ReadonlySet<string> | null
    recordingId: string | null
    walk: GraphNode[]
}

export interface AABB {
    minX: number
    minY: number
    maxX: number
    maxY: number
}

/** World AABB of a node's (possibly rotated) rect. Conservative: the AABB
 *  contains the rotated rect, so rect intersection implies AABB
 *  intersection. */
export function nodeWorldAABB(n: GraphNode): AABB {
    const w = n.width ?? NODE_WIDTH
    const h = n.height ?? NODE_HEIGHT
    const rot = n.rotation ?? 0
    if (rot === 0) return { minX: n.x, minY: n.y, maxX: n.x + w, maxY: n.y + h }
    const cx = n.x + w / 2
    const cy = n.y + h / 2
    const cos = Math.abs(Math.cos(rot))
    const sin = Math.abs(Math.sin(rot))
    const hw = (w * cos + h * sin) / 2
    const hh = (w * sin + h * cos) / 2
    return { minX: cx - hw, minY: cy - hh, maxX: cx + hw, maxY: cy + hh }
}

/** Conservative overlap pre-check for the solo fast path: could any OTHER
 *  paintable image node's rect reach `node`'s? Rotation-safe via rotated
 *  AABBs. A solo-qualifying dab (center inset by its radius) is fully inside
 *  `node`'s rect, so it can only touch another node whose rect intersects
 *  `node`'s — AABB intersection over-approximates that safely. (The old
 *  bounding-circle test declared grid-adjacent nodes ~100px apart
 *  "overlapping", permanently disabling the fast path on laid-out boards —
 *  #503 P0-B.) */
export function soloNodeHasOverlappers(
    node: GraphNode,
    allNodes: readonly GraphNode[],
    paintableIds: ReadonlySet<string>,
): boolean {
    const a = nodeWorldAABB(node)
    for (const n of allNodes) {
        if (n.id === node.id || !paintableIds.has(n.id)) continue
        const b = nodeWorldAABB(n)
        if (a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY) return true
    }
    return false
}

/** The fallback walk's iteration list: only nodes a dab can land on
 *  (paintable image/flipbook nodes + the recording brush node), in the same
 *  reverse-z order the full walk used. */
export function buildStrokeWalkList(
    nodes: readonly GraphNode[],
    paintableIds: ReadonlySet<string>,
    recordingBrushNodeId: string | null,
): GraphNode[] {
    const walk: GraphNode[] = []
    for (let i = nodes.length - 1; i >= 0; i--) {
        const n = nodes[i]
        if (n.type === "brush" ? n.id === recordingBrushNodeId : paintableIds.has(n.id)) {
            walk.push(n)
        }
    }
    return walk
}
