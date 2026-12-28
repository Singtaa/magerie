// The centre of a node's in-body preview (NodePreview), read on screen, once
// the preview draws a picture. Before its Image mounts, the preview is its
// empty background (imageNodeBackground, 66,66,66 on Carbon), which a
// brightness or a near-a-value check can take for a frame: m73 went red on
// Windows when fed-preview-matches-monitor compared that background to the
// Monitor before the fed frame landed.

import { elementExists, getRect, pixelAt } from "../framework"

/** [r, g, b, a] at the centre of `node-preview-<nodeId>`; undefined while the
 *  preview has no Image (nothing drawn, or "No output"). */
export function previewPixel(nodeId: string): number[] | undefined {
    if (!elementExists(`node-preview-image-${nodeId}`)) return undefined
    const r = getRect(`node-preview-${nodeId}`)
    const px = pixelAt(Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2))
    return [px.r, px.g, px.b, px.a]
}
