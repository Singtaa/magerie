// A gradient paint as the RAMP both renderers take (#639 phase A2).
//
// A gradient reaches the screen by two routes - the Frame raster's
// `renderVectorPathsToTexture` and the board's `<Image gradient>` - and the two
// must not disagree about what the same ramp looks like. Native already has one
// definition of the ramp itself (`src/core/renderer/GradientRamp.h`, a port of
// the `generateGradient` kernel); this is its JS twin: one conversion from a
// `VectorGradientPaint` to the flat `[pos, r, g, b, a]` stop array both
// bindings take, so a stop that is wrong is wrong in both places at once.

import type { VectorPaint } from "../graph-model"
import { isGradientPaint } from "../graph-model"
import { parseFill } from "./bake"
import type { GradientRampSpec, ImageGradientProp } from "./types"

/** The kernel's cap; an excess stop is ignored rather than wrapped. */
const MAX_GRADIENT_STOPS = 16

/**
 * The ramp a gradient paint draws as, or undefined when the paint is a solid
 * (or a gradient with nothing to draw). A stop's `alpha` multiplies its
 * colour's own alpha, which is how Lottie's separate alpha ramp arrives.
 */
export function paintToRamp(paint: VectorPaint | undefined): GradientRampSpec | undefined {
    if (!isGradientPaint(paint)) return undefined
    const stops: number[] = []
    for (const s of paint.stops.slice(0, MAX_GRADIENT_STOPS)) {
        const c = parseFill(s.color)
        if (!c) continue
        stops.push(Math.max(0, Math.min(1, s.position)), c.r, c.g, c.b, c.a * (s.alpha ?? 1))
    }
    if (stops.length === 0) return undefined
    const ramp: GradientRampSpec = { type: paint.kind === "radial" ? 1 : 0, stops }
    if (paint.kind === "linear") {
        if (paint.angle) ramp.angle = paint.angle
    } else {
        // The kernel's radial spans the paint box from its centre outwards, so
        // the centre is the only geometry it takes; an absent one is the middle.
        if (paint.center) { ramp.centerX = paint.center.x; ramp.centerY = paint.center.y }
    }
    return ramp
}

/** The ramp as the board's `<Image gradient>` prop (#639 phase A4). Same
 *  numbers, named the way the reconciler reads them - ONE conversion, so the
 *  raster's spec and the board's prop cannot describe different gradients. */
export function rampToImageGradient(ramp: GradientRampSpec, width: number, height: number): ImageGradientProp | undefined {
    if (!(width > 0) || !(height > 0)) return undefined
    return {
        type: ramp.type === 1 ? "radial" : "linear",
        width: Math.max(1, Math.round(width)),
        height: Math.max(1, Math.round(height)),
        // The prop is in DEGREES; the ramp, the model and the kernel are radians.
        angle: ((ramp.angle ?? 0) * 180) / Math.PI,
        centerX: ramp.centerX ?? 0.5,
        centerY: ramp.centerY ?? 0.5,
        stops: ramp.stops,
    }
}

/** A PAINT as the board's `<Image gradient>` prop; undefined for a solid. */
export function paintToImageGradient(
    paint: VectorPaint | undefined,
    width: number,
    height: number,
): ImageGradientProp | undefined {
    const ramp = paintToRamp(paint)
    return ramp ? rampToImageGradient(ramp, width, height) : undefined
}

/**
 * The box a path's ramps span.
 *
 * The member's BASE bbox, grown by half the stroke width when the STROKE is a
 * gradient: the stroke's outer half lies outside the fill bbox, and a ramp
 * that stopped at the bbox would clip it. ONE rule, called by the raster
 * (`paintVectorRun`) and by the board (`frameRenderItems`), because the two
 * spanning the same box is what makes a gradient look the same in both.
 */
export function gradientPaintBox(
    bounds: { x: number; y: number; width: number; height: number },
    strokeWidth: number,
    hasStrokeRamp: boolean,
    /** `markerReach`: line-end heads take the stroke's ramp, so the box holds
     *  them wherever a trim carries them along the path. */
    headReach = 0,
): { x: number; y: number; width: number; height: number } {
    if (!hasStrokeRamp || !(strokeWidth > 0)) return bounds
    const pad = Math.max(strokeWidth / 2, headReach)
    return { x: bounds.x - pad, y: bounds.y - pad, width: bounds.width + pad * 2, height: bounds.height + pad * 2 }
}
