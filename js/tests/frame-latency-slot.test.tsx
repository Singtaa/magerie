// The frame-latency slot (D2DRenderer::FrameSlotHeld, WindowsFrameLoop's vsync
// branch): one successful wait on the swap chain's frame-latency waitable per
// Present.
//
// The waitable is a counting semaphore DXGI releases as each presented frame
// retires, so a wait that succeeds and is followed by no Present spends a
// count nothing gives back. The Windows loop waits for any pass that is dirty
// OR has g_dirty set; a MainThreadQueue drain that ran anything sets g_dirty,
// and App::Render() draws only a dirty app. So an async completion that
// changed nothing (the pipeline's eval-thread settle batch after a stroke's
// commit) took a count and presented nothing. On the old loop the next frame
// that drew found no count and ran out the 100 x 1 ms cap: no frame for
// 133-158 ms after every stroke's commit (an ASUS capture, 2026-10-11,
// b074107f). The loop that replaced it got the count back from somewhere
// nobody could name, so the freeze went away while the invariant stayed
// broken: the slot is the fix, and the first case pins the invariant, not
// the symptom.
//
// unpairedWaits counts waits begun while an earlier successful wait still
// had no Present, whatever that wait then returned (a refilled count or the
// cap), so it reads the same on every driver. With the slot, a wait begins
// only when none is held, so it is 0 by construction: the invariant case
// catches a loop change that waits again (with the slot's skip disabled it
// read 9 in 12), not a driver behaviour. The latency case is the independent
// measurement.
//
// The trigger is a no-op posted to the MainThreadQueue from a worker thread,
// as the eval thread posts its settle batch, landing on an idle loop. (A
// stroke in a test harness does not reach it: the post-commit re-run is
// index.tsx's wiring, and five strokes with the slot disabled gave no
// unpaired wait.) The invariant case asserts the trigger first: the loop
// really waited, and the drain's pass rendered nothing (renders counts
// App::Render() calls, framesRendered the draws). The Mac has no such
// semaphore and need not render on a drain; there only the latency case runs.

import React from "react"
import { View } from "magerie-react"
import { describeIf, test, expect, skip, mountTestHarness, flushAll, wallSleep, missing, platform, runState, type SkipReason } from "./framework"
import { isWindowsPlatform } from "../src/utils"
import type { BoxElement } from "../src/magerie"

const hooksPresent = typeof magerie !== "undefined" &&
    typeof magerie._postToMainThreadQueueForTests === "function" &&
    typeof magerie._frameSlotStatsForTests === "function" &&
    typeof magerie._frameLoopCountsForTests === "function" &&
    typeof magerie.getActivityCounters === "function"

const TRIALS = 12
const HELD_MS = 80   // a few refreshes at 60 Hz; the cap alone is 100 ms
const QUIET_MS = 30
const PERTURBED_TRIALS = 24

const realSetTimeout = globalThis.setTimeout
const framesRendered = () => magerie.getActivityCounters()!.framesRendered
/** App::Render() calls that drew nothing. */
const emptyRenders = () => magerie._frameLoopCountsForTests().renders - framesRendered()
const slot = () => magerie._frameSlotStatsForTests()

/** The skip reason when the loop never waited and the OS reports the display
 *  asleep (no vsync: frames run on the timer clock, which does not wait). */
function asleepWithoutWaits(waits: number): SkipReason | null {
    return waits === 0 && typeof magerie._displayAsleepForTests === "function" && magerie._displayAsleepForTests() === true
        ? runState("display asleep", "the loop draws on the timer clock and never waits (the OS reports it asleep)") : null
}

/** Times are ms after the post call. `drain.ms` is when the no-op ran (-1:
 *  not yet); it is still written if the no-op runs after the window, so a
 *  report made after the last trial shows how late it was. */
interface Trial {
    ran: boolean, emptyRenders: number, drawMs: number,
    windowMs: number, framesInWindow: number, forcedMs: number | null, drain: { ms: number }
}

let flip = false

/** A no-op drained through the MainThreadQueue on a quiet app, then the ms
 *  from a painted setter marking a frame dirty to that frame being drawn
 *  (a fired timer alone draws nothing, #932). */
