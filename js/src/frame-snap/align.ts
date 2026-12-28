// Align and distribute: Frame-space deltas for a selection.

import type { AlignMode, Box, DistributeAxis, IdBox, MemberDelta } from "./types"

/** The box around all of `boxes`. */
function jointBox(boxes: readonly IdBox[]): Box {
    return {
        minX: Math.min(...boxes.map(b => b.box.minX)),
        minY: Math.min(...boxes.map(b => b.box.minY)),
        maxX: Math.max(...boxes.map(b => b.box.maxX)),
        maxY: Math.max(...boxes.map(b => b.box.maxY)),
    }
}

/** How far `box` moves on its axis to meet `target` by `mode`. */
function alignShift(box: Box, target: Box, mode: AlignMode): number {
    switch (mode) {
        case "left": return target.minX - box.minX
        case "right": return target.maxX - box.maxX
        case "hcenter": return (target.minX + target.maxX) / 2 - (box.minX + box.maxX) / 2
        case "top": return target.minY - box.minY
        case "bottom": return target.maxY - box.maxY
        case "vcenter": return (target.minY + target.maxY) / 2 - (box.minY + box.maxY) / 2
    }
}

const horizontal = (mode: AlignMode) => mode === "left" || mode === "hcenter" || mode === "right"

/** One box aligns to `container` (its parent's box); several to their joint box.
 *  Only the boxes that move get a delta. */
export function alignDeltas(boxes: readonly IdBox[], mode: AlignMode, container?: Box): MemberDelta[] {
    if (boxes.length === 0) return []
    const target = boxes.length === 1 ? container : jointBox(boxes)
    if (!target) return []
    const out: MemberDelta[] = []
    for (const { id, box } of boxes) {
        const shift = alignShift(box, target, mode)
        if (shift === 0) continue
        out.push(horizontal(mode) ? { id, dx: shift, dy: 0 } : { id, dx: 0, dy: shift })
    }
    return out
}

/** Equal gaps on `axis`; the two outer boxes stay. Fewer than 3: no-op.
 *  Boxes are ordered by their centres on the axis (ties by id, so the order
 *  never depends on the selection's order); the first keeps its start, the
 *  last its end, and the gap is what the span leaves after the boxes' sizes,
 *  negative when they cannot fit (they overlap evenly, as in Figma). */
export function distributeDeltas(boxes: readonly IdBox[], axis: DistributeAxis): MemberDelta[] {
    if (boxes.length < 3) return []
    const lo = (b: Box) => axis === "horizontal" ? b.minX : b.minY
    const hi = (b: Box) => axis === "horizontal" ? b.maxX : b.maxY
    const sorted = [...boxes].sort((a, b) => (lo(a.box) + hi(a.box)) - (lo(b.box) + hi(b.box)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    const first = sorted[0].box, last = sorted[sorted.length - 1].box
    const sizes = sorted.reduce((sum, b) => sum + hi(b.box) - lo(b.box), 0)
    const gap = (hi(last) - lo(first) - sizes) / (sorted.length - 1)
    const out: MemberDelta[] = []
    let at = hi(first) + gap
    for (const { id, box } of sorted.slice(1, -1)) {
        const shift = at - lo(box)
        if (shift !== 0) out.push(axis === "horizontal" ? { id, dx: shift, dy: 0 } : { id, dx: 0, dy: shift })
        at += hi(box) - lo(box) + gap
    }
    return out
}
