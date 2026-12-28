// Shift+Alt+F toggles an image node between half (1:2, the first stop: 1:1
// is rarely wanted on Retina / 4K) and full texture size, detected from the
// current size. Sizing is uniform: a non-square texture past the max bound
// keeps its aspect, or it collapses to a square and the toggle no-ops.

export interface RealSizeToggleBounds {
    minWidth: number
    minHeight: number
    maxWidth: number
    maxHeight: number
}

export interface RealSizeToggleResult {
    width: number
    height: number
    half: boolean
}

/** Callers skip the resize when the target equals the current size. */
export function computeRealSizeToggle(
    currentWidth: number,
    currentHeight: number,
    textureWidth: number,
    textureHeight: number,
    bounds: RealSizeToggleBounds,
): RealSizeToggleResult {
    const full = fitToBounds(textureWidth, textureHeight, bounds)
    let half = fitToBounds(textureWidth / 2, textureHeight / 2, bounds)
    // Both clamp to one point past the max bound: halve the clamped full
    // size instead, or the toggle no-ops.
    if (half.width === full.width && half.height === full.height) {
        half = fitToBounds(full.width / 2, full.height / 2, bounds)
    }
    const atHalf = currentWidth === half.width && currentHeight === half.height
    return atHalf
        ? { width: full.width, height: full.height, half: false }
        : { width: half.width, height: half.height, half: true }
}

// Uniform. If an up-scale pushes the other axis past max (extreme aspect),
// the final clamp wins: bounds are absolute.
function fitToBounds(
    w: number,
    h: number,
    bounds: RealSizeToggleBounds,
): { width: number; height: number } {
    const { minWidth, minHeight, maxWidth, maxHeight } = bounds
    const downScale = Math.min(1, maxWidth / w, maxHeight / h)
    let outW = w * downScale
    let outH = h * downScale
    const upScale = Math.max(1, minWidth / outW, minHeight / outH)
    outW *= upScale
    outH *= upScale
    outW = Math.max(minWidth, Math.min(maxWidth, outW))
    outH = Math.max(minHeight, Math.min(maxHeight, outH))
    return { width: Math.round(outW), height: Math.round(outH) }
}
