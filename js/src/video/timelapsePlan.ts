// Timelapse bake planning (#458 Phase 1) — pure helpers shared by the
// app-level bake driver (useTimelapseBake) and the node body
// (VideoTimelapseNode's derived hint). Lives in the video leaf so neither
// side drags the other's module into a cycle.
//
// Exact-duration model: the baked video is EXACTLY the picked duration
// (frame-rounded). History states are resampled onto a fixed 30fps frame
// clock — many strokes skip states, few strokes hold each state across
// frames — and the final-frame hold is carved OUT of the total (capped at
// 25% of it), so picking "3s" always yields a 3.0s video. Deriving fps from
// frames/duration with an additive hold baked a 3s pick at ~4.7s.

import type { TimelapseSource, TimelapseSourceCounts } from "./types"

export const TIMELAPSE_FPS = 30

/** O(1) mirror of `planTimelapseFrames(...).length` for UI hints: the
 *  total is duration*fps regardless of history size (hold is carved out,
 *  not added), and an hours-long duration would otherwise allocate a
 *  400k+ element array per slider tick just to read its length. */
export function planTimelapseFrameCount(
    targetDurationSec: number,
    fps: number = TIMELAPSE_FPS,
): number {
    return Math.max(1, Math.round(Math.max(0.1, targetDurationSec) * fps))
}

/** Per-frame history state indices for a timelapse bake: `frames[i]` is the
 *  history cursor to render for output frame i. Length = round(duration*fps),
 *  so duration is exact to the frame; frame 0 is state 0 (blank canvas), the
 *  drawing ramps linearly to the final state, and the trailing hold (capped
 *  at 25% of the total) repeats it. */
export function planTimelapseFrames(
    historySize: number,
    targetDurationSec: number,
    holdLastSec: number,
    fps: number = TIMELAPSE_FPS,
): number[] {
    const total = Math.max(1, Math.round(Math.max(0.1, targetDurationSec) * fps))
    const hold = Math.min(Math.max(0, Math.round(holdLastSec * fps)), Math.floor(total / 4))
    const main = Math.max(1, total - hold)
    const out: number[] = []
    for (let i = 0; i < main; i++) {
        out.push(main === 1 ? historySize : Math.round((i / (main - 1)) * historySize))
    }
    for (let i = 0; i < hold; i++) out.push(historySize)
    return out
}

// "As drawn" pacing (#554 Phase B)
// The recording's own timestamps (timelapseEventTimesMs, #554 Phase A)
// drive the frame clock: output frame i (at t = i/fps) shows the last
// event whose GAP-ADJUSTED time <= t. Inter-event pauses longer than
// `maxGapSec` are clamped to it, so thinking breaks collapse while drawing
// time replays 1:1. Unlike "fit", the duration is DERIVED from the
// recording and `holdLastSec` is ADDITIVE (there is no picked total to
// carve it out of).

/** Floor for the pause clamp: 0/negative maxGapSec would collapse ALL
 *  time into a single frame. */
const MIN_GAP_SEC = 0.1

/** True when the log carries real timing data. A pre-timestamp (v1)
 *  recording loads with all-zero stamps; As-drawn pacing must stay off
 *  for those (a sub-millisecond log is equally meaningless to pace). */
export function hasTimelapseTiming(eventTimesMs: number[]): boolean {
    return eventTimesMs.length >= 2 && eventTimesMs.some(t => t > 0)
}

/** The pause clamp in INTEGER ms. Integer math end-to-end (event stamps
 *  are integer ms from the native u32) keeps the main-run frame count
 *  exact: `0.1 * 1000` in floats is 100.0000000000000055, and that dust
 *  pushes a `ceil` over by a whole frame. */
function gapClampMs(maxGapSec: number): number {
    return Math.round(Math.max(MIN_GAP_SEC, maxGapSec) * 1000)
}

/** Gap-clamped total span in ms (the shared math under both helpers).
 *  Times are monotone non-decreasing by the native contract; a negative
 *  diff from a malformed array clamps to 0. */
function asDrawnSpanMs(eventTimesMs: number[], maxGapSec: number): number {
    const gapMs = gapClampMs(maxGapSec)
    let total = 0
    for (let i = 1; i < eventTimesMs.length; i++) {
        total += Math.min(Math.max(0, eventTimesMs[i] - eventTimesMs[i - 1]), gapMs)
    }
    return total
}

/** Main-run frame count over an integer-ms span: exact because
 *  `spanMs * fps` stays an integer (no /1000-first float dust). */
function mainFrameCount(spanMs: number, fps: number): number {
    return Math.ceil((spanMs * fps) / 1000) + 1
}

/** O(events) mirror of `planTimelapseFramesAsDrawn(...).length / fps` for
 *  UI hints — no per-frame array (an hours-long recording would allocate
 *  a 100k+ element plan per render just to read its length). */
export function planAsDrawnDurationSec(
    eventTimesMs: number[],
    maxGapSec: number,
    holdLastSec: number,
    fps: number = TIMELAPSE_FPS,
): number {
    if (eventTimesMs.length === 0) return 0
    const main = mainFrameCount(asDrawnSpanMs(eventTimesMs, maxGapSec), fps)
    const hold = Math.max(0, Math.round(holdLastSec * fps))
    return (main + hold) / fps
}

/** Per-frame EVENT indices for an As-drawn bake: `frames[i]` is the
 *  recording event to render at output frame i. The main run covers the
 *  gap-adjusted span inclusive (ceil + 1 frames, so the final event always
 *  lands even at fractional spans); hold frames repeat it. Length / fps ==
 *  `planAsDrawnDurationSec` by construction. */
export function planTimelapseFramesAsDrawn(
    eventTimesMs: number[],
    maxGapSec: number,
    holdLastSec: number,
    fps: number = TIMELAPSE_FPS,
): number[] {
    const n = eventTimesMs.length
    if (n === 0) return []
    const gapMs = gapClampMs(maxGapSec)
    const adjusted: number[] = [0]
    for (let i = 1; i < n; i++) {
        adjusted.push(adjusted[i - 1] + Math.min(Math.max(0, eventTimesMs[i] - eventTimesMs[i - 1]), gapMs))
    }
    const main = mainFrameCount(adjusted[n - 1], fps)
    const hold = Math.max(0, Math.round(holdLastSec * fps))
    const out: number[] = []
    let j = 0
    for (let i = 0; i < main; i++) {
        const tMs = (i * 1000) / fps
        while (j + 1 < n && adjusted[j + 1] <= tMs) j++
        out.push(j)
    }
    for (let i = 0; i < hold; i++) out.push(n - 1)
    return out
}

/** The bake driver and the node both decide from this, so they agree.
 *  Without a recording the undo history plays up to the CURSOR: an undone
 *  stroke is not in the piece (#845), as a recording ends on the canvas.
 *  The key carries the top entry's serial, which undo one, paint one
 *  changes while size and cursor stay the same. */
export function timelapseSource(c: TimelapseSourceCounts): TimelapseSource {
    const useRecording = c.recFrames >= 2 || (c.recFrames >= 1 && c.recStale)
    const bridge = useRecording && c.recStale
    const history = `${c.historySize}:${c.historyCursor}:${c.historyTopSerial}`
    return {
        useRecording,
        bridge,
        lastState: useRecording ? c.recFrames - 1 + (bridge ? 1 : 0) : c.historyCursor,
        key: useRecording ? `rec:${c.recFrames}:${c.recBytes}${bridge ? `:+${history}` : ""}` : history,
    }
}
