// settle (audit H5): throws naming what it waited for; each pump runs what it
// says; waitForStable sees a fade.

import React, { useEffect, useState } from "react"
import { View } from "magerie-react"
import { describe, test, expect, expectRejects, settle, waitFor, waitForStable, mountTestHarness, flushAll, getElement, wallSleep, raceTestTimeout, skip, missing } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"

function framesRendered(): number {
    const counters = magerie.getActivityCounters()
    if (!counters) throw new Error("getActivityCounters: this build has no activity probe")
    return counters.framesRendered
}

describe("settle", () => {
    test("returns once the check holds, on wall time", async () => {
        let ready = false
        setTimeout(() => { ready = true }, 30)
        const t0 = Date.now()
        await settle("a timer to fire", () => ready, { budgetMs: 2000 })
        expect(ready, "the timer fired").toBe(true)
        expect(Date.now() - t0, "wall time it took").toBeLessThan(1500)
    })

    test("takes an async check", async () => {
        let n = 0
        await settle("the third check", async () => { await Promise.resolve(); return ++n >= 3 }, { budgetMs: 2000 })
        expect(n).toBe(3)
    })

    test("throws on a timeout, naming what it waited for, the budget and the pump", async () => {
        const error = await expectRejects(settle("the badge", () => false, { budgetMs: 40 }))
        expect(error.message).toMatch(/^settle\("the badge"\) timed out after \d+ ms.*\(pump wall\) \| counters over the wait: frames \+\d+/)
    })

    test("a timeout carries the stage snapshot diagnose gives", async () => {
        const error = await expectRejects(settle("the export", () => false, {
            budgetMs: 30, diagnose: () => ({ written: 3, encoded: null }),
        }))
        expect(error.message).toContain("| stage snapshot: written=3 encoded=null")
        const text = await expectRejects(settle("the export", () => false, { budgetMs: 30, diagnose: () => "writer stalled" }))
        expect(text.message).toContain("| stage snapshot: state=writer stalled")
    })

    test("a check that throws is not yet; the timeout carries its last error", async () => {
        let calls = 0
        await settle("the third call", () => { if (++calls < 3) throw new Error(`not mounted (${calls})`); return true }, { budgetMs: 2000 })
        expect(calls).toBe(3)
        const error = await expectRejects(settle("the badge", () => { throw new Error("no element badge") }, { budgetMs: 30 }))
        expect(error.message).toMatch(/^settle\("the badge"\) timed out after \d+ ms.* \| last error: no element badge$/)
    })

    test("pump clock moves the timer clock between checks, with no wall time", async () => {
        let fired = false
        setTimeout(() => { fired = true }, 500)
        const t0 = Date.now()
        await settle("a 500 ms timer", () => fired, { pump: "clock", budgetMs: 1000 })
        expect(fired).toBe(true)
        expect(Date.now() - t0, "wall time for 500 ms of clock").toBeLessThan(400)
    })

    test("pump clock gives up after its budget in clock time", async () => {
        let checks = 0
        const error = await expectRejects(settle("never", () => { checks++; return false }, { pump: "clock", budgetMs: 160, intervalMs: 16 }))
        expect(checks, "a check per 16 ms of 160, and a last one").toBe(11)
        expect(error.message.startsWith(`settle("never") timed out after 160 ms of clock time (pump clock) | counters over the wait: `), error.message).toBe(true)
    })

    test("pump frames runs a frame before each check", async () => {
        const frames: number[] = []
        await settle("three frames", () => { frames.push(framesRendered()); return frames.length >= 3 }, { pump: "frames", budgetMs: 2000 })
        expect(frames).toHaveLength(3)
        expect(frames[1] > frames[0] && frames[2] > frames[1], `frame counts ${frames.join(", ")}`).toBe(true)
    })

    test("waitFor is settle on the clock, and says what timed out", async () => {
        let fired = false
        setTimeout(() => { fired = true }, 200)
        await waitFor(() => fired, { timeout: 400 })
        expect(fired).toBe(true)
        const error = await expectRejects(waitFor(() => false, { timeout: 32, label: "the dialog" }))
        expect(error.message.startsWith(`settle("the dialog") timed out after 32 ms of clock time (pump clock) | counters over the wait: `), error.message).toBe(true)
    })

    test("a timeout says how far the native counters moved over the wait (#961)", async () => {
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const gpu = createGPUContext()!
        const rgba = new Uint8Array(4 * 4 * 4).fill(200)
        const tex = gpu.createTextureFromRGBA(rgba, 4, 4)
        const png = gpu.encodeTextureToPng!(tex)!
        gpu.releaseTexture(tex)
        const bytes = png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) as ArrayBuffer
        // The first check submits a decode, so it is submitted, run and
        // completed inside the wait; frames move with pump frames.
        let decoded: { textureId: string } | null | undefined
        let submitted = false
        const error = await expectRejects(settle("nothing", () => {
            if (!submitted) {
                submitted = true
                void gpu.loadImageFromBytesAsync(bytes, "").then(r => { decoded = r })
            }
            return false
        }, { pump: "frames", budgetMs: 400 }))
        if (decoded) gpu.releaseTexture(decoded.textureId)
        expect(decoded !== undefined, "liveness: the decode landed inside the wait").toBe(true)
        const line = error.message
        expect(line.split("\n"), "one line: the runner prints only the first").toHaveLength(1)
        const moved = (re: RegExp) => Number(line.match(re)?.[1] ?? NaN)
        expect(moved(/counters over the wait: frames \+(\d+)/), line).toBeGreaterThan(0)
        expect(moved(/task lane submitted \+(\d+)/), line).toBeGreaterThanOrEqual(1)
        expect(moved(/task lane submitted \+\d+ ran \+(\d+)/), line).toBeGreaterThanOrEqual(1)
        expect(moved(/task lane submitted \+\d+ ran \+\d+ completed \+(\d+)/), line).toBeGreaterThanOrEqual(1)
        expect(line).toMatch(/; eval lane submitted \+\d+ ran \+\d+ completed \+\d+, queued \d+ running \d+/)
        expect(line).toMatch(/; history lane submitted \+\d+/)
        expect(line).toMatch(/; pipelines epochs \+\d+ slices \+\d+, executors parked \+\d+ settled \+\d+ superseded \+\d+ \(unsettled now -?\d+\)$/)
    })

    test("gives up at the test's timeout, naming its wait (#901)", async () => {
        // A shard-scaled budget can outrun the test: 15 s x 4 shards vs 30 s.
        const wait = settle("the keys", () => false, { budgetMs: 60000, diagnose: () => "2 keys" })
        const error = await expectRejects(raceTestTimeout(wait, 1000, "inner"))
        expect(error.message).toMatch(`settle("the keys") timed out after`)
        expect(error.message).toMatch("at the test's timeout (budget")
        expect(error.message).toMatch("2 keys")
    })
})

