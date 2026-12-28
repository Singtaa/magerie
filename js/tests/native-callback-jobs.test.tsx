// A native callback that resolves a Promise must not leave the `await` on it
// parked.
//
// Native work that completes on the main thread (AVFoundation's audio
// envelope, video peaks, probes, dialogs, file system) calls
// its JS callback from a run-loop callout: a GCD main-queue block, or a
// MainThreadQueue drain. The callback resolves a Promise, which only QUEUES
// the continuation; QuickJS runs it in JSRuntime::ExecutePendingJobs. Since
// frames are only for drawing (src/core/runtime/MainLoop.h), nothing ticks while
// nothing is dirty, so a continuation queued outside a pass waited for the
// next timer to fire. In a test that is the runner's 30 s timeout:
// audio-priming and signal-audio-e2e timed out in 2 or 3 of 5 cases per run
// on main a79e6717.
//
// Each case holds the frame driver paused (no frames: wakes and deadlines
// only), as an idle board is, with one guard timer as the only deadline, and
// asserts:
//   - the callback ran (the liveness gate: the case happened);
//   - the code after the `await` ran promptly, not when the guard fired.
// And the checkpoint itself: a job that throws must not strand the ones
// queued after it, or they wait for the next pass.

import { describeIf, test, expect, skip, missing } from "./framework"

const hooksPresent = typeof magerie !== "undefined" &&
    typeof magerie._frameDriverPausedForTests === "function" &&
    typeof magerie._frameLoopCountsForTests === "function"

const GUARD_MS = 3000
const PROMPT_MS = 300

const loopPasses = () => {
    const c = magerie._frameLoopCountsForTests()
    return c.updates + c.services
}
/** A pause governs the NEXT run-loop pass: wait until a later pass counted
 *  (frame-driver-paused.test.tsx, nextPass). */
async function nextPass(): Promise<void> {
    const p0 = loopPasses()
    for (let i = 0; i < 50 && loopPasses() === p0; i++) {
        await new Promise<void>((resolve) => setTimeout(() => resolve(), 0))
    }
}

/** `post(cb)` hands cb to a native path that calls it later on the main
 *  thread. Returns when the callback ran and when the `await` resumed. */
async function awaitNative(post: (cb: () => void) => boolean): Promise<{ posted: boolean, calledMs: number, resumedMs: number, gapMs: number }> {
    magerie._frameDriverPausedForTests(true)
    try {
        await nextPass()
        const t0 = Date.now()
        let calledAt = -1
        // The only deadline: without a wake, the continuation waits for it.
        const guard = setTimeout(() => {}, GUARD_MS)
        let posted = false
        await new Promise<void>((resolve) => {
            posted = post(() => { calledAt = Date.now(); resolve() })
            if (!posted) resolve()
        })
        const resumedAt = Date.now()
        clearTimeout(guard)
        return { posted, calledMs: calledAt < 0 ? -1 : calledAt - t0, resumedMs: resumedAt - t0, gapMs: calledAt < 0 ? -1 : resumedAt - calledAt }
    } finally {
        magerie._frameDriverPausedForTests(false)
    }
}

describeIf(hooksPresent, "native callbacks: the await on a main-thread callback resumes with nothing dirty", () => {
    test("a callback from the OS main queue (GCD on the Mac): the await resumes at once", async () => {
        if (typeof magerie._postToOSMainQueueForTests !== "function") return skip(missing("main-queue-post"))
        const r = await awaitNative((cb) => magerie._postToOSMainQueueForTests(cb))
        if (!r.posted) return skip(missing("main-queue-post"))
        expect(r.calledMs).toBeGreaterThanOrEqual(0)   // liveness: the callback ran
        expect(r.gapMs).toBeLessThan(PROMPT_MS)
    })

    test("a callback from magerie's MainThreadQueue (drained inside a pass): the await resumes at once", async () => {
        if (typeof magerie._postToMainThreadQueueForTests !== "function") return skip(missing("main-queue-post"))
        const r = await awaitNative((cb) => magerie._postToMainThreadQueueForTests(cb, 20))
        expect(r.posted).toBe(true)
        expect(r.calledMs).toBeGreaterThanOrEqual(0)   // liveness: the callback ran
        expect(r.gapMs).toBeLessThan(PROMPT_MS)
    })
})

describeIf(typeof magerie !== "undefined" && typeof magerie._runPendingJobsForTests === "function",
    "native callbacks: one microtask checkpoint runs every queued job", () => {
    test("a job that throws does not strand the jobs queued after it", () => {
        const queue = (globalThis as unknown as { queueMicrotask(cb: () => void): void }).queueMicrotask
        let threw = false
        let ranAfter = false
        queue(() => { threw = true; throw new Error("native-callback-jobs: a throwing job (expected)") })
        queue(() => { ranAfter = true })
        magerie._runPendingJobsForTests()
        expect(threw).toBe(true)   // liveness: the checkpoint ran the throwing job
        expect(ranAfter).toBe(true)
    })
})
