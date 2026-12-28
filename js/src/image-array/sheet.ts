// Image Array — contact sheet: every frame of an array in one texture.
//
// read_output (MCP) uses it so an agent can SEE the frames it drew on a
// Flipbook: one image, frames in a row-major grid, each cell the frame
// contain-fitted over white paper (frames are transparent ink). Frames are
// materialized one at a time and released before the next (the image-array
// memory rule, materialize.ts).

import { materializeImageArrayFrame, releaseMaterializedFrame } from "./materialize"
import type { ImageArrayDesc, ImageArraySheet, SheetGPU, MaterializeContext, MaterializeGPU } from "./types"

/** Most frames a sheet shows (a 6 x 6 grid); the rest are counted, not drawn. */
const SHEET_MAX_FRAMES = 36

/**
 * Compose the frames of `desc` into one grid texture, `cell` px wide per
 * frame (height follows the array's aspect), over `paper` (straight RGBA
 * 0..1: white for a person to look at, clear for an effect's sheet). Returns
 * null when the array is empty or the GPU cannot allocate the sheet. A frame
 * that does not resolve leaves its cell as blank paper.
 */
export function composeImageArraySheet(
    desc: ImageArrayDesc,
    ctx: MaterializeContext & { gpu: SheetGPU },
    cell = 192,
    paper: readonly [number, number, number, number] = [1, 1, 1, 1],
): ImageArraySheet | null {
    const count = Math.min(desc.frames.length, SHEET_MAX_FRAMES)
    if (count === 0 || desc.width <= 0 || desc.height <= 0) return null
    const columns = Math.ceil(Math.sqrt(count))
    const rows = Math.ceil(count / columns)
    const cellW = Math.max(1, Math.round(cell))
    const cellH = Math.max(1, Math.round(cellW * desc.height / desc.width))
    const width = columns * cellW
    const height = rows * cellH
    const sheet = ctx.gpu.createBlankTexture(width, height, paper[0], paper[1], paper[2], paper[3])
    if (!sheet) return null
    for (let i = 0; i < count; i++) {
        const frame = materializeImageArrayFrame(desc.frames[i], ctx)
        if (!frame) continue
        // Contain-fit the frame in its cell (frames share the array's size,
        // but a resolved asset may differ).
        // blitTextureAffine scales the SOURCE by (scaleX, scaleY) about the
        // centre of the dst rect, which only bounds where it writes; so the
        // scale is the fit factor and the rect is the fitted cell area.
        const s = Math.min(cellW / frame.width, cellH / frame.height)
        const w = Math.round(frame.width * s)
        const h = Math.round(frame.height * s)
        const x = (i % columns) * cellW + Math.floor((cellW - w) / 2)
        const y = Math.floor(i / columns) * cellH + Math.floor((cellH - h) / 2)
        ctx.gpu.blitTextureAffine(sheet, frame.textureId, x, y, w, h, s, s, 0, 0, 1)
        releaseMaterializedFrame(frame, ctx.gpu)
    }
    return { textureId: sheet, width, height, columns, rows, shown: count }
}
