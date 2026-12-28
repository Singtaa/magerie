// Tidy up and smart-selection spacing (Figma): rows, columns and grids of
// Frame members, Frame space.

import type { Box, IdBox, MemberDelta, SpacingLayout } from "./types"

/** Within this, two gaps are the same (float drift). */
const EVEN_TOL = 0.5

const cx = (b: Box) => (b.minX + b.maxX) / 2
const cy = (b: Box) => (b.minY + b.maxY) / 2
const byId = (a: IdBox, b: IdBox) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/** Rows top to bottom, each left to right. A box joins a row when its centre
 *  is in the row's span or the row's centre is in the box's. */
function rowsOf(boxes: readonly IdBox[]): IdBox[][] {
    const sorted = [...boxes].sort((a, b) => a.box.minY - b.box.minY || byId(a, b))
    const rows: Array<{ items: IdBox[]; minY: number; maxY: number }> = []
    for (const b of sorted) {
        const row = rows[rows.length - 1]
        const inRow = row && ((cy(b.box) >= row.minY && cy(b.box) <= row.maxY) || ((row.minY + row.maxY) / 2 >= b.box.minY && (row.minY + row.maxY) / 2 <= b.box.maxY))
        if (inRow) {
            row.items.push(b)
            row.minY = Math.min(row.minY, b.box.minY)
            row.maxY = Math.max(row.maxY, b.box.maxY)
        } else rows.push({ items: [b], minY: b.box.minY, maxY: b.box.maxY })
    }
    return rows.map(r => r.items.sort((a, b) => cx(a.box) - cx(b.box) || byId(a, b)))
}

const rowSpan = (row: readonly IdBox[]) => ({ minY: Math.min(...row.map(b => b.box.minY)), maxY: Math.max(...row.map(b => b.box.maxY)) })

/** Gaps between neighbours in each row, and between rows. */
function gapsOf(rows: readonly IdBox[][]): { x: number[]; y: number[] } {
    const x: number[] = []
    for (const row of rows) for (let i = 1; i < row.length; i++) x.push(row[i].box.minX - row[i - 1].box.maxX)
    const y: number[] = []
    for (let r = 1; r < rows.length; r++) y.push(rowSpan(rows[r]).minY - rowSpan(rows[r - 1]).maxY)
    return { x, y }
}

const mean = (v: readonly number[]) => v.reduce((s, n) => s + n, 0) / v.length

/** Tidy up: a messy row, column or grid made even. Gaps are the mean of the
 *  old ones, rounded, never negative; the joint box's top-left stays; each
 *  box centres in its cell (column width and row height are their largest). */
export function tidyDeltas(boxes: readonly IdBox[]): MemberDelta[] {
    if (boxes.length < 2) return []
    const rows = rowsOf(boxes)
    const gaps = gapsOf(rows)
    const gapX = gaps.x.length ? Math.max(0, Math.round(mean(gaps.x))) : 0
    const gapY = gaps.y.length ? Math.max(0, Math.round(mean(gaps.y))) : 0
    const cols = Math.max(...rows.map(r => r.length))
    const colW = Array.from({ length: cols }, (_, j) => Math.max(...rows.filter(r => r[j]).map(r => r[j].box.maxX - r[j].box.minX)))
    const rowH = rows.map(r => Math.max(...r.map(b => b.box.maxY - b.box.minY)))
    const x0 = Math.min(...boxes.map(b => b.box.minX))
    const y0 = Math.min(...boxes.map(b => b.box.minY))
    const out: MemberDelta[] = []
    let top = y0
    rows.forEach((row, r) => {
        let left = x0
        row.forEach(({ id, box }, j) => {
            const dx = left + (colW[j] - (box.maxX - box.minX)) / 2 - box.minX
            const dy = top + (rowH[r] - (box.maxY - box.minY)) / 2 - box.minY
            if (dx !== 0 || dy !== 0) out.push({ id, dx, dy })
            left += colW[j] + gapX
        })
        top += rowH[r] + gapY
    })
    return out
}

const even = (v: readonly number[]) => Math.max(...v) - Math.min(...v) <= EVEN_TOL

/** 3+ boxes in an evenly spaced row, column or grid (every row as long,
 *  columns lined up on their left edges), else null. */
export function evenSpacing(boxes: readonly IdBox[]): SpacingLayout | null {
    if (boxes.length < 3) return null
    const rows = rowsOf(boxes)
    const cols = rows[0].length
    if (rows.some(r => r.length !== cols)) return null
    for (let j = 0; j < cols; j++) if (!even(rows.map(r => r[j].box.minX))) return null
    const gaps = gapsOf(rows)
    const gapX = gaps.x.length ? mean(gaps.x) : null
    const gapY = gaps.y.length ? mean(gaps.y) : null
    if (gapX !== null && (gapX < -EVEN_TOL || !even(gaps.x))) return null
    if (gapY !== null && (gapY < -EVEN_TOL || !even(gaps.y))) return null
    return { rows, gapX, gapY }
}

/** Every gap of `layout` set at once; the first box stays. Null keeps that
 *  axis. */
export function respaceDeltas(layout: SpacingLayout, gapX: number | null, gapY: number | null): MemberDelta[] {
    const ddx = gapX !== null && layout.gapX !== null ? gapX - layout.gapX : 0
    const ddy = gapY !== null && layout.gapY !== null ? gapY - layout.gapY : 0
    const out: MemberDelta[] = []
    layout.rows.forEach((row, r) => row.forEach(({ id }, j) => {
        const dx = j * ddx
        const dy = r * ddy
        if (dx !== 0 || dy !== 0) out.push({ id, dx, dy })
    }))
    return out
}

/** Swap (smart selection): `id`, dragged by (dx, dy), takes the slot whose
 *  centre is nearest its own; the rest close up in reading order. A row or
 *  column re-lays along its axis at its gap, each keeping its cross
 *  position; a grid puts each box's centre on its slot's. `deltas` settle
 *  every box, the dragged one too. */
export function swapDeltas(layout: SpacingLayout, id: string, dx: number, dy: number): { slot: number; deltas: MemberDelta[] } {
    const order = layout.rows.flat()
    const from = order.findIndex(b => b.id === id)
    if (from < 0) return { slot: -1, deltas: [] }
    const mx = cx(order[from].box) + dx, my = cy(order[from].box) + dy
    let slot = 0, best = Infinity
    order.forEach(({ box }, k) => {
        const d = (cx(box) - mx) ** 2 + (cy(box) - my) ** 2
        if (d < best) { best = d; slot = k }
    })
    const next = order.filter(b => b.id !== id)
    next.splice(slot, 0, order[from])
    const out: MemberDelta[] = []
    const push = (nid: string, ddx: number, ddy: number) => { if (ddx !== 0 || ddy !== 0) out.push({ id: nid, dx: ddx, dy: ddy }) }
    if (layout.rows.length === 1 || layout.rows[0].length === 1) {
        const alongX = layout.rows.length === 1
        const gap = (alongX ? layout.gapX : layout.gapY) ?? 0
        let at = alongX ? order[0].box.minX : order[0].box.minY
        for (const { id: nid, box } of next) {
            const d = at - (alongX ? box.minX : box.minY)
            push(nid, alongX ? d : 0, alongX ? 0 : d)
            at += (alongX ? box.maxX - box.minX : box.maxY - box.minY) + gap
        }
    } else {
        next.forEach(({ id: nid, box }, k) => push(nid, cx(order[k].box) - cx(box), cy(order[k].box) - cy(box)))
    }
    return { slot, deltas: out }
}
