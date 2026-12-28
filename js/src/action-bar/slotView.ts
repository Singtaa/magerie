// Action Bar slot views: what a chip DRAWS, computed from the live board.
//
// A node-group slot stores ids; the board moves on (nodes are deleted,
// dragged, undone back). The chip must describe the group as it is now, not
// as it was when it was assigned: a live member count, a silhouette of where
// the members sit, and their labels for the tooltip. The owner of the live
// graph (NodeGraph) computes these with `nodeGroupView` and hands them to the
// bar; the bar never reads graph state itself.
//
// Structural inputs only, so this module never imports node-graph (which
// imports it).

import type { Selection } from "../lasso"
import type { NodeGroupSlot, NodeGroupSlotView, SlotRect, SlotViewNode, SlotViewStroke } from "./types"

// Node size when the node has none stored (auto-sized nodes). The silhouette
// only needs the rough shape of the group, so a typical node's box will do.
const FALLBACK_NODE_W = 160
const FALLBACK_NODE_H = 80

/**
 * The live view of a node-group slot. Members that no longer exist are left
 * out of everything, so `liveCount` 0 means every member was deleted (the
 * slot stays: undo can bring them back).
 */
export function nodeGroupView(
    slot: NodeGroupSlot,
    nodes: ReadonlyArray<SlotViewNode>,
    connectionIds: ReadonlySet<string>,
    strokes: ReadonlyArray<SlotViewStroke>,
): NodeGroupSlotView {
    const wantNodes = new Set(slot.nodeIds)
    const wantStrokes = new Set(slot.strokeIds)
    const rects: SlotRect[] = []
    const labels: string[] = []
    let nodeCount = 0
    for (const n of nodes) {
        if (!wantNodes.has(n.id)) continue
        nodeCount++
        rects.push({ x: n.x, y: n.y, width: n.width ?? FALLBACK_NODE_W, height: n.height ?? FALLBACK_NODE_H })
        if (n.label) labels.push(n.label)
    }
    let strokeCount = 0
    for (const s of strokes) {
        if (!wantStrokes.has(s.id) || s.points.length === 0) continue
        strokeCount++
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
        for (const p of s.points) {
            if (p.x < minX) minX = p.x
            if (p.y < minY) minY = p.y
            if (p.x > maxX) maxX = p.x
            if (p.y > maxY) maxY = p.y
        }
        rects.push({ x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) })
    }
    let connectionCount = 0
    for (const id of slot.connectionIds) if (connectionIds.has(id)) connectionCount++
    return {
        liveCount: nodeCount + connectionCount + strokeCount,
        nodeCount,
        connectionCount,
        strokeCount,
        rects,
        labels,
    }
}

/** Uniform fit of world-space bounds into a `box` x `box` square, centred,
 *  with `inset` px kept clear on every side. */
function fitter(minX: number, minY: number, maxX: number, maxY: number, box: number, inset: number, boxH = box) {
    const w = Math.max(maxX - minX, 1e-6)
    const h = Math.max(maxY - minY, 1e-6)
    const availW = box - inset * 2
    const availH = boxH - inset * 2
    const scale = Math.min(availW / w, availH / h)
    const ox = inset + (availW - w * scale) / 2
    const oy = inset + (availH - h * scale) / 2
    const r = (v: number) => Math.round(v * 10) / 10
    return {
        x: (wx: number) => r(ox + (wx - minX) * scale),
        y: (wy: number) => r(oy + (wy - minY) * scale),
        len: (d: number) => r(d * scale),
    }
}

/**
 * SVG path data for a node group's silhouette: its members' rects, fitted
 * into a `box`-px square, or `box` by `boxH` (the bar's landscape
 * portrait: a board group is mostly wider than tall). Every member is kept
 * at least `minSide` px so a lone small node in a wide group still shows,
 * and, given a `gap`, shrunk by half of it on each side so two members
 * that touch on the board read as two. "" when there is nothing to draw.
 */
export function silhouettePath(rects: ReadonlyArray<SlotRect>, box: number, inset = 2, boxH = box, gap = 0, minSide = 2): string {
    if (rects.length === 0) return ""
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const r of rects) {
        minX = Math.min(minX, r.x)
        minY = Math.min(minY, r.y)
        maxX = Math.max(maxX, r.x + r.width)
        maxY = Math.max(maxY, r.y + r.height)
    }
    const f = fitter(minX, minY, maxX, maxY, box, inset, boxH)
    const parts: string[] = []
    const r1 = (v: number) => Math.round(v * 10) / 10
    for (const r of rects) {
        let x = f.x(r.x), y = f.y(r.y)
        let w = Math.max(minSide, f.len(r.width)), h = Math.max(minSide, f.len(r.height))
        // The gap comes out of a side only while the side keeps its minimum.
        if (gap > 0 && w - gap >= minSide) { x = r1(x + gap / 2); w = r1(w - gap) }
        if (gap > 0 && h - gap >= minSide) { y = r1(y + gap / 2); h = r1(h - gap) }
        parts.push(`M ${x} ${y} L ${r1(x + w)} ${y} L ${r1(x + w)} ${r1(y + h)} L ${x} ${r1(y + h)} Z`)
    }
    return parts.join(" ")
}

/** SVG path data for a lasso slot: every op's polygon outline, fitted into a
 *  `box`-px square. "" for an empty selection. */
export function lassoOutlinePath(selection: Selection, box: number, inset = 3): string {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const op of selection.ops) {
        for (const p of op.polygon) {
            if (p.x < minX) minX = p.x
            if (p.y < minY) minY = p.y
            if (p.x > maxX) maxX = p.x
            if (p.y > maxY) maxY = p.y
        }
    }
    if (!Number.isFinite(minX)) return ""
    const f = fitter(minX, minY, maxX, maxY, box, inset)
    const parts: string[] = []
    for (const op of selection.ops) {
        if (op.polygon.length < 2) continue
        const pts = op.polygon.map(p => `${f.x(p.x)} ${f.y(p.y)}`)
        parts.push(`M ${pts[0]} L ${pts.slice(1).join(" L ")} Z`)
    }
    return parts.join(" ")
}
