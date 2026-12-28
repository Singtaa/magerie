// magerie.anim: every function is PURE in its arguments, no Math.random or
// Date.now. A bake re-runs the script at i/fps, so bake == Play only for a
// pure function of the clock (generators/javascript/README.md "Baking to
// video"); shake's jitter is a seeded sum of sinusoids, not RNG.

// Re-exposed unchanged from pipeline-core/anim, so magerie.anim cannot drift.
import { clamp01, animEase, springStep, staggerProgress, cyclePhase, envelope01 } from "../../pipeline-core"
import type { ScriptAnim, ScriptEase } from "./types"

const ease: ScriptEase = animEase

/** 0..2PI, a hash, not RNG. */
function seededPhase(seed: number, k: number): number {
    const s = Math.sin((seed + 1) * 12.9898 + k * 78.233) * 43758.5453
    return (s - Math.floor(s)) * Math.PI * 2
}

export const scriptAnim: ScriptAnim = {
    ease,

    // 0->1 over `fadeIn`, hold, 1->0 over the `fadeOut` seconds ENDING at
    // `duration`. Fades default to 0.
    envelope(t, opts) {
        return envelope01(t, opts)
    },

    // Per axis, the mean of three seeded incommensurate sinusoids: organic,
    // never repeating over a short clip, within +/- amp. Different seeds do not
    // sync.
    shake(t, opts) {
        const freq = opts?.freq ?? 15
        const amp = opts?.amp ?? 1
        const seed = opts?.seed ?? 0
        const f1 = freq, f2 = freq * 1.37, f3 = freq * 0.71
        const axis = (a: number, b: number, c: number): number =>
            (Math.sin(t * f1 + seededPhase(seed, a))
                + Math.sin(t * f2 + seededPhase(seed, b))
                + Math.sin(t * f3 + seededPhase(seed, c))) / 3 * amp
        return { x: axis(1, 2, 3), y: axis(4, 5, 6) }
    },

    // `cps` characters per second after `delay`.
    typewriter(text, t, opts) {
        const cps = opts?.cps ?? 20
        const delay = opts?.delay ?? 0
        if (t < delay) return ""
        const n = Math.floor((t - delay) * cps)
        return text.slice(0, Math.max(0, Math.min(text.length, n)))
    },

    // Closed-form step response, no integration state. damping < 1 rings;
    // >= 1 is clamped to critical, which reads the same and keeps the closed
    // form simple.
    spring(t, opts) {
        return springStep(t, opts)
    },

    // Item `index` starts at `delay + index * each` and eases over `duration`
    // (<= 0: a step). `ease`: a curve name or a function of clamped 0..1.
    stagger(t, index, opts) {
        return staggerProgress(t, index, opts)
    },

    // "loop" a 0..1 sawtooth, "pingpong" a triangle, "sine" a smooth pingpong.
    // Negative t wraps; period <= 0 returns 0.
    cycle(t, opts) {
        return cyclePhase(t, opts)
    },

    // The first cue with start <= t < end; the last also matches t === end, so
    // a highlight holds on a clip's final frame. index -1 = none.
    cueAt(t, cues) {
        for (let i = 0; i < cues.length; i++) {
            const c = cues[i]
            const isLast = i === cues.length - 1
            if (t >= c.start && (t < c.end || (isLast && t === c.end))) {
                const span = c.end - c.start
                return { index: i, progress: span > 0 ? clamp01((t - c.start) / span) : 1 }
            }
        }
        return { index: -1, progress: 0 }
    },

    // Each unit's share follows its length (reads far more natural than an
    // even split). Splits like magerie.text.layout's "word" mode, so indices
    // line up with layout slots.
    spreadCues(text, opts) {
        const start = opts?.start ?? 0
        const duration = opts?.duration ?? 0
        const by = opts?.by ?? "word"
        const units = by === "char" ? Array.from(text) : text.split(/\s+/).filter(u => u.length > 0)
        if (units.length === 0 || duration <= 0) return []
        const weights = units.map(u => Math.max(1, u.length))
        const total = weights.reduce((a, b) => a + b, 0)
        const cues: Array<{ start: number; end: number; text: string }> = []
        let cursor = start
        for (let i = 0; i < units.length; i++) {
            const span = duration * weights[i] / total
            // No float drift at the end.
            const end = i === units.length - 1 ? start + duration : cursor + span
            cues.push({ start: cursor, end, text: units[i] })
            cursor = end
        }
        return cues
    },
}
