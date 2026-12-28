// Signal channel operations — pure array math, no imports beyond the shape
// file. Every node in the signal chain is a thin wrapper over one of these, so
// the behaviour is unit-testable without a pipeline and the executors stay
// short enough to read.

import type { SignalChannel, GateOptions } from "./types"

/** An empty channel. Sampling it returns the caller's fallback. */
export const EMPTY_CHANNEL: SignalChannel = { hz: 0, start: 0, duration: 0, values: [] }

/** True when the channel carries at least one usable sample. */
export function isUsableChannel(ch: SignalChannel | null | undefined): ch is SignalChannel {
    return !!ch && ch.hz > 0 && ch.values.length > 0
}

/** Build a channel from a values array. Duration follows from the sample
 *  count so the two can never disagree. */
export function makeChannel(values: number[], hz: number, start = 0): SignalChannel {
    if (hz <= 0 || values.length === 0) return EMPTY_CHANNEL
    return { hz, start, duration: values.length / hz, values }
}

/** Sample at absolute time `t`: linear between samples, HOLD outside the span.
 *  `fallback` is returned only for an unusable channel. */
export function sampleChannel(ch: SignalChannel | null | undefined, t: number, fallback = 0): number {
    if (!isUsableChannel(ch)) return fallback
    const v = ch.values
    const idx = (t - ch.start) * ch.hz
    if (idx <= 0) return v[0]
    if (idx >= v.length - 1) return v[v.length - 1]
    const i = Math.floor(idx)
    const f = idx - i
    return v[i] + (v[i + 1] - v[i]) * f
}

/**
 * Sample at absolute time `t`, but read ZERO outside the channel's span
 * instead of holding the end value.
 *
 * A channel describes a SPAN of time and claims nothing outside it. For the
 * case this exists for that distinction is the whole behaviour: when the
 * narration clip ends, the narrator is not speaking, and holding the last
 * syllable would leave a bound graphic lit forever. `sampleChannel`'s hold is
 * right for reading a curve at an arbitrary instant (Sample Signal); this is
 * right for driving something across a timeline, and the timeline lowering
 * and the channel merge both use it.
 */
export function sampleChannelInSpan(ch: SignalChannel | null | undefined, t: number): number {
    if (!isUsableChannel(ch)) return 0
    if (t < ch.start || t > ch.start + ch.duration) return 0
    return sampleChannel(ch, t)
}

/** Map every sample through `fn`, keeping the timing. */
export function mapChannel(ch: SignalChannel, fn: (v: number, i: number) => number): SignalChannel {
    if (!isUsableChannel(ch)) return EMPTY_CHANNEL
    return { ...ch, values: ch.values.map(fn) }
}

/** Resample onto a new rate over the same span (linear + hold, via
 *  sampleChannel). Used when a consumer needs a specific rate. */
export function resampleChannel(ch: SignalChannel, hz: number): SignalChannel {
    if (!isUsableChannel(ch) || hz <= 0) return EMPTY_CHANNEL
    if (hz === ch.hz) return ch
    const n = Math.max(1, Math.round(ch.duration * hz))
    const values = new Array<number>(n)
    for (let i = 0; i < n; i++) values[i] = sampleChannel(ch, ch.start + i / hz)
    return { hz, start: ch.start, duration: n / hz, values }
}

/** Place `src` into a channel spanning `[start, start + duration]` at `hz`,
 *  taking the MAX where several sources overlap. Audio Level uses this to lay
 *  each audible clip's envelope into its slot on the composition timeline. */
export function overlayChannel(dst: SignalChannel, src: SignalChannel): SignalChannel {
    if (!isUsableChannel(src)) return dst
    if (!isUsableChannel(dst)) return src
    const values = dst.values.slice()
    for (let i = 0; i < values.length; i++) {
        const t = dst.start + i / dst.hz
        if (t < src.start || t > src.start + src.duration) continue
        const s = sampleChannel(src, t)
        if (s > values[i]) values[i] = s
    }
    return { ...dst, values }
}

/** A flat channel of `value` over the span, used as the canvas overlayChannel
 *  lays clip envelopes onto. */
export function constantChannel(value: number, hz: number, start: number, duration: number): SignalChannel {
    if (hz <= 0 || duration <= 0) return EMPTY_CHANNEL
    const n = Math.max(1, Math.round(duration * hz))
    return { hz, start, duration: n / hz, values: new Array<number>(n).fill(value) }
}

// Shaping

