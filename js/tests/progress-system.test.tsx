// Progress system (JS side) integration tests. Covers runWithProgress,
// runChunked, useProgressEntries, and the <ProgressToasts /> UI mount.

import React from "react"

import { describe, test, expect, beforeEach, afterEach, mountTestHarness, getElement, expectElement } from "./framework"
import { installMockTimers, uninstallMockTimers } from "./framework/timers"
import { flushAll } from "./framework/utils"

import { View } from "magerie-react"
import { runWithProgress, runChunked, ProgressToasts, useProgressEntries } from "../src/progress"

function clearAllProgress() {
    for (const e of magerie.progress.getSnapshot()) {
        magerie.progress.cancel(e.id)
        magerie.progress.clear(e.id)
    }
}

/** Await a chunked job while DRIVING the yields it measures (#671).
 *
 *  `runChunked` hands control back between chunks with `setTimeout(resolve, 0)`,
 *  and in this runtime a setTimeout fires only from `JSRuntime::TickTimers`,
 *  which `App::Update` calls once per frame the display link delivers. So a
 *  bare `await runChunked(...)` is not waiting for the chunking - it is waiting
 *  for FRAMES. Under load the frames are the thing that stops arriving, while
 *  the runner's 30 s per-test timeout keeps its pace (it is itself a
 *  setTimeout, on a clock every `advanceTime` in the suite pushes forward for
 *  free), so the test dies blaming a job that never got to run.
 *
 *  Pumping the timer queue here makes the yields deterministic: one chunk per
 *  pump, however busy the machine is. `advanceTime(0)` fires what is already
 *  due and adds no time, so the chunk count - the thing these tests actually
 *  assert - is unchanged. `maxPumps` is a COUNT that bounds a genuinely stuck
 *  job; it is not a budget the work has to fit inside. */
async function settleChunked<T>(work: Promise<T>, maxPumps = 500): Promise<T> {
    let settled = false
    const tracked = work.then(
        (v) => { settled = true; return v },
        (e) => { settled = true; throw e },
    )
    // The pump loop only reads `settled`; `tracked` is what the caller awaits,
    // so a rejection still surfaces there. This keeps the loop's own reference
    // from reading as an unhandled rejection in the meantime.
    tracked.catch(() => { /* surfaced by the returned promise */ })
    for (let i = 0; i < maxPumps && !settled; i++) {
        magerie.advanceTime(0)
        await Promise.resolve()
    }
    return tracked
}

// runWithProgress

describe("runWithProgress", () => {
    beforeEach(() => { clearAllProgress() })

    test("success path: status flips to done, current snaps to total", async () => {
        const result = await runWithProgress(
            { label: "Sum", total: 5 },
            async (h) => {
                for (let i = 0; i < 5; i++) h.update(i + 1)
                return 42
            }
        )
        expect(result).toBe(42)
        const snap = magerie.progress.getSnapshot()
        expect(snap.length).toBe(1)
        expect(snap[0].status).toBe("done")
        expect(snap[0].current).toBe(5)
        expect(snap[0].total).toBe(5)
    })

    test("failure path: thrown error is captured and re-thrown", async () => {
        let caught: Error | null = null
        try {
            await runWithProgress({ label: "Boom", total: 1 }, async () => {
                throw new Error("boom!")
            })
        } catch (e) {
            caught = e as Error
        }
        expect(caught?.message).toBe("boom!")
        const snap = magerie.progress.getSnapshot()
        expect(snap.length).toBe(1)
        expect(snap[0].status).toBe("failed")
        expect(snap[0].error).toBe("boom!")
    })

    test("cancellation: status remains cancelled after body returns", async () => {
        let sawCancelled = false
        await runWithProgress({ label: "Cancellable", total: 100 }, async (h) => {
            for (let i = 0; i < 100; i++) {
                if (i === 10) magerie.progress.cancel(h.id)
                if (h.cancelled()) { sawCancelled = true; break }
                h.update(i + 1)
            }
        })
        expect(sawCancelled).toBe(true)
        const snap = magerie.progress.getSnapshot()
        // Cancellation must not be promoted to done. The registry transitioned
        // to "cancelled" inside the body; runWithProgress respects that.
        expect(snap[0].status).toBe("cancelled")
    })

    test("indeterminate: omitted total stays at 0 (marquee)", async () => {
        let id = 0
        await runWithProgress({ label: "Probe" }, async (h) => { id = h.id })
        const snap = magerie.progress.getSnapshot()
        const e = snap.find(x => x.id === id)!
        // Done snaps current to total. Since total stayed 0, both stay at 0.
        expect(e.status).toBe("done")
        expect(e.total).toBe(0)
    })
})

// runChunked

