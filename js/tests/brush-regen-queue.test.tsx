// Brush regen queue (#311).
// One stroke commit invalidates every brush node fed by the painted image;
// the queue drains ONE regen per frame so pen-lift doesn't stall 300+ ms.

import { describe, test, expect } from "./framework"
import {
    enqueueBrushRegen,
    cancelBrushRegen,
} from "../src/node-graph/brush/brushRegenQueue"
import { _brushRegenQueueSizeForTests, _setBrushRegenSchedulerForTests } from "../src/node-graph/testing"

/** Manual scheduler: collects drain callbacks; step() runs exactly one. */
function manualScheduler() {
    const pending: Array<() => void> = []
    const restore = _setBrushRegenSchedulerForTests(drain => { pending.push(drain) })
    return {
        restore,
        step: () => {
            const next = pending.shift()
            if (next) next()
        },
        pendingCount: () => pending.length,
    }
}

describe("brush regen queue (#311)", () => {
    test("drains exactly one job per scheduler tick", () => {
        const s = manualScheduler()
        try {
            const ran: string[] = []
            for (const id of ["b1", "b2", "b3"]) {
                enqueueBrushRegen(id, () => ran.push(id))
            }
            expect(_brushRegenQueueSizeForTests()).toBe(3)
            expect(ran.length).toBe(0)          // nothing runs synchronously

            s.step()
            expect(ran).toEqual(["b1"])         // one per frame
            s.step()
            expect(ran).toEqual(["b1", "b2"])
            s.step()
            expect(ran).toEqual(["b1", "b2", "b3"])
            expect(_brushRegenQueueSizeForTests()).toBe(0)
        } finally {
            s.restore()
        }
    })

    test("re-enqueueing a node coalesces to the latest job", () => {
        const s = manualScheduler()
        try {
            const ran: string[] = []
            enqueueBrushRegen("b1", () => ran.push("stale"))
            enqueueBrushRegen("b1", () => ran.push("fresh"))
            expect(_brushRegenQueueSizeForTests()).toBe(1)
            s.step()
            expect(ran).toEqual(["fresh"])
        } finally {
            s.restore()
        }
    })

    test("cancel drops a pending job (unmount path)", () => {
        const s = manualScheduler()
        try {
            const ran: string[] = []
            enqueueBrushRegen("b1", () => ran.push("b1"))
            enqueueBrushRegen("b2", () => ran.push("b2"))
            cancelBrushRegen("b1")
            s.step()
            s.step()
            expect(ran).toEqual(["b2"])
        } finally {
            s.restore()
        }
    })

    test("a throwing job does not wedge the queue", () => {
        const s = manualScheduler()
        try {
            const ran: string[] = []
            enqueueBrushRegen("bad", () => { throw new Error("regen failed") })
            enqueueBrushRegen("good", () => ran.push("good"))
            try { s.step() } catch { /* the throw propagates to the scheduler tick */ }
            s.step()
            expect(ran).toEqual(["good"])
            expect(_brushRegenQueueSizeForTests()).toBe(0)
        } finally {
            s.restore()
        }
    })

    test("idle queue re-arms after fully draining", () => {
        const s = manualScheduler()
        try {
            const ran: string[] = []
            enqueueBrushRegen("b1", () => ran.push("b1"))
            s.step()
            expect(ran).toEqual(["b1"])
            // Queue went idle; a new enqueue must schedule a fresh drain.
            enqueueBrushRegen("b2", () => ran.push("b2"))
            expect(s.pendingCount()).toBe(1)
            s.step()
            expect(ran).toEqual(["b1", "b2"])
        } finally {
            s.restore()
        }
    })
})
