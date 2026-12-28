import type { StrokePoint, RecognizedLine } from "../types"
import { pca2D } from "./pca"

/** Total least squares (PCA), spanning the extreme projections. Confidence
 *  1 at zero residual, 0.5 at residualThreshold, 0 at twice it. */
export function fitLine(points: StrokePoint[], residualThreshold: number = 0.04): RecognizedLine | null {
    if (points.length < 2) return null

    const pca = pca2D(points)
    if (!pca) return null

    let tMin = Infinity, tMax = -Infinity
    let maxResSq = 0
    for (const p of points) {
        const dx = p.x - pca.cx
        const dy = p.y - pca.cy
        const t = dx * pca.dirX + dy * pca.dirY
        if (t < tMin) tMin = t
        if (t > tMax) tMax = t
        const px = dx - t * pca.dirX
        const py = dy - t * pca.dirY
        const r2 = px * px + py * py
        if (r2 > maxResSq) maxResSq = r2
    }

    const length = tMax - tMin
    if (length < 1e-6) return null

    const ratio = Math.sqrt(maxResSq) / length
    let confidence: number
    if (ratio <= residualThreshold) {
        confidence = 1 - 0.5 * (ratio / residualThreshold)
    } else if (ratio <= residualThreshold * 2) {
        confidence = 0.5 - 0.5 * ((ratio - residualThreshold) / residualThreshold)
    } else {
        return null
    }

    return {
        type: "line",
        from: { x: pca.cx + pca.dirX * tMin, y: pca.cy + pca.dirY * tMin },
        to: { x: pca.cx + pca.dirX * tMax, y: pca.cy + pca.dirY * tMax },
        confidence: Math.max(0, Math.min(1, confidence)),
    }
}
