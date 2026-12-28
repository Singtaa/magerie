import type { CanvasArcToResult } from "./types"
// Canvas-style arcTo as a line-to plus an arc: Magerie's path builder only
// has the SVG arcTo (radii + flags).

const COLLINEAR_EPSILON = 1e-12

/**
 * As in the browser, these give just a line-to (x1, y1), `arc: null`:
 *   - radius ≤ 0
 *   - current point coincides with the control point
 *   - control point coincides with the end point
 *   - the three points are collinear
 */
export function canvasArcTo(
    currentX: number, currentY: number,
    x1: number, y1: number,
    x2: number, y2: number,
    radius: number,
): CanvasArcToResult {
    if (radius <= 0) {
        return { lineTo: { x: x1, y: y1 }, arc: null }
    }

    const v1x = currentX - x1
    const v1y = currentY - y1
    const v2x = x2 - x1
    const v2y = y2 - y1
    const d1 = Math.hypot(v1x, v1y)
    const d2 = Math.hypot(v2x, v2y)

    if (d1 === 0 || d2 === 0) {
        return { lineTo: { x: x1, y: y1 }, arc: null }
    }

    const u1x = v1x / d1
    const u1y = v1y / d1
    const u2x = v2x / d2
    const u2y = v2y / d2

    const cosTheta = u1x * u2x + u1y * u2y
    const sinThetaSigned = u1x * u2y - u1y * u2x  // 2D cross product

    // Collinear, parallel or anti-parallel.
    if (Math.abs(sinThetaSigned) < COLLINEAR_EPSILON) {
        return { lineTo: { x: x1, y: y1 }, arc: null }
    }

    // d = distance along each segment from P1 to its tangent point.
    // tan(θ/2) = |sin θ| / (1 + cos θ); d = radius / tan(θ/2).
    const tanHalfTheta = Math.abs(sinThetaSigned) / (1 + cosTheta)
    const d = radius / tanHalfTheta

    const t1x = x1 + d * u1x
    const t1y = y1 + d * u1y
    const t2x = x1 + d * u2x
    const t2y = y1 + d * u2y

    // Arc center: along the angle bisector at distance r / sin(θ/2) from P1.
    const sinHalfTheta = Math.sqrt((1 - cosTheta) / 2)
    const centerDist = radius / sinHalfTheta
    const bisRawX = u1x + u2x
    const bisRawY = u1y + u2y
    const bisLen = Math.hypot(bisRawX, bisRawY)
    const bisX = bisRawX / bisLen
    const bisY = bisRawY / bisLen
    const cx = x1 + bisX * centerDist
    const cy = y1 + bisY * centerDist

    const startAngle = Math.atan2(t1y - cy, t1x - cx)
    const endAngle = Math.atan2(t2y - cy, t2x - cx)

    // With Y down, a positive sinThetaSigned is a visually CCW turn at P1, so
    // the rounding arc sweeps CCW too.
    const counterclockwise = sinThetaSigned > 0

    return {
        lineTo: { x: t1x, y: t1y },
        arc: { cx, cy, radius, startAngle, endAngle, counterclockwise },
    }
}