/** One-pole low pass, forward over the array.
 *
 *  `factor` matches the Smooth node's scalar param: 0.01 responds almost
 *  instantly, 0.99 barely moves. Unlike the scalar path (a stateful EMA over
 *  instance state, which gives a different answer depending on which way you
 *  scrubbed into a frame) this is a pure function of the array, so the same
 *  time always reads the same value. */
export function smoothChannel(ch: SignalChannel, factor: number): SignalChannel {
    if (!isUsableChannel(ch)) return EMPTY_CHANNEL
    const f = Math.max(0.01, Math.min(0.99, factor))
    const rate = 1 - f
    const out = new Array<number>(ch.values.length)
    let prev = ch.values[0]
    for (let i = 0; i < ch.values.length; i++) {
        prev = prev + (ch.values[i] - prev) * rate
        out[i] = prev
    }
    return { ...ch, values: out }
}

/** The Remap node's scalar math applied per sample. */
export function remapChannel(
    ch: SignalChannel,
    inputMin: number, inputMax: number,
    outputMin: number, outputMax: number,
    clamp: boolean,
): SignalChannel {
    const inputRange = inputMax - inputMin
    const outputRange = outputMax - outputMin
    return mapChannel(ch, v => {
        let n = inputRange !== 0 ? (v - inputMin) / inputRange : 0
        if (clamp) n = Math.max(0, Math.min(1, n))
        return outputMin + n * outputRange
    })
}

/** Threshold-with-hysteresis gate, ramped rather than switched.
 *
 *  Output is 0..1, because the consumer is usually an opacity and a hard
 *  switch reads as a glitch. One forward pass, no instance state, so it is a
 *  pure function of (channel, options). */
/** Fraction of the gap between the quiet material and the loud material at
 *  which the gate opens. A quarter of the way up sits well clear of the noise
 *  floor without waiting for the loudest syllable. */
const AUTO_OPEN_FRACTION = 0.25

/** Half the distance from the floor to the open point, so the gate closes
 *  partway back down rather than at the floor itself. */
const AUTO_HYSTERESIS_FRACTION = 0.5

/** Below this spread the material has no two populations to separate - it is
 *  all silence, all room tone, or all speech - and a derived threshold would be
 *  reading noise. Falls back to the absolute default, which answers those three
 *  correctly: silence and room tone stay shut, constant speech stays open. */
const AUTO_MIN_RANGE = 0.05

/** The absolute fallback, and the historical default. */
const AUTO_FALLBACK_THRESHOLD = 0.15
const AUTO_FALLBACK_HYSTERESIS = 0.05

/** Percentile of a sorted copy, 0..1. */
function percentileOf(sorted: readonly number[], f: number): number {
    if (sorted.length === 0) return 0
    return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(f * sorted.length)))]
}

/**
 * A gate threshold derived from the channel's OWN level distribution, rather
 * than a number the user has to find.
 *
 * An absolute threshold only works on material whose noise floor happens to sit
 * below it. Measured on a real narration (Oakhaven.mp3, the file of the
 * report): in PEAK mode its 10th percentile is 0.133, so a 0.15/0.05 gate never
 * closes - it sits above the close point through 94% of the file, and the
 * graphic it drives never goes away. The level is not wrong and the gate is not
 * wrong; the threshold was a guess about someone else's recording.
 *
 * So: take the quiet material (p10) and the loud material (p90) and open a
 * quarter of the way between them. On the same file in RMS that is a threshold
 * of 0.114 and a close point of 0.083, against pauses that read 0.006 and
 * speech that reads 0.12 and up. (0.05 and 0.18 are that file's RMS 10th
 * percentile and median over the WHOLE three minutes, which is a different
 * measurement and was the one quoted here by mistake.)
 *
 * Returns the absolute default when the two populations are not separable -
 * see AUTO_MIN_RANGE.
 */
export function autoGateThreshold(ch: SignalChannel | null | undefined): { threshold: number; hysteresis: number } {
    const fallback = { threshold: AUTO_FALLBACK_THRESHOLD, hysteresis: AUTO_FALLBACK_HYSTERESIS }
    if (!isUsableChannel(ch)) return fallback
    const finite = ch.values.filter(v => Number.isFinite(v))
    if (finite.length === 0) return fallback
    const sorted = [...finite].sort((a, b) => a - b)
    const floor = percentileOf(sorted, 0.10)
    const loud = percentileOf(sorted, 0.90)
    const range = loud - floor
    if (!(range > AUTO_MIN_RANGE)) return fallback
    const threshold = floor + AUTO_OPEN_FRACTION * range
    return { threshold, hysteresis: AUTO_HYSTERESIS_FRACTION * (threshold - floor) }
}

