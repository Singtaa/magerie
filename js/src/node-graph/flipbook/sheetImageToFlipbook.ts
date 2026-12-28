// An image that IS a grid of frames (a restyled contact sheet, a sprite sheet)
// becomes a Flipbook, one paintable frame per cell, row-major from top-left.
// Cells slice via applyCrop's NORMALIZED corners, exact at any size; frames
// park in the doc-load hydration seam (setPendingFlipbookFrameBytes) like
// animatedImageToFlipbook, so the result is immediately paintable.

import { createGraphNode } from "../nodeFactory"
import type { GraphNode } from "../../graph-model"
import type { FlipbookFrame } from "../../video"
import { generateFrameId } from "../../nodes"
import { setPendingFlipbookFrameBytes, takePendingFlipbookFrameBytes } from "../../canvas"

/** The dialog clamps to this. */
export const MAX_SPLIT_GRID_SIDE = 12

/**
 * Null when the platform ops are unavailable or fewer than two cells slice (a
 * 1-cell book is just the image again).
 */
export function createFlipbookFromSheetTexture(
    srcTextureId: string,
    cols: number,
    rows: number,
    x: number,
    y: number,
    fps = 12,
): GraphNode | null {
    const gpu = typeof magerie !== "undefined" ? magerie.gpu : undefined
    if (!gpu?.applyCrop || !gpu.encodeTextureToPng) return null
    const c = Math.max(1, Math.min(MAX_SPLIT_GRID_SIDE, Math.round(cols)))
    const r = Math.max(1, Math.min(MAX_SPLIT_GRID_SIDE, Math.round(rows)))

    const node = createGraphNode({ type: "flipbook", x, y })
    const frames: FlipbookFrame[] = []
    let frameW = 0
    let frameH = 0
    for (let row = 0; row < r; row++) {
        for (let col = 0; col < c; col++) {
            const panel = gpu.applyCrop(srcTextureId, col / c, row / r, (col + 1) / c, (row + 1) / r)
            if (!panel) continue
            if (!frameW) { frameW = panel.width; frameH = panel.height }
            const png = gpu.encodeTextureToPng(panel.textureId)
            gpu.releaseTexture(panel.textureId)
            if (!png) continue
            const frameId = generateFrameId()
            setPendingFlipbookFrameBytes(node.id, frameId, new Uint8Array(png).slice().buffer)
            frames.push({ id: frameId, hold: 1 })
        }
    }
    if (frames.length <= 1) {
        for (const f of frames) takePendingFlipbookFrameBytes(node.id, f.id)
        return null
    }
    node.params = {
        ...node.params,
        width: frameW || 1024,
        height: frameH || 1024,
        fps,
        frames,
        activeFrame: 0,
    }
    return node
}
