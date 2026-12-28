// NodeGraph's debounce timers die with the board (#897).
//
// A zoom arms a 500 ms timer that re-rasterizes text at the new scale through
// magerie.setTextRasterScale, a global. A board unmounted inside that window
// left it running, so it set the scale from a dead board's viewport under
// whatever board (or test) came next. A two-finger pan arms a 150 ms cursor
// reset the same way. Both are cleared on unmount.
//
// The pan half is Mac only: on Windows the board takes no onScroll (a wheel
// zooms natively, NodeGraph's onScroll is undefined there), so no pan timer
// is ever armed.

import React from "react"
import { describe, describeIf, test, expect, mountTestHarness, flushAll, timerMark, timersLeftSince } from "./framework"
import { View } from "magerie-react"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { createBasicTestGraph } from "./node-graph-utils"
import { isWindowsPlatform } from "../src/utils"

/** The timers the gesture armed, then which of them outlive the board. */
function armedThenLeft(gesture: () => boolean, minMs: number, maxMs: number): { armed: string[], left: string[] } {
    mountTestHarness(<NodeGraphTestWrapper initialGraph={createBasicTestGraph()} />)
    flushAll()
    const mark = timerMark()
    expect(gesture()).toBe(true)
    flushAll()
    const armed = timersLeftSince(mark).filter((t) => !t.interval && t.dueInMs >= minMs && t.dueInMs <= maxMs)
    mountTestHarness(<View />)
    const ids = new Set(armed.map((t) => t.id))
    const left = timersLeftSince(mark).filter((t) => ids.has(t.id))
    return {
        armed: armed.map((t) => `${t.name} in ${t.dueInMs} ms`),
        left: left.map((t) => `${t.name} in ${t.dueInMs} ms`),
    }
}

describe("NodeGraph's debounce timers die with the board (#897)", () => {
    test("a zoom's 500 ms text re-raster timer is cleared when the board unmounts", () => {
        const { armed, left } = armedThenLeft(() => magerie.injectMagnifyOnElement("node-graph", 0.3), 300, 500)
        // Liveness: the zoom armed it.
        expect(armed.length).toBeGreaterThan(0)
        expect(left).toEqual([])
    })
})

describeIf(!isWindowsPlatform(), "NodeGraph's pan cursor timer dies with the board (#897, Mac: Windows has no board onScroll)", () => {
    test("a two-finger pan's 150 ms cursor reset is cleared when the board unmounts", () => {
        const { armed, left } = armedThenLeft(() => magerie.injectScrollOnElement("node-graph", 0, -40), 100, 150)
        expect(armed.length).toBeGreaterThan(0)
        expect(left).toEqual([])
    })
}, { platformGated: isWindowsPlatform() })