export function gateChannel(ch: SignalChannel, o: GateOptions): SignalChannel {
    if (!isUsableChannel(ch)) return EMPTY_CHANNEL
    const openAt = o.threshold
    const closeAt = Math.max(0, o.threshold - Math.max(0, o.hysteresis))
    const dtMs = 1000 / ch.hz
    // A zero-length attack/release means "switch"; guard the division.
    const attackStep = o.attackMs > 0 ? dtMs / o.attackMs : 1
    const releaseStep = o.releaseMs > 0 ? dtMs / o.releaseMs : 1
    const holdSamples = Math.max(0, Math.round((o.holdMs / 1000) * ch.hz))

    const out = new Array<number>(ch.values.length)
    let open = false
    let holdLeft = 0
    let level = 0
    for (let i = 0; i < ch.values.length; i++) {
        const v = ch.values[i]
        if (v > openAt) {
            open = true
            holdLeft = holdSamples
        } else if (open) {
            // Hold counts from the last sample above the CLOSE point, which is
            // what GateOptions.holdMs says and what "bridges the gaps between
            // words" means. A sample still inside the hysteresis band has not
            // gone quiet, so it REFILLS the hold rather than burning it: the
            // band's whole job is "do not close here", and burning hold there
            // made a signal hovering in the band close after holdMs anyway,
            // which is the opposite.
            if (v >= closeAt) holdLeft = holdSamples
            else if (holdLeft > 0) holdLeft--
            else open = false
        }
        level = open
            ? Math.min(1, level + attackStep)
            : Math.max(0, level - releaseStep)
        out[i] = level
    }
    return { ...ch, values: out }
}

// Reduction

/** Drop samples that sit on the straight line between their neighbours,
 *  within `eps`. A gate channel is mostly flat, so this is the difference
 *  between a handful of keyframes and one per frame when the timeline lowers
 *  a binding. Endpoints are always kept. */
/**
 * `pruneCollinear` for a caller that already has its values in a FLAT array -
 * `dims` numbers per item, item i at `values[i * dims]`.
 *
 * Same rule, no allocation. The callback form below asks for each item's vector
 * three times per step (prev, cur, next), so a caller whose vector is built on
 * demand allocates about 3x the item count: on a 20 minute clip at 30 Hz that
 * is ~108,000 short-lived arrays, and it was the dominant cost of lowering a
 * long bound clip. A caller producing the
 * numbers anyway can write them straight into a flat array for free.
 */
export function pruneCollinearFlat<T>(
    items: readonly T[],
    times: readonly number[],
    values: readonly number[],
    dims: number,
    eps: number,
): T[] {
    if (items.length <= 2) return items.slice()
    const out: T[] = [items[0]]
    let prev = 0                       // INDEX of the last kept item
    for (let i = 1; i < items.length - 1; i++) {
        const t0 = times[prev], t1 = times[i], t2 = times[i + 1]
        const span = t2 - t0
        if (span <= 0) continue
        const f = (t1 - t0) / span
        const pa = prev * dims, pb = i * dims, pc = (i + 1) * dims
        let collinear = true
        for (let k = 0; k < dims; k++) {
            const a = values[pa + k]
            const lerped = a + (values[pc + k] - a) * f
            if (Math.abs(lerped - values[pb + k]) > eps) { collinear = false; break }
        }
        if (!collinear) { out.push(items[i]); prev = i }
    }
    out.push(items[items.length - 1])
    return out
}

export function pruneCollinear<T>(
    items: readonly T[],
    timeOf: (item: T) => number,
    valuesOf: (item: T) => readonly number[],
    eps: number,
): T[] {
    if (items.length <= 2) return items.slice()
    const out: T[] = [items[0]]
    for (let i = 1; i < items.length - 1; i++) {
        const prev = out[out.length - 1]
        const cur = items[i]
        const next = items[i + 1]
        const t0 = timeOf(prev), t1 = timeOf(cur), t2 = timeOf(next)
        const span = t2 - t0
        if (span <= 0) continue
        const f = (t1 - t0) / span
        const a = valuesOf(prev), b = valuesOf(cur), c = valuesOf(next)
        let collinear = true
        for (let k = 0; k < b.length; k++) {
            const lerped = a[k] + (c[k] - a[k]) * f
            if (Math.abs(lerped - b[k]) > eps) { collinear = false; break }
        }
        if (!collinear) out.push(cur)
    }
    out.push(items[items.length - 1])
    return out
}
