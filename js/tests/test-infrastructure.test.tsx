// Tests for the test infrastructure improvements (autonomy audit items 1, 3, 4, 5, 6)
// Verifies: getVisibility, per-test timeout, getTextReadability, getScrollState, expectResolved

import { View, Text, ScrollView } from "magerie-react"
import { describe, describeIf, test, expect, beforeEach, afterEach, getTests, raceTestTimeout, stubNative, runSuiteResults, skip, missing, optIn, progress } from "./framework"
import type { TestResult } from "./framework"
import { isWindowsPlatform } from "../src/utils"
import {
    mountTestHarness, getVisibility, getTextReadability, getScrollState,
    expectResolved, getElement, flushAll, scroll, elementExists, getRect,
} from "./framework"

// Item 1: getVisibility

describe("getVisibility", () => {
    test("visible element returns visible: true with no reasons", () => {
        mountTestHarness(
            <View testID="box" style={{
                width: 100, height: 100,
                backgroundColor: "#ff0000",
            }} />
        )
        const result = getVisibility("box")
        expect(result.visible).toBe(true)
        expect(result.reasons).toHaveLength(0)
        expect(result.effectiveOpacity).toBe(1)
        expect(result.isOffScreen).toBe(false)
        expect(result.isClipped).toBe(false)
        expect(result.isOccluded).toBe(false)
    })

    test("zero-size element is not visible", () => {
        mountTestHarness(
            <View testID="empty" style={{ width: 0, height: 50 }} />
        )
        const result = getVisibility("empty")
        expect(result.visible).toBe(false)
        expect(result.reasons.some((r: string) => r.includes("zero dimensions"))).toBe(true)
    })

    test("zero opacity element is not visible", () => {
        mountTestHarness(
            <View style={{ opacity: 0 }}>
                <View testID="child" style={{
                    width: 50, height: 50,
                    backgroundColor: "#00ff00",
                }} />
            </View>
        )
        const result = getVisibility("child")
        expect(result.visible).toBe(false)
        expect(result.effectiveOpacity).toBe(0)
        expect(result.reasons.some((r: string) => r.includes("opacity"))).toBe(true)
    })

    test("off-screen element is not visible", () => {
        mountTestHarness(
            <View testID="offscreen" style={{
                position: "absolute",
                left: -500, top: -500,
                width: 100, height: 100,
                backgroundColor: "#0000ff",
            }} />
        )
        const result = getVisibility("offscreen")
        expect(result.visible).toBe(false)
        expect(result.isOffScreen).toBe(true)
    })

    test("occluded element reports occluder", () => {
        mountTestHarness(
            <View style={{ width: 200, height: 200 }}>
                <View testID="behind" style={{
                    position: "absolute", left: 0, top: 0,
                    width: 100, height: 100,
                    backgroundColor: "#ff0000",
                }} />
                <View testID="front" style={{
                    position: "absolute", left: 0, top: 0,
                    width: 100, height: 100,
                    backgroundColor: "#0000ff",
                }} />
            </View>
        )
        const result = getVisibility("behind")
        expect(result.isOccluded).toBe(true)
        expect(result.occludedBy).toBe("front")
    })

    test("parent opacity multiplies through chain", () => {
        mountTestHarness(
            <View style={{ opacity: 0.5 }}>
                <View style={{ opacity: 0.5 }}>
                    <View testID="deep" style={{
                        width: 50, height: 50,
                        backgroundColor: "#ff0000",
                    }} />
                </View>
            </View>
        )
        const result = getVisibility("deep")
        expect(result.effectiveOpacity).toBeCloseTo(0.25, 1)
    })
})

// Item 3: Per-Test Timeout

