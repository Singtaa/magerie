// Reading a pause's fade (magerie.video._lastOutputFadeForTests) for a click
// or a gap, against the tone's own values taken AWAY from the loop join.
//
// The base is never the fade's own lead-in: a fade that holds the join would
// be measured against the join itself. A gap of silence with a click (#1536, a
// Windows 10 PC) raises such a base 17-fold, and 16 bad joins read 5.7x, under
// the bar. A fade that is all silence has no step at all, so quiet is a
// measure of its own.
//
// Pure, so js/tests/pause-fade.test.tsx runs it on samples recorded on both
// PCs, on any machine.

/** The golden path's bar for a pause (scripts/golden-path.mjs, step 1b): the
 *  sharpest second difference under 10x the tone's own. */
export const PAUSE_BAR = 10

/** The longest the sound before a fade may stay quiet, in ms. A 440 Hz tone
 *  is under a tenth of its peak for 0.07 ms at each zero crossing. */
export const QUIET_BAR_MS = 1

export interface Tone {
    /** The 99th percentile of its |second difference|. */
    step: number
    /** Its loudest sample. */
    peak: number
}

/** What the output recorded of a pause: `samples` ends with the `frames` of
 *  the fade itself, and what came before them is the sound as it played. */
export interface PauseFade {
    samples: number[]
    frames: number
    rate: number
}

const d2 = (s: number[], i: number) => Math.abs(s[i] - 2 * s[i - 1] + s[i - 2])

/** The tone's own values, from the sound before a fade that holds no join. */
export function toneOf(fade: PauseFade): Tone {
    const n = fade.samples.length - fade.frames
    const own: number[] = []
    let peak = 0
    for (let i = 0; i < n; i++) {
        peak = Math.max(peak, Math.abs(fade.samples[i]))
        if (i >= 2) own.push(d2(fade.samples, i))
    }
    own.sort((a, b) => a - b)
    return { step: own[Math.floor(own.length * 0.99)] || 1, peak }
}

/** The sharpest second difference in a fade and the sound before it, in units
 *  of the tone's own. */
export function pauseStep(fade: PauseFade, tone: Tone): number {
    const s = fade.samples
    const n = s.length
    let worst = 0
    for (let i = 2; i < n; i++) worst = Math.max(worst, d2(s, i))
    // Past the last sample the output is silent: the step from it to 0.
    worst = Math.max(worst, Math.abs(0 - 2 * s[n - 1] + s[n - 2]), Math.abs(s[n - 1]))
    return worst / tone.step
}

/** The longest stretch before the fade under a tenth of the tone's peak, ms. */
export function quietMs(fade: PauseFade, tone: Tone): number {
    let run = 0
    let longest = 0
    for (let i = 0; i < fade.samples.length - fade.frames; i++) {
        run = Math.abs(fade.samples[i]) < tone.peak / 10 ? run + 1 : 0
        longest = Math.max(longest, run)
    }
    return longest * 1000 / fade.rate
}

/** Whether the join in a fade is bad, and how it reads. */
export function readPause(fade: PauseFade, tone: Tone): { bad: boolean, text: string } {
    const step = pauseStep(fade, tone)
    const quiet = quietMs(fade, tone)
    return {
        bad: !(step < PAUSE_BAR) || !(quiet < QUIET_BAR_MS),
        text: `${step.toFixed(1)}x, quiet ${quiet.toFixed(1)} ms`,
    }
}
