import type { StrokePoint } from "../types"
import { pca2D } from "./pca"

export interface OrientedBox {
    /** The box's centre, not the points' centroid. */
    cx: number
    cy: number
    /** Along the major axis. */
    w: number
    h: number
    /** Radians from +x to the major axis. */
    theta: number
    /** Each point projected on the major axis, relative to (cx, cy). */
    u: number[]
    v: number[]
}

/** Oriented bounding box on the PCA axes. u, v are returned for the
 *  inscribed-shape residuals. */
export function fitOrientedBox(points: StrokePoint[]): OrientedBox | null {
    if (points.length < 3) return null

    const pca = pca2D(points)
    if (!pca) return null

    const u: number[] = new Array(points.length)
    const v: number[] = new Array(points.length)
    let uMin = Infinity, uMax = -Infinity
    let vMin = Infinity, vMax = -Infinity

    for (let i = 0; i < points.length; i++) {
        const dx = points[i].x - pca.cx
        const dy = points[i].y - pca.cy
        const ui = dx * pca.dirX + dy * pca.dirY
        const vi = dx * (-pca.dirY) + dy * pca.dirX
        u[i] = ui
        v[i] = vi
        if (ui < uMin) uMin = ui
        if (ui > uMax) uMax = ui
        if (vi < vMin) vMin = vi
        if (vi > vMax) vMax = vi
    }

    const uMid = (uMin + uMax) / 2
    const vMid = (vMin + vMax) / 2
    const w = uMax - uMin
    const h = vMax - vMin
    if (w < 1e-6 || h < 1e-6) return null

    for (let i = 0; i < points.length; i++) {
        u[i] -= uMid
        v[i] -= vMid
    }

    const cxWorld = pca.cx + uMid * pca.dirX + vMid * (-pca.dirY)
    const cyWorld = pca.cy + uMid * pca.dirY + vMid * pca.dirX

    return {
        cx: cxWorld,
        cy: cyWorld,
        w,
        h,
        theta: Math.atan2(pca.dirY, pca.dirX),
        u,
        v,
    }
}