describe("per-test timeout", () => {
    // This used to time `1 + 1` against the 5000 ms it was given, which could
    // never fail: a synchronous body is never raced at all, so it proved
    // neither half of the contract. The two halves, pinned separately:
    // test() keeps the option, and the runner's race uses it.
    test("test(name, { timeout }, fn) keeps the timeout on the registered case", { timeout: 5000 }, () => {
        const suite = getTests().suites.find(s => s.name === "per-test timeout")
        const cases = suite?.tests ?? []
        // Liveness: this suite is registered, with this very test in it.
        expect(cases.length >= 2).toBe(true)
        expect(cases.find(t => t.name.startsWith("test(name, { timeout }, fn)"))?.timeout).toBe(5000)
        expect(cases.find(t => t.name.startsWith("an async test that overruns"))?.timeout).toBe(undefined)
    })

    test("an async test that overruns its timeout fails, naming that timeout", async () => {
        // A body that never settles, given 50 ms. The message names the
        // timeout the race actually used, so a runner that dropped the option
        // for the 30 s default fails here on the message (after 30 s), not by
        // passing.
        let message = ""
        try {
            await raceTestTimeout(new Promise<void>(() => { /* never settles */ }), 50, "overrun")
        } catch (e) {
            message = e instanceof Error ? e.message : String(e)
        }
        expect(message).toContain("timed out after 50ms")
    })

    test("an async test that settles inside its timeout passes through", async () => {
        let ran = false
        await raceTestTimeout(Promise.resolve().then(() => { ran = true }), 50, "settles")
        expect(ran).toBe(true)
    })

    test("a race the test wins leaves no timer behind", async () => {
        // A dead timeout timer still fires later, and every timer that fires
        // marks a frame dirty: one per async test, so an idle-measuring test
        // later in a full run drew a frame nobody asked for (frame-driver-asleep,
        // tree f, 2026-10-11).
        const wakes = () => (magerie.getActivityCounters?.()?.pendingTimers ?? []).filter(t => t.name === "wake").length
        // The runner arms this test's own timeout after the body's first await
        // (it races the promise the body returns), so count from after one.
        await Promise.resolve()
        const before = wakes()
        let ran = false
        await raceTestTimeout(Promise.resolve().then(() => { ran = true }), 60000, "settles")
        // Liveness: the race ran and the body won it.
        expect(ran).toBe(true)
        expect(wakes()).toBe(before)
    })
})

// mustRun (#934)

describe("mustRun", () => {
    // Two halves, as for the timeout: test() keeps the option, and every way
    // out of the runner's per-test loop copies it onto the result.
    test("test(name, { mustRun }, fn) keeps it on the registered case", { mustRun: "pins its own registration" }, () => {
        const cases = getTests().suites.find(s => s.name === "mustRun")?.tests ?? []
        expect(cases.find(t => t.name.startsWith("test(name, { mustRun }, fn)"))?.mustRun).toBe("pins its own registration")
    })

    test("each way out of the per-test loop marks the result, whatever its status", async () => {
        const why = "planted"
        const fn = () => {}
        const suite = {
            name: "inner",
            tests: [
                { name: "passes", fn, mustRun: why },
                { name: "fails", fn: () => { throw new Error("planted") }, mustRun: why },
                { name: "skips itself", fn: () => skip(progress("planted")), mustRun: why },
                { name: "skip option", fn, skip: true, mustRun: why },
                { name: "unmarked", fn },
            ],
            suites: [{ name: "setup throws", beforeEach: () => { throw new Error("planted") }, tests: [{ name: "behind it", fn, mustRun: why }] }],
        }
        // The inner FAIL lines are planted: kept off the run's log.
        const restoreLog = stubNative(console, "log", () => {})
        let results: TestResult[] = []
        try { results = await runSuiteResults(suite) } finally { restoreLog() }
        expect(results.map(r => [r.name, r.status, r.mustRun])).toEqual([
            ["passes", "passed", why],
            ["fails", "failed", why],
            ["skips itself", "skipped", why],
            ["skip option", "skipped", why],
            ["unmarked", "passed", undefined],
            ["inner > setup throws > behind it", "failed", why],
        ])
        // Liveness: the setup failure took its own exit.
        expect(results[5].error ?? "").toContain("Setup failed in beforeEach")
        // A skip records its reason's key, the one the tally and the baseline hold.
        expect(results[2].reason).toBe("progress: planted")
    })

    test("a mustRun test skipped on its own platform keeps mustRun; one in a suite gated off this platform is left out", async () => {
        const why = "planted"
        const fn = () => {}
        const suite = {
            name: "inner",
            tests: [
                { name: "own platform", fn, skip: true, mustRun: why },
                { name: "off platform", fn, skip: true, mustRun: why, offPlatform: true },
            ],
        }
        const restoreLog = stubNative(console, "log", () => {})
        let results: TestResult[] = []
        try { results = await runSuiteResults(suite) } finally { restoreLog() }
        expect(results.map(r => [r.name, r.status, r.mustRun])).toEqual([
            ["own platform", "skipped", why],
            ["off platform", "skipped", undefined],
        ])
    })

    test("describeIf marks the cases of a suite gated off this platform, and only those (#1030)", () => {
        const offHere = getTests().suites.find(s => s.name === (WINDOWS ? MAC_ONLY : WINDOWS_ONLY))?.tests ?? []
        const here = getTests().suites.find(s => s.name === (WINDOWS ? WINDOWS_ONLY : MAC_ONLY))?.tests ?? []
        expect(offHere.map(t => [t.mustRun, t.skip, t.offPlatform])).toEqual([[GATED_WHY, true, true]])
        expect(here.map(t => [t.mustRun, t.skip, t.offPlatform])).toEqual([[GATED_WHY, undefined, undefined]])
    })

    test("a skip reason's key does not move with how it is written (#922 M12)", () => {
        expect(missing("gpu", "canvas").key).toBe("missing: canvas+gpu")
        expect(missing("canvas", "gpu", "canvas").key).toBe("missing: canvas+gpu")
        const reason = optIn("MAGERIE_X", "set it to a folder")
        expect([reason.key, reason.note]).toEqual(["opt-in: MAGERIE_X", "set it to a folder"])
    })
})

