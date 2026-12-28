// Canvas-style gradient factories that bake a GPU texture through
// `createGradientTexture`. Unlike a CanvasGradient they take exactly two
// colours, with no addColorStop.

import type { GPUContext } from "../pipeline"
import type { ColorRGBA, ConicGradientParams, LinearGradientParams, RadialGradientParams } from "./types"

const GRADIENT_TYPE_LINEAR = 0
const GRADIENT_TYPE_RADIAL = 1
const GRADIENT_TYPE_CONIC = 2

// createGradientTexture takes a flat [pos, r, g, b, a, ...] stops array (#575).
function twoStops(start: ColorRGBA, end: ColorRGBA): number[] {
    return [0, start.r, start.g, start.b, start.a, 1, end.r, end.g, end.b, end.a]
}

/** The native kernel's cap; it ignores stops past it. */
export const MAX_GRADIENT_STOPS = 16

/**
 * A CanvasGradient's stops as createGradientTexture's flat ramp. Sorted by
 * offset, stably, so equal offsets keep their order and make a hard edge as in
 * the browser; offsets clamped to 0..1. Past the cap it keeps the first stops
 * and the last, so the ramp still ends on its end colour.
 */
export function gradientStopsToRamp(
    stops: ReadonlyArray<{ offset: number; color: ColorRGBA }>,
): { ramp: number[]; truncated: boolean } {
    let sorted = stops
        .map((s, i) => ({ s, i }))
        .sort((a, b) => a.s.offset - b.s.offset || a.i - b.i)
        .map(e => e.s)
    const truncated = sorted.length > MAX_GRADIENT_STOPS
    if (truncated) sorted = [...sorted.slice(0, MAX_GRADIENT_STOPS - 1), sorted[sorted.length - 1]]
    const ramp: number[] = []
    for (const { offset, color } of sorted) {
        ramp.push(Math.min(1, Math.max(0, offset)), color.r, color.g, color.b, color.a)
    }
    return { ramp, truncated }
}

/** Returns the texture id, or "" when texture creation failed. */
export function createLinearGradient(gpu: GPUContext, p: LinearGradientParams): string {
    return gpu.createGradientTexture(
        p.width, p.height, GRADIENT_TYPE_LINEAR,
        p.angle, 0.5, 0.5,
        twoStops(p.startColor, p.endColor),
    )
}

export function createRadialGradient(gpu: GPUContext, p: RadialGradientParams): string {
    return gpu.createGradientTexture(
        p.width, p.height, GRADIENT_TYPE_RADIAL,
        0, p.centerX, p.centerY,
        twoStops(p.startColor, p.endColor),
    )
}

export function createConicGradient(gpu: GPUContext, p: ConicGradientParams): string {
    return gpu.createGradientTexture(
        p.width, p.height, GRADIENT_TYPE_CONIC,
        p.angle, p.centerX, p.centerY,
        twoStops(p.startColor, p.endColor),
    )
}
