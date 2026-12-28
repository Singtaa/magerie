import type { StrokePoint, RecognizedEllipse, RecognizedCircle } from "../types"
import type { OrientedBox } from "./box"

/**
 * Against the ellipse inscribed in the box: residual |k - 1| with
 * k = sqrt((u/rx)² + (v/ry)²). Confidence falls linearly from 1 at rms 0 to 0
 * at rms 0.25, so a hand-drawn circle (rms ~0.05-0.10) clears 0.6.
 */
export function scoreEllipse(box: OrientedBox, points: StrokePoint[]):
    { residual: number; maxResidual: number; confidence: number } | null
{
    const rx = box.w / 2
    const ry = box.h / 2
    if (rx < 1e-6 || ry < 1e-6) return null

    let sumR2 = 0
    let maxR = 0
    for (let i = 0; i < points.length; i++) {
        const ux = box.u[i] / rx
        const vy = box.v[i] / ry
        const k = Math.sqrt(ux * ux + vy * vy)
        const r = Math.abs(k - 1)
        sumR2 += r * r
        if (r > maxR) maxR = r
    }
    const rms = Math.sqrt(sumR2 / points.length)
    if (rms > 0.25) return null

    const confidence = Math.max(0, Math.min(1, 1 - rms / 0.25))
    return { residual: rms, maxResidual: maxR, confidence }
}

export function ellipseFromBox(box: OrientedBox, confidence: number): RecognizedEllipse {
    return {
        type: "ellipse",
        cx: box.cx,
        cy: box.cy,
        rx: box.w / 2,
        ry: box.h / 2,
        theta: box.theta,
        confidence,
    }
}

/** Radius = the mean of the two radii. */
export function circleFromEllipse(e: RecognizedEllipse): RecognizedCircle {
    const r = 0.5 * (e.rx + e.ry)
    return { type: "circle", cx: e.cx, cy: e.cy, r, confidence: e.confidence }
}