// A mustRun test inside a suite gated off this platform is not applicable
// there: a Mac full lists no Windows-only mustRun test as skipped, which
// kit-verdicts refuses (#934). On its own platform the suite runs, and a
// skip there still is one (#1030). One suite per platform,
// so each platform has one off its own.
const WINDOWS = isWindowsPlatform()
const WINDOWS_ONLY = "mustRun gate: a Windows-only suite"
const MAC_ONLY = "mustRun gate: a Mac-only suite"
const GATED_WHY = "pins the platform gate's mark"
const gatedCase = (suite: string) => getTests().suites.find(s => s.name === suite)?.tests[0]
describeIf(WINDOWS, WINDOWS_ONLY, () => {
    test("runs here, unmarked", { mustRun: GATED_WHY }, () => {
        expect(gatedCase(WINDOWS_ONLY)?.offPlatform).toBe(undefined)
    })
}, { platformGated: !WINDOWS })
describeIf(!WINDOWS, MAC_ONLY, () => {
    test("runs here, unmarked", { mustRun: GATED_WHY }, () => {
        expect(gatedCase(MAC_ONLY)?.offPlatform).toBe(undefined)
    })
}, { platformGated: WINDOWS })

// stubNative: the runner takes every stub back (audit M13)

// A child suite runs after its parent's own tests, so each step is a suite.
const binding: { flavor: string; extra?: number } = { flavor: "real" }

describe("stubNative", () => {
    describe("1: from beforeEach and the body", () => {
        beforeEach(() => { stubNative(binding, "flavor", "stub") })
        // Teardown still sees it; a throw here fails the test.
        afterEach(() => { expect(binding.flavor).toBe("stub") })
        test("holds through the body", () => {
            stubNative(binding, "extra", 1)
            expect(binding.flavor).toBe("stub")
            expect(binding.extra).toBe(1)
        })
    })
    describe("2: an early restore", () => {
        test("gives the original back at once, and a second stub still goes back", () => {
            const restore = stubNative(binding, "flavor", "early")
            expect(binding.flavor).toBe("early")
            restore()
            expect(binding.flavor).toBe("real")
            stubNative(binding, "flavor", "again")
            expect(binding.flavor).toBe("again")
        })
    })
    describe("3: after those tests", () => {
        test("every stub is back, and a key the object lacked is gone", () => {
            expect(binding.flavor).toBe("real")
            expect("extra" in binding).toBe(false)
        })
    })
})

// Item 4: getTextReadability

