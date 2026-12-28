import type { StrokePoint, RecognizedRect } from "../types"
import type { OrientedBox } from "./box"

/** Residual: distance to the nearest box edge over half the diagonal, so it
 *  compares with scoreEllipse. */
export function scoreRect(box: OrientedBox, points: StrokePoint[]):
    { residual: number; maxResidual: number; confidence: number } | null
{
    const rx = box.w / 2
    const ry = box.h / 2
    if (rx < 1e-6 || ry < 1e-6) return null
    const halfDiag = 0.5 * Math.sqrt(box.w * box.w + box.h * box.h)

    let sumR2 = 0
    let maxR = 0
    for (let i = 0; i < points.length; i++) {
        const u = box.u[i]
        const v = box.v[i]
        const dRight = Math.abs(rx - u)
        const dLeft = Math.abs(u + rx)
        const dTop = Math.abs(ry - v)
        const dBottom = Math.abs(v + ry)
        const d = Math.min(dRight, dLeft, dTop, dBottom)
        const r = d / halfDiag
        sumR2 += r * r
        if (r > maxR) maxR = r
    }
    const rms = Math.sqrt(sumR2 / points.length)
    if (rms > 0.25) return null

    // scoreEllipse's calibration.
    const confidence = Math.max(0, Math.min(1, 1 - rms / 0.25))
    return { residual: rms, maxResidual: maxR, confidence }
}

export function rectFromBox(box: OrientedBox, confidence: number): RecognizedRect {
    return {
        type: "rect",
        cx: box.cx,
        cy: box.cy,
        w: box.w,
        h: box.h,
        theta: box.theta,
        cornerRadius: 0,
        confidence,
    }
}
