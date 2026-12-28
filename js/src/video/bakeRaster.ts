// The writer size every bake shares (#1060, usability item 15).

/** H.264's floor on a side, both platforms. */
const MIN_BAKE_SIDE = 48

/**
 * A bake's writer size for a `width` x `height` picture: even sides, at
 * least 48. Under the floor, a picture that carries alpha keeps its size
 * inside a transparent margin (`padded`: the writer zero-pads, the matte
 * clears the margin). An opaque one would get black bars there, so it
 * scales up to the floor with its shape kept (`scaled`: a 64x36 picture
 * writes 86x48).
 */
export function bakeRaster(width: number, height: number, padded: boolean): { w: number; h: number; scaled: boolean } {
    const short = Math.min(width, height)
    if (padded || short >= MIN_BAKE_SIDE) {
        return { w: Math.max(MIN_BAKE_SIDE, width & ~1), h: Math.max(MIN_BAKE_SIDE, height & ~1), scaled: false }
    }
    const up = MIN_BAKE_SIDE / Math.max(1, short)
    const even = (v: number) => Math.max(MIN_BAKE_SIDE, Math.round(v * up / 2) * 2)
    return { w: even(width), h: even(height), scaled: true }
}
