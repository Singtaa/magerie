// The brush regen queue is process-global test state, and the runner resets
// it before every top-level suite (registered beside the queue in
// brushRegenQueue.ts).
//
// A suite that mounts a Brush node and ends while its preview regen is queued
// leaves the queue's drain timer pending: suites run back to back with no
// timer tick between them. The next suite's first enqueue found
// drainScheduled set and scheduled nothing, so brush-regen-queue's "drains
// exactly one job per scheduler tick" read [] after the brush preview files,
// and was green alone.

import { describe, test, expect, skip, notInRun, advanceFrames } from "./framework"
import { enqueueBrushRegen, _brushRegenQueueSizeForTests, _setBrushRegenSchedulerForTests } from "../src/node-graph/testing"

/** Set by the suite that leaves a job queued, when it ran in this process (a
 *  sharded run may put the two suites in different shards). */
let leftBehind = false
let leftJobRan = false

describe("brush regen queue: a suite that leaves a job queued", () => {
    test("the job and its drain stay pending when the suite ends", () => {
        enqueueBrushRegen("left-behind", () => { leftJobRan = true })
        expect(_brushRegenQueueSizeForTests()).toBe(1)
        expect(leftJobRan).toBe(false)
        leftBehind = true
    })
})

describe("brush regen queue: the next suite starts with it empty", () => {
    test("its first enqueue schedules a drain, and the old drain runs nothing", () => {
        if (!leftBehind) return skip(notInRun("the suite that leaves a job queued"))
        expect(_brushRegenQueueSizeForTests()).toBe(0)

        const pending: Array<() => void> = []
        const restore = _setBrushRegenSchedulerForTests(drain => { pending.push(drain) })
        try {
            const ran: string[] = []
            enqueueBrushRegen("b1", () => ran.push("b1"))
            expect(pending.length).toBe(1)
            pending.shift()!()
            expect(ran).toEqual(["b1"])
        } finally {
            restore()
        }

        // The reset cleared the left-behind suite's drain timer (#897), so
        // nothing of its own runs, however far the clock moves.
        advanceFrames(4)
        expect(leftJobRan).toBe(false)
    })
})
