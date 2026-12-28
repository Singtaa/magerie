// View transition: the path the board camera takes from one view to another
// when a shortcut jumps it (F, an Action Bar recall, Reset Zoom, a jump to an
// instance's source). Pure math; the frame driver is `useViewport.setView`.
// Node fits (Alt+F, Alt+Shift+F) share the easing and the pacing
// (`transitionDurationMs`); their driver is `useNodeFitTransition`.
//
// Smooth zoom-and-pan (van Wijk & Nuij, "Smooth and efficient zooming and
// panning", 2003; the formulation d3-interpolate's interpolateZoom uses): the
// view is its world-space centre plus its world-space width, and the path
// zooms out while it travels and back in as it arrives, so a far jump never
// sweeps the board past at full zoom. Width moves in log space, so zooming in
// and zooming out feel the same. The parameter is arc length, so easing it
// eases the whole motion.

/** A board view: screen-space pan offset and zoom (useViewport's ViewportState). */
export interface ViewState {
    x: number
    y: number
    scale: number
}

/** The curvature of the zoom-out-and-back path. √2 is van Wijk's recommended
 *  value (and d3's default). Lowered for a jump whose path would zoom out
 *  past the board's zoom range (see planViewTransition). */
const RHO = Math.SQRT2
const EPSILON = 1e-12

/** Milliseconds per unit of van Wijk path length (S, in screen widths): a
 *  doubling of zoom is S = ln 2 / √2 ≈ 0.49 (about 120 ms), a pan of one
 *  screen width at constant zoom S ≈ 1.25 (about 300 ms). */
const MS_PER_UNIT = 240
/** Longest a transition runs: a far jump still lands in under half a second. */
export const VIEW_TRANSITION_MAX_MS = 450

/** The path length of a rect resizing in place, in the same units as the
 *  camera's: a doubling of either side is ln 2 / √2, as a doubling of zoom. */
export function rectPathLength(
    from: { x: number; y: number; width: number; height: number },
    to: { x: number; y: number; width: number; height: number },
): number {
    if (!(from.width > 0 && from.height > 0 && to.width > 0 && to.height > 0)) return 0
    const size = Math.max(Math.abs(Math.log(to.width / from.width)), Math.abs(Math.log(to.height / from.height)))
    // A shift with no resize, measured against the rect's own size.
    const span = Math.max(from.width, from.height, to.width, to.height)
    const shift = Math.hypot(to.x - from.x, to.y - from.y) / span
    return Math.max(size, shift) / RHO
}
/** Below this path length the move is too small to see: jump. */
const MIN_PATH = 1e-3

/** How long a transition of path length S runs (see MS_PER_UNIT): short
 *  moves feel instant, far ones are capped. */
export function transitionDurationMs(pathLength: number): number {
    return Math.min(VIEW_TRANSITION_MAX_MS, MS_PER_UNIT * Math.max(0, pathLength))
}

// Progress follows the frame timestamp, which in a test or demo take includes
// machine load; those hosts install their own clock (ms) and restore null in a
// finally (as setStrokeIdSource).
let clockSource: (() => number) | null = null

/** Drive view transitions and node fits from a host clock in ms (null:
 *  the frame timestamp again). */
export function setViewTransitionClock(source: (() => number) | null): void {
    clockSource = source
}

/** The time a transition frame runs at: the host clock if one is
 *  installed, else the frame's timestamp. */
export function viewTransitionNow(frameTimestampMs: number): number {
    return clockSource ? clockSource() : frameTimestampMs
}

export interface ViewTransitionPlan {
    durationMs: number
    /** The view at time t in [0, 1] (eased). sample(1) is `to`, exactly. */
    sample: (t: number) => ViewState
}

/** van Wijk's smooth zoom-pan between widths w0 and w1 a world distance d
 *  apart, at curvature rho: arc length, the fraction u of the way along the
 *  line and the width at arc length s, and the widest point. */
function smoothPath(rho: number, w0: number, w1: number, d: number): {
    length: number
    at: (s: number) => { u: number; w: number }
    peak: number
} {
    const rho2 = rho * rho
    const rho4 = rho2 * rho2
    const b0 = (w1 * w1 - w0 * w0 + rho4 * d * d) / (2 * w0 * rho2 * d)
    const b1 = (w1 * w1 - w0 * w0 - rho4 * d * d) / (2 * w1 * rho2 * d)
    const r0 = Math.log(Math.sqrt(b0 * b0 + 1) - b0)
    const r1 = Math.log(Math.sqrt(b1 * b1 + 1) - b1)
    const coshr0 = Math.cosh(r0)
    const sinhr0 = Math.sinh(r0)
    return {
        length: (r1 - r0) / rho,
        at: (s) => ({
            u: (w0 / (rho2 * d)) * (coshr0 * Math.tanh(rho * s + r0) - sinhr0),
            w: (w0 * coshr0) / Math.cosh(rho * s + r0),
        }),
        // The width peaks where rho s + r0 = 0, if that lies on the path.
        peak: r0 <= 0 && r1 >= 0 ? w0 * coshr0 : Math.max(w0, w1),
    }
}

