import type { ContainTransform } from "./types"
// Image nodes render with `resizeMode="contain"` (uniform fit, symmetric
// letterbox). Painting, hit-testing and snap-to-texture must share this one
// scale and offset, or strokes land near the pointer, not on it, and snaps
// leave the letterbox. Don't compute the scale inline.
//
// In graph-model so lasso needn't value-import node-graph (#316). The
// node-type-aware `computeFitRatioSize` stays in
// node-graph/imageContainTransform.ts: it needs calculateNodeMinSize.

/**
 * Matches native ImageElement `contain` (src/core/elements/ImageElement.cpp),
 * including its **never-upscale cap**: a 16×16 texture in a 128×128
 * container renders at 16×16, letterboxed. Without the cap a click on empty
 * letterbox would still land inside the tiny texture.
 */
export function computeContainTransform(
    containerWidth: number,
    containerHeight: number,
    canvasWidth: number,
    canvasHeight: number,
): ContainTransform {
    const fitScale = Math.min(containerWidth / canvasWidth, containerHeight / canvasHeight)
    const scale = Math.min(fitScale, 1)
    const visibleWidth = canvasWidth * scale
    const visibleHeight = canvasHeight * scale
    const offsetX = (containerWidth - visibleWidth) / 2
    const offsetY = (containerHeight - visibleHeight) / 2
    return {
        scale,
        offsetX,
        offsetY,
        visibleWidth,
        visibleHeight,
        toTexture(containerX, containerY) {
            return {
                x: (containerX - offsetX) / scale,
                y: (containerY - offsetY) / scale,
            }
        },
        containerSizeToTexture(size) {
            return size / scale
        },
    }
}
