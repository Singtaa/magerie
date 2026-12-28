// Timers a test may leave pending (#897), each with its reason. Every other
// leftover is a leak the runner reports. timer-allowlist.json holds the list
// so scripts/check-timer-allowlist.mjs reads the same lines.
//
// An entry is keyed by its site: the pending callback's function name and
// the function that set the timer (the site's first frame), both of which
// the bundle keeps (js/build.js keepNames; only the line numbers need
// test.sh's map). The gate proves both are functions defined in the entry's
// file and the callback in no other file under js/src. An entry with `test`
// holds only in the test whose title ends with it.

import table from "./timer-allowlist.json"
import type { LeftTimer } from "./testBoundary"
import { firstFrame } from "./timerSites"

export interface TimerAllowance {
    /** The pending callback's function name. */
    name: string
    /** The functions that set it: its site's first frame. */
    madeIn: string[]
    /** Its source file, from the repo root. */
    file: string
    /** Only in this test (the end of its full title); in every test when absent. */
    test?: string
    /** Why the timer may outlive its test. */
    reason: string
}

export const timerAllowances: readonly TimerAllowance[] = (table as { entries: TimerAllowance[] }).entries

/** The function a site's first frame is in ("" for an anonymous one):
 *  "defaultScheduler (bundle.js:1:2) < ..." gives "defaultScheduler". */
export function siteFunction(site: string): string {
    const m = /^([^\s()<>]+) \(/.exec(firstFrame(site))
    return m ? m[1] : ""
}

/** The entry that lets `timer` outlive the test `testTitle`, else null. */
export function allowedTimer(testTitle: string, timer: Pick<LeftTimer, "name" | "site">, entries: readonly TimerAllowance[] = timerAllowances): TimerAllowance | null {
    const madeIn = siteFunction(timer.site)
    return entries.find(e => e.name === timer.name && e.madeIn.includes(madeIn) && (e.test === undefined || testTitle.endsWith(e.test))) ?? null
}
