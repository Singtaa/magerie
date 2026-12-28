// Frames only for drawing (src/core/runtime/MainLoop.h): the view's vsync source.
//
// The Mac vsync source is a CVDisplayLink (MetalView.mm) pointed at the
// display the window is on, and re-pointed when the window moves to another
// screen. A source that never fires leaves every frame on the timer clock.
//
// This file is the startup pin: a small bundle, so the process is young when
// it runs (the full suite hid the bug behind its long load). The checks count
// vsyncs DELIVERED by the platform's source, not Updates: the timer clock
// also runs Updates, and passed for vsync before. On Windows the source is the
// frame loop's vsync clock: each of its passes counts as delivered, and its
// bind is the window's monitor (BindVsyncSource, also on WM_DISPLAYCHANGE).
//
// A sleeping Mac display delivers no vsync at all (batch 35 ran with the
// display off). A case that saw no vsync while the OS reports the display
// asleep (_displayAsleepForTests, read natively) skips by name, and the run
// counts it as skipped, never passed. Fail-closed: no vsync with the display
// awake still fails, and any vsync that does come is still asserted. Both
// platforms run dirty frames on the timer clock while the display sleeps.

import { describeIf, test, expect, skip, wallSleep, missing, platform, runState, type SkipReason } from "./framework"
import { isWindowsPlatform } from "../src/utils"

const hooksPresent = typeof magerie !== "undefined" &&
    typeof magerie._frameVsyncStatsForTests === "function" &&
    typeof magerie._frameLoopCountsForTests === "function"

/** The skip reason when no vsync came and the OS reports the display asleep, else null. */
function asleepWithoutVsync(delivered: number): SkipReason | null {
    return delivered === 0 && typeof magerie._displayAsleepForTests === "function" && magerie._displayAsleepForTests() === true
        ? runState("display asleep", "no vsync to count (the OS reports it asleep)") : null
}

/** Keep frames requested (a rAF loop) for `ms`; vsyncs delivered meanwhile. */
async function vsyncsWhileFraming(ms: number): Promise<{ delivered: number, frames: number }> {
    let running = true
    let frames = 0
    const tick = () => { if (!running) return; frames++; requestAnimationFrame(tick) }
    const v0 = magerie._frameVsyncStatsForTests().delivered
    requestAnimationFrame(tick)
    await wallSleep(ms)
    running = false
    await wallSleep(50)
    return { delivered: magerie._frameVsyncStatsForTests().delivered - v0, frames }
}

