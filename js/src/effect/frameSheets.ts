// A Frames input's sheet (docs/design/effect-node.md, E3): the wired
// Flipbook's frames composed once into one grid texture over clear paper,
// which a part plays over each particle's life, a held frame in as many cells
// as it is held (at most 36 cells). Kept by node and input and
// composed again only when the frames change (the descriptor's revision or
// its frame list), so an edit to the effect does not compose it again; given
// back when the input is unwired or the document goes (releaseAllEffects).

import { composeImageArraySheet } from "../image-array"
import type { ImageArrayDesc, ImageArraySheet, MaterializeContext, SheetGPU } from "../image-array"

/** A sheet's cell is at most this many pixels, the sheet at most this wide:
 *  a particle is rarely larger on screen. */
const CELL_MAX = 256
const SHEET_MAX_WIDTH = 1024
/** The most cells a sheet holds (composeImageArraySheet's 6 x 6). */
const SHEET_CELLS = 36

interface Kept {
    key: string
    sheet: ImageArraySheet
    release: (textureId: string) => void
}

const kept = new Map<string, Kept>()

function slotsOf(nodeId: string): string {
    return `${nodeId}\u0000`
}

function slot(nodeId: string, n: number): string {
    return `${slotsOf(nodeId)}${n}`
}

/** The cell size for `count` frames `width` px wide. */
function cellFor(count: number, width: number): number {
    const columns = Math.ceil(Math.sqrt(Math.min(count, SHEET_CELLS)))
    return Math.max(8, Math.min(CELL_MAX, width, Math.floor(SHEET_MAX_WIDTH / columns)))
}

/** Frames input `n`'s sheet for `desc` (null: unwired or nothing to show),
 *  kept by the effect module; the caller does not release it. */
export function effectSheet(nodeId: string, n: number, desc: ImageArrayDesc | null, ctx: MaterializeContext & { gpu: SheetGPU }): ImageArraySheet | null {
    const at = slot(nodeId, n)
    const had = kept.get(at)
    const key = desc ? JSON.stringify(desc) : ""
    if (had && had.key === key) return had.sheet
    if (had) {
        had.release(had.sheet.textureId)
        kept.delete(at)
    }
    if (!desc || desc.frames.length === 0) return null
    const frames = desc.frames.flatMap(f => new Array<typeof f>(Math.max(1, Math.round(f.hold ?? 1))).fill(f)).slice(0, SHEET_CELLS)
    const sheet = composeImageArraySheet({ ...desc, frames }, ctx, cellFor(frames.length, desc.width), [0, 0, 0, 0])
    if (!sheet) return null
    kept.set(at, { key, sheet, release: id => ctx.gpu.releaseTexture(id) })
    return sheet
}

/** Gives back every kept sheet (the document closed or another opened), or
 *  one node's (the node is gone for good). */
export function releaseEffectSheets(nodeId?: string): void {
    for (const [at, k] of [...kept]) {
        if (nodeId !== undefined && !at.startsWith(slotsOf(nodeId))) continue
        k.release(k.sheet.textureId)
        kept.delete(at)
    }
}
