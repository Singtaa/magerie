// Record Mode determinism: the board's time-based behaviour reads the board
// clock (js/src/determinism boardNow), which a replay sets to the take's.
// On the wall clock a replay's hold at a gate, a slow frame or a scrub reads
// as time passing: Play runs on past where the take paused it, a Space press
// held through a hold stops being a tap. Each case runs the board clock and
// the wall clock apart and wants the board clock's answer.

import React from "react"
import { describe, test, expect, afterEach, mountTestHarness, flushAll, advanceFrames, wallSleep } from "./framework"
import { View } from "magerie-react"
import { usePipeline } from "../src/pipeline"
import type { UsePipelineResult } from "../src/pipeline"
import { setBoardClock } from "../src/determinism"

describe("Record Mode determinism: the board clock", () => {
    afterEach(() => setBoardClock(null))

    test("Play's time is the board clock's: a pause lands where the take paused", async () => {
        let pipe: UsePipelineResult | null = null
        function Probe() {
            pipe = usePipeline({})
            return <View testID="clock-probe" style={{ width: 10, height: 10 }} />
        }
        let board = 5_000_000
        setBoardClock(() => board)
        mountTestHarness(<Probe />)
        flushAll()
        pipe!.play()
        // 2 s of take time pass in 30 ms of wall (a scrub, say).
        board += 2000
        await wallSleep(30)
        advanceFrames(3)
        pipe!.pause()
        flushAll()
        // Liveness: Play ran.
        expect(pipe!.playbackStore.getSnapshot().currentTime).toBeGreaterThan(0)
        expect(Math.abs(pipe!.playbackStore.getSnapshot().currentTime - 2)).toBeLessThan(0.05)
    })
})
