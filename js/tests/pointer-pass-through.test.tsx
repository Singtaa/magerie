// A pointer-up handler can pass its press through (#1017): after the up,
// native replays the press, a down and then an up at the down's point with
// its button, pointer id and modifiers, to whatever is under the element that
// asked, as if it weren't there. Only that element's subtree is left out of
// the re-hit-test, once: a replayed up can't ask again. Only the element
// holding the press (or an ancestor) may ask; an up that merely lands on
// another element can't pass a press it never took. An element that never
// asks dispatches exactly as before.

import React from "react"
import { View } from "../src/primitives"
import type { PointerEvent } from "../src/styles"
import { describe, test, expect, mountTestHarness, pointerSequence } from "./framework"

interface Seen { type: string; x: number; y: number; shift: boolean; pointerId: number }

/** `below` records every press it gets; `over` covers it and, when asked,
 *  passes its taps through; `top` covers both and passes too. `stray`
 *  sits on `below` too and asks on every up it gets. `overOutside` puts
 *  `over` where nothing with a handler is under it. */
function mount(o: { over: boolean; overPasses: boolean; top?: boolean; stray?: boolean; overOutside?: boolean }) {
    const below: Seen[] = []
    const over: string[] = []
    const record = (type: string) => (e: PointerEvent) => { below.push({ type, x: e.x, y: e.y, shift: e.shiftKey, pointerId: e.pointerId }) }
    mountTestHarness(
        <View style={{ width: 400, height: 300 }}>
            <View
                testID="pass-below"
                style={{ position: "absolute", left: 50, top: 50, width: 200, height: 150 }}
                onPointerDown={record("down")}
                onPointerUp={record("up")}
                onPress={() => below.push({ type: "click", x: 0, y: 0, shift: false, pointerId: 0 })}
            />
            {o.over && (
                <View
                    testID="pass-over"
                    style={{ position: "absolute", left: o.overOutside ? 300 : 100, top: o.overOutside ? 220 : 80, width: 60, height: 60 }}
                    onPointerDown={() => over.push("down")}
                    onPointerUp={(e: PointerEvent) => { over.push("up"); if (o.overPasses) e.passThrough() }}
                />
            )}
            {o.stray && (
                <View
                    testID="pass-stray"
                    style={{ position: "absolute", left: 200, top: 150, width: 40, height: 40 }}
                    onPointerUp={(e: PointerEvent) => { over.push("stray-up"); e.passThrough() }}
                />
            )}
            {o.top && (
                <View
                    testID="pass-top"
                    style={{ position: "absolute", left: 110, top: 90, width: 40, height: 40 }}
                    onPointerDown={() => over.push("top-down")}
                    onPointerUp={(e: PointerEvent) => { over.push("top-up"); e.passThrough() }}
                />
            )}
        </View>,
    )
    return { below, over }
}

const tap = (x: number, y: number, modifiers = 0) =>
    pointerSequence([{ type: "down", x, y, modifiers }, { type: "up", x, y, modifiers }])

describe("pointer pass-through (#1017)", () => {
    test("a tap that passes through reaches what is under it: down, up and click, at the press's point, with its modifiers", () => {
        const { below, over } = mount({ over: true, overPasses: true })
        tap(130, 110, magerie.Modifier.Shift)
        // Liveness: the overlay had the press first.
        expect(over).toEqual(["down", "up"])
        expect(below.map(s => s.type)).toEqual(["down", "up", "click"])
        expect(below.slice(0, 2).map(s => [s.x, s.y, s.shift])).toEqual([[130, 110, true], [130, 110, true]])
        expect(below[0].pointerId).toBe(below[1].pointerId)
    })

    test("two taps in a row reach it as two presses, so a double-click reads as one", () => {
        const { below, over } = mount({ over: true, overPasses: true })
        tap(130, 110)
        tap(130, 110)
        expect(over).toEqual(["down", "up", "down", "up"])
        expect(below.filter(s => s.type === "down")).toHaveLength(2)
        expect(below.filter(s => s.type === "click")).toHaveLength(2)
    })

    test("an overlay that does not pass through keeps the press", () => {
        const { below, over } = mount({ over: true, overPasses: false })
        tap(130, 110)
        expect(over).toEqual(["down", "up"])
        expect(below).toEqual([])
    })

    test("a press on an ordinary element dispatches exactly as before", () => {
        const { below } = mount({ over: false, overPasses: false })
        tap(80, 70)
        expect(below.map(s => s.type)).toEqual(["down", "up", "click"])
    })

    test("only the asking element is left out, once: a replayed up that asks again is not replayed", () => {
        const { below, over } = mount({ over: true, overPasses: true, top: true })
        tap(130, 110)
        // top passed it to over; over's replayed up asked again, and stopped there.
        expect(over).toEqual(["top-down", "top-up", "down", "up"])
        expect(below).toEqual([])
    })

    test("an up that lands on an element that never took the press can't pass it through", () => {
        const { below, over } = mount({ over: false, overPasses: false, stray: true })
        // Pressed on below, released over stray: stray gets the up and asks.
        pointerSequence([{ type: "down", x: 80, y: 70 }, { type: "move", x: 220, y: 170 }, { type: "up", x: 220, y: 170 }])
        // Liveness: stray had the up, and asked.
        expect(over).toEqual(["stray-up"])
        // No replay: below kept its one real down, and no click.
        expect(below.map(s => s.type)).toEqual(["down"])
    })

    test("with nothing under it, a pass-through is a no-op", () => {
        const { below, over } = mount({ over: true, overPasses: true, overOutside: true })
        tap(330, 250)
        // Liveness: the overlay had the press and asked; it isn't pressed again.
        expect(over).toEqual(["down", "up"])
        expect(below).toEqual([])
    })
})