describe("wallSleep", () => {
    test("wakes under a frozen timer clock (a take's)", async () => {
        expect(magerie.setTimerClockMs(0)).toBe(true)
        // The race's 2 s cutoff is cleared when the sleep wins (#897: left
        // running, it outlived the test).
        const cutoffs: number[] = []
        try {
            const t0 = Date.now()
            const woke = await Promise.race([
                wallSleep(30).then(() => true),
                new Promise<boolean>(r => { cutoffs.push(magerie.setRealTimeout(() => r(false), 2000)) }),
            ])
            expect(woke, "woke within 2 s").toBe(true)
            expect(Date.now() - t0, "wall ms slept").toBeGreaterThanOrEqual(30)
        } finally {
            for (const id of cutoffs) magerie.clearRealTimeout(id)
            magerie.setTimerClockMs(null)
        }
    })
})

describe("waitForStable", () => {
    test("waits out a fade that never moves the rect", async () => {
        // A rect-only key returned mid-fade.
        function Fade() {
            const [opacity, setOpacity] = useState(1)
            useEffect(() => {
                if (opacity <= 0.25) return
                const id = setTimeout(() => setOpacity(o => +(o - 0.25).toFixed(2)), 16)
                return () => clearTimeout(id)
            }, [opacity])
            return <View testID="settle-fade" style={{ width: 40, height: 40, opacity, backgroundColor: "#fff" }} />
        }
        mountTestHarness(<Fade />)
        flushAll()
        expect(getElement("settle-fade").getOpacity(), "the fade starts opaque").toBe(1)
        await waitForStable({ timeout: 1000, stableFrames: 2 })
        expect(getElement("settle-fade").getOpacity(), "the opacity it settled at").toBeWithin(0.25, 0.001)
    })
})
