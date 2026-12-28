// The progress registry is process-global test state, and the runner clears
// what a suite left in it before every top-level suite (the runner's suite
// globals, framework/suite-globals.ts).
//
// An entry stays in the native registry until something calls clear, and the
// one thing that does, ProgressToasts, goes with the app it was mounted in. So
// a suite that ended with an op done, failed or still running left its entry
// for the next suite in its shard, and the next whole-app mount showed it as
// a toast at once, in the board's bottom right corner: in Mac shard 4 (28 Oct
// 2026) "progress-toast-37" covered the Frame inspector in
// frame-contents-inspector's whole-app test, which was green alone.

import { describe, test, expect, skip, notInRun } from "./framework"

const live = () => magerie.progress.getSnapshot().map(e => e.id)

/** Set by the suite that leaves them behind, when it ran in this process (a
 *  sharded run may put the two suites in different shards). */
let leftBehind: number[] = []

describe("progress registry: a suite that leaves entries in it", () => {
    test("a done entry and a running one stay until something clears them", () => {
        const done = magerie.progress.start("Left done", 1)
        magerie.progress.done(done)
        const running = magerie.progress.start("Left running", 0)
        expect(live()).toContain(done)
        expect(live()).toContain(running)
        leftBehind = [done, running]
    })
})

describe("progress registry: the next suite starts without them", () => {
    test("the runner cleared them", () => {
        if (leftBehind.length === 0) return skip(notInRun("the suite that leaves them"))
        for (const id of leftBehind) expect(live()).not.toContain(id)
    })
})
