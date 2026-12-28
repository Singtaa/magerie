// World ↔ pixel transforms and "nice" ticks. World y is up, pixel y is down:
// convert here, never inline.

import type { RenderableBounds } from "../../../pipeline"

export function worldToPixel(
    wx: number, wy: number,
    viewport: RenderableBounds,
    w: number, h: number,
): { px: number; py: number } {
    const px = ((wx - viewport.xmin) / (viewport.xmax - viewport.xmin)) * w
    const py = (1 - (wy - viewport.ymin) / (viewport.ymax - viewport.ymin)) * h
    return { px, py }
}

/** A round 1·10^k, 2·10^k or 5·10^k giving about `targetTicks` ticks. */
export function niceTickInterval(span: number, targetTicks: number = 8): number {
    if (!Number.isFinite(span) || span <= 0 || targetTicks <= 0) return 1
    const rough = span / targetTicks
    const magnitude = Math.pow(10, Math.floor(Math.log10(rough)))
    const normalized = rough / magnitude
    let snapped: number
    if (normalized < 1.5) snapped = 1
    else if (normalized < 3.5) snapped = 2
    else if (normalized < 7.5) snapped = 5
    else snapped = 10
    return snapped * magnitude
}

export function tickPositions(lo: number, hi: number, step: number): number[] {
    if (step <= 0 || !Number.isFinite(step)) return []
    const ticks: number[] = []
    const start = Math.ceil(lo / step) * step
    const cap = 1024  // guard for a tiny step over a huge range
    for (let i = 0; i < cap; i++) {
        const v = start + i * step
        if (v > hi + step * 1e-6) break
        // Snap away FP noise (-2.220446e-16 → 0).
        ticks.push(roundToStep(v, step))
    }
    return ticks
}

function roundToStep(value: number, step: number): number {
    const n = Math.round(value / step)
    return n * step
}
