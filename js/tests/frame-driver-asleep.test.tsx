// Frames only for drawing (src/core/runtime/MainLoop.h): with no vsync (the
// display asleep, the window hidden), a dirty frame is still drawn.
//
// Agents drive Magerie while the display sleeps (overnight work, MCP
// screenshots, layout-dependent reads). Batch 35 (2026-10-11): with dirty
// frames waiting for a vsync that never came, a color changed in a timer was
// never drawn while the display slept, and a readonly field never laid out.
// The timer clock now draws a dirty frame (Update + Render) at most every
// 100 ms (kTimerRenderSec in MetalView.mm, kNoVsyncDrawInterval in
// WindowsFrameLoop.cpp), keeps paced Updates at 60 Hz, and
// draws nothing when nothing is dirty.
//
// Vsync suppression stands in for a source that delivers nothing (a hidden
// window). A sleeping display is no vsync too (2026-10-11, one rule with
// Windows): the screens-sleep signal stops the link, so main is not woken for
// frames nobody sees, and the wake signal starts it again. The last case
// drives that on a live link with the platform's own signals, with the
// watchdog held off so the signals alone are proven.

import React, { useState } from "react"
import { View } from "magerie-react"
import { describeIf, test, expect, skip, mountTestHarness, flushAll, wallSleep, missing } from "./framework"

const hooksPresent = typeof magerie !== "undefined" &&
    typeof magerie._frameVsyncSuppressedForTests === "function" &&
    typeof magerie._frameLoopCountsForTests === "function"

const realSetTimeout = globalThis.setTimeout
const framesRendered = () => magerie.getActivityCounters()!.framesRendered

const BOX = { position: "absolute", left: 40, top: 40, width: 80, height: 80 } as const
const BLUE = "#2040c0"
const ORANGE = "#e0a020"
let setColor: (c: string) => void = () => {}

function Box() {
    const [color, set] = useState(BLUE)
    setColor = set
    return <View><View testID="fda-box" style={{ ...BOX, backgroundColor: color }} /></View>
}

/** The box centre on screen (readPixel takes window coordinates). */
function boxPixel() {
    const r = magerie.findElementByTestId("fda-box")!.getScreenRect()
    return magerie.readPixel(Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2))
}
function boxShowsOrange(): boolean {
    const p = boxPixel()
    return !!p && p.r > 200 && p.g > 120 && p.g < 200 && p.b < 80
}

/** A pass that started with vsync suppressed (the hook governs the NEXT pass). */
async function suppressVsync(): Promise<void> {
    magerie._frameVsyncSuppressedForTests(true)
    const c = () => { const k = magerie._frameLoopCountsForTests(); return k.updates + k.services }
    const p0 = c()
    for (let i = 0; i < 50 && c() === p0; i++) await wallSleep(0)
    await wallSleep(100)   // past kVsyncGoneSec (wall time): the timer clock is in charge
}

