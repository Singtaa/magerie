// Env-gated per-stroke stderr diagnostics (docs/stroke-input-pipeline.md).
//
// Run the app with MAGERIE_STROKE_DIAG=1 (plain `./run.sh`, which keeps
// env + stderr) to get ONE console line per completed stroke:
//
//   [STROKE-DIAG] frames=F frameGapMax=Nms drained=D dropped=K maxQ=M
//                 ms=T evHz=H evGapMax=Nms@Sms dispGapMax=Nms mem=NMB
//
//   frames      - strokeFrame rAF ticks during the stroke.
//   frameGapMax - largest wall-clock gap between consecutive strokeFrame
//                 ticks. THE app-stall detector: a 100-240ms value is a
//                 main-thread/render stall the per-stroke fps average
//                 hides. (macOS 26.2+ discards the OS event backlog after
//                 such a stall, so it ALSO shows up as an event-timestamp
//                 void - an app stall launders into a fake "production
//                 gap". frameGapMax splits the two.)
//   drained/dropped/maxQ - sample-queue health.
//   evHz        - average device event rate over the stroke.
//   evGapMax@S  - largest gap between consecutive DEVICE timestamps, and
//                 where it occurred (ms into the stroke). @0-ish = the
//                 void was at stroke START (e.g. an idle-time stall the
//                 stroke began inside).
//   dispGapMax  - largest wall-clock gap between continueStroke arrivals.
//                 ~= evGapMax means events genuinely stopped arriving;
//                 dispGapMax >> evGapMax means they arrived in a late
//                 burst (delivery stall with timestamps intact).
//   liftForced  - present (=1) when the physical-lift poll ended the stroke
//                 because the mouse-up was queued behind a paced backlog.
//   mem         - process footprint (Activity Monitor number).
//
// Every hook is a single boolean check when the env var is unset.

import { livePointerCatchup } from "./paintLivePointer"

const enabled = typeof magerie !== "undefined" && magerie.getenv?.("MAGERIE_STROKE_DIAG") === "1"

// Main-thread stall injector (MAGERIE_STROKE_STALL_MS=N, with
// MAGERIE_STROKE_DIAG=1): reproduces paced replay on demand. One stall per
// stroke, ~500ms in, capped at 2000ms. With the catch-up working the stroke
// stays glued to the pointer and the diag line shows synth>0 + staleDrop>0.
const stallMs = enabled
    ? Math.min(2000, parseInt(magerie.getenv?.("MAGERIE_STROKE_STALL_MS") || "0", 10) || 0)
    : 0
let stalledThisStroke = false

let frames = 0
let frameGapMaxMs = 0
let lastFrameAt = 0
let drained = 0
let dropped = 0
let maxQ = 0
let t0 = 0
let evFirst = 0
let evLast = 0
let evCount = 0
let evGapMaxMs = 0
let evGapAtMs = 0
let dispGapMaxMs = 0
let lastDispAt = 0

export const strokeDiag = {
    begin(): void {
        if (!enabled) return
        frames = 0; frameGapMaxMs = 0; lastFrameAt = 0
        drained = 0; dropped = 0; maxQ = 0; t0 = Date.now()
        evFirst = 0; evLast = 0; evCount = 0; evGapMaxMs = 0; evGapAtMs = 0
        dispGapMaxMs = 0; lastDispAt = 0
        stalledThisStroke = false
    },
    /** Called per pointer sample with the raw event timestamp (seconds). */
    sample(ts?: number): void {
        if (!enabled) return
        const now = Date.now()
        if (lastDispAt > 0) {
            const dgap = now - lastDispAt
            if (dgap > dispGapMaxMs) dispGapMaxMs = dgap
        }
        lastDispAt = now
        if (!ts) return
        if (evCount > 0) {
            const gap = (ts - evLast) * 1000
            if (gap > evGapMaxMs) { evGapMaxMs = gap; evGapAtMs = now - t0 }
        } else {
            evFirst = ts
        }
        evLast = ts
        evCount++
    },
    /** Called once per strokeFrame tick with the queue length about to drain. */
    frame(queueLen: number): void {
        if (!enabled) return
        if (stallMs > 0 && !stalledThisStroke && Date.now() - t0 > 500) {
            stalledThisStroke = true
            const until = Date.now() + stallMs
            while (Date.now() < until) { /* deliberate main-thread stall */ }
        }
        const now = Date.now()
        if (lastFrameAt > 0) {
            const fgap = now - lastFrameAt
            if (fgap > frameGapMaxMs) frameGapMaxMs = fgap
        }
        lastFrameAt = now
        frames++
        if (queueLen > maxQ) maxQ = queueLen
    },
    /** Called by the drain helper with the batch it consumed (or dropped). */
    drain(count: number, wasDropped: boolean): void {
        if (!enabled) return
        if (wasDropped) dropped += count
        else drained += count
    },
    end(): void {
        if (!enabled) return
        const evSpanMs = (evLast - evFirst) * 1000
        const evHz = evCount > 1 && evSpanMs > 0 ? Math.round((evCount - 1) / (evSpanMs / 1000)) : 0
        const memMB = Math.round((magerie.getMemoryFootprint?.() ?? 0) / 1048576)
        console.log(`[STROKE-DIAG] frames=${frames} frameGapMax=${Math.round(frameGapMaxMs)}ms drained=${drained}`
            + ` dropped=${dropped} maxQ=${maxQ} ms=${Date.now() - t0} evHz=${evHz}`
            + ` evGapMax=${Math.round(evGapMaxMs)}ms@${Math.round(evGapAtMs)}ms`
            + ` dispGapMax=${Math.round(dispGapMaxMs)}ms synth=${livePointerCatchup.synthesizedCount()}`
            + ` staleDrop=${livePointerCatchup.droppedStaleCount()}`
            + `${livePointerCatchup.liftWasForced() ? " liftForced=1" : ""}`
            + `${stalledThisStroke ? ` stall=${stallMs}ms` : ""} mem=${memMB}MB`)
    },
}
