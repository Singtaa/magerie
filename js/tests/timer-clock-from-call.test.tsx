// A timer's delay counts from its call (#1259). The JS clock moves at the
// top of each native pass (JSRuntime::BeginPass) and reads that top's time
// until the next one adds the whole pass, but JS also runs late in a pass and
// between passes: an input handler after an idle pause, the runner going from
// test to test. A timer counted from the clock alone came due early by however
// long it had been since the top: agent-activity-hold's 5 s guard, made after
// a 5.5 s stretch, fired 14 ms after its call (3 reds in 194 Windows fulls).
// magerie.setRealTimeout, the wall-time list, had the same fault.
//
// Each case makes the stretch with a busy wait, where no pass can run, then
// makes a timer shorter than the stretch. advanceTime and a host timer clock
// (#708) still move only by what they are given.
//
// One frame of a pass still counts as its top: timers fire only
// at tops, and a frame-rate chain re-armed a few ms into a pass must stay due
// at the next one, or it slips to every other frame. The frame is the last
// pass's length within 1/60..1/30 s, so a timer may fire up to MAX_FRAME_MS
// early, never more.

import { describe, describeIf, test, expect, wallSleep } from "./framework"

const STRETCH_MS = 600
const DELAY_MS = 400
// The most a timer is forgiven: one frame of its pass, at most 1/30 s.
const MAX_FRAME_MS = 1000 / 30

function busy(ms: number): void {
    const end = Date.now() + ms
    while (Date.now() < end) { /* no pass runs while this does */ }
}

/** Wall ms from `arm`'s call to its callback, or -1 if none came in 5 s. */
async function firedAfter(arm: (fire: () => void) => void): Promise<number> {
    let at = -1
    const calledAt = Date.now()
    arm(() => { at = Date.now() })
    const end = calledAt + DELAY_MS + 5000
    while (at < 0 && Date.now() < end) await wallSleep(10)
    return at < 0 ? -1 : at - calledAt
}

const waited = (ms: number): string =>
    ms < 0 ? "never fired" : ms >= DELAY_MS - MAX_FRAME_MS - 2 ? "waited its delay" : `fired ${ms} ms after its call`

describe("timer clock: a delay counts from the call (#1259)", () => {
    test("a setTimeout made after a stretch with no pass waits its delay", async () => {
        await wallSleep(20)
        busy(STRETCH_MS)
        expect(waited(await firedAfter((fire) => { setTimeout(fire, DELAY_MS) }))).toBe("waited its delay")
    })

    test("a magerie.setRealTimeout made after a stretch with no pass waits its delay", async () => {
        await wallSleep(20)
        busy(STRETCH_MS)
        expect(waited(await firedAfter((fire) => { magerie.setRealTimeout(fire, DELAY_MS) }))).toBe("waited its delay")
    })

    // Read live, the wall-time list can hold a timer overdue when a pass
    // ends, and the loop's deadline read the earliest as "none" when it was
    // overdue and last in the list: the loop slept with it due, and the
    // runner's own per-test timeout (that list too) never came. So the
    // timer here is the last one made, with nothing after it; the backstop
    // on the other list is what ended that sleep, so the case ends either way.
    test("a magerie.setRealTimeout overdue when its pass ends still wakes the loop", async () => {
        await wallSleep(20)
        const madeAt = Date.now()
        let backstop: ReturnType<typeof setTimeout> | undefined
        const at = await new Promise<number>((resolve) => {
            backstop = setTimeout(() => resolve(-1), 1500)
            magerie.setRealTimeout(() => resolve(Date.now()), 50)
            busy(100)
        })
        if (backstop !== undefined) clearTimeout(backstop)
        const late = at < 0 ? -1 : at - madeAt - 100
        expect(late >= 0 && late < 200 ? "fired by the next pass" : at < 0 ? "the backstop woke the loop first" : `fired ${late} ms after its pass`).toBe("fired by the next pass")
    })

    // advanceTime adds no wall time: none of the stretch leaks in. The 10 ms
    // margins are for double seconds (0.099 + 0.001 can fall short of 0.1).
    test("advanceTime moves a timer made after the stretch by its delay", async () => {
        await wallSleep(20)
        busy(STRETCH_MS)
        let fired = false
        setTimeout(() => { fired = true }, 100)
        magerie.advanceTime(90)
        expect(fired ? "fired at 90 ms" : "not yet").toBe("not yet")
        magerie.advanceTime(20)
        expect(fired ? "fired by 110 ms" : "not yet").toBe("fired by 110 ms")
    })

    test("a host timer clock moves only by its pushes, and hands a timer back with its time left from then", async () => {
        await wallSleep(20)
        let fired = false
        let backAt = 0
        expect(magerie.setTimerClockMs(0)).toBe(true)
        try {
            busy(STRETCH_MS)
            setTimeout(() => { fired = true }, 100)
            magerie.setTimerClockMs(99)
            expect(fired ? "fired at 99 ms" : "not yet").toBe("not yet")
            magerie.setTimerClockMs(100)
            expect(fired ? "fired at 100 ms" : "not yet").toBe("fired at 100 ms")
            fired = false
            setTimeout(() => { fired = true }, DELAY_MS + 100)
            magerie.setTimerClockMs(200)
            busy(STRETCH_MS)
        } finally {
            backAt = Date.now()
            magerie.setTimerClockMs(null)
        }
        const end = backAt + DELAY_MS + 5000
        let at = -1
        while (at < 0 && Date.now() < end) {
            await wallSleep(10)
            if (fired) at = Date.now()
        }
        expect(waited(at < 0 ? -1 : at - backAt)).toBe("waited its delay")
    })
})

