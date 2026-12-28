import { RefireSchedule, REFIRE_GRID_HZ } from "./RefireSchedule"
import type { RouteBHorizon } from "./types"
import { STROKE_ROUTE_B_DEFAULT } from "../strokeEngineDefault"
import { registerSuiteGlobal } from "../../utils"

/** L: how long the input may go silent before the watermark follows the frame
 *  clock instead of the newest sample (two grid periods, 33.3 ms). Input
 *  delivered within L minus one frame commits the same stream on every
 *  display. A display slower than L (30 Hz: a frame alone is 33.3 ms) keeps
 *  the guarantee only for input on time and without pauses. */
const ROUTE_B_WATERMARK_LAG_MS = (2 * 1000) / REFIRE_GRID_HZ

let enabled = STROKE_ROUTE_B_DEFAULT

/** Route B (#770) for strokes begun from now on. On by default
 *  (../strokeEngineDefault.ts); the coordinator reads it once per beginStroke. */
export function setStrokeRouteB(on: boolean): void {
    enabled = on
}

registerSuiteGlobal("stroke route B", {
    capture: () => enabled,
    restore: startup => { enabled = startup },
})

export function isStrokeRouteB(): boolean {
    return enabled
}

/**
 * One stroke's route B timing state: its schedule (births, grid evaluations,
 * release slices), the input watermark, and the pause barrier. The coordinator
 * owns the geometry and the dabs; this owns WHEN things run.
 *
 * The watermark W is the newest sample's time while samples arrive; once none
 * has arrived for L, it follows the frame clock minus L, so a pause still
 * converges the tail. A sample is late only when it was taken before the
 * horizon a frame already ran (every grid instant at or before that horizon
 * has been evaluated without it); it is born at W (late input stays
 * deterministic, just not exact). A sample that only waited for a slow frame
 * is not late: nothing at or after its time has run, so it is born at its own
 * time, never before the newest sample's (a timestamp that runs backwards or
 * repeats is born at the newest, so births stay in input order).
 *
 * Births are complete only strictly below the start of the oldest Catmull-Rom
 * segment still waiting for its trailing neighbour, so that start caps what a
 * frame may run. The PAUSE BARRIER lifts the cap when the input goes quiet:
 * once the next sample is L or more after the pending segment's end (or W has
 * passed that end plus L), the coordinator renders the pending segment with
 * the lift's endpoint clamp, and the paused point is re-timed to the next
 * sample's time, so the resumption segment's dabs are born when the pen moves
 * again and never land below a grid tick a display already ran. It is defined
 * by the input alone, so both paths to it commit the same stream.
 */
export class RouteBStroke<P> {
    readonly schedule: RefireSchedule<P>
    /** The newest sample's (re-timed) time. */
    private newestMs: number
    /** The stroke clock when that sample was received. */
    private receivedMs: number
    /** How far frames have run (`ran`): every key below it has run, and every
     *  grid instant at or before it has been evaluated. */
    private executedMs: number
    /** The pending segment was rendered by the pause barrier, and no sample
     *  has come since: no cap, and the next sample re-times the paused point. */
    private paused = false
    /** The pause barrier rendered a real segment, so the coordinator's next
     *  live render (the same segment, reached by the window shift) is skipped,
     *  and so is the lift's flush if no sample comes. */
    private skipRender = false

    constructor(t0: number) {
        this.schedule = new RefireSchedule<P>(t0)
        this.newestMs = t0
        this.receivedMs = t0
        this.executedMs = t0
    }

    /** No sample for L: the watermark follows the frame clock. */
    private quiet(nowMs: number): boolean {
        return nowMs - this.receivedMs >= ROUTE_B_WATERMARK_LAG_MS
    }

    private watermark(nowMs: number): number {
        return this.quiet(nowMs) ? Math.max(this.newestMs, nowMs - ROUTE_B_WATERMARK_LAG_MS) : this.newestMs
    }

    /** A sample's birth time (ms): its sample time (`sampleTime`, seconds on
     *  the stroke clock; the clock when it has none), or W when it is late
     *  (taken before the horizon frames already ran). */
    sampleBorn(sampleTime: number | undefined, nowMs: number): number {
        const b = sampleTime !== undefined && Number.isFinite(sampleTime) ? sampleTime * 1000 : nowMs
        const born = b < this.executedMs ? this.watermark(nowMs) : Math.max(b, this.newestMs)
        this.newestMs = born
        this.receivedMs = nowMs
        return born
    }

    /** The pause barrier is due for a pending segment ending at `pendingEndMs`:
     *  the next sample (born at `bornMs`) is L or more after it. */
    pauseDueBySample(pendingEndMs: number, bornMs: number): boolean {
        return !this.paused && bornMs >= pendingEndMs + ROUTE_B_WATERMARK_LAG_MS
    }

    /** The pause barrier is due on the frame clock: the input is quiet and W
     *  has reached the pending segment's end plus L. */
    pauseDueByClock(pendingEndMs: number, nowMs: number): boolean {
        return !this.paused && this.quiet(nowMs)
            && nowMs - ROUTE_B_WATERMARK_LAG_MS >= pendingEndMs + ROUTE_B_WATERMARK_LAG_MS
    }

    /** The coordinator ran the pause barrier; `rendered` = it rendered a real
     *  segment (the stroke had at least two points). */
    markPaused(rendered: boolean): void {
        this.paused = true
        this.skipRender = rendered
    }

    /** A sample arrived after the pause barrier: true once, telling the
     *  coordinator to re-time the paused point to the sample's time. */
    takeResume(): boolean {
        const p = this.paused
        this.paused = false
        return p
    }

    /** True once if the next live render is the segment the pause barrier
     *  already drew. */
    takeSkipRender(): boolean {
        const s = this.skipRender
        this.skipRender = false
        return s
    }

    /** The lift's flush is skipped when the pending segment was already drawn
     *  by the pause barrier. */
    get pendingRendered(): boolean {
        return this.skipRender
    }

    /** A frame ran every event up to `limit` (its `horizon`). */
    ran(limit: number): void {
        if (limit > this.executedMs) this.executedMs = limit
    }

    /** How far a frame at `nowMs` may run: min(now, W), capped strictly below
     *  `capMs` (the oldest unrendered segment's start) unless the pause barrier
     *  lifted the cap. */
    horizon(nowMs: number, capMs: number): RouteBHorizon {
        const limit = Math.min(nowMs, this.watermark(nowMs))
        if (!this.paused && capMs <= limit) return { limit: capMs, inclusive: false }
        return { limit, inclusive: true }
    }
}
