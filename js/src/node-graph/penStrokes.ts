
import type { PenStroke } from "../graph-model"
import { takeToken } from "../determinism"

/** Excalidraw's "small pen" feel. */
export const DEFAULT_PEN_SIZE = 4
export const DEFAULT_PEN_COLOR = "#f5f5f5"

export function generateStrokeId(): string {
    const suffix = takeToken("penStroke") ?? Math.random().toString(36).substring(2, 10)
    return `stroke-${suffix}`
}

/**
 * Quadratic Béziers through the midpoints of the raw samples, to be drawn
 * STROKED (strokeWidth = stroke.size, round cap + join), for both the preview
 * and the committed stroke. A filled outline polygon re-tessellates
 * at up to 400 ms/frame on long strokes and commits as a degenerate mesh in
 * the native renderer.
 */
export function strokeToPolylinePath(stroke: PenStroke): string {
    const pts = stroke.points
    const n = pts.length
    if (n === 0) return ""
    if (n === 1) {
        // A zero-length line: a dot under the round cap.
        return `M ${pts[0].x} ${pts[0].y} L ${pts[0].x} ${pts[0].y}`
    }
    if (n === 2) {
        return `M ${pts[0].x} ${pts[0].y} L ${pts[1].x} ${pts[1].y}`
    }

    // 3+ samples:
    //   M P0
    //   Q P1 mid(P1,P2)
    //   Q P2 mid(P2,P3)     (implicit Q continuation)
    //   ...
    //   Q P(n-2) mid(P(n-2),P(n-1))
    //   L P(n-1)            (straight tail to the final sample)
    const parts: (string | number)[] = ["M", pts[0].x, pts[0].y, "Q"]
    for (let i = 1; i < n - 1; i++) {
        const curr = pts[i]
        const next = pts[i + 1]
        parts.push(curr.x, curr.y, (curr.x + next.x) / 2, (curr.y + next.y) / 2)
    }
    parts.push("L", pts[n - 1].x, pts[n - 1].y)
    return parts.join(" ")
}
