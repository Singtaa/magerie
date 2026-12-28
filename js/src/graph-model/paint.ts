// Vector paint helpers: narrowing the solid | gradient union, comparing two
// paints, converting between kinds (#639).

import type { VectorGradientPaint, VectorPaint, VectorPaintKind } from "./types"

/** The one place consumers narrow the union. */
export function isGradientPaint(paint: VectorPaint | undefined): paint is VectorGradientPaint {
    return typeof paint === "object" && paint !== null && "stops" in paint
}

/**
 * One colour for a consumer that can't draw a gradient (an SVG export, a
 * swatch, a hit test). The FIRST stop, not an average: an average of two
 * stops is a colour that appears nowhere in the gradient.
 */
export function paintToSolid(paint: VectorPaint | undefined): string {
    if (paint === undefined) return "none"
    if (!isGradientPaint(paint)) return paint
    return paint.stops.length > 0 ? paint.stops[0].color : "none"
}

export function paintKind(paint: VectorPaint | undefined): VectorPaintKind {
    return isGradientPaint(paint) ? paint.kind : "solid"
}

/**
 * Structural: the style bar asks "does this selection agree?", and `!==`
 * on two identical gradient OBJECTS would call them mixed.
 */
export function paintsEqual(a: VectorPaint | undefined, b: VectorPaint | undefined): boolean {
    if (a === b) return true
    if (!isGradientPaint(a) || !isGradientPaint(b)) return false
    if (a.kind !== b.kind || a.stops.length !== b.stops.length) return false
    if ((a.angle ?? 0) !== (b.angle ?? 0)) return false
    if ((a.center?.x ?? 0.5) !== (b.center?.x ?? 0.5) || (a.center?.y ?? 0.5) !== (b.center?.y ?? 0.5)) return false
    for (let i = 0; i < a.stops.length; i++) {
        const x = a.stops[i], y = b.stops[i]
        if (x.position !== y.position || x.color !== y.color || (x.alpha ?? 1) !== (y.alpha ?? 1)) return false
    }
    return true
}

/**
 * Solid to gradient seeds Figma's fade: the colour at 0, the same colour
 * transparent at 1 (colour-to-black would read as a bug on a dark board).
 * Gradient to solid keeps the first stop, as `paintToSolid`. Linear and
 * radial swap keeps stops and centre, and the angle survives a round trip.
 */
export function paintOfKind(paint: VectorPaint | undefined, kind: VectorPaintKind): VectorPaint {
    if (kind === "solid") return paintToSolid(paint)
    if (isGradientPaint(paint)) return { ...paint, kind }
    const color = paint === undefined || paint === "none" ? DEFAULT_GRADIENT_SEED : paint
    return { kind, stops: [{ position: 0, color }, { position: 1, color, alpha: 0 }], ...(kind === "linear" ? { angle: 0 } : {}) }
}

/** White, so a fade seeded from "none" shows on the dark board at once. */
// eslint-disable-next-line magerie/no-raw-hex-colors -- gradient seed DATA, not theme chrome
const DEFAULT_GRADIENT_SEED = "#ffffff"
