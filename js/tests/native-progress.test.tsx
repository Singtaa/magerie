// Native magerie.progress binding contract test.
//
// Covers the full surface of the native ProgressRegistry exposed via
// magerie.progress.* — start/update/done/fail/cancel/clear/isCancelled/
// getSnapshot/subscribe. The registry is per-App so tests share one
// instance; each test starts with a clean slate by clearing all entries
// it created.

import { describe, test, expect, beforeEach } from "./framework"

function clearAll() {
    for (const e of magerie.progress.getSnapshot()) {
        magerie.progress.cancel(e.id)
        magerie.progress.clear(e.id)
    }
}

describe("magerie.progress", () => {
    beforeEach(() => { clearAll() })

    test("start returns a non-zero id and adds the entry", () => {
        const id = magerie.progress.start("Importing", 10)
        expect(id).toBeGreaterThan(0)
        const snap = magerie.progress.getSnapshot()
        expect(snap.length).toBe(1)
        expect(snap[0].id).toBe(id)
        expect(snap[0].label).toBe("Importing")
        expect(snap[0].current).toBe(0)
        expect(snap[0].total).toBe(10)
        expect(snap[0].status).toBe("active")
    })

    test("start with omitted total defaults to indeterminate", () => {
        const id = magerie.progress.start("Probing")
        const e = magerie.progress.getSnapshot().find(x => x.id === id)!
        expect(e.total).toBe(0)
    })

    test("update advances current and reaching total auto-emits", () => {
        const id = magerie.progress.start("Step", 5)
        magerie.progress.update(id, 5)
        const e = magerie.progress.getSnapshot().find(x => x.id === id)!
        expect(e.current).toBe(5)
    })

    test("update ignores non-monotonic input", () => {
        const id = magerie.progress.start("Step", 100)
        magerie.progress.update(id, 50)
        magerie.progress.update(id, 30) // earlier value — must be ignored
        const e = magerie.progress.getSnapshot().find(x => x.id === id)!
        expect(e.current).toBe(50)
    })

    test("update clamps current to total", () => {
        const id = magerie.progress.start("Step", 10)
        magerie.progress.update(id, 99)
        const e = magerie.progress.getSnapshot().find(x => x.id === id)!
        expect(e.current).toBe(10)
    })

    test("done snaps current to total and flips status", () => {
        const id = magerie.progress.start("Step", 7)
        magerie.progress.update(id, 3)
        magerie.progress.done(id)
        const e = magerie.progress.getSnapshot().find(x => x.id === id)!
        expect(e.status).toBe("done")
        expect(e.current).toBe(7)
    })

    test("fail records error message", () => {
        const id = magerie.progress.start("Step", 0)
        magerie.progress.fail(id, "disk full")
        const e = magerie.progress.getSnapshot().find(x => x.id === id)!
        expect(e.status).toBe("failed")
        expect(e.error).toBe("disk full")
    })

    test("cancel flips status AND sets isCancelled", () => {
        const id = magerie.progress.start("Step", 50)
        expect(magerie.progress.isCancelled(id)).toBe(false)
        magerie.progress.cancel(id)
        expect(magerie.progress.isCancelled(id)).toBe(true)
        const e = magerie.progress.getSnapshot().find(x => x.id === id)!
        expect(e.status).toBe("cancelled")
    })

    test("isCancelled returns false for unknown id", () => {
        expect(magerie.progress.isCancelled(999999)).toBe(false)
    })

    test("clear removes terminal entries but not active ones", () => {
        const active = magerie.progress.start("Active", 10)
        const done = magerie.progress.start("Done", 10)
        magerie.progress.done(done)
        magerie.progress.clear(active)  // active — must be a no-op
        magerie.progress.clear(done)    // terminal — should remove
        const snap = magerie.progress.getSnapshot()
        expect(snap.find(x => x.id === active)).toBeTruthy()
        expect(snap.find(x => x.id === done)).toBeFalsy()
    })

    test("update after done is a no-op", () => {
        const id = magerie.progress.start("Step", 10)
        magerie.progress.done(id)
        magerie.progress.update(id, 3) // ignored
        const e = magerie.progress.getSnapshot().find(x => x.id === id)!
        expect(e.status).toBe("done")
        expect(e.current).toBe(10)
    })

    test("snapshot is sorted by id", () => {
        const a = magerie.progress.start("A", 1)
        const b = magerie.progress.start("B", 1)
        const c = magerie.progress.start("C", 1)
        const snap = magerie.progress.getSnapshot()
        const ids = snap.map(e => e.id)
        const sorted = [...ids].sort((x, y) => x - y)
        expect(ids).toEqual(sorted)
        // sanity: order matches creation
        expect(ids).toEqual([a, b, c])
    })

    test("subscribe fires synchronously on every mutation", () => {
        const calls: number[] = []
        const sub = magerie.progress.subscribe((entries) => {
            calls.push(entries.length)
        })

        const id = magerie.progress.start("S", 4)
        // start fires once
        expect(calls.length).toBe(1)
        expect(calls[calls.length - 1]).toBe(1)

        // Reaching total always emits (one of the un-throttled cases).
        magerie.progress.update(id, 4)
        const afterUpdate = calls.length
        expect(afterUpdate).toBeGreaterThanOrEqual(2)

        magerie.progress.done(id)
        expect(calls.length).toBeGreaterThan(afterUpdate)

        sub.unsubscribe()
    })

    test("unsubscribe stops notifications", () => {
        let count = 0
        const sub = magerie.progress.subscribe(() => { count++ })
        magerie.progress.start("X", 0)
        const before = count
        sub.unsubscribe()
        magerie.progress.start("Y", 0)
        expect(count).toBe(before) // no further callbacks after unsubscribe
    })

    test("operations on unknown ids are no-ops (no throw)", () => {
        expect(() => {
            magerie.progress.update(999999, 1)
            magerie.progress.done(999999)
            magerie.progress.fail(999999, "x")
            magerie.progress.cancel(999999)
            magerie.progress.clear(999999)
        }).not.toThrow()
    })
})
