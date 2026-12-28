// The runner's test boundary (#897): after each test it lists the timers that
// test made and left pending. A loop parked on one keeps moving the shared
// timer clock during later tests (a 3 s grace ran out in 25 ms on Windows),
// so the list names the leaker at its source. These pin what the list holds.

import React, { useEffect } from "react"
import { View } from "magerie-react"
import { describe, test, expect, skip, timerMark, timersLeftSince, summarizeLeftovers, leftoverFailure, missing, mountTestHarness, elementExists, schedulerTickFrame, allowedTimer, timerAllowances } from "./framework"
import type { TimerAllowance } from "./framework"
import { siteOf } from "./framework/timerSites"

const COUNTERS = typeof magerie !== "undefined" && magerie.getActivityCounters() !== null

describe("test boundary: the timers a test left pending", () => {
    test("a timeout made after the mark is listed, by name, until it is cleared", () => {
        if (!COUNTERS) return skip(missing("activity-counters"))
        const mark = timerMark()
        function parkedWake(): void { /* never runs */ }
        const id = setTimeout(parkedWake, 60000)
        const listed = timersLeftSince(mark).find((t) => t.id === id)
        expect(listed?.name).toBe("parkedWake")
        expect(listed?.interval).toBe(false)
        expect(listed !== undefined && listed.dueInMs > 59000).toBe(true)
        clearTimeout(id)
        expect(timersLeftSince(mark).some((t) => t.id === id)).toBe(false)
    })

    test("a timer made before the mark is not this test's", () => {
        if (!COUNTERS) return skip(missing("activity-counters"))
        const early = setTimeout(() => {}, 60000)
        const mark = timerMark()
        const late = setTimeout(() => {}, 60000)
        const ids = timersLeftSince(mark).map((t) => t.id)
        expect(ids.includes(late)).toBe(true)
        expect(ids.includes(early)).toBe(false)
        clearTimeout(early)
        clearTimeout(late)
    })

    test("an interval and a real-time timeout are listed too", () => {
        if (!COUNTERS) return skip(missing("activity-counters"))
        const mark = timerMark()
        const every = setInterval(() => {}, 50000)
        const real = magerie.setRealTimeout(() => {}, 50000)
        const left = timersLeftSince(mark)
        expect(left.find((t) => t.id === every)?.interval).toBe(true)
        expect(left.some((t) => t.id === real)).toBe(true)
        clearInterval(every)
        magerie.clearRealTimeout(real)
        expect(timersLeftSince(mark).length).toBe(0)
    })

    test("a timer carries the frames of the call that made it; a real-time one has none", () => {
        if (!COUNTERS) return skip(missing("activity-counters"))
        const mark = timerMark()
        function makeParked(): number { return setTimeout(() => {}, 60000) }
        const id = makeParked()
        const real = magerie.setRealTimeout(() => {}, 60000)
        const left = timersLeftSince(mark)
        const site = left.find((t) => t.id === id)?.site ?? ""
        const realSite = left.find((t) => t.id === real)?.site
        clearTimeout(id)
        magerie.clearRealTimeout(real)
        // Bundle frames, "<name> (<file>.js:<line>:<col>)", up to three.
        const frames = site.split(" < ")
        expect(`site: ${frames.length} frame(s), each placed: ${frames.every((f) => /\.js:\d+:\d+\)?$/.test(f))} (${site})`)
            .toBe(`site: ${Math.min(3, frames.length)} frame(s), each placed: true (${site})`)
        expect(site.length > 0).toBe(true)
        expect(realSite).toBe("")
    })

    // #1321: a record kept per timer until the next test grew a long test's
    // heap (5 MB in a 30 s slider drag, about two timers a move) and so every
    // GC pause and heap figure measured in it.
    test("a timer's record goes when it fires or is cleared; a pending one keeps its site", async () => {
        const fired: number[] = []
        await new Promise<void>((resolve) => {
            let left = 200
            for (let i = 0; i < 200; i++) fired.push(setTimeout(() => { if (--left === 0) resolve() }, 0))
        })
        const cleared: number[] = []
        for (let i = 0; i < 200; i++) {
            const id = setTimeout(() => {}, 60000)
            cleared.push(id)
            clearTimeout(id)
        }
        let ticks = 0
        const every = setInterval(() => { ticks++ }, 1)
        await new Promise<void>((resolve) => { const check = setInterval(() => { if (ticks >= 3) { clearInterval(check); resolve() } }, 1) })
        const intervalSiteWhileRunning = siteOf(every)
        clearInterval(every)
        function stillPending(): void { /* never runs */ }
        const pending = setTimeout(stillPending, 60000)
        const kept = (ids: number[]) => ids.filter((id) => siteOf(id) !== "").length
        const seen = `fired ${kept(fired)} of 200, cleared ${kept(cleared)} of 200, interval while running ${intervalSiteWhileRunning !== ""}, after clear ${siteOf(every) !== ""}, pending ${siteOf(pending) !== ""}`
        clearTimeout(pending)
        expect(seen).toBe("fired 0 of 200, cleared 0 of 200, interval while running true, after clear false, pending true")
    })

    test("the summary names the tests that left the most, worst first, then the commonest sites", () => {
        const lines = summarizeLeftovers([
            { test: "one", timers: [{ id: 1, name: "a", dueInMs: 5, interval: false, site: "x (b.js:1:2)" }] },
            { test: "two", timers: [{ id: 2, name: "b", dueInMs: 10, interval: true, site: "x (b.js:1:2)" }, { id: 3, name: "(anonymous)", dueInMs: 0, interval: false, site: "" }] },
        ])
        expect(lines[0]).toBe("Timers left pending at a test's end (#897, each failed its test): 2 test(s), 3 timer(s)")
        expect(lines[1]).toBe("  two: b (interval) in 10 ms, (anonymous) in 0 ms")
        expect(lines[2]).toBe("  one: a in 5 ms")
        expect(lines[3]).toBe("  made at x (b.js:1:2): 2 timer(s) in 2 test(s)")
        expect(lines[4]).toBe("  made at (no site): 1 timer(s) in 1 test(s)")
        expect(summarizeLeftovers([]).length).toBe(0)
    })

    test("a test that leaves a timer fails, and the reason names it, where it was made and the way out", () => {
        const reason = leftoverFailure([
            { id: 1, name: "poll", dueInMs: 250, interval: true, site: "poll (bundle.js:1:2) < start (bundle.js:3:4)" },
            { id: 2, name: "(anonymous)", dueInMs: 0, interval: false, site: "" },
        ])
        expect(reason).toBe("left 2 timer(s) pending at its end (#897): poll (interval) in 250 ms, made at poll (bundle.js:1:2) < start (bundle.js:3:4); (anonymous) in 0 ms, made at (no site). Clear each before the test ends (or dispose what owns it), or list a deliberate one in js/tests/framework/timer-allowlist.json with its reason.")
    })
})

