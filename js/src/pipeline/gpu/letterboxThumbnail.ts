// Here, not in node-graph: the layer rows (node-graph) and the document
// thumbnail writer (document) both need it, and node-graph already imports
// document.

/** Contain-fits into a `size` square with transparent bars, so a non-square
 *  layer keeps its aspect. The caller owns the result; undefined without a
 *  GPU. */
export function letterboxThumbnail(sourceTex: string, size: number): string | undefined {
    const gpu = magerie.gpu
    if (!gpu?.resizeTexture) return undefined
    const s = gpu.getTextureSize?.(sourceTex)
    if (!s || s.width <= 0 || s.height <= 0 || s.width === s.height
        || !gpu.createBlankTexture || !gpu.blitTexture) {
        return gpu.resizeTexture(sourceTex, size, size)
    }
    const longest = Math.max(s.width, s.height)
    const fitW = Math.max(1, Math.round((s.width / longest) * size))
    const fitH = Math.max(1, Math.round((s.height / longest) * size))
    const fitted = gpu.resizeTexture(sourceTex, fitW, fitH)
    const square = gpu.createBlankTexture(size, size, 0, 0, 0, 0)
    gpu.blitTexture(square, fitted, Math.floor((size - fitW) / 2), Math.floor((size - fitH) / 2), 0, 0, fitW, fitH, 0, 1.0)
    gpu.releaseTexture(fitted)
    return square
}
