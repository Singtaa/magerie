// The custom cursor is process-global test state, and the runner clears it
// before every top-level suite (the runner's suite globals, framework/suite-globals.ts), beside
// the cursor override.
//
// BrushCursor sets the brush ring's image as the OS cursor whenever the ring
// shows, and a suite that ended with it up left it for the next suite in its
// shard: mcp-ui-cli's hover pin read "custom cursor set" in Windows shard 1
// (#912), and was green alone.

import { describeIf, test, expect, skip, notInRun } from "./framework"

const probe = () => magerie._cursorStateForTests?.()

/** Set by the suite that leaves it behind, when it ran in this process (a
 *  sharded run may put the two suites in different shards). */
let leftBehind = false

describeIf(probe() !== undefined, "custom cursor: a suite that leaves the brush ring's image set", () => {
    test("setCustomCursor shows in the cursor the window resolves", () => {
        const size = 16
        magerie.setCustomCursor(new Uint8Array(size * size * 4).fill(255).buffer, size, size, size / 2, size / 2)
        expect(probe()!.hasCustom).toBe(true)
        leftBehind = true
    })
})

describeIf(probe() !== undefined, "custom cursor: the next suite starts without it", () => {
    test("the runner cleared it", () => {
        if (!leftBehind) return skip(notInRun("the suite that sets it"))
        expect(probe()!.hasCustom).toBe(false)
    })
})
