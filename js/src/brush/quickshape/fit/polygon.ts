import type { StrokePoint, Vec2, RecognizedQuad, RecognizedRect } from "../types"

/** Ramer-Douglas-Peucker. Returns a subset of the input points (the same
 *  objects), every removed point within `epsilon` of the result. */
function douglasPeucker(points: StrokePoint[], epsilon: number): StrokePoint[] {
    if (points.length <= 2) return points.slice()
    const keep = new Array<boolean>(points.length).fill(false)
    keep[0] = true
    keep[points.length - 1] = true

    const stack: Array<[number, number]> = [[0, points.length - 1]]
    while (stack.length > 0) {
        const [lo, hi] = stack.pop()!
        if (hi - lo < 2) continue
        const a = points[lo]
        const b = points[hi]
        const dx = b.x - a.x
        const dy = b.y - a.y
        const segLen = Math.sqrt(dx * dx + dy * dy)
        let maxD = -1
        let maxIdx = -1
        for (let i = lo + 1; i < hi; i++) {
            const p = points[i]
            let d: number
            if (segLen < 1e-9) {
                const px = p.x - a.x
                const py = p.y - a.y
                d = Math.sqrt(px * px + py * py)
            } else {
                d = Math.abs(dx * (a.y - p.y) - (a.x - p.x) * dy) / segLen
            }
            if (d > maxD) {
                maxD = d
                maxIdx = i
            }
        }
        if (maxD > epsilon) {
            keep[maxIdx] = true
            stack.push([lo, maxIdx])
            stack.push([maxIdx, hi])
        }
    }

    const out: StrokePoint[] = []
    for (let i = 0; i < points.length; i++) if (keep[i]) out.push(points[i])
    return out
}

/**
 * Corners of a closed stroke, in traversal order. Freehand strokes usually
 * leave a 5-20% gap at the closure, so a last corner close to the first is
 * merged into it: that is what tells a 4-corner rectangle drawn with a gap
 * from a pentagon.
 */
export function detectClosedCorners(points: StrokePoint[], epsilon: number): Vec2[] {
    if (points.length < 3) return []

    const closed: StrokePoint[] = points.slice()
    const dx = points[points.length - 1].x - points[0].x
    const dy = points[points.length - 1].y - points[0].y
    const gap = Math.sqrt(dx * dx + dy * dy)
    if (gap > epsilon) closed.push({ ...points[0] })

    const simplified = douglasPeucker(closed, epsilon)
    if (simplified.length < 4) return []

    const corners: Vec2[] = simplified.slice(0, simplified.length - 1).map(p => ({ x: p.x, y: p.y }))

    // 3x epsilon: closure sloppiness is independent of edge straightness.
    if (corners.length >= 4) {
        const c0 = corners[0]
        const cL = corners[corners.length - 1]
        const dist = Math.sqrt((c0.x - cL.x) ** 2 + (c0.y - cL.y) ** 2)
        const mergeThresh = 3 * epsilon
        if (dist <= mergeThresh) {
            corners[0] = { x: (c0.x + cL.x) / 2, y: (c0.y + cL.y) / 2 }
            corners.pop()
        }
    }

    return corners
}

/** Radians, [0, PI], at B in A -> B -> C. */
function internalAngle(a: Vec2, b: Vec2, c: Vec2): number {
    const ax = a.x - b.x, ay = a.y - b.y
    const cx = c.x - b.x, cy = c.y - b.y
    const dot = ax * cx + ay * cy
    const lenA = Math.sqrt(ax * ax + ay * ay)
    const lenC = Math.sqrt(cx * cx + cy * cy)
    if (lenA < 1e-9 || lenC < 1e-9) return Math.PI
    const cos = Math.max(-1, Math.min(1, dot / (lenA * lenC)))
    return Math.acos(cos)
}

/** "rect" when every angle is within rightAngleTolerance of π/2, else
 *  "quad". Confidence from the angle sum and opposite-side regularity. */
export function classifyQuad(
    corners: Vec2[],
    rightAngleTolerance: number,
): { kind: "rect"; rect: RecognizedRect } | { kind: "quad"; quad: RecognizedQuad } | null {
    if (corners.length !== 4) return null
    const c = corners as [Vec2, Vec2, Vec2, Vec2]

    const angles = [
        internalAngle(c[3], c[0], c[1]),
        internalAngle(c[0], c[1], c[2]),
        internalAngle(c[1], c[2], c[3]),
        internalAngle(c[2], c[3], c[0]),
    ]
    const angleSum = angles.reduce((a, b) => a + b, 0)
    const sumDev = Math.abs(angleSum - 2 * Math.PI)
    if (sumDev > 0.5) return null

    const isRect = angles.every(a => Math.abs(a - Math.PI / 2) <= rightAngleTolerance)

    // Opposite sides, not aspect ratio: a 200x100 rectangle is still perfect.
    const side = (a: Vec2, b: Vec2) => Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2)
    const sides = [side(c[0], c[1]), side(c[1], c[2]), side(c[2], c[3]), side(c[3], c[0])]
    const minSide = Math.min(...sides)
    if (minSide < 1e-6) return null

    const oppRatio0 = Math.min(sides[0], sides[2]) / Math.max(sides[0], sides[2])
    const oppRatio1 = Math.min(sides[1], sides[3]) / Math.max(sides[1], sides[3])
    const oppRegularity = 0.5 * (oppRatio0 + oppRatio1)

    const angleRegularity = 1 - Math.min(1, sumDev / 0.5)
    const confidence = Math.max(0, Math.min(1, 0.5 * angleRegularity + 0.5 * oppRegularity))

    if (isRect) {
        const w = (sides[0] + sides[2]) / 2
        const h = (sides[1] + sides[3]) / 2
        const cx = (c[0].x + c[1].x + c[2].x + c[3].x) / 4
        const cy = (c[0].y + c[1].y + c[2].y + c[3].y) / 4
        // The angle of edge 0 -> 1, the "w" side.
        const ex = c[1].x - c[0].x
        const ey = c[1].y - c[0].y
        const theta = Math.atan2(ey, ex)
        return {
            kind: "rect",
            rect: { type: "rect", cx, cy, w, h, theta, cornerRadius: 0, confidence },
        }
    }
    return { kind: "quad", quad: { type: "quad", corners: c, confidence } }
}
