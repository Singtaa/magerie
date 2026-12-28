// Host-driven animation clock (#676)
//
// A demo take advances a VIRTUAL clock by 1/fps per frame while spending
// 40-70ms of wall on that frame, and renders the same frame several times (the
// #669 settle pump). Element animations were ticked by BOTH `advanceTime` (the
// virtual delta) and every `App::Update` (real elapsed time), so a 100ms hover
// fade covered 1.4 frames in a take that rendered at 70.6ms/frame and 2.0 in
// one that rendered at 48.9, and two takes of `node-graph` disagreed on the two
// frames where the cursor crossed the Export button.
//
// `magerie.setAnimationClockMs(ms)` makes a frame's animation advance a
// function of the PUSHED value alone: renders inside one frame move nothing,
// and the same pushed sequence produces the same values however slowly the
// machine rendered it. null hands animations back to the wall clock, which is
// what production runs on and what the last test here pins.
//
// The counter these tests assert against is the RENDER COUNT, the same way
// #674 asserted against the ants' fire count: the bug is that a value moved
// with how many times a frame happened to be rendered.

import { useState, useCallback } from "react"
import { View, Pressable, Text } from "magerie-react"
import {
    describe,
    test,
    expect,
    beforeEach,
    afterEach,
    advanceFrames,
    getRect,
    mountTestHarness,
} from "./framework"

/** Burn real wall time, the way a recorded frame does. Deliberately a busy
 *  loop and not a timer: the point is elapsed WALL time between renders, and a
 *  `setTimeout` here would be measuring the timer queue instead. */
function burnWallMs(ms: number): void {
    const until = Date.now() + ms
    while (Date.now() < until) { /* spin */ }
}

const DURATION = 300

function ClockHarness() {
    const [wide, setWide] = useState(false)
    const toggle = useCallback(() => setWide(w => !w), [])

    return (
        <View testID="clock-harness" style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 8 }}>
            <View
                testID="fade-target"
                style={{
                    width: wide ? 200 : 0,
                    height: 30,
                    overflow: "hidden",
                    backgroundColor: "#38bdf8",
                    transition: `width ${DURATION}ms ease-out`,
                }}
            />
            <Pressable testID="toggle-btn" onPress={toggle}
                style={{ marginTop: 8, padding: 8, backgroundColor: "#555" }}>
                <Text style={{ color: "#fff" }}>Toggle</Text>
            </Pressable>
        </View>
    )
}

/** Start the transition and leave it mid-flight, with a take clock installed
 *  at `atMs`. Returns the width the frame settled on. */
function startTakeAt(atMs: number): number {
    magerie.setAnimationClockMs(0)
    magerie.injectClickOnElement("toggle-btn")
    magerie.flushLayout()
    magerie.setAnimationClockMs(atMs)
    magerie.forceRender()
    magerie.flushLayout()
    return getRect("fade-target").width
}

describe("Animation take clock (#676)", () => {
    beforeEach(() => {
        mountTestHarness(<ClockHarness />)
        advanceFrames(2)
    })

    afterEach(() => {
        // Never leave the clock installed: every other suite in this run
        // animates on the wall clock, and a frozen one would look like a
        // transition that silently stopped working.
        magerie.setAnimationClockMs(null)
    })

    test("a frame rendered eight more times is the frame rendered once", () => {
        const once = startTakeAt(1000 / 60)

        // Liveness: the claim below is worth nothing if the transition never
        // started or had already finished. It has to be MID-FLIGHT.
        expect(once > 0 && once < 200).toBe(true)

        // What a take actually does to a frame it has already rendered: the
        // settle pump renders it again until the pipeline is quiet, and each
        // of those passes costs real time.
        for (let i = 0; i < 8; i++) {
            burnWallMs(6)
            magerie.forceRender()
            magerie.flushLayout()
        }

        expect(getRect("fade-target").width).toBe(once)
    })

    test("the same pushed frames give the same widths at any render speed", () => {
        const frames = [1, 2, 3, 4, 5, 6].map(f => (f * 1000) / 60)

        const run = (wallMsPerFrame: number): number[] => {
            magerie.setAnimationClockMs(0)
            magerie.injectClickOnElement("toggle-btn")
            magerie.flushLayout()
            const widths: number[] = []
            for (const ms of frames) {
                magerie.setAnimationClockMs(ms)
                burnWallMs(wallMsPerFrame)
                magerie.forceRender()
                magerie.flushLayout()
                widths.push(getRect("fade-target").width)
            }
            magerie.setAnimationClockMs(null)
            return widths
        }

        // A fast machine and a slow one, which is all "two takes of one shot"
        // ever means.
        const fast = run(0)
        mountTestHarness(<ClockHarness />)
        advanceFrames(2)
        const slow = run(12)

        // Liveness again: a transition that never moved would pass trivially.
        expect(fast[0] < fast[fast.length - 1]).toBe(true)
        expect(fast.join(",")).toBe(slow.join(","))
    })

    test("clearing the clock hands animations back to the wall clock", () => {
        // Production has no take driving it, and must keep animating off real
        // elapsed time - this is the half of the change that could regress
        // silently, since every transition in the app goes through here.
        magerie.setAnimationClockMs(null)
        magerie.injectClickOnElement("toggle-btn")
        magerie.flushLayout()
        magerie.forceRender()
        magerie.flushLayout()
        const before = getRect("fade-target").width

        burnWallMs(80)
        magerie.forceRender()
        magerie.flushLayout()

        expect(getRect("fade-target").width > before).toBe(true)
    })
})
