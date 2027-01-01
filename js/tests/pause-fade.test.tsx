// The reading of a pause's fade (pause-fade.ts) on sound that was recorded:
// win32-video-output's own fades of 30 Dec 2026, on a Windows 10 PC where
// every loop join was a gap with a click (#1536) and on a Windows 11 PC where
// the join is right. The Windows sweeps judge a join with the same functions,
// and only run on Windows; this runs everywhere.
//
// fixtures/video/pause-fades.json, for each PC: `tone`, a pause before the
// join; `resume`, the first wrap after a resume, the join in its lead-in;
// `late`, a pause 12 ms before the wrap, whose sound begins after the join.

import { describe, test, expect, repoPath } from "./framework"
import { PAUSE_BAR, QUIET_BAR_MS, pauseStep, quietMs, readPause, toneOf, type PauseFade } from "./pause-fade"

type Recorded = Record<"windows10" | "windows11", Record<"tone" | "resume" | "late", PauseFade>>

function recorded(): Recorded {
    const file = magerie.fs.readFile(repoPath("js/tests/fixtures/video/pause-fades.json"))
    if (!file.ok) throw new Error(`pause-fades.json: ${file.error.message}`)
    return JSON.parse(file.value) as Recorded
}

describe("reading a pause's fade: a bad loop join is not measured against itself (#1536)", () => {
    test("Windows 10's join, a gap with a click, reads bad", () => {
        const { tone, resume } = recorded().windows10
        const own = toneOf(tone)
        const step = pauseStep(resume, own)
        const quiet = quietMs(resume, own)
        expect(`click: ${step > 5 * PAUSE_BAR} (${step.toFixed(1)}x)`).toBe(`click: true (${step.toFixed(1)}x)`)
        expect(`gap: ${quiet > 5 * QUIET_BAR_MS} (${quiet.toFixed(1)} ms)`).toBe(`gap: true (${quiet.toFixed(1)} ms)`)
        expect(readPause(resume, own).bad).toBe(true)
        // What passed it: the join as the measure of itself.
        expect(pauseStep(resume, toneOf(resume)) < PAUSE_BAR).toBe(true)
    })

    test("a fade that is all silence reads bad: it has no step, but the tone is gone", () => {
        const { tone, late } = recorded().windows10
        const own = toneOf(tone)
        expect(pauseStep(late, own) < PAUSE_BAR).toBe(true)
        expect(quietMs(late, own) > 5 * QUIET_BAR_MS).toBe(true)
        expect(readPause(late, own).bad).toBe(true)
    })

    test("Windows 11's join, and the tone around it, read clean", () => {
        const { tone, resume, late } = recorded().windows11
        const own = toneOf(tone)
        expect(own.peak > 0.1).toBe(true)
        for (const fade of [tone, resume, late]) {
            const read = readPause(fade, own)
            expect(`${read.text}: bad ${read.bad}`).toBe(`${read.text}: bad false`)
        }
    })
})
