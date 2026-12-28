import React, { useState } from "react"
import { describe, test, expect, beforeEach, mountTestHarness, flushAll, getRect, pointerSequence } from "./framework"
import { View, Text } from "../src/components"

describe("Cursor Style", () => {
    describe("Basic cursor prop", () => {
        test("cursor style is applied to element", () => {
            mountTestHarness(
                <View testID="box" style={{ width: 100, height: 100, cursor: "pointer" }} />
            )
            const el = magerie.findElementByTestId("box")
            expect(el).toBeDefined()
            expect(el!.getStyle("cursor")).toBe("pointer")
        })

        test("cursor style updates on change", () => {
            function TestComponent() {
                const [cursor, setCursor] = useState<"pointer" | "text">("pointer")
                return (
                    <View style={{ flex: 1 }}>
                        <View
                            testID="box"
                            style={{ width: 100, height: 100, cursor }}
                            onPointerDown={() => setCursor("text")}
                        />
                    </View>
                )
            }
            mountTestHarness(<TestComponent />)

            const el = magerie.findElementByTestId("box")
            expect(el).toBeDefined()
            expect(el!.getStyle("cursor")).toBe("pointer")

            // Click to change cursor
            magerie.injectClickOnElement("box")
            flushAll()

            expect(el!.getStyle("cursor")).toBe("text")
        })

        test("cursor removal resets to default", () => {
            function TestComponent() {
                const [showCursor, setShowCursor] = useState(true)
                return (
                    <View style={{ flex: 1 }}>
                        <View
                            testID="box"
                            style={{ width: 100, height: 100, cursor: showCursor ? "grab" : undefined }}
                            onPointerDown={() => setShowCursor(false)}
                        />
                    </View>
                )
            }
            mountTestHarness(<TestComponent />)

            const el = magerie.findElementByTestId("box")
            expect(el).toBeDefined()
            expect(el!.getStyle("cursor")).toBe("grab")

            // Click to remove cursor
            magerie.injectClickOnElement("box")
            flushAll()

            // Should reset to empty string (default)
            const cursorVal = el!.getStyle("cursor")
            expect(cursorVal === "" || cursorVal === "default" || cursorVal === null).toBe(true)
        })
    })

    describe("Cursor on different element types", () => {
        test("cursor on Text element", () => {
            mountTestHarness(
                <Text testID="label" style={{ cursor: "text" }}>Hello</Text>
            )
            const el = magerie.findElementByTestId("label")
            expect(el).toBeDefined()
            expect(el!.getStyle("cursor")).toBe("text")
        })

        test("cursor values", () => {
            // Test a variety of cursor values
            const cursors = [
                "default", "pointer", "text", "move", "grab", "grabbing",
                "crosshair", "not-allowed", "col-resize", "row-resize",
                "ns-resize", "ew-resize", "wait", "help", "none",
            ] as const

            for (const cursor of cursors) {
                mountTestHarness(
                    <View testID="box" style={{ width: 50, height: 50, cursor }} />
                )
                const el = magerie.findElementByTestId("box")
                expect(el).toBeDefined()
                expect(el!.getStyle("cursor")).toBe(cursor)
            }
        })
    })

    describe("Cursor override", () => {
        test("setCursorOverride invalidates cached cursor so post-clear resolve re-fires", () => {
            // Regression for the lasso-transform bug: pressing Cmd+T sets
            // override "default" then Enter clears it. ResolveCursorFromHover
            // walks the hover path AFTER the clear and finds the lasso input
            // layer's "crosshair" — but if _currentCursorStyle still holds
            // the pre-override "crosshair" cached value, the diff in
            // ResolveCursorFromHover short-circuits and never calls the
            // platform cursor-change callback. The platform is left showing
            // the override's last value (system arrow). Fix: clear
            // _currentCursorStyle whenever the override changes.
            mountTestHarness(
                <View testID="layer" style={{ width: 320, height: 240, cursor: "crosshair" }} />,
            )
            const r = getRect("layer")
            // Park the pointer over the element so it's on the hover path.
            // OnPointerEvent resolves the cursor via ResolveCursorFromHover.
            pointerSequence([{ type: "move", x: r.x + r.width / 2, y: r.y + r.height / 2 }])
            expect(magerie.getCurrentCursorStyle()).toBe("crosshair")

            // The bug: setting an override should invalidate the cached
            // resolved cursor (because the override path skips
            // ResolveCursorFromHover, the cache is now stale relative to
            // what the platform shows).
            magerie.setCursorOverride("default")
            expect(magerie.getCurrentCursorStyle()).toBe("")
            magerie.setCursorOverride("")
            expect(magerie.getCurrentCursorStyle()).toBe("")

            // Re-resolve via a pointer move at the same position. With the
            // fix, _currentCursorStyle is empty so the resolved "crosshair"
            // diffs and the platform callback fires. Without the fix, the
            // stale "crosshair" cache would suppress the callback.
            pointerSequence([{ type: "move", x: r.x + r.width / 2, y: r.y + r.height / 2 }])
            expect(magerie.getCurrentCursorStyle()).toBe("crosshair")
        })
    })

    // #101: with the pointer still, a commit that changes what is under it
    // resolves the cursor on the next frame (App::Update's hover walk and
    // ResolveCursorFromHover), not on the next move. forceRender runs one
    // Update. Each case first reads the stale cursor, so the frame is what
    // moved it.
    describe("A still pointer: the next frame resolves the cursor", () => {
        let set: ((v: boolean) => void) | null = null
        beforeEach(() => { set = null })

        function park(testID: string): void {
            const r = getRect(testID)
            pointerSequence([{ type: "move", x: r.x + r.width / 2, y: r.y + r.height / 2 }])
        }

        function commit(v: boolean): void {
            set!(v)
            flushAll()
        }

        test("the hovered element's cursor swaps: the frame takes the new one", () => {
            function Swap() {
                const [on, setOn] = useState(false)
                set = setOn
                return <View testID="box" style={{ width: 200, height: 200, cursor: on ? "text" : "crosshair" }} />
            }
            mountTestHarness(<Swap />)
            park("box")
            expect(magerie.getCurrentCursorStyle()).toBe("crosshair")

            commit(true)
            expect(magerie.getCurrentCursorStyle()).toBe("crosshair")
            magerie.forceRender()
            expect(magerie.getCurrentCursorStyle()).toBe("text")
        })

        test("the hovered element drops its cursor (Lasso then V): the frame gives the default back", () => {
            function Drop() {
                const [on, setOn] = useState(true)
                set = setOn
                return <View testID="box" style={{ width: 200, height: 200, cursor: on ? "crosshair" : undefined }} />
            }
            mountTestHarness(<Drop />)
            park("box")
            expect(magerie.getCurrentCursorStyle()).toBe("crosshair")

            commit(false)
            expect(magerie.getCurrentCursorStyle()).toBe("crosshair")
            magerie.forceRender()
            expect(magerie.getCurrentCursorStyle()).toBe("")
        })

        test("an overlay turns pointerEvents on (Brush then Lasso): the frame takes its cursor", () => {
            function Overlay() {
                const [on, setOn] = useState(false)
                set = setOn
                return (
                    <View testID="under" style={{ width: 200, height: 200, cursor: "pointer" }}>
                        <View
                            testID="overlay"
                            style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, cursor: "crosshair", pointerEvents: on ? "auto" : "none" }}
                        />
                    </View>
                )
            }
            mountTestHarness(<Overlay />)
            park("overlay")
            expect(magerie.getCurrentCursorStyle()).toBe("pointer")

            commit(true)
            expect(magerie.getCurrentCursorStyle()).toBe("pointer")
            magerie.forceRender()
            expect(magerie.getCurrentCursorStyle()).toBe("crosshair")

            commit(false)
            magerie.forceRender()
            expect(magerie.getCurrentCursorStyle()).toBe("pointer")
        })

        test("an override set and cleared: the frame resolves the hovered cursor again", () => {
            mountTestHarness(<View testID="box" style={{ width: 200, height: 200, cursor: "crosshair" }} />)
            park("box")
            expect(magerie.getCurrentCursorStyle()).toBe("crosshair")

            magerie.setCursorOverride("grab")
            magerie.forceRender()
            expect(magerie.getCurrentCursorStyle()).toBe("")
            magerie.setCursorOverride("")
            expect(magerie.getCurrentCursorStyle()).toBe("")
            magerie.forceRender()
            expect(magerie.getCurrentCursorStyle()).toBe("crosshair")
        })
    })
})
