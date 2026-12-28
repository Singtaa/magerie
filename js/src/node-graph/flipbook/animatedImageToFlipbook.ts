// A dropped MULTI-frame image (GIF / WebP / APNG) becomes a Flipbook, holds
// from the per-frame delays. Frames park in the doc-load hydration seam
// (setPendingFlipbookFrameBytes), as Import Frames and a reopen do, so
// NodeGraph's syncFlipbookNodes makes them paintable as the node lands. The
// original file is NOT kept: the per-frame PNGs are the editable form.
// The rule is frame count, not file extension.

import { createGraphNode } from "../nodeFactory"
import type { GraphNode } from "../../graph-model"
import type { FlipbookFrame } from "../../video"
import { generateFrameId, FLIPBOOK_MAX_HOLD } from "../../nodes"
import { setPendingFlipbookFrameBytes, takePendingFlipbookFrameBytes } from "../../canvas"

/** A 400-frame meme must not allocate 400 canvases. The caller reports what
 *  is dropped. */
export const MAX_ANIMATED_IMPORT_FRAMES = 120

/** Null (the caller takes the Image path) for a single frame or without the
 *  platform decoder. */
export function tryCreateFlipbookFromAnimatedImage(bytes: ArrayBuffer, x: number, y: number): GraphNode | null {
    const gpu = typeof magerie !== "undefined" ? magerie.gpu : undefined
    if (!gpu?.decodeAnimatedImage || !gpu.encodeTextureToPng) return null
    const decoded = gpu.decodeAnimatedImage(bytes, MAX_ANIMATED_IMPORT_FRAMES)
    if (!decoded || decoded.frames.length <= 1) {
        for (const f of decoded?.frames ?? []) gpu.releaseTexture(f.textureId)
        return null
    }

    // The shortest delay sets fps, longer ones become integer holds, capped:
    // long lingers truncate rather than distort the rate. The decoder already
    // turned delays <= 10 ms into 100 ms.
    const delays = decoded.frames.map(f => Math.max(20, f.delayMs || 100))
    const base = Math.min(...delays)
    const fps = Math.max(1, Math.min(30, Math.round(1000 / base)))

    const node = createGraphNode({ type: "flipbook", x, y })
    const frames: FlipbookFrame[] = []
    for (let i = 0; i < decoded.frames.length; i++) {
        const frame = decoded.frames[i]
        const png = gpu.encodeTextureToPng(frame.textureId)
        gpu.releaseTexture(frame.textureId)
        if (!png) continue
        const frameId = generateFrameId()
        setPendingFlipbookFrameBytes(node.id, frameId, new Uint8Array(png).slice().buffer)
        frames.push({
            id: frameId,
            hold: Math.max(1, Math.min(FLIPBOOK_MAX_HOLD, Math.round(delays[i] / base))),
        })
    }
    if (frames.length <= 1) {
        // One frame survived encoding: reclaim, no 1-frame book.
        for (const f of frames) takePendingFlipbookFrameBytes(node.id, f.id)
        return null
    }

    node.params = {
        ...node.params,
        width: decoded.width,
        height: decoded.height,
        fps,
        frames,
        activeFrame: 0,
    }
    return node
}
