// Tests for ResizableDivider component

import React, { useState } from "react"
import { View, ResizableDivider } from "magerie-react"
import { describe, test, expect, mountTestHarness, getElement, getRect, pointerSequence } from "./framework"

describe("ResizableDivider", () => {
    function TestHarness({ initial = 200, min = 100, max = 400 }: { initial?: number; min?: number; max?: number }) {
        const [size, setSize] = useState(initial)
        return (
            <View testID="container" style={{ flex: 1, flexDirection: "row" }}>
                <View testID="panel" style={{ width: size, height: 400 }} />
                <ResizableDivider
                    direction="vertical"
                    size={size}
                    onSizeChange={setSize}
                    minSize={min}
                    maxSize={max}
                    thickness={6}
                />
                <View style={{ flex: 1, height: 400 }} />
                {/* Debug: expose size as element width */}
                <View testID="debug-size" style={{ position: "absolute", top: -100, width: size, height: 1 }} />
            </View>
        )
    }

    function getSize(): number {
        return getRect("debug-size").width
    }

    function getDividerCenter(): { x: number; y: number } {
        const rect = getElement("resizable-divider").getScreenRect()
        return {
            x: rect.x + rect.width / 2,
            y: rect.y + rect.height / 2,
        }
    }

    test("renders divider element", () => {
        mountTestHarness(<TestHarness />)
        const divider = getElement("resizable-divider")
        expect(divider).toBeDefined()
    })

    test("divider has correct thickness", () => {
        mountTestHarness(<TestHarness />)
        expect(getRect("resizable-divider").width).toBe(6)
    })

    test("drag right increases panel size", () => {
        mountTestHarness(<TestHarness initial={200} />)
        const { x, y } = getDividerCenter()

        pointerSequence([{ type: "down", x, y, button: 0 }])
        pointerSequence([{ type: "move", x: x + 50, y }])
        pointerSequence([{ type: "up", x: x + 50, y }])

        expect(getSize()).toBe(250)
    })

    test("drag left decreases panel size", () => {
        mountTestHarness(<TestHarness initial={200} />)
        const { x, y } = getDividerCenter()

        pointerSequence([{ type: "down", x, y, button: 0 }])
        pointerSequence([{ type: "move", x: x - 30, y }])
        pointerSequence([{ type: "up", x: x - 30, y }])

        expect(getSize()).toBe(170)
    })

    test("respects minSize constraint", () => {
        mountTestHarness(<TestHarness initial={150} min={100} />)
        const { x, y } = getDividerCenter()

        pointerSequence([{ type: "down", x, y, button: 0 }])
        pointerSequence([{ type: "move", x: x - 200, y }])
        pointerSequence([{ type: "up", x: x - 200, y }])

        expect(getSize()).toBe(100)
    })

    test("respects maxSize constraint", () => {
        mountTestHarness(<TestHarness initial={300} max={400} />)
        const { x, y } = getDividerCenter()

        pointerSequence([{ type: "down", x, y, button: 0 }])
        pointerSequence([{ type: "move", x: x + 200, y }])
        pointerSequence([{ type: "up", x: x + 200, y }])

        expect(getSize()).toBe(400)
    })

    test("right-click does not start drag", () => {
        mountTestHarness(<TestHarness initial={200} />)
        const { x, y } = getDividerCenter()

        pointerSequence([{ type: "down", x, y, button: 2 }])
        pointerSequence([{ type: "move", x: x + 50, y }])
        pointerSequence([{ type: "up", x: x + 50, y }])

        expect(getSize()).toBe(200)
    })
})
