// #1096: SafeJSCall takes and logs a callback's throw itself.
//
// It returned JS_EXCEPTION and left the exception pending. About a third of
// its callers took it within a few lines; the rest dropped the result, and
// the exception stayed pending until something else took it. A pending
// exception is a root outside the heap: in #1092 one left at teardown kept the
// whole runtime alive (29k-58k objects, about 6.7 MB a reload), and the next
// unrelated binding found a stale error. Now SafeJSCall takes it and logs
// "[js] <what> threw: <message>" with the stack, so no call leaves one
// pending. The exception: a binding that hands the throw straight back to its
// own JS caller (the stroke coordinator) uses SafeJSCallPropagating, so that
// caller still sees the user's error.

import { describe, describeIf, test, expect, settle } from "./framework"
import { NativeStrokeCoordinator, hasNativeStrokeCoordinator } from "../src/brush"
import type { BrushSettings } from "../src/brush"

const BASE: BrushSettings = {
    size: 12,
    color: { r: 1, g: 0, b: 0 },
    opacity: 1,
    spacing: 0.15,
    blendMode: "normal",
}

describe("SafeJSCall takes and logs a callback's throw (#1096)", () => {
    test("a native callback that throws leaves no exception pending, and is logged by name", async () => {
        const before = magerie._jsCallStateForTests()
        expect(before.pending).toBe(false)
        let ran = false
        expect(magerie._postToMainThreadQueueForTests(() => {
            ran = true
            throw new Error("boom-1096")
        })).toBe(true)
        // Liveness: the native queue called it.
        await settle("the posted callback ran", () => ran)
        const after = magerie._jsCallStateForTests()
        expect(after.pending).toBe(false)
        expect(after.throws).toBe(before.throws + 1)
        expect(after.lastWhat).toBe("_postToMainThreadQueueForTests callback")
        expect(after.lastMessage).toContain("boom-1096")
    })
})

describeIf(hasNativeStrokeCoordinator(), "a binding that hands a throw back to its JS caller (#1096)", () => {
    test("a throw in onDab still reaches the coordinator's caller, untaken and unlogged", () => {
        const before = magerie._jsCallStateForTests()
        const c = new NativeStrokeCoordinator(() => { throw new Error("dab-boom-1096") })
        expect(() => c.beginStroke(1, 1, 0.5, BASE, "t1096", 0)).toThrow("dab-boom-1096")
        const after = magerie._jsCallStateForTests()
        expect(after.pending).toBe(false)
        expect(after.throws).toBe(before.throws)
    })
})