/** Ease out (cubic): fast start, gentle landing. */
export function easeOutCubic(t: number): number {
    const u = 1 - Math.min(Math.max(t, 0), 1)
    return 1 - u * u * u
}

/** Ease in and out (cubic): Present's move, which starts from rest. */
export function easeInOutCubic(t: number): number {
    const u = Math.min(Math.max(t, 0), 1)
    return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2
}

/** How one caller paces a move instead of the default (distance-scaled,
 *  capped, ease-out). */
export interface ViewTransitionPacing {
    durationMs?: number
    ease?: (t: number) => number
    /** "smooth" (the default) zooms out while it travels and back in as it
     *  arrives; "straight" moves the centre along a line while the width
     *  moves in log space, so it never zooms out past either end (the
     *  glide's Slide, #848). */
    path?: "smooth" | "straight"
}

/**
 * Plan a transition from one viewport to another in a container of the given
 * size. Returns null when there is nothing to animate (the views are equal to
 * the eye, or the container has no size): the caller jumps.
 */
export function planViewTransition(
    from: ViewState,
    to: ViewState,
    container: { width: number; height: number },
    /** The board's zoom range: the path never zooms out below minScale. */
    limits?: { minScale?: number },
    pacing?: ViewTransitionPacing,
): ViewTransitionPlan | null {
    const cw = container.width
    const ch = container.height
    if (!(cw > 0 && ch > 0 && from.scale > 0 && to.scale > 0)) return null

    // World centre of the container, and the world width it shows.
    const ux0 = (cw / 2 - from.x) / from.scale
    const uy0 = (ch / 2 - from.y) / from.scale
    const w0 = cw / from.scale
    const ux1 = (cw / 2 - to.x) / to.scale
    const uy1 = (ch / 2 - to.y) / to.scale
    const w1 = cw / to.scale

    const dx = ux1 - ux0
    const dy = uy1 - uy0
    const d2 = dx * dx + dy * dy

    let pathLength: number
    let at: (s: number) => { ux: number; uy: number; w: number }
    if (d2 < EPSILON) {
        // Zoom only: width moves in log space about a fixed centre.
        const signed = Math.log(w1 / w0) / RHO
        pathLength = Math.abs(signed)
        if (pathLength < MIN_PATH) return null
        const sign = signed < 0 ? -1 : 1
        at = (s) => ({ ux: ux0, uy: uy0, w: w0 * Math.exp(sign * RHO * s) })
    } else if (pacing?.path === "straight") {
        // The pan measured against the geometric mean width, so a far slide
        // paces like a far fly; the zoom as above.
        const zoom = Math.log(w1 / w0)
        pathLength = Math.hypot(zoom, Math.sqrt(d2) / Math.sqrt(w0 * w1)) / RHO
        if (!(pathLength >= MIN_PATH)) return null
        const length = pathLength
        at = (s) => {
            const u = s / length
            return { ux: ux0 + u * dx, uy: uy0 + u * dy, w: w0 * Math.exp(zoom * u) }
        }
    } else {
        const d1 = Math.sqrt(d2)
        // The widest the view may get: the board's minimum zoom. The peak
        // width grows with rho, so bisect rho down until the path fits.
        const minScale = limits?.minScale
        const maxWidth = minScale && minScale > 0 ? Math.max(cw / minScale, w0, w1) : Infinity
        let rho = RHO
        if (smoothPath(rho, w0, w1, d1).peak > maxWidth) {
            let lo = 1e-3
            let hi = RHO
            for (let i = 0; i < 40; i++) {
                const mid = (lo + hi) / 2
                if (smoothPath(mid, w0, w1, d1).peak > maxWidth) hi = mid
                else lo = mid
            }
            rho = lo
        }
        const p = smoothPath(rho, w0, w1, d1)
        // Paced like d3's interpolateZoom: arc length scaled by rho / √2, so a
        // flattened path keeps a comparable duration.
        pathLength = p.length * rho / RHO
        const scaleS = p.length / pathLength
        at = (s) => {
            const q = p.at(s * scaleS)
            return { ux: ux0 + q.u * dx, uy: uy0 + q.u * dy, w: q.w }
        }
        if (!(pathLength >= MIN_PATH)) return null
    }

    const total = pathLength
    const ease = pacing?.ease ?? easeOutCubic
    return {
        durationMs: pacing?.durationMs !== undefined && pacing.durationMs > 0 ? pacing.durationMs : transitionDurationMs(total),
        sample: (t: number) => {
            if (t >= 1) return { x: to.x, y: to.y, scale: to.scale }
            if (t <= 0) return { x: from.x, y: from.y, scale: from.scale }
            const p = at(ease(t) * total)
            const scale = cw / p.w
            return { x: cw / 2 - p.ux * scale, y: ch / 2 - p.uy * scale, scale }
        },
    }
}
