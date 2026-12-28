// Record Mode is hidden while under test, and runs only on the
// Mac: Voice Notes records with it, and nothing else starts a take. No takes in
// Open Recent. A take still replays when its .mgr opens (Finder), and one a
// crash cut short is still finished at the next launch. Showing Record Mode is
// this one line.

import { registerSuiteGlobal } from "../utils"

export const RECORD_MODE_HIDDEN = true

/** Whether a customer's Mac records the board while Voice Notes is open. Off:
 *  nothing is written to the recordings folder, no Saved talks in Settings, no
 *  replay, and the panel's first words speak of no recording. A note is the
 *  same either way. The site's texts go with it: the Handbook's
 *  talk-to-your-agent page and the privacy page. */
const CUSTOMERS_TALKS_RECORDED = false

let hidden = RECORD_MODE_HIDDEN
let customersRecord: boolean = CUSTOMERS_TALKS_RECORDED

/** The recorder runs here: in a dev build, while Record Mode is hidden on the
 *  Mac only; in a customer's on the Mac, for Voice Notes, where switched on. */
export function recordModeRuns(): boolean {
    if (typeof magerie === "undefined" || !magerie.record) return false
    if (!hidden) return magerie.isDevBuild
    return magerie.platform === "macos" && (magerie.isDevBuild || customersRecord)
}

/** Whether Open Recent lists `path`: a take is left out while hidden. */
export function recentListed(path: string): boolean {
    return !hidden || !/\.mgr$/i.test(path)
}

/** Tests pin both states. The suite starts each suite shown, so Record
 *  Mode's own suites run on Windows too (js/tests/framework/suite-globals.ts);
 *  `record-hidden.test.tsx` pins the hidden app. */
export function _setRecordModeHiddenForTests(value: boolean): void {
    hidden = value
}

/** Tests: a customer's build that records talks, or does not. */
export function _setCustomersTalksRecordedForTests(value: boolean): void {
    customersRecord = value
}

registerSuiteGlobal("customers' talks recorded", {
    capture: () => customersRecord,
    restore: value => { customersRecord = value },
})

registerSuiteGlobal("record mode hidden", {
    capture: () => hidden,
    restore: value => { hidden = value },
})
