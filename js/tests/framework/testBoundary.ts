// testBoundary.ts: what the runner checks between one test and the next (#897).
//
// Every JS timer runs on one clock (JSRuntime::_currentTime), moved by
// App::Update and by every magerie.advanceTime / advanceFrames / waitFor. A
// test that ends with a loop still parked on a timer keeps moving that clock
// during later tests, and their setTimeout waits end early: on Windows a 3 s
// grace ran out in 25 ms of wall time (timeline-time-driven-drop, shard 4/4).
// Putting the clock back afterwards is too late, since the damage is done
// while it moves, and it would delay every timer still due. So the boundary
// stops the mover instead: the timers the test left pending.
//
// setTimeout, setInterval and setRealTimeout draw their ids from one counter
// (JSRuntime::_nextTimerId), so "made by this test" is an id above the
// counter at its start. Timers made at module load, or by an earlier test,
// are not this test's.
//
// Report only for now: the runner lists what each test
// left and clears nothing. Clearing comes once each leaker the report names
// is fixed or reset by its own suite. Each timer carries where it was made
// (timerSites.ts), and the summary counts the leftovers by that site.

import { unstable_ImmediatePriority, unstable_scheduleCallback } from "scheduler"
import { firstFrame, fireTimeoutsMadeAt, keepSites, realClearTimeout, realSetTimeout, siteOf } from "./timerSites"

export interface LeftTimer {
    id: number
    /** The callback's function name, "(anonymous)" for an arrow. */
    name: string
    dueInMs: number
    interval: boolean
    /** The frames of the call that made it (timerSites.ts), "" when unknown. */
    site: string
}

export interface LeftoverReport {
    test: string
    timers: LeftTimer[]
}

/** The timer counter now: a timer made later has a larger id. Also keeps
 *  only the pending timers' sites. */
export function timerMark(): number {
    const id = realSetTimeout(() => {}, 0)
    realClearTimeout(id)
    keepSites(pendingTimerIds())
    return id
}

function pendingTimerIds(): number[] {
    const counters = typeof magerie !== "undefined" ? magerie.getActivityCounters() : null
    return counters ? counters.pendingTimers.map((t) => t.id) : []
}

// React's scheduler has no MessageChannel here, so it ticks on setTimeout(0),
// and the harness's unmount at a test's end queues one such tick: the
// runner's own leftover, which waits on nothing. Its frame is learned once,
// here, by asking the scheduler for a callback while its queue is empty (a
// harness has not mounted yet), so the drain below fires that tick and no
// one else's timer. "" when the scheduler made no new tick: nothing drains.
const schedulerFrame = (() => {
    const before = new Set(pendingTimerIds())
    unstable_scheduleCallback(unstable_ImmediatePriority, () => {})
    const tick = pendingTimerIds().find((id) => !before.has(id))
    return tick === undefined ? "" : firstFrame(siteOf(tick))
})()

/** The frame React's scheduler sets its tick at ("" if it was not learned). */
export function schedulerTickFrame(): string {
    return schedulerFrame
}

/** Run the scheduler's pending tick now (after the harness is released), so
 *  its queue's last pass is not left for the next test. A tick that finds
 *  more work queued sets the next one, so it runs until none is left (at
 *  most `passes`). Returns how many ran. */
export function drainSchedulerTick(passes = 16): number {
    if (!schedulerFrame) return 0
    let ran = 0
    for (let i = 0; i < passes; i++) {
        const fired = fireTimeoutsMadeAt(schedulerFrame, pendingTimerIds())
        if (fired === 0) break
        ran += fired
    }
    return ran
}

/** The timers made after `mark` that are still pending. */
export function timersLeftSince(mark: number): LeftTimer[] {
    const counters = typeof magerie !== "undefined" ? magerie.getActivityCounters() : null
    if (!counters) return []
    return counters.pendingTimers
        .filter((t) => t.id > mark)
        .map((t) => ({ id: t.id, name: t.name || "(anonymous)", dueInMs: Math.round(t.dueInMs), interval: t.interval, site: siteOf(t.id) }))
}

/** Why a test that left timers pending fails (#897): each one, its name, when
 *  it was due and where it was made, and the two ways out. */
export function leftoverFailure(timers: readonly LeftTimer[]): string {
    const each = timers.map((t) => `${t.name}${t.interval ? " (interval)" : ""} in ${t.dueInMs} ms, made at ${t.site || "(no site)"}`)
    return `left ${timers.length} timer(s) pending at its end (#897): ${each.join("; ")}. Clear each before the test ends (or dispose what owns it), or list a deliberate one in js/tests/framework/timer-allowlist.json with its reason.`
}

/** One line per test that left timers (the `limit` worst), then one per
 *  site they were made at (the `siteLimit` commonest), for the run's
 *  summary. A site row reads "  made at <frames>: N timer(s) in M test(s)". */
export function summarizeLeftovers(reports: LeftoverReport[], limit = 10, siteLimit = 25): string[] {
    if (reports.length === 0) return []
    const total = reports.reduce((n, r) => n + r.timers.length, 0)
    const lines = [`Timers left pending at a test's end (#897, each failed its test): ${reports.length} test(s), ${total} timer(s)`]
    const worst = [...reports].sort((a, b) => b.timers.length - a.timers.length).slice(0, limit)
    for (const r of worst) {
        const names = r.timers.map((t) => `${t.name}${t.interval ? " (interval)" : ""} in ${t.dueInMs} ms`)
        lines.push(`  ${r.test}: ${names.join(", ")}`)
    }
    const bySite = new Map<string, { timers: number, tests: Set<string> }>()
    for (const r of reports) {
        for (const t of r.timers) {
            const key = t.site || "(no site)"
            const entry = bySite.get(key) ?? { timers: 0, tests: new Set<string>() }
            entry.timers++
            entry.tests.add(r.test)
            bySite.set(key, entry)
        }
    }
    const common = [...bySite.entries()].sort((a, b) => b[1].timers - a[1].timers).slice(0, siteLimit)
    for (const [site, e] of common) lines.push(`  made at ${site}: ${e.timers} timer(s) in ${e.tests.size} test(s)`)
    return lines
}