// What a main-list timer is owed past its pass's top, in ms. Read in a later
// frame, its due time on the pass clock is that frame's timestamp plus
// dueInMs; less its own pass's timestamp and its delay, that is what it was
// owed when made, give or take a double's rounding. Nothing waits for the
// timer, so load cannot move it. Null if the timer was not found.
async function owedAfter(workMs: number): Promise<number | null> {
    const delayMs = 5000
    return await new Promise<number | null>((resolve) => {
        requestAnimationFrame((top) => {
            busy(workMs)
            const owedProbe1259 = () => {}
            const id = setTimeout(owedProbe1259, delayMs)
            requestAnimationFrame((later) => {
                const t = magerie.getActivityCounters()!.pendingTimers.find((p) => p.name === "owedProbe1259")
                clearTimeout(id)
                resolve(t ? later + t.dueInMs - top - delayMs : null)
            })
        })
    })
}

describe("timer clock: one frame of a pass counts as its top (#1259)", () => {
    // Strictly from the call, this timer is owed the few ms it was made into
    // its pass, and a chain re-armed this way misses the next top.
    test("a timer made within one frame of its pass top counts from that top", async () => {
        const owed = await owedAfter(4)
        expect(owed === null ? "timer not found" : Math.abs(owed) < 0.5 ? "counted from its pass top" : `owed ${owed.toFixed(1)} ms`).toBe("counted from its pass top")
    })

    test("a timer made past one frame of its pass counts from its call, less that frame", async () => {
        const owed = await owedAfter(100)
        expect(owed === null ? "timer not found" : owed >= 100 - MAX_FRAME_MS - 0.5 ? "owed its stretch past one frame" : `owed ${owed.toFixed(1)} ms`).toBe("owed its stretch past one frame")
    })
})

// In its own pass a timer is owed its stretch on both sides: the pass clock
// plus owed against the clock plus owed plus its delay. In doubles the two
// sides were sums in a different order, and about 1 in 100 lost an ulp: a
// 10 fps setInterval made late in a long pass missed its first advanceTime,
// and the Flipbook's playback test read frame A where B was due (#1304, the
// first such red in 175 Windows fulls). The rule takes the owed time out of
// the comparison in the timer's own pass.
describe("timer clock: in its own pass a timer is due at the clock plus its delay (#1304)", () => {
    test("exact doubles that lost an ulp: made at 0.63 s, owed 400 ms, due 100 ms on", () => {
        // (0.63 + 0.4) + 0.1 is 1.1300000000000001; (0.63 + 0.1) + 0.4 is 1.13.
        const due = (now: number, inItsPass: boolean) => magerie._timerDueForTests(0.63, 0.1, 0.4, now, inItsPass)
        expect(due(0.63 + 0.1, true) ? "due at its delay" : "not due at its delay").toBe("due at its delay")
        expect(due(0.7299999, true) ? "due early" : "not yet").toBe("not yet")
        // A later pass's clock has had the pass added: owed counts there.
        expect(due(0.63 + 0.1, false) ? "due without what it was owed" : "waits what it was owed").toBe("waits what it was owed")
        expect(due(0.63 + 0.1 + 0.4, false) ? "due" : "not due").toBe("due")
    })

    // The same rule through the runtime, as the Flipbook test drives it. Red
    // on the old rule in a filtered run (the clock in tens of seconds: about
    // 5 of 2000 missed); in a full the clock runs to thousands of seconds and
    // the old rule misses far less often, so the case above is the pin.
    test("a setTimeout made late in a long pass fires at advanceTime of its delay, every time", async () => {
        await wallSleep(20)
        busy(300)
        let missed = 0
        let firstMiss = ""
        for (let i = 0; i < 2000; i++) {
            const ms = 1 + ((i * 7919) % 290) * 0.1
            let fired = false
            const id = setTimeout(() => { fired = true }, ms)
            magerie.advanceTime(ms)
            if (!fired) {
                clearTimeout(id)
                if (missed++ === 0) firstMiss = ` (first: ${ms.toFixed(1)} ms, trial ${i})`
            }
        }
        expect(missed === 0 ? "every timer fired" : `${missed} of 2000 missed${firstMiss}`).toBe("every timer fired")
    })
})

const osQueue = typeof magerie !== "undefined" && typeof magerie._postToOSMainQueueForTests === "function"

describeIf(osQueue, "timer clock: made outside any pass, as a key press after a pause is", () => {
    test("a setTimeout made from the OS main queue after a stretch waits its delay", async () => {
        let calledAt = 0
        let at = -1
        const posted = magerie._postToOSMainQueueForTests(() => {
            busy(STRETCH_MS)
            calledAt = Date.now()
            setTimeout(() => { at = Date.now() }, DELAY_MS)
        })
        expect(posted).toBe(true)
        const end = Date.now() + STRETCH_MS + DELAY_MS + 5000
        while (at < 0 && Date.now() < end) await wallSleep(10)
        expect(calledAt > 0 ? "ran" : "the block never ran").toBe("ran")
        expect(waited(at < 0 ? -1 : at - calledAt)).toBe("waited its delay")
    })
})