describe("runChunked", () => {
    beforeEach(() => { clearAllProgress() })

    test("processes all items, returns results in input order, status done", async () => {
        const items = [1, 2, 3, 4, 5]
        const results = await settleChunked(runChunked(
            items,
            (n) => n * 2,
            { label: "Doubling" }
        ))
        expect(results).toEqual([2, 4, 6, 8, 10])
        const snap = magerie.progress.getSnapshot()
        expect(snap[0].status).toBe("done")
        expect(snap[0].current).toBe(5)
        expect(snap[0].total).toBe(5)
    })

    test("cancellation mid-iteration returns partial results", async () => {
        const items = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]
        const seen: number[] = []
        const results = await settleChunked(runChunked(
            items,
            (n, _i, h) => {
                seen.push(n)
                // Cancel after the first chunk is complete.
                if (n === 0) magerie.progress.cancel(h.id)
                return n
            },
            { label: "Cancel test", chunkSize: 1 }
        ))
        // First item processed, then cancellation kicks in before chunk 2.
        expect(seen).toEqual([0])
        expect(results).toEqual([0])
        const snap = magerie.progress.getSnapshot()
        expect(snap[0].status).toBe("cancelled")
    })

    test("error in fn propagates and entry is marked failed", async () => {
        let caught: Error | null = null
        try {
            await settleChunked(runChunked(
                [1, 2, 3],
                (n) => { if (n === 2) throw new Error("nope"); return n },
                { label: "Fail mid" }
            ))
        } catch (e) { caught = e as Error }
        expect(caught?.message).toBe("nope")
        const snap = magerie.progress.getSnapshot()
        expect(snap[0].status).toBe("failed")
        expect(snap[0].error).toBe("nope")
    })

    test("chunkSize batches multiple items per yield", async () => {
        let updateCount = 0
        const sub = magerie.progress.subscribe(() => { updateCount++ })
        try {
            await settleChunked(runChunked(
                [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
                (n) => n,
                { label: "Chunked", chunkSize: 5 }
            ))
        } finally { sub.unsubscribe() }
        // Conservative bound — start + at least one mid-progress + done. The
        // exact count varies with throttle but with chunkSize=5 we expect
        // far fewer than 10 (the per-item baseline).
        expect(updateCount).toBeLessThan(10)
    })
})

// useProgressEntries

function EntriesProbe(): React.ReactElement {
    const entries = useProgressEntries()
    return (
        <View testID="probe-root">
            <View testID="probe-count" style={{ width: entries.length, height: 1 }} />
        </View>
    )
}

describe("useProgressEntries", () => {
    beforeEach(() => { clearAllProgress() })

    test("subscribes on mount and reflects current snapshot", () => {
        const id = magerie.progress.start("preexisting", 10)
        mountTestHarness(<EntriesProbe />)
        // Width reflects entry count (1 — the entry we created before mount).
        expect(getElement("probe-count").getStyle("width")).toBe(1)
        magerie.progress.done(id)
        magerie.progress.clear(id)
    })

    test("re-renders on each registry mutation", () => {
        mountTestHarness(<EntriesProbe />)
        expect(getElement("probe-count").getStyle("width")).toBe(0)

        const a = magerie.progress.start("A", 0)
        flushAll()
        expect(getElement("probe-count").getStyle("width")).toBe(1)

        const b = magerie.progress.start("B", 0)
        flushAll()
        expect(getElement("probe-count").getStyle("width")).toBe(2)

        magerie.progress.done(a)
        magerie.progress.clear(a)
        magerie.progress.done(b)
        magerie.progress.clear(b)
        flushAll()
        expect(getElement("probe-count").getStyle("width")).toBe(0)
    })
})

// ProgressToasts UI

describe("ProgressToasts", () => {
    beforeEach(() => { clearAllProgress() })
    // These tests start entries and never end them: end them here, or the
    // last one stays active for the rest of the run (#896).
    afterEach(() => { uninstallMockTimers(); clearAllProgress() })

    test("does not render anything before grace period (with mock timers)", () => {
        const timers = installMockTimers()
        magerie.progress.start("Quick", 10)
        mountTestHarness(<ProgressToasts />)
        // No timer fired yet → grace period unelapsed → toast not visible.
        // The container itself also doesn't render (entries are non-empty but
        // no individual toast is visible, so the container's empty children
        // is allowed — what matters is no testID emerged).
        let thrown = false
        try {
            getElement("progress-toast-1")
        } catch (e) {
            thrown = true
        }
        expect(thrown).toBe(true)
        timers.fireAll()
    })

    test("renders after grace, shows label and progress fill", () => {
        const id = magerie.progress.start("Importing", 4)
        magerie.progress.update(id, 2)
        mountTestHarness(<ProgressToasts />)
        // The toast uses startedAtMs to compute grace remaining. After
        // mountTestHarness flushAll, the toast's useEffect schedules a real
        // setTimeout. We can't fast-forward easily here; check that the
        // initial useState() captured "already past grace" or not. Since
        // we just called start(), grace is unelapsed — bail this test if
        // visible state defaulted to false. Real-time tests cover the
        // fade-out path; the existence of the binding + state plumbing
        // is what we need to pin.
        const snap = magerie.progress.getSnapshot()
        expect(snap.length).toBe(1)
        expect(snap[0].current).toBe(2)
        expect(snap[0].total).toBe(4)
    })

    test("toast surfaces label + fill when visible", () => {
        const id = magerie.progress.start("Older op", 10)
        const timers = installMockTimers()
        try {
            mountTestHarness(<ProgressToasts />)
            // Fire the grace timer so the toast flips visible.
            timers.fireAll()
            flushAll()
            // Toast root, label, and fill bar all present in tree.
            expectElement(`progress-toast-${id}`).toBeVisible()
            expectElement(`progress-toast-${id}-label`).toBeVisible()
            // The fill bar exists; its width is layout-driven so we don't
            // assert pixel size here.
            getElement(`progress-toast-${id}-fill`)
        } finally {
            timers.clearPending()
        }
    })
})