describe("getTextReadability", () => {
    test("white text on dark background passes WCAG AA", () => {
        mountTestHarness(
            <View testID="bg" style={{ backgroundColor: "#1a1a2e", padding: 20 }}>
                <Text testID="label" style={{ color: "#ffffff", fontSize: 16 }}>
                    Readable text
                </Text>
            </View>
        )
        const result = getTextReadability("label", "bg")
        expect(result.contrastRatio).toBeGreaterThan(4.5)
        expect(result.meetsAA).toBe(true)
        expect(result.textColor).toMatchObject({ r: 255, g: 255, b: 255 })
    })

    test("low contrast text fails WCAG AA", () => {
        mountTestHarness(
            <View testID="bg" style={{ backgroundColor: "#cccccc", padding: 20 }}>
                <Text testID="label" style={{ color: "#aaaaaa", fontSize: 16 }}>
                    Hard to read
                </Text>
            </View>
        )
        const result = getTextReadability("label", "bg")
        expect(result.contrastRatio).toBeLessThan(4.5)
        expect(result.meetsAA).toBe(false)
    })

    test("large text has relaxed AA threshold", () => {
        mountTestHarness(
            <View testID="bg" style={{ backgroundColor: "#333333", padding: 20 }}>
                <Text testID="label" style={{ color: "#999999", fontSize: 24 }}>
                    Large text
                </Text>
            </View>
        )
        const result = getTextReadability("label", "bg")
        expect(result.isLargeText).toBe(true)
        // Large text AA threshold is 3:1 instead of 4.5:1
        if (result.contrastRatio >= 3.0) {
            expect(result.meetsAA).toBe(true)
        }
    })

    test("returns fontSize from element", () => {
        mountTestHarness(
            <View testID="bg" style={{ backgroundColor: "#000000" }}>
                <Text testID="label" style={{ color: "#ffffff", fontSize: 20 }}>
                    Sized text
                </Text>
            </View>
        )
        const result = getTextReadability("label", "bg")
        expect(result.fontSize).toBe(20)
    })
})

// Item 5: getScrollState

describe("getScrollState", () => {
    test("non-scrolled container returns zero offset", () => {
        mountTestHarness(
            <ScrollView
                testID="scroller"
                style={{ width: 200, height: 200 }}
                contentSize={{ width: 200, height: 800 }}
            >
                <View testID="item-1" style={{ height: 100, backgroundColor: "#ff0000" }} />
                <View testID="item-2" style={{ height: 100, backgroundColor: "#00ff00" }} />
                <View testID="item-3" style={{ height: 100, backgroundColor: "#0000ff" }} />
                <View testID="item-4" style={{ height: 100, backgroundColor: "#ffff00" }} />
            </ScrollView>
        )
        const state = getScrollState("scroller")
        expect(state.scrollOffset.y).toBe(0)
        expect(state.canScrollUp).toBe(false)
        expect(state.viewportSize.width).toBe(200)
        expect(state.viewportSize.height).toBe(200)
    })

    test("scrollProgress is zero at top", () => {
        mountTestHarness(
            <ScrollView
                testID="scroller"
                style={{ width: 200, height: 200 }}
                contentSize={{ width: 200, height: 800 }}
            >
                <View testID="item-1" style={{ height: 200, backgroundColor: "#ff0000" }} />
                <View testID="item-2" style={{ height: 200, backgroundColor: "#00ff00" }} />
                <View testID="item-3" style={{ height: 200, backgroundColor: "#0000ff" }} />
                <View testID="item-4" style={{ height: 200, backgroundColor: "#ffff00" }} />
            </ScrollView>
        )
        const state = getScrollState("scroller")
        expect(state.scrollProgress.y).toBe(0)
    })

    test("visibleChildTestIds contains elements in viewport", () => {
        mountTestHarness(
            <ScrollView
                testID="scroller"
                style={{ width: 200, height: 200 }}
                contentSize={{ width: 200, height: 800 }}
            >
                <View testID="item-1" style={{ height: 100, backgroundColor: "#ff0000" }} />
                <View testID="item-2" style={{ height: 100, backgroundColor: "#00ff00" }} />
                <View testID="item-3" style={{ height: 100, backgroundColor: "#0000ff" }} />
            </ScrollView>
        )
        const state = getScrollState("scroller")
        // First two items should be visible (100px each in 200px viewport)
        expect(state.visibleChildTestIds).toContain("item-1")
        expect(state.visibleChildTestIds).toContain("item-2")
    })
})

// Item 6: expectResolved

describe("expectResolved", () => {
    test("passes for resolved promise", async () => {
        const result = await expectResolved(Promise.resolve(42))
        expect(result).toBe(42)
    })

    test("throws for rejected promise", async () => {
        let caught = false
        try {
            await expectResolved(Promise.reject(new Error("boom")))
        } catch (e) {
            caught = true
            expect((e as Error).message).toContain("boom")
            expect((e as Error).message).toContain("Promise rejected unexpectedly")
        }
        expect(caught).toBe(true)
    })
})
