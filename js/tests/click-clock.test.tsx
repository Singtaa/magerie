// The clock injected clicks are stamped by (#1202). A double press is judged
// by its presses' stamps (src/utils/pressTime.ts); an unstamped click fell
// back to the wall clock, so a stall on a loaded machine between a test's two
// clicks split its double click into two singles (frame-group-select-paths,
// "Expected 50 to be 10"). Under --test, click() and the native click
// injectors stamp each press from a clock that moves a fixed step a click and
// by magerie.advanceTime, never by wall time.

import React from "react"
import { describe, test, expect, mountTestHarness, click, doubleClick, clickAt, getRect, pointerSequence } from "./framework"
import { View } from "magerie-react"
import { pressTime, isDoublePress } from "../src/utils"
import type { PressTime } from "../src/utils/types"

/** Each press on the pad: its stamp as an event carries it, and its press time. */
interface Press { stamp: number; at: PressTime }

function mountPad(onPress?: () => void): Press[] {
    const presses: Press[] = []
    mountTestHarness(
        <View style={{ flex: 1, padding: 40 }}>
            <View
                testID="clock-pad"
                style={{ width: 120, height: 60, backgroundColor: "#3a6ea5" }}
                onPointerDown={(e: { timestamp?: number }) => {
                    presses.push({ stamp: e.timestamp ?? 0, at: pressTime(e) })
                    onPress?.()
                }}
            />
        </View>,
    )
    magerie.flushLayout()
    return presses
}

/** Busy-wait `ms` of wall time: the main thread stalled, as under load. */
function stall(ms: number): void {
    const end = Date.now() + ms
    while (Date.now() < end) { /* the machine is busy */ }
}

const WINDOW_MS = 450

describe("injected clicks carry the test clock's stamps (#1202)", () => {
    test("a double click stays one when the handler stalls past the double-press window", () => {
        let first = true
        const presses = mountPad(() => {
            if (first) { first = false; stall(500) }
        })
        doubleClick("clock-pad")
        expect(presses.length).toBe(2)
        expect(presses[0].at.fromEvent).toBe(true)
        expect(presses[1].at.fromEvent).toBe(true)
        // 0.5 s of wall clock passed between the two presses; their stamps are a
        // click apart (seconds as a double, so to a microsecond, not exactly).
        expect(presses[1].at.ms - presses[0].at.ms).toBeCloseTo(50, 3)
        expect(isDoublePress(presses[0].at, presses[1].at, WINDOW_MS)).toBe(true)
    })

    test("two clicks a test spaces with advanceTime past the window are two singles", () => {
        const presses = mountPad()
        click("clock-pad")
        magerie.advanceTime(500)
        click("clock-pad")
        expect(presses.length).toBe(2)
        expect(presses[1].at.ms - presses[0].at.ms).toBeCloseTo(550, 3)
        expect(isDoublePress(presses[0].at, presses[1].at, WINDOW_MS)).toBe(false)
    })

    test("every click injector stamps; the stamps only move forward", () => {
        const presses = mountPad()
        const r = getRect("clock-pad")
        click("clock-pad")
        clickAt(r.x + 10, r.y + 10)
        magerie.injectClickOnElement("clock-pad", { offsetX: 5, offsetY: 5 })
        magerie.injectClick(r.x + 20, r.y + 20)
        expect(presses.length).toBe(4)
        for (const p of presses) expect(p.stamp).toBeGreaterThan(0)
        for (let i = 1; i < presses.length; i++) expect(presses[i].stamp).toBeGreaterThan(presses[i - 1].stamp)
    })

    test("a pointer event a test injects by hand keeps the stamp it gives, or none", () => {
        const presses = mountPad()
        const r = getRect("clock-pad")
        const x = r.x + r.width / 2, y = r.y + r.height / 2
        pointerSequence([{ type: "down", x, y, timestamp: 7 }, { type: "up", x, y, timestamp: 7.01 }])
        pointerSequence([{ type: "down", x, y }, { type: "up", x, y }])
        expect(presses.map(p => p.stamp)).toEqual([7, 0])
        expect(presses[1].at.fromEvent).toBe(false)
    })
})
