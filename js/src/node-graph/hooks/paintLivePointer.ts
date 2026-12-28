// Live-pointer catch-up: defeat OS-paced pointer-event replay
// (docs/stroke-input-pipeline.md).
//
// macOS 26.2+ delivers at most one mouse event per display refresh. After a
// stall it replays the backlog PACED at that cap, and since devices produce at
// about the same rate the backlog never drains: the app gets a slow-motion
// replay (up to 70% of a stroke swallowed, drawing after pen-up) while the
// cursor stays live and ahead. `magerie.window.livePointerPosition()`
// (mouseLocationOutsideOfEventStream) always knows the true pointer.
//
// - Each REAL sample is classified at arrival: one lagging far behind a live,
//   leading cursor is replay, DROPPED without refreshing the freshness clock
//   (the replay is a trickle, one stale sample per frame, so refreshing on
//   arrival would never let the staleness gate trip).
// - Once per frame (strokeFrame, after the real samples drain), if the live
//   pointer leads the last FRESH sample by more than the activation distance
//   AND nothing fresh arrived within STALE_MS, a sample is synthesized at the
//   live position (last pressure/tilt held).
//
// Inert on healthy strokes by construction: freshness allows
// STALE_CLASSIFY_PX of lag (a fast flick's sample is a frame old) and
// activation needs both gates; healthy lead is <= 18px. Pinned in
// paint-live-pointer.test.tsx.

import { livePointerDecisionSink, livePointerDecisionSource } from "../../determinism"
import type { LivePointerDecision, LivePointerSample } from "../../determinism"

/** Screen-px lead of the live pointer over the last FRESH sample before
 *  catch-up activates (healthy baseline tops out ~18px). */
export const LEAD_ACTIVATE_PX = 24
/** No FRESH sample for this long (ms) is the second activation gate. */
export const STALE_MS = 50
/** Geometric FALLBACK classifier, without timestamps/uptime clock: a real
 *  sample lagging the live pointer by more than this is replay. A frame-old
 *  sample at 4000px/s lags ~33px. Geometry can't classify a replay TAIL
 *  nearing the cursor (borderline accepts thrash the catch-up at ~15Hz),
 *  hence age first. */
export const STALE_CLASSIFY_PX = 64
/** Authoritative classifier (s): older is replay wherever it sits. Healthy
 *  dispatch ages are 1-15ms; replay ages into the hundreds. */
export const STALE_AGE_S = 0.06
/** Epoch check for the age classifier: `uptime() - ts` is a duration only
 *  on one clock. Injected input stamps its own (a take's seconds from start),
 *  so every sample would read as ancient replay and the stroke would stop
 *  where the physical cursor is parked. Real replay tops out near 1s (a
 *  1032ms queued mouse-up), so an age past this is another clock and geometry
 *  decides. Not a second staleness threshold. */
export const MAX_PLAUSIBLE_AGE_S = 10

/** Consecutive frameLift polls reading the live button UP before a
 *  force-end: debounces misreads at ~17-33ms, against an unbounded (1032ms
 *  seen) wait for the queued mouse-up. */
export const LIFT_CONFIRM_FRAMES = 2

/** A replayed stroke's decisions, in the order they were made. */
interface ReplayedDecisions {
    drops: Set<number>
    /** synth and lift, in order. */
    frames: LivePointerDecision[]
    next: number
}

