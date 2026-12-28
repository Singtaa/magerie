// Auto-source picker for the spot/blemish removal tool: scans a ring of
// candidate source discs around the click (texture px) in a readback of the
// layer and returns the cleanest (lowest luminance variance = flattest
// skin/sky) for the healing brush to sample. One readback per click.

export interface ReadbackImage {
    width: number
    height: number
    data: ArrayLike<number> // RGBA, 0-255, row-major
}

// 8 compass directions (diagonals normalized so every candidate sits the same
// distance from the click).
const CANDIDATE_DIRS: ReadonlyArray<readonly [number, number]> = [
    [1, 0], [-1, 0], [0, 1], [0, -1],
    [0.7071, 0.7071], [-0.7071, 0.7071], [0.7071, -0.7071], [-0.7071, -0.7071],
]

/** Luminance variance over a disc; Infinity if any sample is off-canvas, so a
 *  partly-clipped candidate loses to a fully in-bounds one. */
function discVariance(img: ReadbackImage, cx: number, cy: number, r: number): number {
    const { width: W, height: H, data } = img
    const r2 = r * r
    const ri = Math.ceil(r)
    let sum = 0, sumSq = 0, n = 0
    for (let dy = -ri; dy <= ri; dy++) {
        for (let dx = -ri; dx <= ri; dx++) {
            if (dx * dx + dy * dy > r2) continue
            const x = Math.round(cx + dx)
            const y = Math.round(cy + dy)
            if (x < 0 || y < 0 || x >= W || y >= H) return Infinity
            const i = (y * W + x) * 4
            const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]
            sum += lum
            sumSq += lum * lum
            n++
        }
    }
    if (n === 0) return Infinity
    const mean = sum / n
    return Math.max(0, sumSq / n - mean * mean)
}

/** Pick the cleanest source disc on a ring around the click. Coords + radius are
 *  in texture pixels. Returns the chosen source center, or null if every
 *  candidate is off-canvas. */
export function pickCleanestSource(
    img: ReadbackImage,
    clickX: number,
    clickY: number,
    texRadius: number,
): { x: number; y: number } | null {
    const dist = Math.max(texRadius * 3.5, texRadius + 2)
    let best: { x: number; y: number } | null = null
    let bestVar = Infinity
    for (const [dx, dy] of CANDIDATE_DIRS) {
        const cx = clickX + dx * dist
        const cy = clickY + dy * dist
        const v = discVariance(img, cx, cy, texRadius)
        if (v < bestVar) {
            bestVar = v
            best = { x: cx, y: cy }
        }
    }
    return best
}
