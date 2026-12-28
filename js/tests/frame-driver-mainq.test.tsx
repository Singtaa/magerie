// Frames only for drawing (src/core/runtime/MainLoop.h): the OS's own main-thread
// queue keeps draining while frames run.
//
// AVFoundation, AppKit (and on Windows, posted window messages) deliver their
// completions through the platform's main queue, not ours, and the platform
// loop drains it between its own passes. Batch 30 (2026-10-10): with the view
// display link on the main run loop, a frame longer than two vsync periods (a
// loaded machine, a heavy graph) left the link's source ready again before the
// frame ended, and GCD's main queue never got a turn: extractAudio's
// completion waited past 15 s in a full suite run. The vsync source (a
// CVDisplayLink) now fires on CoreVideo's thread and only wakes the main run
// loop.
//
// Here frames run with work longer than two vsync periods (a rAF callback
// that busy-waits 20 ms), and a block posted from a worker thread through the
// OS queue must run within a few frames. The light-frame case is the liveness
// twin: the hook delivers at all.

import { describeIf, test, expect, skip, wallSleep, missing, runState } from "./framework"

const hooksPresent = typeof magerie !== "undefined" &&
    typeof magerie._frameLoopCountsForTests === "function" &&
    typeof magerie._postToOSMainQueueForTests === "function"

function busy(ms: number) {
    const end = Date.now() + ms
    while (Date.now() < end) { /* the frame's own work */ }
}

/** Frames (Updates) and ms until a posted block runs; frames -1 if it never did. */
async function roundTrip(timeoutMs: number): Promise<{ frames: number, ms: number }> {
    const t0 = Date.now()
    const u0 = magerie._frameLoopCountsForTests().updates
    let ranAt = -1
    let framesAt = -1
    const posted = magerie._postToOSMainQueueForTests(() => {
        ranAt = Date.now()
        framesAt = magerie._frameLoopCountsForTests().updates
    })
    if (!posted) return { frames: -2, ms: -2 }
    while (ranAt < 0 && Date.now() - t0 < timeoutMs) await wallSleep(1)
    return ranAt < 0 ? { frames: -1, ms: -1 } : { frames: framesAt - u0, ms: ranAt - t0 }
}

/** Run `body` while a rAF loop keeps frames going, each busy for `frameMs`. */
async function whileFraming<T>(frameMs: number, body: () => Promise<T>): Promise<{ value: T, frames: number, vsyncs: number }> {
    let running = true
    let frames = 0
    const v0 = typeof magerie._frameVsyncStatsForTests === "function" ? magerie._frameVsyncStatsForTests().delivered : 0
    const tick = () => {
        if (!running) return
        frames++
        busy(frameMs)
        requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
    try {
        await wallSleep(200)   // frames are running, on wall time: the timer clock can run ahead (#671)
        const value = await body()
        const vsyncs = typeof magerie._frameVsyncStatsForTests === "function" ? magerie._frameVsyncStatsForTests().delivered - v0 : -1
        return { value, frames, vsyncs }
    } finally {
        running = false
        await wallSleep(100)
    }
}

describeIf(hooksPresent, "frame driver: the OS main queue drains while frames run", () => {
    test("a light frame loop: a posted block runs within a frame or two", async () => {
        if (!magerie._postToOSMainQueueForTests(() => {})) return skip(missing("main-queue-post"))
        const r = await whileFraming(0, async () => {
            const trips = []
            for (let i = 0; i < 5; i++) trips.push(await roundTrip(2000))
            return trips
        })
        expect(r.frames).toBeGreaterThan(5)   // liveness: frames were running
        expect(r.value.map(t => t.frames).filter(f => f < 0 || f > 3)).toEqual([])
        // On vsync, not the timer clock (which also runs Updates: this case
        // once passed with the link never firing). No vsync while the OS
        // reports the display asleep: the case counts as skipped, never passed.
        if (r.vsyncs === 0 && typeof magerie._displayAsleepForTests === "function" && magerie._displayAsleepForTests() === true) {
            return skip(runState("display asleep", "frames ran on the timer clock, vsync not counted"))
        }
        if (r.vsyncs >= 0) expect(r.vsyncs).toBeGreaterThan(5)
    })

    test("the light frame loop counts vsyncs over wall time while the timer clock is moved", async () => {
        if (!magerie._postToOSMainQueueForTests(() => {})) return skip(missing("main-queue-post"))
        // In a full run, earlier suites move the timer clock (#671), so a
        // setTimeout(200) can land after a fraction of 200 ms of wall time.
        // k15's Windows run: the case above took 150 ms and saw 4 vsyncs.
        let moving = true
        const mover = (async () => {
            while (moving) {
                magerie.advanceTime(50)
                await wallSleep(1)
            }
        })()
        try {
            const r = await whileFraming(0, async () => {
                const trips = []
                for (let i = 0; i < 5; i++) trips.push(await roundTrip(2000))
                return trips
            })
            expect(r.frames).toBeGreaterThan(5)   // liveness: frames were running
            if (r.vsyncs === 0 && typeof magerie._displayAsleepForTests === "function" && magerie._displayAsleepForTests() === true) {
                return skip(runState("display asleep", "frames ran on the timer clock, vsync not counted"))
            }
            if (r.vsyncs >= 0) expect(r.vsyncs).toBeGreaterThan(5)
        } finally {
            moving = false
            await mover
        }
    })

    test("frames longer than two vsync periods: a posted block still runs within a few frames", async () => {
        if (!magerie._postToOSMainQueueForTests(() => {})) return skip(missing("main-queue-post"))
        const r = await whileFraming(20, async () => {
            const trips = []
            for (let i = 0; i < 5; i++) trips.push(await roundTrip(3000))
            return trips
        })
        expect(r.frames).toBeGreaterThan(5)   // liveness: frames were running
        // Before: 66 frames (1.3 s), then never within 3 s.
        expect(r.value.map(t => `${t.frames}f/${t.ms}ms`).filter((_, i) => r.value[i].frames < 0 || r.value[i].frames > 3)).toEqual([])
    })
})
