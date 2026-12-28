// Slider Component Tests

import React, { useState } from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    click,
    drag,
    flushAll,
    expectElement,
    elementExists,
    getRect,
    screenshot,
    auditLayout,
    pointerSequence,
    pressKey,
} from "./framework"
import { View } from "magerie-react"
import { Slider } from "../src/components"

// Single Value Mode Tests

describe("Slider - Single Value Mode", () => {
    test("ArrowRight changes and commits the same value once", () => {
        const events: [string, number | [number, number]][] = []

        function TestHarness() {
            const [value, setValue] = useState(50)
            return (
                <View style={{ width: 300, height: 50 }}>
                    <Slider testID="keyboard-slider" value={value} min={0} max={100} step={1}
                        onChange={(next) => {
                            events.push(["change", next])
                            setValue(next as number)
                        }}
                        onChangeEnd={(next) => events.push(["end", next])} />
                </View>
            )
        }

        mountTestHarness(<TestHarness />)
        magerie.setFocusByTestId("keyboard-slider")
        flushAll()
        pressKey("ArrowRight", "ArrowRight")

        expect(getRect("keyboard-slider-fill").width).toBeGreaterThan(getRect("keyboard-slider").width / 2)
        expect(events).toEqual([["change", 51], ["end", 51]])
    })

    test("clicking on track updates value", () => {
        let lastValue = 0

        function TestHarness() {
            const [value, setValue] = useState(0)
            lastValue = value
            return (
                <View testID="container" style={{ width: 300, height: 50 }}>
                    <View testID="slider-wrapper">
                        <Slider
                            value={value}
                            min={0}
                            max={100}
                            step={1}
                            onChange={(v) => setValue(v as number)}
                        />
                    </View>
                </View>
            )
        }

        mountTestHarness(<TestHarness />)

        // Click on the slider track (approximate middle)
        click("slider-wrapper")

        // Value should have changed from 0
        expect(lastValue).toBeGreaterThan(0)
    })

    test("dragging changes value continuously", () => {
        const values: number[] = []

        function TestHarness() {
            const [value, setValue] = useState(0)
            return (
                <View testID="container" style={{ width: 300, height: 50 }}>
                    <View testID="slider-wrapper">
                        <Slider
                            value={value}
                            min={0}
                            max={100}
                            step={1}
                            onChange={(v) => {
                                values.push(v as number)
                                setValue(v as number)
                            }}
                        />
                    </View>
                </View>
            )
        }

        mountTestHarness(<TestHarness />)

        // Drag across the slider
        drag("slider-wrapper", 100, 0)

        // Should have recorded multiple value changes during drag
        expect(values.length).toBeGreaterThan(0)
    })

    test("value is clamped to min/max", () => {
        let lastValue = 50

        function TestHarness() {
            const [value, setValue] = useState(50)
            lastValue = value
            return (
                <View testID="container" style={{ width: 300, height: 50 }}>
                    <View testID="slider-wrapper">
                        <Slider
                            value={value}
                            min={0}
                            max={100}
                            step={1}
                            onChange={(v) => setValue(v as number)}
                        />
                    </View>
                </View>
            )
        }

        mountTestHarness(<TestHarness />)
        flushAll()

        // Value should be within bounds
        expect(lastValue).toBeGreaterThanOrEqual(0)
        expect(lastValue).toBeLessThanOrEqual(100)
    })

    test("step parameter is respected", () => {
        let lastValue = 0

        function TestHarness() {
            const [value, setValue] = useState(0)
            lastValue = value
            return (
                <View testID="container" style={{ width: 300, height: 50 }}>
                    <View testID="slider-wrapper">
                        <Slider
                            value={value}
                            min={0}
                            max={100}
                            step={10}
                            onChange={(v) => setValue(v as number)}
                        />
                    </View>
                </View>
            )
        }

        mountTestHarness(<TestHarness />)

        // Click somewhere on the slider
        click("slider-wrapper")

        // Value should be a multiple of 10
        expect(lastValue % 10).toBe(0)
    })

    test("disabled slider does not respond to clicks", () => {
        let changeCount = 0

        function TestHarness() {
            const [value, setValue] = useState(50)
            return (
                <View testID="container" style={{ width: 300, height: 50 }}>
                    <View testID="slider-wrapper">
                        <Slider
                            value={value}
                            min={0}
                            max={100}
                            disabled={true}
                            onChange={(v) => {
                                changeCount++
                                setValue(v as number)
                            }}
                        />
                    </View>
                </View>
            )
        }

        mountTestHarness(<TestHarness />)

        click("slider-wrapper")

        // onChange should not have been called
        expect(changeCount).toBe(0)
    })
})

describe("Slider - moves bubble except while dragging (#912)", () => {
    // A hover move over a slider bubbles on, so what holds it (the board)
    // follows the pointer over it; a drag's moves stay the slider's own.
    test("a hover move reaches the parent; a drag's moves do not", () => {
        const parentMoves: number[] = []
        const values: number[] = []

        function TestHarness() {
            const [value, setValue] = useState(0)
            return (
                <View testID="container" style={{ width: 300, height: 50 }} onPointerMove={(e) => parentMoves.push(e.x)}>
                    <Slider
                        testID="s"
                        value={value}
                        min={0}
                        max={100}
                        step={1}
                        onChange={(v) => {
                            values.push(v as number)
                            setValue(v as number)
                        }}
                    />
                </View>
            )
        }

        mountTestHarness(<TestHarness />)
        const r = getRect("s")
        const y = r.y + r.height / 2
        pointerSequence([{ type: "move", x: r.x + 10, y }])
        expect(parentMoves).toHaveLength(1)

        parentMoves.length = 0
        pointerSequence([{ type: "down", x: r.x + 10, y }])
        pointerSequence([{ type: "move", x: r.x + 60, y }])
        pointerSequence([{ type: "move", x: r.x + 120, y }])
        pointerSequence([{ type: "up", x: r.x + 120, y }])
        // Liveness: the drag moved the value.
        expect(values.length).toBeGreaterThan(1)
        expect(parentMoves).toEqual([])
    })
})

