// The Frame glide (#848): which stops Right / Left step through, in what
// order, where the camera is in that order, and what Frame All takes in.
// Pure, so the order is pinned without a board.

import type { GraphNode, PenStroke, TextObject, VectorPath } from "../graph-model"
import { vectorPathBounds, markerReach } from "../vector"
import { restDrawnAnchors } from "../pipeline-core"
import { getStrokeBBox } from "./penStrokeGeometry"
import { NODE_WIDTH, NODE_HEIGHT } from "./types"

export interface GlideBounds {
    minX: number
    minY: number
    maxX: number
    maxY: number
}

export interface GlideStop extends GlideBounds {
    id: string
}

/** A node's world rect; the board passes one with measured heights. */
export type NodeRectOf = (node: GraphNode) => GlideBounds

const declaredRect: NodeRectOf = n => ({ minX: n.x, minY: n.y, maxX: n.x + (n.width ?? NODE_WIDTH), maxY: n.y + (n.height ?? NODE_HEIGHT) })

/**
 * The stops in glide order: the board's Frames, or every node on a board
 * with no Frames. Left to right, and top to bottom where stops are stacked
 * in one column: a stop joins the column on its left when at least half of
 * the narrower of the two spans overlaps, so cards side by side stay
 * separate stops in a row, and a caption over its picture comes first.
 * Hidden nodes are left out.
 */
export function glideStops(nodes: readonly GraphNode[], rectOf: NodeRectOf = declaredRect): GlideStop[] {
    const visible = nodes.filter(n => !n.hidden)
    const frames = visible.filter(n => n.type === "vectorFrame")
    const stops: GlideStop[] = (frames.length > 0 ? frames : visible)
        .map(n => ({ id: n.id, ...rectOf(n) }))
        .sort((a, b) => a.minX - b.minX || a.minY - b.minY)
    const columns: Array<{ minX: number; maxX: number; members: GlideStop[] }> = []
    for (const s of stops) {
        const col = columns[columns.length - 1]
        if (col) {
            const overlap = Math.min(col.maxX, s.maxX) - Math.max(col.minX, s.minX)
            const narrower = Math.min(col.maxX - col.minX, s.maxX - s.minX)
            if (narrower > 0 && overlap >= narrower / 2) {
                col.members.push(s)
                col.maxX = Math.max(col.maxX, s.maxX)
                continue
            }
        }
        columns.push({ minX: s.minX, maxX: s.maxX, members: [s] })
    }
    return columns.flatMap(c => c.members.sort((a, b) => a.minY - b.minY || a.minX - b.minX))
}

/**
 * The stop one step from where the camera is, or null at either end.
 * `landed` is the stop the last glide went to while that glide is still
 * moving, so a quick second press counts from where the first is going.
 * Otherwise the camera is on the stop under the view's centre, or between
 * stops, where the next is the first one right of the centre and the
 * previous the last one left of it.
 */
export function glideTarget(stops: readonly GlideStop[], centre: { x: number; y: number }, dir: 1 | -1, landed = -1): number | null {
    let i: number
    if (landed >= 0 && landed < stops.length) {
        i = landed + dir
    } else {
        const on = stops.findIndex(s => centre.x >= s.minX && centre.x <= s.maxX && centre.y >= s.minY && centre.y <= s.maxY)
        if (on >= 0) {
            i = on + dir
        } else {
            const midX = (s: GlideStop) => (s.minX + s.maxX) / 2
            i = -1
            if (dir > 0) i = stops.findIndex(s => midX(s) > centre.x)
            else for (let k = stops.length - 1; k >= 0 && i < 0; k--) if (midX(stops[k]) < centre.x) i = k
        }
    }
    return i >= 0 && i < stops.length ? i : null
}

/**
 * Where a path paints: its anchors' box grown by half the stroke or by its
 * line-end heads' reach, whichever is more. A gradient's ramp stays inside.
 */
export function pathReach(p: VectorPath): GlideBounds | null {
    const pb = vectorPathBounds({ ...p, anchors: restDrawnAnchors(p) })
    if (!pb) return null
    const pad = Math.max(p.style.stroke !== "none" ? p.style.strokeWidth / 2 : 0, markerReach(p.style))
    return { minX: pb.minX - pad, minY: pb.minY - pad, maxX: pb.maxX + pad, maxY: pb.maxY + pad }
}

/**
 * Frame All: every node and everything drawn loose on the board (a
 * timeline's spine, a label, a pen stroke). Null on an empty board.
 */
export function boardBounds(
    nodes: readonly GraphNode[],
    loose: {
        paths?: readonly VectorPath[]
        strokes?: readonly PenStroke[]
        texts?: readonly TextObject[]
        /** A text's measured world rect, where the board has one. */
        textRect?: (id: string) => { x: number; y: number; width: number; height: number } | undefined
    },
    rectOf: NodeRectOf = declaredRect,
): GlideBounds | null {
    let b: GlideBounds | null = null
    const add = (minX: number, minY: number, maxX: number, maxY: number) => {
        if (![minX, minY, maxX, maxY].every(Number.isFinite) || maxX < minX || maxY < minY) return
        b = b ? { minX: Math.min(b.minX, minX), minY: Math.min(b.minY, minY), maxX: Math.max(b.maxX, maxX), maxY: Math.max(b.maxY, maxY) } : { minX, minY, maxX, maxY }
    }
    for (const n of nodes) {
        if (n.hidden) continue
        const r = rectOf(n)
        add(r.minX, r.minY, r.maxX, r.maxY)
    }
    for (const p of loose.paths ?? []) {
        if (p.frameId) continue
        const r = pathReach(p)
        if (r) add(r.minX, r.minY, r.maxX, r.maxY)
    }
    for (const s of loose.strokes ?? []) {
        if (s.points.length === 0) continue
        const sb = getStrokeBBox(s)
        add(sb.minX, sb.minY, sb.maxX, sb.maxY)
    }
    for (const t of loose.texts ?? []) {
        if (t.frameId) continue
        const r = loose.textRect?.(t.id)
        if (r) add(r.x, r.y, r.x + r.width, r.y + r.height)
        else add(t.x, t.y, t.x + (t.maxWidth ?? t.fontSize), t.y + t.fontSize)
    }
    return b
}
