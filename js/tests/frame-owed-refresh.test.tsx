// A change just after a refresh is drawn in that refresh (#1489).
//
// The Mac loop drew only as a vsync arrived. One that found nothing changed was
// used up, so an input 1 ms behind it waited for the next: with input and
// display in step like that, one refresh in four or five had no frame. A
// refresh that finds nothing to draw now stays owed for its first half
// (src/platform/apple/macos/RefreshTurn.h), and still gets one frame at most.

import { describeIf, test, expect, skip, wallSleep, missing, runState, beforeEach, afterEach, getRect, mountTestHarness, pointerSequence } from "./framework"
import { View } from "magerie-react"
import { isWindowsPlatform } from "../src/utils"

const ON_MAC = !isWindowsPlatform()
const TRIES = 24
const vsync = () => magerie._frameVsyncStatsForTests()
const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
const asleep = () => magerie._displayAsleepForTests() === true

/** Asks for a frame 0.5 to 2 ms after a refresh that found nothing to draw,
 *  through `from`: how many of the tries got it in that same refresh. */
async function drawnInTheirRefresh(from: (ask: () => void) => void): Promise<{ same: number, tried: number }> {
    let same = 0, tried = 0
    for (let n = 0; n < TRIES * 4 && tried < TRIES; n++) {
        // A frame keeps the vsync source running for 0.1 s; then nothing is wanted.
        await nextFrame()
        await wallSleep(20)
        // The refresh must be behind us: seen already by an earlier pass, so
        // the loop has taken it and found nothing.
        let seen = -1, at = vsync()
        const t0 = Date.now()
        while (Date.now() - t0 < 60 && !(at.delivered === seen && at.sinceMs > 0.5 && at.sinceMs < 2)) {
            seen = at.delivered
            await turn()
            at = vsync()
        }
        if (at.delivered !== seen || at.sinceMs >= 2 || magerie._frameWantsReasonForTests() !== null) continue
        const drawnAt = await new Promise<number>((resolve) => from(() => {
            requestAnimationFrame(() => resolve(vsync().delivered))
        }))
        tried++
        if (drawnAt === at.delivered) same++
    }
    return { same, tried }
}

describeIf(ON_MAC, "a refresh that found nothing to draw", () => {
    // An input event reaches the app as this does: a callout between two passes.
    test("draws a change that comes just after it from outside the loop", async () => {
        if (asleep()) return skip(runState("display asleep", "no refresh to draw in"))
        if (typeof magerie._postToOSMainQueueForTests !== "function") return skip(missing("main-queue-post"))
        const r = await drawnInTheirRefresh((ask) => { magerie._postToOSMainQueueForTests(ask) })
        expect(r.tried).toBeGreaterThanOrEqual(TRIES / 2)
        // Under load a pass can come too late for some; used up, it is none.
        expect(r.same / r.tried, JSON.stringify(r)).toBeGreaterThan(0.5)
    })

    test("draws a change that a timer makes just after it", async () => {
        if (asleep()) return skip(runState("display asleep", "no refresh to draw in"))
        const r = await drawnInTheirRefresh((ask) => ask())
        expect(r.tried).toBeGreaterThanOrEqual(TRIES / 2)
        expect(r.same / r.tried, JSON.stringify(r)).toBeGreaterThan(0.5)
    })

    // Drawn at once, a change leaves nothing undrawn at the end of its pass. The
    // vsync source took that for nothing wanted, stopped 0.1 s on and lost the
    // refresh it took to start again. One frame asked for in a refresh that has
    // its frame already would wait undrawn and hide that, so each comes in a new one.
    test("keeps the vsync source running while each change is drawn at once", async () => {
        if (asleep()) return skip(runState("display asleep", "no refresh to draw in"))
        await nextFrame()
        const LONG_ENOUGH = 200, t0 = Date.now()
        let drawnIn = vsync().delivered, starts = vsync().starts
        let run = 0, longest = 0, stopped = 0, runFrom = t0, last = t0
        while (Date.now() - t0 < 4000 && longest < LONG_ENOUGH && stopped === 0) {
            let seen = -1, at = vsync()
            while (Date.now() - last < 60 && !(at.delivered === seen && at.delivered !== drawnIn && at.sinceMs > 0.5 && at.sinceMs < 2)) {
                seen = at.delivered
                await turn()
                at = vsync()
            }
            await nextFrame()
            drawnIn = vsync().delivered
            const now = Date.now(), pause = now - last
            // A pause near its 0.1 s of patience stops the source rightly.
            if (vsync().starts !== starts && pause < 80) { stopped++; break }
            starts = vsync().starts
            last = now
            // A run is frames drawn at once, each in the refresh it was asked in.
            if (drawnIn === at.delivered && pause < 80) { run++; longest = Math.max(longest, now - runFrom) }
            else { run = 0; runFrom = now }
        }
        expect(stopped, `the source stopped between two frames, after ${last - runFrom} ms and ${run} frames drawn at once`).toBe(0)
        if (longest < LONG_ENOUGH) return skip(runState("shared machine", `no run of frames drawn at once passed ${longest} ms`))
        expect(longest).toBeGreaterThanOrEqual(LONG_ENOUGH)
    })

    test("is not a second frame: changes all through a refresh draw once in it", async () => {
        if (asleep()) return skip(runState("display asleep", "no refresh to draw in"))
        await nextFrame()
        let frames = 0, waiting = false
        const v0 = vsync().delivered, t0 = Date.now()
        while (Date.now() - t0 < 500) {
            if (!waiting) { waiting = true; requestAnimationFrame(() => { frames++; waiting = false }) }
            await turn()
        }
        const refreshes = vsync().delivered - v0
        expect(frames).toBeGreaterThan(10)
        expect(frames, `${frames} frames in ${refreshes} refreshes`).toBeLessThanOrEqual(refreshes + 1)
    })
}, { platformGated: !ON_MAC })