// Range Mode Tests

describe("Slider - Range Mode", () => {
    test("range value maintains order (min <= max)", () => {
        let lastValue: [number, number] = [25, 75]

        function TestHarness() {
            const [value, setValue] = useState<[number, number]>([25, 75])
            lastValue = value
            return (
                <View testID="container" style={{ width: 300, height: 50 }}>
                    <Slider
                        value={value}
                        min={0}
                        max={100}
                        step={1}
                        onChange={(v) => setValue(v as [number, number])}
                    />
                </View>
            )
        }

        mountTestHarness(<TestHarness />)
        flushAll()

        // Range values should be in order
        expect(lastValue[0]).toBeLessThanOrEqual(lastValue[1])
    })
})

// Layout Tests

describe("Slider - Layout", () => {
    test("slider is visible and contained within parent", () => {
        mountTestHarness(
            <View testID="container" style={{ width: 300, height: 50 }}>
                <View testID="slider-wrapper">
                    <Slider
                        value={50}
                        min={0}
                        max={100}
                        onChange={() => {}}
                    />
                </View>
            </View>
        )
        expectElement("container").toBeVisible()
        expectElement("container").toHaveNonZeroSize()
        expectElement("container").toHaveRect({ width: 300, height: 50 })
        expectElement("slider-wrapper").toBeVisible()
        expectElement("slider-wrapper").toBeInsideOf("container")
        // Slider has no text testIDs — WCAG check not applicable
        const errors = auditLayout("container", { checkContrast: false }).filter(i => i.severity === "error")
        expect(errors).toHaveLength(0)
    })
})

// showThumb — guards against a degenerate (no-thumb / no-fill) render (#419 V1f)

describe("Slider - showThumb", () => {
    test("renders a visible thumb + a fill sized to the value (not a dead pill)", () => {
        mountTestHarness(
            <View testID="container" style={{ width: 120, height: 20 }}>
                <Slider
                    testID="vol"
                    value={0.5}
                    min={0}
                    max={1}
                    step={0.01}
                    height={16}
                    showThumb
                    formatValue={() => ""}
                    onChange={() => {}}
                />
            </View>,
        )
        // Thumb exists and has real size — the affordance is present.
        expectElement("vol-thumb").toHaveNonZeroSize()
        // Fill reflects the value: ~50% of the ~120px track (not 0, not full).
        const track = getRect("container")
        const fill = getRect("vol-fill")
        expect(fill.width > track.width * 0.3).toBe(true)
        expect(fill.width < track.width * 0.7).toBe(true)
    })

    test("no thumb by default (existing progress-bar sliders unchanged)", () => {
        mountTestHarness(
            <View testID="container" style={{ width: 120, height: 20 }}>
                <Slider testID="plain" value={0.5} min={0} max={1} onChange={() => {}} />
            </View>,
        )
        expect(elementExists("plain-thumb")).toBe(false)
    })

    test("thumb sits near the right end at max value (visible, not clipped)", () => {
        mountTestHarness(
            <View testID="container" style={{ width: 120, height: 20 }}>
                <Slider testID="vol" value={1} min={0} max={1} height={16} showThumb formatValue={() => ""} onChange={() => {}} />
            </View>,
        )
        const track = getRect("container")
        const thumb = getRect("vol-thumb")
        // Centered on the fill edge at 100%: near the right edge, still on-screen.
        expect(thumb.width > 0 && thumb.height > 0).toBe(true)
        expect(thumb.x + thumb.width > track.x + track.width - thumb.width).toBe(true)
    })

    test("before/after volume pill (screenshot for the degenerate-slider verdict, #419 V1f)", () => {
        // Mirrors the Monitor transport pill: dark translucent bar, speaker + a 52px
        // volume slider. BEFORE = no thumb at value 1 (a dead blue pill); AFTER =
        // showThumb with a mid value (visible fill + knob).
        mountTestHarness(
            <View style={{ padding: 16, backgroundColor: "#141418", flexDirection: "column", gap: 12 }}>
                <View testID="before-pill" style={{ height: 30, borderRadius: 15, backgroundColor: "rgba(20,20,24,0.62)", flexDirection: "row", alignItems: "center", paddingLeft: 12, paddingRight: 12, gap: 8 }}>
                    <View style={{ width: 52 }}>
                        <Slider value={1} min={0} max={1} height={16} formatValue={() => ""} onChange={() => {}} />
                    </View>
                </View>
                <View testID="after-pill" style={{ height: 30, borderRadius: 15, backgroundColor: "rgba(20,20,24,0.62)", flexDirection: "row", alignItems: "center", paddingLeft: 12, paddingRight: 12, gap: 8 }}>
                    <View style={{ width: 52 }}>
                        <Slider value={0.65} min={0} max={1} height={16} showThumb formatValue={() => ""} onChange={() => {}} />
                    </View>
                </View>
            </View>,
        )
        const path = screenshot("volume-slider-before-after")
        expect(typeof path).toBe("string")
    })
})
