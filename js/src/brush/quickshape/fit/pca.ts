import type { StrokePoint } from "../types"

export interface PCAResult {
    cx: number
    cy: number
    /** Unit vector, largest variance. */
    dirX: number
    dirY: number
    lambdaMajor: number
    lambdaMinor: number
}

/** The minor axis is (-dirY, dirX). null below 2 points or at zero variance. */
export function pca2D(points: StrokePoint[]): PCAResult | null {
    const n = points.length
    if (n < 2) return null

    let cx = 0, cy = 0
    for (const p of points) { cx += p.x; cy += p.y }
    cx /= n
    cy /= n

    let sxx = 0, sxy = 0, syy = 0
    for (const p of points) {
        const dx = p.x - cx
        const dy = p.y - cy
        sxx += dx * dx
        sxy += dx * dy
        syy += dy * dy
    }
    sxx /= n
    sxy /= n
    syy /= n

    const trace = sxx + syy
    const det = sxx * syy - sxy * sxy
    const disc = Math.max(0, 0.25 * trace * trace - det)
    const sqrtDisc = Math.sqrt(disc)
    const lambdaMajor = trace / 2 + sqrtDisc
    const lambdaMinor = trace / 2 - sqrtDisc

    if (lambdaMajor < 1e-12) return null

    let dirX: number, dirY: number
    if (Math.abs(sxy) > 1e-12) {
        dirX = lambdaMajor - syy
        dirY = sxy
    } else if (sxx >= syy) {
        dirX = 1
        dirY = 0
    } else {
        dirX = 0
        dirY = 1
    }
    const len = Math.sqrt(dirX * dirX + dirY * dirY)
    if (len < 1e-12) return null
    dirX /= len
    dirY /= len

    return { cx, cy, dirX, dirY, lambdaMajor, lambdaMinor }
}
