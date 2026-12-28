// A task-queue completion that throws keeps the rest of its batch (#826).
//
// ProcessCompletions swaps the whole batch out before running it. A
// completion that threw used to take every completion after it with it, so
// one bad completion could leave an unrelated task waiting forever: an
// eval-lane slice's lost completion leaves its pipeline in flight for good,
// and that pipeline never ticks again. The throw is still the caller's to
// report; the rest of the batch defers to the next drain.

import { describe, test, expect } from "./framework"

describe("task queue: a throwing completion (#826)", () => {
    test("the completions after it in the batch still run on the next drain", () => {
        const r = magerie._taskQueueThrowingBatchForTests()
        expect(r.error).toBe("completion threw")
        expect(r.order).toBe("abc")
    })
})