// The runner releases each test's harness at its end (#897): a test that does
// not mount must not run beside the last test's live tree, its intervals still
// firing on the shared clock. These run in order, each later one checking what
// the first left; they fail alone, by design.
let tickerTicks = 0

function BoundaryTicker(): React.ReactElement {
    useEffect(() => {
        const every = setInterval(function boundaryTickerTick() { tickerTicks++ }, 10)
        return () => clearInterval(every)
    }, [])
    return <View testID="boundary-ticker" style={{ width: 10, height: 10 }} />
}

describe("test boundary: a test's tree goes at its end", () => {
    test("a mounted tree with an interval ticks while its test runs", () => {
        tickerTicks = 0
        mountTestHarness(<BoundaryTicker />)
        magerie.advanceTime(50)
        expect(`mounted: ${elementExists("boundary-ticker")}, ticked: ${tickerTicks > 0}`).toBe("mounted: true, ticked: true")
    })

    test("the scheduler tick that unmount queued has run before the next test starts", () => {
        if (!COUNTERS) return skip(missing("activity-counters"))
        // First, before any time passes: a tick left pending fires on the
        // next advanceTime, which the test after this one makes.
        const frame = schedulerTickFrame()
        const left = timersLeftSince(0).filter((t) => t.site.split(" < ")[0] === frame).length
        expect(`frame known: ${frame !== ""}, scheduler ticks pending: ${left}`).toBe("frame known: true, scheduler ticks pending: 0")
    })

    test("the next test starts with that tree unmounted and its interval cleared", () => {
        if (!COUNTERS) return skip(missing("activity-counters"))
        const before = tickerTicks
        magerie.advanceTime(50)
        const pending = magerie.getActivityCounters()!.pendingTimers.filter((t) => t.name === "boundaryTickerTick").length
        expect(`mounted: ${elementExists("boundary-ticker")}, ticks since: ${tickerTicks - before}, interval pending: ${pending}`)
            .toBe("mounted: false, ticks since: 0, interval pending: 0")
    })

})

describe("test boundary: the timer allowlist (timer-allowlist.json)", () => {
    const entries: TimerAllowance[] = [
        { name: "keepsTicking", madeIn: ["arm", "keepsTicking"], file: "js/src/x.ts", reason: "process-long" },
        { name: "leftOnPurpose", madeIn: ["schedule"], file: "js/src/y.ts", test: "leaves one on purpose", reason: "the next test checks it" },
    ]
    const at = (fn: string) => `${fn} (bundle.js:1:2) < caller (bundle.js:3:4)`

    test("a leftover is allowed by its callback's name and the function that set it; anything else is a leak", () => {
        expect(allowedTimer("suite > any test", { name: "keepsTicking", site: at("arm") }, entries)?.file).toBe("js/src/x.ts")
        expect(allowedTimer("suite > any test", { name: "keepsTicking", site: at("keepsTicking") }, entries)?.file).toBe("js/src/x.ts")
        expect(allowedTimer("suite > any test", { name: "keepsTicking", site: at("elsewhere") }, entries)).toBe(null)
        expect(allowedTimer("suite > any test", { name: "keepsTicking", site: "" }, entries)).toBe(null)
        expect(allowedTimer("suite > any test", { name: "(anonymous)", site: at("arm") }, entries)).toBe(null)
    })

    test("an entry with a test holds only in that test", () => {
        expect(allowedTimer("suite > leaves one on purpose", { name: "leftOnPurpose", site: at("schedule") }, entries)?.reason).toBe("the next test checks it")
        expect(allowedTimer("suite > another test", { name: "leftOnPurpose", site: at("schedule") }, entries)).toBe(null)
    })

    test("the shipped list gives every entry a source file under js/src and a reason", () => {
        const bad = timerAllowances.filter(e => !e.file.startsWith("js/src/") || e.reason.trim() === "" || e.name.trim() === "" || e.madeIn.length === 0)
        expect(bad.map(e => e.name)).toEqual([])
        expect(timerAllowances.length).toBeGreaterThan(0)
    })
})
