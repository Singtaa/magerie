// Samples `y = f(x)` across the viewport into polyline segments: NaN,
// Infinity and discontinuities break the line so no spurious connector is
// drawn.

import type { CompiledExpr } from "./compiler"
import type { RenderableBounds } from "../../../pipeline"

export interface PolylineSegment {
    /** Interleaved [x0, y0, x1, y1, ...], world coords. */
    xy: Float64Array
    length: number
}

/** ~9 world px apart across a 480px viewport: far finer than needed. */
const MAX_SAMPLES = 4096

/** A jump above this fraction of the y span breaks the polyline: catches
 *  asymptotes (tan, 1/x) without splitting smooth curves. */
const DISCONTINUITY_THRESHOLD = 0.5

export function sampleExplicitY(
    fn: CompiledExpr,
    viewport: RenderableBounds,
    pixelWidth: number,
    time: number,
    params: Record<string, number>,
): PolylineSegment[] {
    const desired = Math.ceil(pixelWidth * 1.5)
    const N = Math.max(2, Math.min(MAX_SAMPLES, desired))
    const xStep = (viewport.xmax - viewport.xmin) / (N - 1)
    const yJumpLimit = (viewport.ymax - viewport.ymin) * DISCONTINUITY_THRESHOLD

    const segments: PolylineSegment[] = []
    let currentX: number[] = []
    let currentY: number[] = []
    let prevY: number | null = null

    const flushSegment = () => {
        if (currentX.length < 2) {
            // A single point is not a polyline.
            currentX = []
            currentY = []
            prevY = null
            return
        }
        const xy = new Float64Array(currentX.length * 2)
        for (let i = 0; i < currentX.length; i++) {
            xy[i * 2] = currentX[i]
            xy[i * 2 + 1] = currentY[i]
        }
        segments.push({ xy, length: currentX.length })
        currentX = []
        currentY = []
        prevY = null
    }

    for (let i = 0; i < N; i++) {
        const x = viewport.xmin + i * xStep
        // Explicit-y ignores y; 0 keeps the signature uniform.
        const y = fn(x, 0, time, params)
        if (!Number.isFinite(y)) {
            flushSegment()
            continue
        }
        if (prevY !== null && Math.abs(y - prevY) > yJumpLimit) {
            flushSegment()
        }
        currentX.push(x)
        currentY.push(y)
        prevY = y
    }
    flushSegment()
    return segments
}