interface LivePointerState {
    /** The stroke's id (its take decisions are keyed by it); "" = none. */
    strokeId: string
    /** Index of the last real sample this stroke; -1 = none yet. */
    realIndex: number
    /** Set while a replay supplies this stroke's decisions. */
    replayed: ReplayedDecisions | null
    /** window/view -> container coordinate offset from the last real event. */
    offX: number
    offY: number
    haveOffset: boolean
    lastContainerX: number
    lastContainerY: number
    lastPressure: number
    lastTiltX: number
    lastTiltY: number
    /** Wall clock of the last FRESH (non-replay) sample. */
    lastFreshAt: number
    /** True once a real sample AGREED with the live pointer (within
     *  STALE_CLASSIFY_PX). Until then no classification or synthesis: injected
     *  strokes have the physical cursor elsewhere, and a live-pointer source may
     *  be unreliable. A real stroke trusts on its first sample. */
    trusted: boolean
    /** The LEAD_ACTIVATE_PX + STALE_MS gates decide ENTERING catch-up only;
     *  engaged, synthesis follows the live pointer every frame (re-gating per
     *  sample quantized the tip into ~15Hz jumps). A fresh sample disengages. */
    engaged: boolean
    synthesized: number
    droppedStale: number
    /** The live poll has READ the button down this stroke; gates the
     *  physical-lift force-end. Injected strokes never press a physical button,
     *  and a Down replayed after the real lift ends via its own replayed Up. */
    sawButtonDown: boolean
    /** Consecutive frameLift polls reading button-up (debounce counter). */
    liftFrames: number
    /** Diag: this stroke was ended by frameLift, not a delivered Up. */
    liftForced: boolean
    /** Event time (uptime s) synthesis has painted up to; 0 = none. An older
     *  real sample lies BEHIND the tip and would hook the stroke back on itself,
     *  so it is dropped even when young enough to be fresh. */
    paintedTs: number
    /** Event time -> stroke clock (ms) for this stroke: the stroke clock at
     *  pen-down minus the Down's timestamp. null = the Down had none. */
    eventClockOffsetMs: number | null
}

const s: LivePointerState = {
    strokeId: "", realIndex: -1, replayed: null,
    offX: 0, offY: 0, haveOffset: false,
    lastContainerX: 0, lastContainerY: 0,
    lastPressure: 1, lastTiltX: 0, lastTiltY: 0,
    lastFreshAt: 0, trusted: false, engaged: false, synthesized: 0, droppedStale: 0,
    sawButtonDown: false, liftFrames: 0, liftForced: false, paintedTs: 0,
    eventClockOffsetMs: null,
}

/** While ENGAGED, any live motion above this (px) synthesizes - sub-px
 *  noise stays still, everything else tracks at frame rate. */
const CONTINUE_MIN_PX = 1.5

// Poll indirection: production reads the native live-pointer binding;
// tests inject a mock here (the native namespace object rejects property
// patching).
let poll: () => { x: number, y: number, buttons?: number } | null = () =>
    magerie.window?.livePointerPosition?.() ?? null
// Uptime indirection (same epoch as event timestamps); 0 = unavailable,
// classification falls back to geometry.
let uptime: () => number = () => magerie.systemUptime?.() ?? 0

function emit(d: LivePointerDecision): void {
    const sink = livePointerDecisionSink()
    if (sink && s.strokeId) sink(d)
}

/** Live judgement of a real sample: true = stale replay, dropped. */
function judgeStale(containerX: number, containerY: number, rawX?: number, rawY?: number, ts?: number, injected?: boolean): boolean {
    if (!injected && rawX !== undefined && rawY !== undefined) {
        s.offX = rawX - containerX
        s.offY = rawY - containerY
        s.haveOffset = true
    }
    // Trust still calibrates on live-pointer agreement (synthesis
    // must never follow an unrelated cursor - injected strokes).
    if (!injected && s.haveOffset) {
        const live = poll()
        if (live) {
            const dx = (live.x - s.offX) - containerX
            const dy = (live.y - s.offY) - containerY
            const far = dx * dx + dy * dy > STALE_CLASSIFY_PX * STALE_CLASSIFY_PX
            if (!far) s.trusted = true
            // Age first: replay carries OLD timestamps wherever its tail sits.
            // Geometry only without a timestamp/clock.
            if (s.trusted) {
                const now = ts !== undefined && ts > 0 ? uptime() : 0
                // Epoch check: a negative age, or one past MAX_PLAUSIBLE_AGE_S, is
                // not a duration; use geometry.
                const age = now > 0 ? now - (ts as number) : NaN
                const sameEpoch = age >= -1 && age <= MAX_PLAUSIBLE_AGE_S
                const behindTip = sameEpoch && s.paintedTs > 0 && (ts as number) < s.paintedTs
                const stale = sameEpoch ? age > STALE_AGE_S || behindTip : far
                if (stale) {
                    s.droppedStale++
                    return true
                }
            }
        }
    }
    return false
}

