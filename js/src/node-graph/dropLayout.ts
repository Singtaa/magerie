// Where a multi-file drop's nodes land: side by side, not stacked. Up to
// four in one row; more wrap into a near-square grid, each row centred.
// The block is centred on the drop point, nodes a gap apart by their own
// sizes, so a wide picture and a tall one never overlap. A model lands with
// the nodes it brings (its pictures and materials) to its left and below:
// the row keeps that room for it, and is centred by the dropped nodes.

import type { SpawnRect } from "./spawnPlacement"

/** Gap between dropped nodes, in world units (four grid steps): their ports stay clear of each other. */
const DROP_GAP = 80

/** A dropped node's size, and how far the nodes it brings reach past its left
 *  and its bottom edge (0 when it brings none). */
export interface DropSize {
    width: number
    height: number
    left?: number
    below?: number
}

/** The room of a dropped node and the nodes it brought, all placed. */
export function dropSize(node: SpawnRect, brought: readonly SpawnRect[]): DropSize {
    const { x, y, width, height } = node
    return {
        width, height,
        left: Math.max(0, ...brought.map(b => x - b.x)),
        below: Math.max(0, ...brought.map(b => b.y + b.height - (y + height))),
    }
}

/** Top-left corners for nodes of these sizes, in rows around (cx, cy). */
export function layoutDropRow(sizes: DropSize[], cx: number, cy: number, gap = DROP_GAP): Array<{ x: number; y: number }> {
    const columns = sizes.length <= 4 ? sizes.length : Math.ceil(Math.sqrt(sizes.length))
    const out: Array<{ x: number; y: number }> = []
    const rows: number[][] = []
    for (let i = 0; i < sizes.length; i += columns) rows.push(sizes.slice(i, i + columns).map((_, k) => i + k))
    const rowHeight = rows.map(r => Math.max(...r.map(i => sizes[i].height)))
    const inRow = (ri: number, i: number) => (rowHeight[ri] - sizes[i].height) / 2
    // From a row's top to the next row's.
    const step = rows.map((r, ri) => gap + Math.max(rowHeight[ri], ...r.map(i => inRow(ri, i) + sizes[i].height + (sizes[i].below ?? 0))))
    let y = cy - (step.slice(0, -1).reduce((a, s) => a + s, 0) + (rowHeight[rows.length - 1] ?? 0)) / 2
    rows.forEach((row, ri) => {
        let x = cx - (row.reduce((a, i) => a + (sizes[i].left ?? 0) + sizes[i].width, 0) + gap * (row.length - 1)) / 2
        for (const i of row) {
            x += sizes[i].left ?? 0
            out[i] = { x, y: y + inRow(ri, i) }
            x += sizes[i].width + gap
        }
        y += step[ri]
    })
    return out
}
