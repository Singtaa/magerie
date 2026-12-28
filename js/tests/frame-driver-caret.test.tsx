// Frames only for drawing (src/core/runtime/MainLoop.h): a focused caret.
//
// The caret's next toggle is a deadline (App::NextDeadline). When nothing else
// frames, that deadline is answered by App::Service, not by a frame. Service
// used to leave the toggle to Update, so a due blink stayed due: the loop ran
// Service back to back (thousands of passes a second) and the caret froze in
// its last phase.
//
// One long timer, no polling (a polling timer is itself a deadline): over
// 1.5 s with only a focused caret pending, the blink deadlines are answered
// (at least two service passes) and the loop does not spin (far fewer than a
// spin's thousands). Counts, not pixels: reading pixels would force a frame,
// which would do the toggle for it.

import { View, TextInput } from "magerie-react"
import { describeIf, test, expect, flushAll, mountTestHarness, wallSleep } from "./framework"

const hooksPresent = typeof magerie !== "undefined" &&
    typeof magerie._frameLoopCountsForTests === "function"

function Harness() {
    return (
        <View testID="fdc-root" style={{ width: 320, height: 80, padding: 12 }}>
            <TextInput testID="fdc-input" value="" onChangeText={() => {}} style={{ width: 260, height: 34 }} />
        </View>
    )
}

describeIf(hooksPresent, "frame driver: a focused caret", () => {
    test("blinks on its deadline without the loop spinning", async () => {
        mountTestHarness(<Harness />)
        flushAll()
        magerie.setFocusByTestId("fdc-input")
        flushAll()
        let c0, c1
        try {
            await wallSleep(300)   // the mount's own frames settle
            c0 = magerie._frameLoopCountsForTests()
            await wallSleep(1500)  // ~2.8 blink intervals of 530 ms (wall time)
            c1 = magerie._frameLoopCountsForTests()
        } finally {
            // An empty board: the focused input (and its blink) must not
            // outlive this test into a later file that measures idle.
            mountTestHarness(<View />)
            flushAll()
        }
        const services = c1.services - c0.services
        expect(services).toBeGreaterThanOrEqual(2)
        // A failure names what else woke the loop (a full run: an earlier
        // suite's timer still pending), so it can be told from a spin.
        const timers = (magerie.getActivityCounters?.()?.pendingTimers ?? [])
            .map(t => `${t.name || "?"}:${t.interval ? "every" : "in"} ${t.interval ? t.delayMs : t.dueInMs}ms`)
        expect(services < 60 ? "quiet" : `${services} services; pending timers: ${timers.join(", ")}`).toBe("quiet")
    })
})
