import type { EaseName } from "./types"
// The shared animation math (#538): node executors, UI and `magerie.anim`
// (scriptapi re-exposes it, so the two cannot drift). Every function is PURE
// in its arguments, no Math.random and no Date.now: a video bake re-runs
// evaluation at i/fps, and bake equals Play only when animation is a pure
// function of the clock.

export const clamp01 = (t: number): number => (t < 0 ? 0 : t > 1 ? 1 : t)

/** Standard easing curves (easings.net), clamped 0..1 domain. */
export const animEase: Record<EaseName, (t: number) => number> = {
    linear: (t) => clamp01(t),
    inQuad: (t) => { t = clamp01(t); return t * t },
    outQuad: (t) => { t = clamp01(t); return 1 - (1 - t) * (1 - t) },
    inOutQuad: (t) => { t = clamp01(t); return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2 },
    inCubic: (t) => { t = clamp01(t); return t * t * t },
    outCubic: (t) => { t = clamp01(t); return 1 - Math.pow(1 - t, 3) },
    inOutCubic: (t) => { t = clamp01(t); return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2 },
    outBack: (t) => {
        t = clamp01(t)
        const c1 = 1.70158, c3 = c1 + 1
        return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2)
    },
    outElastic: (t) => {
        t = clamp01(t)
        if (t === 0) return 0
        if (t === 1) return 1
        const c4 = (2 * Math.PI) / 3
        return Math.pow(2, -10 * t) * Math.sin((t * 10 - 0.75) * c4) + 1
    },
}

/**
 * Damped-spring step response in closed form (no integration state): 0 at
 * t <= 0, settles at 1. zeta < 1 rings, zeta = 1 is critical, zeta > 1 is the
 * true overdamped solution, so a negative Frame States bounce reads slower
 * (#538). Exponential form, not cosh/sinh: both rates are negative, so a
 * large t never overflows.
 */
export function springStep(t: number, opts?: { frequency?: number; damping?: number }): number {
    if (t <= 0) return 0
    const frequency = Math.max(0.01, opts?.frequency ?? 3)
    const zeta = Math.max(0.05, opts?.damping ?? 0.55)
    const omega = 2 * Math.PI * frequency
    if (zeta === 1) {
        return 1 - Math.exp(-omega * t) * (1 + omega * t)
    }
    if (zeta > 1) {
        const od = omega * Math.sqrt(zeta * zeta - 1)
        const r1 = -zeta * omega + od
        const r2 = -zeta * omega - od
        return 1 - (r2 * Math.exp(r1 * t) - r1 * Math.exp(r2 * t)) / (r2 - r1)
    }
    const omegaD = omega * Math.sqrt(1 - zeta * zeta)
    return 1 - Math.exp(-zeta * omega * t) * (Math.cos(omegaD * t) + (zeta * omega / omegaD) * Math.sin(omegaD * t))
}

/**
 * The user-facing spring parametrization (Frame States, record Decision 6):
 * perceptual `duration` (seconds) + `bounce` (-1..1; 0 = smooth settle, > 0
 * springs past the target). WWDC23 "Animate with springs" conversion with
 * mass = 1: stiffness = (2pi/duration)^2, damping = (1-bounce)*4pi/duration
 * for bounce >= 0, 4pi/(duration*(1+bounce)) for bounce < 0, which reduces
 * to frequency = 1/duration, zeta = 1-bounce (or 1/(1+bounce) > 1,
 * overdamped) for the closed form above.
 */
export function springDB(t: number, opts: { duration: number; bounce?: number }): number {
    const duration = Math.max(0.01, opts.duration)
    const bounce = Math.max(-0.999, Math.min(0.999, opts.bounce ?? 0))
    const zeta = bounce >= 0 ? Math.max(0.05, 1 - bounce) : 1 / (1 + bounce)
    return springStep(t, { frequency: 1 / duration, damping: zeta })
}

/**
 * The spring's TRUE settle time: the earliest t where the response stays
 * within `eps` of the target. Ending a transition at the perceptual duration
 * hard-cuts a bouncy ring into the following hold (#540). A stateless scan,
 * capped at 4x the perceptual duration.
 */
export function springSettleDuration(opts: { duration: number; bounce?: number }, eps = 0.002): number {
    const d = Math.max(0.01, opts.duration)
    const step = d / 40
    let calm = 0
    for (let t = d; t <= d * 4 + 1e-9; t += step) {
        if (Math.abs(1 - springDB(t, opts)) < eps) {
            calm++
            if (calm >= 3) return t
        } else {
            calm = 0
        }
    }
    return d * 4
}

/** Named motion presets: (duration, bounce) pairs, the ONLY user-facing
 *  spring vocabulary (never the UI SpringConfig stiffness/damping/mass). */
export const SPRING_PRESETS = {
    gentle: { duration: 0.8, bounce: 0 },
    snappy: { duration: 0.35, bounce: 0.1 },
    bouncy: { duration: 0.6, bounce: 0.35 },
    wobbly: { duration: 0.9, bounce: 0.55 },
} as const

/** Staggered per-item EASED progress (`magerie.anim.stagger`). */
export function staggerProgress(
    t: number,
    index: number,
    opts?: { each?: number; duration?: number; delay?: number; ease?: EaseName | ((t: number) => number) },
): number {
    const each = opts?.each ?? 0.06
    const duration = opts?.duration ?? 0.35
    const delay = opts?.delay ?? 0
    const easeOpt = opts?.ease ?? "outCubic"
    const easeFn = typeof easeOpt === "function" ? easeOpt : (animEase[easeOpt] ?? animEase.outCubic)
    const local = t - delay - index * each
    if (duration <= 0) return local >= 0 ? 1 : 0
    return easeFn(clamp01(local / duration))
}

/** Normalized repeating phase (loop sawtooth / pingpong triangle / sine). */
export function cyclePhase(t: number, opts?: { period?: number; mode?: "loop" | "pingpong" | "sine" }): number {
    const period = opts?.period ?? 0
    if (period <= 0) return 0
    const phase = ((t / period) % 1 + 1) % 1
    const mode = opts?.mode ?? "loop"
    if (mode === "pingpong") return phase < 0.5 ? phase * 2 : 2 - phase * 2
    if (mode === "sine") return 0.5 - 0.5 * Math.cos(phase * Math.PI * 2)
    return phase
}

/** Opacity envelope: ramp up over fadeIn, hold, ramp down ending at duration. */
export function envelope01(t: number, opts?: { fadeIn?: number; fadeOut?: number; duration?: number }): number {
    const fadeIn = opts?.fadeIn ?? 0
    const fadeOut = opts?.fadeOut ?? 0
    const duration = opts?.duration ?? 0
    const up = fadeIn > 0 ? clamp01(t / fadeIn) : 1
    const down = fadeOut > 0 && duration > 0 ? clamp01((duration - t) / fadeOut) : 1
    return Math.max(0, Math.min(up, down))
}
