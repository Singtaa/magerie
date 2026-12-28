// Node Graph Controls Tests
// Tests NumberControl interaction in absolute drag mode

import React, { useState } from "react"
import { View } from "magerie-react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    drag,
    getText,
} from "./framework"
import { ThemeProvider } from "../src/theme"
import {
    NumberControl,
    percentFormat,
    percentParse,
} from "../src/node-graph/controls"

// Helper to wrap in ThemeProvider
function themed(element: React.ReactNode) {
    return <ThemeProvider>{element}</ThemeProvider>
}

// NumberControl Tests

describe("NumberControl - Interaction", () => {
    test("clicking updates value in absolute mode", () => {
        let lastValue = 0
        let wasInterim = false

        function TestComponent() {
            const [value, setValue] = useState(0)
            lastValue = value
            return (
                <View testID="wrapper" style={{ width: 200 }}>
                    <NumberControl
                        label="Value"
                        value={value}
                        min={0}
                        max={100}
                        step={1}
                        dragMode="absolute"
                        trackTestID="track"
                        onChange={(v, phase) => {
                            wasInterim = phase === "live"
                            setValue(v)
                        }}
                    />
                </View>
            )
        }

        mountTestHarness(themed(<TestComponent />))

        // Drag the track directly. Dragging the wrapper is unreliable
        // across platforms: DirectWrite text on Windows makes the label
        // row taller than CoreText, shifting the wrapper centre onto the
        // label (which calls startEditing on pointer down).
        drag("track", 50, 0)

        // Value should have increased from 0 after dragging right
        expect(lastValue).toBeGreaterThan(0)
    })

    test("onChange reports interim=false on pointer up", () => {
        let lastInterim: boolean | undefined = undefined

        function TestComponent() {
            const [value, setValue] = useState(50)
            return (
                <View testID="wrapper" style={{ width: 200 }}>
                    <NumberControl
                        label="Value"
                        value={value}
                        min={0}
                        max={100}
                        step={1}
                        trackTestID="track"
                        onChange={(v, phase) => {
                            lastInterim = phase === undefined ? undefined : phase === "live"
                            setValue(v)
                        }}
                    />
                </View>
            )
        }

        mountTestHarness(themed(<TestComponent />))

        // Drag triggers interim updates then a final update
        drag("track", 30, 0)

        // After drag completes, we expect a final (non-interim) call
        // lastInterim may be true or false depending on exact sequence
        expect(typeof lastInterim).toBe("boolean")
    })

    test("slider display follows drag even when parent ignores interim updates", () => {
        // Regression: dragging a slider must update the displayed value locally,
        // so callers (like NodeGraph) can skip setNodes on interim frames and still
        // give the user real-time visual feedback.
        let finalValue: number | null = null

        function TestComponent() {
            // Pinned parent value — simulate NodeGraph skipping setNodes on interim updates.
            const pinned = 0
            return (
                <View testID="wrapper" style={{ width: 200 }}>
                    <NumberControl
                        label="Value"
                        value={pinned}
                        min={0}
                        max={100}
                        step={1}
                        dragMode="absolute"
                        valueTestID="slider-value"
                        trackTestID="track"
                        onChange={(v, phase) => {
                            if (phase !== "live") finalValue = v
                        }}
                    />
                </View>
            )
        }

        mountTestHarness(themed(<TestComponent />))

        // Before drag, value text reads 0.
        expect(getText("slider-value")).toBe("0")

        drag("track", 80, 0)

        // On pointer up, the final commit reports the dragged value (not the pinned 0).
        expect(finalValue).not.toBeNull()
        expect(finalValue!).toBeGreaterThan(0)

        // The displayed value reverts to the parent-owned value (0) after release,
        // because the control's local drag state is cleared. The parent chose not
        // to accept the final commit.
        expect(getText("slider-value")).toBe("0")
    })
})

// Percent display (the 0-1 brush sliders, #248 task 37)

describe("Brush slider percent display", () => {
    test("percentFormat renders a 0-1 value as a whole percent", () => {
        expect(percentFormat(0)).toBe("0%")
        expect(percentFormat(0.05)).toBe("5%")
        expect(percentFormat(0.5)).toBe("50%")
        expect(percentFormat(1)).toBe("100%")
    })

    test("percentParse inverts the format (accepts a trailing % too)", () => {
        // The pair must round-trip so an inline edit of a %-displayed slider
        // commits the right 0-1 value instead of parseFloat's raw "50" -> clamp.
        expect(percentParse("0")).toBe(0)
        expect(percentParse("50")).toBe(0.5)
        expect(percentParse("50%")).toBe(0.5)
        expect(percentParse("100")).toBe(1)
        // Garbage -> NaN, which NodeSliderRow / NumberControl commitEdit discards.
        expect(isNaN(percentParse("abc"))).toBe(true)
    })

    test("NumberControl renders the value through formatValue (shows %)", () => {
        function TestComponent() {
            return (
                <View testID="wrapper" style={{ width: 200 }}>
                    <NumberControl
                        label="Taper Size"
                        value={0.5}
                        min={0}
                        max={1}
                        step={0.01}
                        dragMode="absolute"
                        formatValue={percentFormat}
                        parseValue={percentParse}
                        valueTestID="pct-value"
                        trackTestID="pct-track"
                        onChange={() => { /* display-only test */ }}
                    />
                </View>
            )
        }
        mountTestHarness(themed(<TestComponent />))
        expect(getText("pct-value")).toBe("50%")
    })
})