describeIf(hooksPresent, "frame driver: the view's vsync source", () => {
    test("frames requested early in the process arrive on vsync", async () => {
        const r = await vsyncsWhileFraming(500)
        expect(r.frames).toBeGreaterThan(5)
        // An asleep display gives the window no screen to bind to, either.
        const asleep = asleepWithoutVsync(r.delivered)
        if (asleep) return skip(asleep)
        // Liveness: the source was bound to the window's display.
        expect(magerie._frameVsyncStatsForTests().binds).toBeGreaterThan(0)
        // At 60 Hz or more, 500 ms is 30 vsyncs; a never-firing link is 0.
        expect(r.delivered).toBeGreaterThan(10)
    })

    test("the window moving to another screen rebinds the source, and vsyncs keep coming", async () => {
        const b0 = magerie._frameVsyncStatsForTests().binds
        if (!magerie._simulateScreenChangeForTests()) return skip(missing("screen-change-sim"))
        const b1 = magerie._frameVsyncStatsForTests().binds
        const r = await vsyncsWhileFraming(500)
        expect(r.frames).toBeGreaterThan(5)
        const asleep = asleepWithoutVsync(r.delivered)
        if (asleep) return skip(asleep)
        expect(b1).toBeGreaterThan(b0)
        expect(r.delivered).toBeGreaterThan(10)
    })

    // A stopped link's first vsync comes a refresh late, so stopping it after
    // every frame halved the frame rate of anything that asks once a refresh
    // (scrolling the board at 120 Hz drew 60). It runs on for kLinkTailSec.
    test("the source runs on for a moment after a frame, then stops", async () => {
        if (isWindowsPlatform()) return skip(platform("macos", "the Windows loop's clock is not a link that starts and stops"))
        const delivered = () => magerie._frameVsyncStatsForTests().delivered
        // Something else in the suite may want frames; take a quiet moment.
        for (let i = 0; i < 40 && magerie._frameWantsReasonForTests() !== null; i++) await wallSleep(50)
        const after: number[] = []
        for (let i = 0; i < 5; i++) {
            await wallSleep(200)
            await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
            const v0 = delivered()
            await wallSleep(80)
            after.push(delivered() - v0)
        }
        const asleep = asleepWithoutVsync(Math.max(...after))
        if (asleep) return skip(asleep)
        // 80 ms is 4 refreshes at 60 Hz, 9 at 120: stopped at once, it is 1.
        expect(Math.max(...after)).toBeGreaterThanOrEqual(4)
        // And an idle window is left alone.
        const quiet: number[] = []
        for (let i = 0; i < 5; i++) {
            await wallSleep(250)
            const v0 = delivered()
            await wallSleep(150)
            quiet.push(delivered() - v0)
        }
        expect(Math.min(...quiet)).toBeLessThanOrEqual(1)
    })

    // A link made while the display slept never fires, even once the display
    // wakes (batch 35', 2026-10-11: a process started asleep stayed on the
    // 10 Hz timer clock after the wake). The break stands in for that dead
    // link; the platform's display-wake signal must bring vsync back within a
    // few frames, with the watchdog held off, so the signal alone is proven.
    test("a source that went dead while the display slept comes back on the wake signal, with the watchdog off", async () => {
        if (typeof magerie._breakVsyncSourceForTests !== "function") return skip(missing("vsync-hook"))
        magerie._vsyncWatchdogForTests(false)
        let running = true
        const tick = () => { if (running) requestAnimationFrame(tick) }
        requestAnimationFrame(tick)
        const delivered = () => magerie._frameVsyncStatsForTests().delivered
        try {
            await wallSleep(300)
            const v0 = delivered()
            await wallSleep(200)
            const asleep = asleepWithoutVsync(delivered() - v0)
            if (asleep) return skip(asleep)
            // A pause in the frames stops the source and the next frame starts
            // it, as an idle pass under load does: a dead source stays dead
            // through that. Only a rebuild brings it back, and one from
            // outside the test (a display reconfigured, another window's view
            // bound, #1163) does that by design: such a try is retried.
            let silent = -1
            for (let tries = 1; tries <= 3; tries++) {
                expect(magerie._breakVsyncSourceForTests()).toBe(true)
                const b0 = magerie._frameVsyncStatsForTests().binds
                running = false
                await wallSleep(150)
                running = true
                requestAnimationFrame(tick)
                await wallSleep(50)
                const d1 = delivered()
                await wallSleep(400)
                silent = delivered() - d1
                if (magerie._frameVsyncStatsForTests().binds === b0) break
            }
            // Liveness: the source really went silent (one callback in flight at most).
            expect(silent).toBeLessThanOrEqual(1)
            const w0 = magerie._frameVsyncStatsForTests()
            expect(magerie._simulateDisplayWakeForTests()).toBe(true)
            // With the watchdog off nothing else rebuilds the source, so vsync
            // coming back at all, with a new bind, is the wake signal's work.
            // The deadline is generous: how fast it comes is load's, not the
            // signal's (before the fix: never).
            const t0 = Date.now()
            let ms = -1
            while (Date.now() - t0 < 5000) {
                await wallSleep(5)
                if (delivered() - w0.delivered >= 3) { ms = Date.now() - t0; break }
            }
            const w1 = magerie._frameVsyncStatsForTests()
            expect(ms >= 0 ? "back" : `not back (+${w1.delivered - w0.delivered})`).toBe("back")
            expect(w1.binds).toBeGreaterThan(w0.binds)
            expect(w1.watchdog).toBe(w0.watchdog)
        } finally {
            running = false
            magerie._vsyncWatchdogForTests(true)
            await wallSleep(50)
        }
    })

    // The backstop: a source silent while the display is awake (a missed
    // signal) is rebuilt within kVsyncDeadSec and the rebuild is REPORTED, as
    // a stall and in the watchdog count, so it can never pass quietly.
    test("a source silent while the display is awake is rebuilt by the watchdog, which reports it", async () => {
        if (typeof magerie._breakVsyncSourceForTests !== "function") return skip(missing("vsync-hook"))
        // The watchdog stands down while the display sleeps (no vsync is right
        // then), so this awake-only case cannot run asleep (batch 35'').
        if (typeof magerie._displayAsleepForTests === "function" && magerie._displayAsleepForTests() === true) {
            return skip(runState("display asleep", "the watchdog stands down by design (the OS reports it asleep)"))
        }
        let running = true
        const tick = () => { if (running) requestAnimationFrame(tick) }
        requestAnimationFrame(tick)
        const delivered = () => magerie._frameVsyncStatsForTests().delivered
        try {
            await wallSleep(300)
            const v0 = delivered()
            await wallSleep(200)
            const asleep = asleepWithoutVsync(delivered() - v0)
            if (asleep) return skip(asleep)
            // The vsync clock stalls 700 ms first, as a loaded machine's does
            // (CoreVideo's thread starved): the silence the watchdog judges
            // starts at the last vsync, not at the break, so the rebuild can
            // come well under a second after it. The watchdog's own measure
            // (the stall it reports) is what must reach kVsyncDeadSec.
            magerie._frameVsyncSuppressedForTests(true)
            try { await wallSleep(700) } finally { magerie._frameVsyncSuppressedForTests(false) }
            const w0 = magerie._frameVsyncStatsForTests()
            const s0 = magerie._frameStallsForTests().count
            expect(magerie._breakVsyncSourceForTests()).toBe(true)
            await wallSleep(50)
            const d1 = delivered()
            const t0 = Date.now()
            let ms = -1
            while (Date.now() - t0 < 3000) {
                await wallSleep(10)
                if (delivered() - d1 >= 3) { ms = Date.now() - t0; break }
            }
            const w1 = magerie._frameVsyncStatsForTests()
            expect(ms >= 0 ? "back" : "never back").toBe("back")
            expect(w1.watchdog - w0.watchdog).toBe(1)
            // Its second of silence, on its own clock (kVsyncDeadSec, 1 s).
            const stall = magerie._frameStallsForTests()
            expect(stall.count).toBeGreaterThan(s0)
            expect(String(stall.lastName)).toContain("watchdog")
            expect(stall.lastMs).toBeGreaterThanOrEqual(1000)
        } finally {
            running = false
            await wallSleep(50)
        }
    })
})
