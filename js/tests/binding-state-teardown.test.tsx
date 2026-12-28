// The JS runtime owns the per-runtime binding states (#926 A6), not App.
// They go in reverse creation order before the context does, so the order is
// set by one creation list (scripting/bindings/BindingStates.cpp). These cases pin it to
// App's hand-written teardown list as of A6 (App::TearDownJavaScript, #748):
// a registration change that reorders the states fails here, where the reload
// tests and the golden quit would only catch a crash. RuntimeLedger comes after
// them (#1092): it releases what the script owned natively once every state has
// let go of its callbacks. HeldCallbackState comes last of all (#828): it frees
// the JS functions native work still holds.
//
// A reload with work in flight (#828): a scratch runtime with the real GPU
// bindings starts an async decode and is torn down before it lands, as
// App::ReloadJavaScript tears the app's down. The decode's completion then
// runs against a runtime that is gone; it must call nothing (a raw context
// still ran the old function in the dead runtime), and the function it held
// must have been freed by the teardown, not leaked past it. The memory check
// is Guard Malloc (DYLD_INSERT_LIBRARIES=/usr/lib/libgmalloc.dylib on the
// harness binary), not ASan: any ASan binary hangs at startup on the Mac's
// toolchain (#1087).

import { describe, test, expect, settle } from "./framework"

// App::TearDownJavaScript's order before A6, first destroyed first, and Voice
// Notes' state, which came later (it stops the mic and deletes the read notes).
const TODAY = [
    "VoiceBindingState", "VoiceLinkBindingState",
    "DialogBindingState", "WebSocketBindingState", "MCPBindingState", "WebVideoBindingState", "WebpageBindingState", "HTTPBindingState",
    "ProgressBindingState", "UpdaterBindingState", "DocumentBindingState", "FileSystemBindingState",
    "SettingsBindingState", "BlobStoreBindingState", "CanvasBindingState", "GraphBindingState",
    "ActionLogBindingState", "SessionBindingState", "PipelineBindingState", "ElementBindingState",
    "RuntimeLedger", "HeldCallbackState",
]
// How many of TODAY the runtime holds: all of them since step 2e.
const MOVED = TODAY.length

describe("binding states: the runtime owns them, in today's teardown order (#926 A6)", () => {
    test("the runtime's states go in TODAY's order, ahead of App's", () => {
        expect(magerie._bindingStateTeardownOrderForTests()).toEqual(TODAY.slice(0, MOVED))
    })

    test("a runtime destroys its states in reverse creation order, and finds none after", () => {
        const r = magerie._bindingStateSlotSelfTestForTests()
        expect(r.predicted).toEqual(["C", "B", "A"])
        expect(r.destroyed).toEqual(["C", "B", "A"])
        expect(r.foundAfter).toBe(false)
    })
})

describe("a reload with a callback in flight calls nothing (#828)", () => {
    test("a decode that lands after its runtime was torn down", async () => {
        const completed = () => magerie.getActivityCounters()?.lanes.task.completed ?? 0
        const before = magerie._heldCallbackCountsForTests()
        const completedBefore = completed()
        const callsAtTeardown = magerie._heldCallbackReloadProbeForTests()
        // Liveness: the decode's completion ran on main after the teardown.
        await settle("the decode completion ran", () => completed() > completedBefore,
            { budgetMs: 5000, diagnose: () => JSON.stringify(magerie._heldCallbackCountsForTests()) })
        const after = magerie._heldCallbackCountsForTests()
        expect(`calls after the teardown: ${after.calls - callsAtTeardown}`).toBe("calls after the teardown: 0")
        expect(`functions the teardown freed: ${after.freedAtTeardown - before.freedAtTeardown}`).toBe("functions the teardown freed: 1")
        expect(`completions that found the runtime gone: ${after.lateAfterTeardown - before.lateAfterTeardown}`)
            .toBe("completions that found the runtime gone: 1")
    })
})
