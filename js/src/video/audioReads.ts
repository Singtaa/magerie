// Audio reads (docs/signal-design.md): the synchronous face of the async native
// decodes, envelopes for the signal domain and peaks for the waveform pill.
//
// The executor never awaits `magerie.video.audioEnvelope`: a parked node is
// fine on the board, but `RunChildGraphInterior` runs an interior (a clip's
// signal subgraph) SYNCHRONOUSLY and reads its outputs, so an interior that
// parks produces nothing, forever. A miss kicks the fetch off and returns
// nothing for that pass; the landing notifies, which re-dirties the consumer
// and reruns the pass with the cache warm (the waveform pill's shape, #415 A3).
//
// Native caches answers by (path, size, mtime, ...); this synchronous layer
// keys by path and the read's parameters only, so steady state has no async,
// and a file re-encoded in place keeps its answer for the session.
//
// A failed decode is never an answer (#901): it reads "not yet" and asks again
// after a wait, so one transient failure does not silence a clip or blank its
// waveform for good. The waits are utils/readRetry's, the one retry policy.

import type { AudioLevelMode } from "../signal"
import { createReadRetry } from "../utils"

/** What native answers: the samples, [] for a file with no audio track, null
 *  for a failed decode. */
type Answer = number[] | null

interface Entry {
    /** The answer once one lands; null while out and after a failure. */
    samples: number[] | null
    /** A decode is out. */
    out: boolean
}

class AudioReadCache {
    /** Map insertion order is the whole LRU: the oldest key iterates first. */
    private readonly entries = new Map<string, Entry>()
    private readonly listeners = new Set<() => void>()
    /** A failed key's waits; each wake re-runs the consumers. */
    private readonly retry = createReadRetry()
    /** Settled entries (answered or failed) to keep. Only settled ones are
     *  evicted: an in-flight one must survive, or its landing writes into a
     *  map that has forgotten why it asked. */
    private readonly maxSettled: number

    constructor(maxSettled: number) {
        this.maxSettled = maxSettled
    }

    /** The answer under `key`, or null when there is none YET. A miss calls
     *  `ask`, and so does a lookup once a failed one's wait is over; a null
     *  `ask` (no binding: a headless harness) fails, since nothing can decode. */
    read(key: string, ask: ((done: (answer: Answer) => void) => void) | null): number[] | null {
        const hit = this.entries.get(key)
        if (hit && (hit.samples !== null || hit.out || !this.retry.due(key))) return hit.samples
        const entry: Entry = hit ?? { samples: null, out: false }
        entry.out = true
        if (!hit) this.entries.set(key, entry)
        if (!ask) this.land(key, entry, null)
        else ask(answer => this.land(key, entry, answer))
        return entry.samples
    }

    /** Notified when a read lands, and when a failed one's wait ends (the
     *  consumer re-runs and asks again). Returns an unsubscribe. */
    subscribe(cb: () => void): () => void {
        this.listeners.add(cb)
        return () => { this.listeners.delete(cb) }
    }

    /** True while a read is out, or a failed one waits for a retry that
     *  re-runs its consumers. */
    hasPending(): boolean {
        for (const [k, e] of this.entries) if (e.out || this.retry.waking(k)) return true
        return false
    }

    reset(): void {
        this.retry.reset()
        this.entries.clear()
    }

    seed(key: string, samples: number[]): void {
        this.retry.succeeded(key)
        this.entries.set(key, { samples, out: false })
        this.notify()
    }

    private land(key: string, entry: Entry, answer: Answer): void {
        // Reset or seeded over while out: the answer is stale.
        if (this.entries.get(key) !== entry) return
        entry.out = false
        if (answer === null) {
            this.retry.failed(key, () => this.notify())
            return
        }
        entry.samples = answer
        this.retry.succeeded(key)
        // Evict on LANDING, not on request: an entry is only droppable once
        // it has settled, and this is the moment the settled count grows.
        this.evictIfNeeded()
        this.notify()
    }