describeIf(hooksPresent, "frame driver: with no vsync, a dirty frame is drawn on the timer clock", () => {
    test("a change made in a timer is drawn and read back; nothing is drawn once nothing is dirty", async () => {
        mountTestHarness(<Box />)
        flushAll()
        // Every drawn frame is read back (the stale-frame check), so readPixel
        // shows the frame the app drew, not one a forced render made.
        magerie.setStaleFrameCheck(true)
        magerie.forceRender()
        // Liveness: the old color is on screen, read the same way.
        const p0 = boxPixel()
        expect(!!p0 && p0.b > 150 && p0.r < 80).toBe(true)
        await suppressVsync()
        try {
            const f0 = framesRendered()
            realSetTimeout(() => { setColor(ORANGE); flushAll() }, 0)
            const t0 = Date.now()
            let drawnMs = -1
            while (Date.now() - t0 < 1500) {
                await wallSleep(20)
                if (framesRendered() > f0 && boxShowsOrange()) { drawnMs = Date.now() - t0; break }
            }
            // Drawn within a timer-clock render period or two (before: never).
            expect(drawnMs >= 0 && drawnMs < 400 ? "drawn" : `not drawn (${drawnMs} ms, frames +${framesRendered() - f0}, pixel ${JSON.stringify(boxPixel())})`).toBe("drawn")
            // Nothing dirty now: no frame is drawn while it stays so. Each timer
            // that ends a wait marks a frame dirty as it fires (App::Update does
            // for every timer): the settle and the measured wait, so two at
            // most under load (batch 35'' read 2). Drawing on regardless
            // would be about five in 500 ms.
            await wallSleep(150)
            const idle0 = framesRendered()
            await wallSleep(500)
            expect(framesRendered() - idle0).toBeLessThanOrEqual(2)
        } finally {
            magerie._frameVsyncSuppressedForTests(false)
            magerie.setStaleFrameCheck(false)
        }
    })

    test("an animation draws at most ten frames a second while paced Updates keep their rate", async () => {
        mountTestHarness(<Box />)
        flushAll()
        await suppressVsync()
        let running = true
        try {
            const f0 = framesRendered()
            const u0 = magerie._frameLoopCountsForTests().updates
            let n = 0
            const tick = () => {
                if (!running) return
                setColor(++n % 2 ? ORANGE : BLUE)
                requestAnimationFrame(tick)
            }
            requestAnimationFrame(tick)
            await wallSleep(1000)
            running = false
            const drawn = framesRendered() - f0
            const updates = magerie._frameLoopCountsForTests().updates - u0
            // Each frame drawn is a dirty frame on the timer clock: ~10 in 1 s.
            expect(drawn).toBeGreaterThan(4)
            expect(drawn).toBeLessThan(14)
            // Paced work still ticks at ~60 Hz (the rAF loop ran throughout).
            expect(updates).toBeGreaterThan(30)
            expect(n).toBeGreaterThan(30)
        } finally {
            running = false
            magerie._frameVsyncSuppressedForTests(false)
            await wallSleep(50)
        }
    })

    test("display asleep on a live link: no vsync wakes, at most ten frames a second, readback current; awake again on the wake signal", async () => {
        if (typeof magerie._simulateDisplaySleepForTests !== "function") return skip(missing("display-sleep-hook"))
        mountTestHarness(<Box />)
        flushAll()
        magerie.setStaleFrameCheck(true)
        magerie.forceRender()
        magerie._vsyncWatchdogForTests(false)
        let running = true
        const delivered = () => magerie._frameVsyncStatsForTests().delivered
        try {
            expect(magerie._simulateDisplaySleepForTests()).toBe(true)
            await wallSleep(150)
            const v0 = delivered()
            const f0 = framesRendered()
            const u0 = magerie._frameLoopCountsForTests().updates
            let n = 0
            const tick = () => {
                if (!running) return
                setColor(++n % 2 ? BLUE : ORANGE)
                requestAnimationFrame(tick)
            }
            requestAnimationFrame(tick)
            await wallSleep(1000)
            running = false
            const asleep = { vsyncs: delivered() - v0, drawn: framesRendered() - f0, updates: magerie._frameLoopCountsForTests().updates - u0 }
            // The link is stopped: no vsync at all while asleep.
            expect(asleep.vsyncs).toBe(0)
            // Dirty frames drawn on the timer clock, ten a second at most...
            expect(asleep.drawn).toBeGreaterThan(4)
            expect(asleep.drawn).toBeLessThan(14)
            // ...while paced work keeps its rate.
            expect(asleep.updates).toBeGreaterThan(30)
            // The last change is drawn and reads back.
            realSetTimeout(() => { setColor(ORANGE); flushAll() }, 0)
            const t0 = Date.now()
            let drawnMs = -1
            while (Date.now() - t0 < 1500) {
                await wallSleep(20)
                if (boxShowsOrange()) { drawnMs = Date.now() - t0; break }
            }
            expect(drawnMs >= 0 && drawnMs < 400 ? "drawn" : `not drawn (${drawnMs} ms)`).toBe("drawn")
            // Awake: vsync within a few frames of the wake signal.
            const w0 = magerie._frameVsyncStatsForTests()
            running = true
            requestAnimationFrame(tick)
            expect(magerie._simulateDisplayWakeForTests()).toBe(true)
            const t1 = Date.now()
            let backMs = -1
            while (Date.now() - t1 < 1000) {
                await wallSleep(5)
                if (delivered() - w0.delivered >= 3) { backMs = Date.now() - t1; break }
            }
            expect(backMs >= 0 && backMs < 250 ? "back" : `not back (${backMs} ms)`).toBe("back")
            expect(magerie._frameVsyncStatsForTests().watchdog).toBe(w0.watchdog)
        } finally {
            running = false
            magerie._simulateDisplayWakeForTests()
            magerie._vsyncWatchdogForTests(true)
            magerie.setStaleFrameCheck(false)
            await wallSleep(50)
        }
    })
})