// A held button wants a frame on every refresh, moved or not. One that ran and
// had nothing to draw used its refresh up, so a move just behind it waited.
describeIf(ON_MAC, "a refresh whose frame had nothing to draw, in a drag", () => {
    const counts = () => magerie._frameLoopCountsForTests()
    const at = { x: 0, y: 0 }
    const move = () => {
        at.x += at.x > 180 ? -120 : 1
        pointerSequence([{ type: "move", ...at }], { flush: "none" })
    }

    beforeEach(async () => {
        mountTestHarness(
            <View
                testID="held"
                style={{ width: 240, height: 120 }}
                onPointerDown={() => { magerie.findElementByTestId("held")?.setPointerCapture?.() }}
            />)
        await wallSleep(50)
        const r = getRect("held")
        at.x = r.x + 60
        at.y = r.y + 60
        pointerSequence([{ type: "down", ...at }])
        await wallSleep(50)
    })
    afterEach(() => { pointerSequence([{ type: "up", ...at }]) })

    test("draws a move that comes just after it", async () => {
        if (asleep()) return skip(runState("display asleep", "no refresh to draw in"))
        expect(magerie._frameWantsReasonForTests()).toBe("pointerCapture")
        let same = 0, tried = 0, never = 0, drawnIn = -1
        for (const t0 = Date.now(); tried < TRIES && Date.now() - t0 < 3000;) {
            let seen = -1, v = vsync()
            while (Date.now() - t0 < 3000 && !(v.delivered === seen && v.delivered !== drawnIn && v.sinceMs > 0.5 && v.sinceMs < 2)) {
                seen = v.delivered
                await turn()
                v = vsync()
            }
            const before = counts().renders, asked = Date.now()
            move()
            // By the clock: many turns can pass inside one refresh.
            while (counts().renders === before && Date.now() - asked < 100) await turn()
            drawnIn = vsync().delivered
            if (counts().renders === before) never++
            else if (drawnIn === v.delivered) same++
            tried++
        }
        expect(tried).toBeGreaterThanOrEqual(TRIES / 2)
        expect(never).toBe(0)
        expect(same / tried, JSON.stringify({ same, tried })).toBeGreaterThan(0.5)
    })

    test("is not a second picture: moves all through a refresh draw once in it", async () => {
        if (asleep()) return skip(runState("display asleep", "no refresh to draw in"))
        const r0 = counts().renders, v0 = vsync().delivered
        for (const t0 = Date.now(); Date.now() - t0 < 500;) { move(); await turn() }
        const pictures = counts().renders - r0, refreshes = vsync().delivered - v0
        expect(pictures).toBeGreaterThan(10)
        expect(pictures, `${pictures} pictures in ${refreshes} refreshes`).toBeLessThanOrEqual(refreshes + 1)
    })

    test("runs one frame a refresh while the button is held still", async () => {
        if (asleep()) return skip(runState("display asleep", "no refresh to draw in"))
        const u0 = counts().updates, v0 = vsync().delivered
        for (const t0 = Date.now(); Date.now() - t0 < 500;) await turn()
        const frames = counts().updates - u0, refreshes = vsync().delivered - v0
        expect(frames).toBeGreaterThan(10)
        expect(frames, `${frames} frames in ${refreshes} refreshes`).toBeLessThanOrEqual(refreshes + 1)
    })
}, { platformGated: !ON_MAC })