    /** Drop the oldest settled entries once there are too many. */
    private evictIfNeeded(): void {
        let settled = 0
        for (const e of this.entries.values()) if (!e.out) settled++
        if (settled <= this.maxSettled) return
        for (const [k, e] of this.entries) {
            if (e.out) continue        // in flight: its landing needs it
            this.entries.delete(k)
            this.retry.forget(k)
            if (--settled <= this.maxSettled) return
        }
    }

    private notify(): void {
        for (const l of this.listeners) l()
    }
}

/** A trim DRAG walks the window continuously, so the key set grows with
 *  pointer moves: unbounded, a long drag on a long clip leaves hundreds of
 *  full envelopes resident. 64 is far more than a board's worth of distinct
 *  clips and bounds the drag. */
const envelopes = new AudioReadCache(64)
/** One entry per source the board shows: bounded by the board, and a cap would
 *  thrash a board with more sources than it, every render. */
const peaks = new AudioReadCache(Infinity)

/** Round the window into the key so two clips a hair apart do not each decode.
 *
 *  A COARSE round, not a fine one: at 1 ms a trim drag mints a new key on
 *  essentially every pointer move, and each one is a fresh decode of the whole
 *  window. 50 ms is still far finer than a gate edge (one frame is 33 ms) and
 *  collapses a drag onto a handful of keys. */
function envelopeKey(path: string, start: number, duration: number, hz: number, mode: AudioLevelMode): string {
    const r = (v: number) => Math.round(v * 20) / 20
    return `${path}|${r(start)}|${r(duration)}|${hz}|${mode}`
}

/**
 * The envelope for a window, or null when it is not decoded YET (the fetch is
 * kicked off on the first miss, and again once a failed one's wait is over).
 * `[]` is a RESOLVED answer meaning the source has no audio track - callers
 * must not confuse it with null.
 */
export function getAudioEnvelope(
    path: string, startSec: number, durationSec: number, hz: number, mode: AudioLevelMode,
): number[] | null {
    if (!path || durationSec <= 0 || hz <= 0) return []
    const fn = magerie.video?.audioEnvelope
    return envelopes.read(envelopeKey(path, startSec, durationSec, hz, mode),
        fn ? done => fn(path, startSec, durationSec, hz, mode, done) : null)
}

/** Envelopes' landings and retry wakes. The app turns this into a dirty mark
 *  on the nodes that consume envelopes, which is what makes the second pass
 *  correct. Returns an unsubscribe. */
export function subscribeAudioEnvelopes(cb: () => void): () => void {
    return envelopes.subscribe(cb)
}

/** True while any envelope is outstanding or due a retry that re-runs its
 *  consumers - the UI's "still listening" cue. */
export function hasPendingAudioEnvelopes(): boolean {
    return envelopes.hasPending()
}

/** A source's `bins` normalized peaks, or null when not decoded YET, on the
 *  same terms as getAudioEnvelope: `[]` means no audio track. */
export function getAudioPeaks(path: string, bins: number): number[] | null {
    if (!path || bins <= 0) return []
    const fn = magerie.video?.audioPeaks
    return peaks.read(`${path}|${bins}`, fn ? done => fn(path, bins, done) : null)
}

/** Peaks' landings and retry wakes; the waveform re-renders on them. */
export function subscribeAudioPeaks(cb: () => void): () => void {
    return peaks.subscribe(cb)
}

/** Test-only: drop the cache so a fresh fetch happens. */
export function _resetAudioEnvelopeCacheForTests(): void {
    envelopes.reset()
}

/** Test-only: seed a resolved window (the native callback is inert in the
 *  headless harness), then notify. */
export function _seedAudioEnvelopeForTests(
    path: string, startSec: number, durationSec: number, hz: number, mode: AudioLevelMode,
    samples: number[],
): void {
    envelopes.seed(envelopeKey(path, startSec, durationSec, hz, mode), samples)
}

/** Test-only. */
export function _resetAudioPeaksCacheForTests(): void {
    peaks.reset()
}

/** Test-only: seed a source's peaks, then notify. */
export function _seedAudioPeaksForTests(path: string, bins: number, samples: number[]): void {
    peaks.seed(`${path}|${bins}`, samples)
}
