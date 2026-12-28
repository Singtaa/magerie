// Record Mode determinism: live-pointer catch-up (#488/#511) judges a live
// stroke against the physical pointer, which a take does not hold. Under
// macOS 26 event pacing it drops stale samples, synthesizes samples where the
// cursor ran ahead, and ends a stroke when the button reads up before the Up
// arrives. A replay sends the take's raw samples as injected input, which
// catch-up never judges, so without the take's decisions the replayed stroke
// inks the stale samples and lacks the synthesized tail.

import { describeIf, test, expect, afterEach, diffPixels } from "./framework"
import { livePointerCatchup } from "../src/node-graph/hooks"
import { beginTake, endTake, newTakeSalt, setBoardClock, setLivePointerDecisionSink, setLivePointerDecisionSource } from "../src/determinism"
import type { LivePointerDecision } from "../src/determinism"
import { isGPUAvailable } from "../src/pipeline"
import { mountPainter, pacedStroke } from "./live-pointer-take"
import type { LivePointer } from "./live-pointer-take"

/** The board clock a take runs on: a frame is 16 ms of it, on both runs. */
let clockMs = 0
function frame(ms = 16): void {
    clockMs += ms
    magerie.forceRender()
}

describeIf(isGPUAvailable(), "Record Mode determinism: live-pointer catch-up", () => {
    afterEach(() => {
        setBoardClock(null)
        endTake()
        setLivePointerDecisionSink(null)
        setLivePointerDecisionSource(null)
        livePointerCatchup.setPointerSource(null)
    })

    test("a replay plays the take's drops, synthesized samples and forced lift, and paints the take's pixels", async () => {
        const salt = newTakeSalt()
        setBoardClock(() => clockMs)

        // Recording, with the physical pointer.
        const decisions: LivePointerDecision[] = []
        let cursor: LivePointer = null
        livePointerCatchup.setPointerSource(() => cursor)
        setLivePointerDecisionSink((d) => decisions.push(d))
        clockMs = 0
        beginTake(salt)
        const live = mountPainter("live-take-recorded")
        await pacedStroke(live, (at) => { cursor = at }, frame)
        const recorded = live.pixels()
        endTake()
        setLivePointerDecisionSink(null)
        // Liveness: the take holds each kind of decision.
        expect(decisions.filter((d) => "drop" in d).length).toBeGreaterThan(0)
        expect(decisions.filter((d) => "synth" in d).length).toBeGreaterThan(0)
        expect(decisions.filter((d) => "lift" in d).length).toBe(1)

        // Replay: injected samples, the physical pointer somewhere else.
        livePointerCatchup.setPointerSource(() => ({ x: 900, y: 900, buttons: 0 }))
        setLivePointerDecisionSource((stroke) => decisions.filter((d) => d.stroke === stroke))
        clockMs = 0
        beginTake(salt)
        const replay = mountPainter("live-take-replayed")
        await pacedStroke(replay, null, frame)

        expect(diffPixels(recorded, replay.pixels()).count).toBe(0)
    })
})