/** The live pointer's catch-up sample for this frame, if it has run ahead. */
function liveFrameSample(): LivePointerSample | null {
    if (!s.haveOffset || !s.trusted) return null
    if (Date.now() - s.lastFreshAt < STALE_MS) return null
    const live = poll()
    if (!live) return null
    const cx = live.x - s.offX
    const cy = live.y - s.offY
    const dx = cx - s.lastContainerX
    const dy = cy - s.lastContainerY
    const distSq = dx * dx + dy * dy
    // Gate ENTRY only; engaged, follow every frame.
    if (!s.engaged) {
        if (distSq < LEAD_ACTIVATE_PX * LEAD_ACTIVATE_PX) return null
        s.engaged = true
    } else if (distSq < CONTINUE_MIN_PX * CONTINUE_MIN_PX) {
        return null
    }
    s.synthesized++
    s.lastContainerX = cx
    s.lastContainerY = cy
    const now = uptime()
    if (now > 0) s.paintedTs = now
    return {
        containerX: cx, containerY: cy,
        pressure: s.lastPressure, tiltX: s.lastTiltX, tiltY: s.lastTiltY,
        ...(now > 0 ? { ts: now } : {}),
    }
}

/** The live buttons say the pen lifted and its Up has not arrived. */
function liveFrameLift(): boolean {
    const buttons = poll()?.buttons
    if (buttons === undefined) { s.liftFrames = 0; return false }
    if ((buttons & 1) !== 0) {
        s.sawButtonDown = true
        s.liftFrames = 0
        return false
    }
    if (!s.trusted || !s.sawButtonDown) return false
    s.liftFrames++
    if (s.liftFrames < LIFT_CONFIRM_FRAMES) return false
    s.liftForced = true
    return true
}

function replayedFor(strokeId: string): ReplayedDecisions | null {
    const source = livePointerDecisionSource()
    if (!source) return null
    const all = strokeId ? source(strokeId) : []
    const drops = new Set<number>()
    const frames: LivePointerDecision[] = []
    for (const d of all) {
        if ("drop" in d) drops.add(d.drop)
        else frames.push(d)
    }
    return { drops, frames, next: 0 }
}