async function trial(framesBeforeQuiet = 0): Promise<Trial> {
    let forcedAt = 0
    if (framesBeforeQuiet > 0) realSetTimeout(() => {
        forcedAt = Date.now()
        for (let i = 0; i < framesBeforeQuiet; i++) magerie.forceRender()
    }, QUIET_MS - 1)
    // Wall time, not the timer clock: a full run can move that clock, and a
    // 40 ms timer then ended before the worker's 10 ms post had run (k16).
    await wallSleep(QUIET_MS)    // quiet: the last frame drawn, nothing dirty
    const e0 = emptyRenders()
    const w0 = framesRendered()
    const drain = { ms: -1 }
    // From a worker, 10 ms on, as the eval thread posts: it lands on an idle
    // loop. (Posted straight from here it would drain inside this timer's
    // own pass.)
    const posted = Date.now()
    magerie._postToMainThreadQueueForTests(() => { drain.ms = Date.now() - posted }, 10)
    await wallSleep(40)    // the drain's pass ran
    const windowMs = Date.now() - posted
    const ran = drain.ms >= 0
    const empty = emptyRenders() - e0
    const f0 = framesRendered()
    const t0 = Date.now()
    flip = !flip
    const box = magerie.findElementByTestId("fls-root") as BoxElement
    box.setBackgroundColor(flip ? { r: 0.2, g: 0.3, b: 0.8, a: 1 } : { r: 0.8, g: 0.3, b: 0.2, a: 1 })
    while (framesRendered() === f0 && Date.now() - t0 < 1000) await wallSleep(1)
    return {
        ran, emptyRenders: empty, drawMs: Date.now() - t0, windowMs, framesInWindow: f0 - w0,
        forcedMs: forcedAt ? forcedAt - posted : null, drain,
    }
}

/** "drained" when every no-op ran inside its window; otherwise each trial
 *  that missed, with when it ran, the window, the frames drawn in it and
 *  when the frames before the quiet point were forced (#824). */
function drained(ts: Trial[]): string {
    const late = ts.flatMap((t, i) => t.ran ? [] : [`trial ${i + 1}: ${t.drain.ms >= 0 ? `ran at +${t.drain.ms} ms` : "never ran"}, ` +
        `window ${t.windowMs} ms, ${t.framesInWindow} frames drawn in it${t.forcedMs === null ? "" : `, frames forced at ${t.forcedMs} ms`}`])
    return late.length === 0 ? "drained" : `${late.length} of ${ts.length} no-ops missed their window: ${late.join("; ")}`
}

async function trials(): Promise<{ trials: Trial[], report: string }> {
    mountTestHarness(<View testID="fls-root" style={{ width: 100, height: 100 }} />)
    flushAll()
    const out: Trial[] = []
    for (let i = 0; i < TRIALS; i++) out.push(await trial())
    return { trials: out, report: reportOf(out) }
}

const reportOf = (ts: Trial[]) => ts.map(t => `${t.drawMs}ms${t.emptyRenders > 0 ? "" : "(no trigger)"}`).join(", ")

