// Signal domain — shape file.
//
// The `signal` port type carries a SignalChannel: a baked, uniformly sampled
// function of time, as pure JSON. It never carries a stream, a callback, or a
// native handle.
//
// Why a value and not "a number that varies with time": a `number` port
// delivers one scalar per evaluation and `time` is deliberately outside the
// pipeline cache key, so a time-varying scalar is only correct when every
// consumer happens to be on the consumer's own clock. A bake is not - it steps
// the clip clock. A channel is the whole function, so preview, scrub and
// export can all ask it for the same t and get the same answer.
//
// Design record: docs/signal-design.md.

/** A uniformly sampled channel of values over a span of time.
 *
 *  `values[i]` is the value at `start + i / hz` seconds, in the time base of
 *  the composition that produced it. Between samples consumers interpolate
 *  linearly; outside `[start, start + duration]` they HOLD the end value -
 *  the same rule `sampleEnvelope` (curves) and `transformAtTime` (clip
 *  transform keys) already use. */
export interface SignalChannel {
    /** Samples per second. Must be > 0. */
    hz: number
    /** Time of `values[0]`, in seconds. */
    start: number
    /** Span covered, in seconds. */
    duration: number
    /** The samples. Domain is whatever the source means; Audio Level emits
     *  0..1 and Gate emits 0..1, but nothing enforces a range. */
    values: number[]
}

/** How Audio Level reduces each window of PCM to one sample.
 *  `peak` (max-abs) keeps speech transients; `rms` averages them away. */
export type AudioLevelMode = "peak" | "rms"

/** Gate settings, in the units the node's params use. */
export interface GateOptions {
    /** Open when a sample rises above this. */
    threshold: number
    /** Close only below `threshold - hysteresis`. Stops chatter at the edge. */
    hysteresis: number
    /** Milliseconds to ramp 0 -> 1 when opening. */
    attackMs: number
    /** Milliseconds to ramp 1 -> 0 when closing. */
    releaseMs: number
    /** Milliseconds the gate stays open past the last sample above the close
     *  point. Bridges the gaps between words. */
    holdMs: number
}