export const livePointerCatchup = {
    /** `downTs` (seconds, event clock) and `strokeNowMs` (the stroke clock
     *  at the same moment) fix the event-to-stroke clock mapping that
     *  `sampleTime` uses for this stroke. `strokeId` keys the stroke's
     *  decisions in a take. */
    beginStroke(downTs?: number, strokeNowMs?: number, strokeId?: string): void {
        s.strokeId = strokeId ?? ""
        s.realIndex = -1
        s.replayed = replayedFor(s.strokeId)
        s.eventClockOffsetMs = downTs !== undefined && downTs > 0 && strokeNowMs !== undefined
            ? strokeNowMs - downTs * 1000 : null
        s.haveOffset = false
        s.trusted = false
        s.engaged = false
        s.synthesized = 0
        s.droppedStale = 0
        s.sawButtonDown = false
        s.liftFrames = 0
        s.liftForced = false
        s.paintedTs = 0
        s.lastFreshAt = Date.now()
    },

    /** When a sample was TAKEN, on the stroke clock (s): queued samples drain
     *  once per frame with one shared "now". undefined = unknown. */
    sampleTime(ts?: number): number | undefined {
        const off = s.eventClockOffsetMs
        return off !== null && ts !== undefined && ts > 0 ? (ts * 1000 + off) / 1000 : undefined
    },

    /** Before queueing; true = stale replay, drop it (it would re-ink the past
     *  behind the tip). `ts`: raw event timestamp (s). `injected` samples have
     *  no physical pointer behind them: never classified, never calibrate trust,
     *  always fresh. */
    realSample(containerX: number, containerY: number, pressure: number,
               tiltX: number, tiltY: number, rawX?: number, rawY?: number, ts?: number,
               injected?: boolean): boolean {
        const k = ++s.realIndex
        if (s.replayed) {
            // A replay: the take's decision, not this machine's pointer.
            if (s.replayed.drops.has(k)) {
                s.droppedStale++
                return true
            }
        } else if (judgeStale(containerX, containerY, rawX, rawY, ts, injected)) {
            emit({ stroke: s.strokeId, drop: k })
            return true
        }
        s.engaged = false   // fresh delivery resumed - event-driven again
        s.lastContainerX = containerX
        s.lastContainerY = containerY
        s.lastPressure = pressure
        s.lastTiltX = tiltX
        s.lastTiltY = tiltY
        s.lastFreshAt = Date.now()
        return false
    },

    /** Where the brush ring goes; null = at the event (right when fresh). A
     *  REPLAYED event (older than STALE_AGE_S, epoch-checked as in realSample)
     *  is where the pointer WAS, and placing the ring there retraces the path
     *  after a lift (visible at large sizes, where the ring is software-drawn);
     *  it goes to the live pointer instead. Injected input has no stale age and
     *  places the ring itself. */
    ringPosition(containerX: number, containerY: number, rawX: number, rawY: number, ts?: number): { x: number, y: number } | null {
        if (ts === undefined || !(ts > 0)) return null
        const now = uptime()
        if (!(now > 0)) return null
        const age = now - ts
        if (age > MAX_PLAUSIBLE_AGE_S || age <= STALE_AGE_S) return null
        const live = poll()
        if (!live) return null
        return { x: live.x - (rawX - containerX), y: live.y - (rawY - containerY) }
    },

    /** Called once per strokeFrame AFTER draining real samples. Returns a
     *  synthesized catch-up sample when the live pointer has run ahead of
     *  the fresh stream, else null. `nowMs`: the stroke clock this frame;
     *  the sample's `at` is the frame it was synthesized at (a replay's
     *  is the take's). */
    frameSample(nowMs: number): (LivePointerSample & { at: number }) | null {
        if (s.replayed) {
            const d = s.replayed.frames[s.replayed.next]
            if (!d || !("synth" in d) || d.after > s.realIndex) return null
            if (d.at !== undefined && nowMs < d.at) return null
            s.replayed.next++
            s.synthesized++
            s.lastContainerX = d.synth.containerX
            s.lastContainerY = d.synth.containerY
            return { ...d.synth, at: d.at ?? nowMs }
        }
        const sample = liveFrameSample()
        if (!sample) return null
        emit({ stroke: s.strokeId, after: s.realIndex, synth: { ...sample }, at: nowMs })
        return { ...sample, at: nowMs }
    },

    /** Once per strokeFrame during a stroke: true = FORCE-END now, the live
     *  button has read UP for LIFT_CONFIRM_FRAMES frames and the mouse-up event
     *  hasn't arrived. A device out-producing the display (203Hz vs 120Hz)
     *  backlogs the whole stroke under the per-frame cap and the Up queues at
     *  the tail (1032ms seen) while the catch-up paints the HOVER path. This
     *  caps the overrun at ~2 frames; the late Up finds no stroke. Gated on
     *  `trusted` and `sawButtonDown`. On healthy strokes the real Up wins. */
    frameLift(nowMs: number): boolean {
        if (s.replayed) {
            const d = s.replayed.frames[s.replayed.next]
            if (!d || !("lift" in d) || d.lift > s.realIndex) return false
            if (d.at !== undefined && nowMs < d.at) return false
            s.replayed.next++
            s.liftForced = true
            return true
        }
        if (!liveFrameLift()) return false
        emit({ stroke: s.strokeId, lift: s.realIndex, at: nowMs })
        return true
    },

    /** Synthesized-sample count for the current stroke (diag). */
    synthesizedCount(): number { return s.synthesized },
    /** Stale-replay samples dropped this stroke (diag). */
    droppedStaleCount(): number { return s.droppedStale },
    /** Diag: frameLift force-ended the current stroke. */
    liftWasForced(): boolean { return s.liftForced },

    /** Replace (or null = restore) the live-pointer source. A recorded take's
     *  samples are injected and the desk mouse belongs to whoever walked past,
     *  so a driver of injected input installs `() => null` and the feature goes
     *  inert. Tests use it to place a cursor. */
    setPointerSource(fn: (() => { x: number, y: number, buttons?: number } | null) | null): void {
        poll = fn ?? (() => magerie.window?.livePointerPosition?.() ?? null)
    },
    /** Test hook: replace (or null = restore) the uptime clock. */
    _setUptimeForTests(fn: (() => number) | null): void {
        uptime = fn ?? (() => magerie.systemUptime?.() ?? 0)
    },
}