describeIf(hooksPresent, "frame-latency slot: one successful wait per Present", () => {
    test("a no-op MainThreadQueue drain on a quiet app takes no second wait before the next Present", async () => {
        if (!isWindowsPlatform()) return skip(missing("frame-latency-waitable"))
        const s0 = slot()
        const { trials: ts, report } = await trials()
        const s1 = slot()
        const asleep = asleepWithoutWaits(s1.waits - s0.waits)
        if (asleep) return skip(asleep)
        // Liveness: every posted callback ran, its drain's pass rendered
        // nothing (the trigger), and the loop waited on the waitable.
        expect(drained(ts)).toBe("drained")
        expect(ts.every(t => t.emptyRenders > 0) ? "triggered" : `not every trial triggered: ${report}`).toBe("triggered")
        // At least one wait per trial (a fired timer draws nothing, #932).
        expect(s1.waits - s0.waits).toBeGreaterThanOrEqual(TRIALS)
        expect(s1.presents - s0.presents).toBeGreaterThan(TRIALS)
        // The invariant: no wait begun while a successful one had no Present.
        expect(s1.unpairedWaits - s0.unpairedWaits).toBe(0)
    })

    // The symptom, on every platform: the frame drawn after such a drain is
    // not held. Green on the loop that refills the count either way; red on
    // one that does not, without the slot.
    test("after a no-op MainThreadQueue drain on a quiet app, the next dirty frame draws within a few refreshes", async () => {
        const { trials: ts, report } = await trials()
        expect(drained(ts)).toBe("drained")
        // Drawn within a few refreshes, at most one trial slow (load).
        const held = ts.filter(t => t.drawMs >= HELD_MS).length
        expect(held <= 1 ? "prompt" : `${held} of ${TRIALS} held: ${report}`).toBe("prompt")
    })

    // #824. Six Windows fulls: the first case's trial 1 alone missed its
    // trigger, each right after a frame-heavy suite. Cause: the quiet
    // wait's fired timer drew a frame at the quiet point; after a present in
    // the refresh before it (the mount's), that frame waited out its present
    // slot past +10 ms, and the no-op drained inside its drawing pass. Since
    // #932 a fired timer draws nothing. Here: three frames presented 1 ms
    // before the quiet point, after a fresh mount, 24 trials. Before #932:
    // red in 2 of 3 runs, 3 and 1 of 24 missed; after it: 8 of 8 green. A
    // rate, not a certain red: JS cannot set the vblank phase (no hook places
    // a present against the refresh).
    test("frames presented just before the quiet point do not cost a drain its trigger (#824)", async () => {
        if (!isWindowsPlatform()) return skip(platform("windows", "only the Windows loop renders on a drain"))
        const s0 = slot()
        const out: Trial[] = []
        for (let i = 0; i < PERTURBED_TRIALS; i++) {
            mountTestHarness(<View testID="fls-root" style={{ width: 100, height: 100 }} />)
            flushAll()
            out.push(await trial(3))
        }
        const asleep = asleepWithoutWaits(slot().waits - s0.waits)
        if (asleep) return skip(asleep)
        expect(drained(out)).toBe("drained")
        const missed = out.filter(t => t.emptyRenders === 0).length
        expect(missed === 0 ? "triggered" : `${missed} of ${PERTURBED_TRIALS} missed the trigger: ${reportOf(out)}`).toBe("triggered")
    })

    // #824's liveness red (comment 12266): a no-op posted while a dirty frame
    // waits on the frame-latency waitable. That wait pumps window messages
    // only, and the reconcile Update after it ticks the timers, so a timer
    // due in the wait ran before a no-op posted ahead of it. Presents retire
    // in under 1 ms on the box, so the wait never blocks on its own: the hold
    // makes it, in the wait's own loop. A kick posted at +1 ms dirties the
    // loop, so a pass is in the held wait when the probe arrives at +10.
    test("a no-op posted during a frame's latency wait drains before the timers due in it (#824)", async () => {
        if (!isWindowsPlatform()) return skip(platform("windows", "only the Windows loop waits on a frame-latency waitable"))
        mountTestHarness(<View testID="fls-root" style={{ width: 100, height: 100 }} />)
        flushAll()
        const s0 = slot()
        const notes: string[] = []
        let held = 0
        for (let i = 0; i < TRIALS; i++) {
            await wallSleep(QUIET_MS)
            // A present now, so no slot is held into the trial and the frame waits.
            magerie.forceRender()
            flip = !flip
            const box = magerie.findElementByTestId("fls-root") as BoxElement
            box.setBackgroundColor(flip ? { r: 0.2, g: 0.3, b: 0.8, a: 1 } : { r: 0.8, g: 0.3, b: 0.2, a: 1 })
            const drain = { ms: -1 }
            const steps0 = magerie._frameLatencyHeldStepsForTests()
            const posted = Date.now()
            magerie._holdFrameLatencyWaitForTests(40)
            magerie._postToMainThreadQueueForTests(() => {}, 1)
            magerie._postToMainThreadQueueForTests(() => { drain.ms = Date.now() - posted }, 10)
            // Due inside the hold.
            await wallSleep(20)
            const steps = magerie._frameLatencyHeldStepsForTests() - steps0
            if (steps > 0) held++
            if (drain.ms < 0) notes.push(`trial ${i + 1}: not drained at +${Date.now() - posted} ms (${steps} held steps)`)
        }
        magerie._holdFrameLatencyWaitForTests(0)
        const asleep = asleepWithoutWaits(slot().waits - s0.waits)
        if (asleep) return skip(asleep)
        // Liveness: every trial's wait ran held, in the real loop.
        expect(held).toBe(TRIALS)
        expect(notes.length === 0 ? "drained" : notes.join("; ")).toBe("drained")
    })
})
