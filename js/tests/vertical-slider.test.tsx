// VerticalSlider Component Tests

import React, { useState } from "react"
import { describe, test, expect, beforeEach, expectElement, auditLayout, getTextElement, pointerSequence } from "./framework"
import { mountTestHarness, click, drag, getElement, getRect, flushAll, pressKey } from "./framework/utils"
import { View } from "magerie-react"
import { VerticalSlider } from "../src/components"

// Rendering Tests

describe("VerticalSlider - Rendering", () => {
    test("renders at correct dimensions", () => {
        mountTestHarness(
            <VerticalSlider
                value={50}
                min={0}
                max={100}
                onChange={() => {}}
                testID="vslider"
            />
        )

        const rect = getRect("vslider")
        expect(rect.width).toBe(28)
        expect(rect.height).toBe(100)
    })

    test("renders at custom dimensions", () => {
        mountTestHarness(
            <VerticalSlider
                value={50}
                min={0}
                max={100}
                width={40}
                height={200}
                onChange={() => {}}
                testID="vslider"
            />
        )

        const rect = getRect("vslider")
        expect(rect.width).toBe(40)
        expect(rect.height).toBe(200)
    })

    test("displays formatted value", () => {
        mountTestHarness(
            <VerticalSlider
                value={75}
                min={0}
                max={100}
                formatValue={(v) => `${v}%`}
                onChange={() => {}}
                testID="vslider"
            />
        )

        const label = getTextElement("vslider-label")
        expect(label.getText()).toBe("75%")
    })

    test("displays value with default formatting", () => {
        mountTestHarness(
            <VerticalSlider
                value={42}
                min={0}
                max={100}
                step={1}
                onChange={() => {}}
                testID="vslider"
            />
        )

        const label = getTextElement("vslider-label")
        expect(label.getText()).toBe("42")
    })
})

// Click Interaction Tests

describe("VerticalSlider - Click Interaction", () => {
    test("clicking top of slider sets near-max value", () => {
        let lastValue = 50

        function TestHarness() {
            const [value, setValue] = useState(50)
            lastValue = value
            return (
                <View style={{ width: 100, height: 200, paddingTop: 20 }}>
                    <VerticalSlider
                        value={value}
                        min={0}
                        max={100}
                        step={1}
                        onChange={(v) => setValue(v)}
                        testID="vslider"
                    />
                </View>
            )
        }

        mountTestHarness(<TestHarness />)

        // Click near the top of the track — should produce a high value
        const trackRect = getRect("vslider-track")
        const topY = trackRect.y + 2
        const centerX = trackRect.x + trackRect.width / 2
        pointerSequence([
            { type: "down", x: centerX, y: topY },
            { type: "up", x: centerX, y: topY },
        ])

        expect(lastValue).toBeGreaterThan(80)
    })

    test("clicking bottom of slider sets near-min value", () => {
        let lastValue = 50

        function TestHarness() {
            const [value, setValue] = useState(50)
            lastValue = value
            return (
                <View style={{ width: 100, height: 200, paddingTop: 20 }}>
                    <VerticalSlider
                        value={value}
                        min={0}
                        max={100}
                        step={1}
                        onChange={(v) => setValue(v)}
                        testID="vslider"
                    />
                </View>
            )
        }

        mountTestHarness(<TestHarness />)

        // Click near the bottom of the track — should produce a low value
        const trackRect = getRect("vslider-track")
        const bottomY = trackRect.y + trackRect.height - 2
        const centerX = trackRect.x + trackRect.width / 2
        pointerSequence([
            { type: "down", x: centerX, y: bottomY },
            { type: "up", x: centerX, y: bottomY },
        ])

        expect(lastValue).toBeLessThan(20)
    })
})

// Drag Interaction Tests

describe("VerticalSlider - Drag Interaction", () => {
    test("dragging changes value continuously", () => {
        const values: number[] = []

        function TestHarness() {
            const [value, setValue] = useState(50)
            return (
                <View style={{ width: 100, height: 200, paddingTop: 20 }}>
                    <VerticalSlider
                        value={value}
                        min={0}
                        max={100}
                        step={1}
                        onChange={(v) => {
                            values.push(v)
                            setValue(v)
                        }}
                        testID="vslider"
                    />
                </View>
            )
        }

        mountTestHarness(<TestHarness />)

        // Drag upward on the slider (negative deltaY = moving up = increasing value)
        drag("vslider-track", 0, -40)

        expect(values.length).toBeGreaterThan(0)
    })

    test("onChange fires during drag, onChangeEnd fires on release", () => {
        let changeCount = 0
        let changeEndCount = 0
        let lastChangeEndValue = -1

        function TestHarness() {
            const [value, setValue] = useState(50)
            return (
                <View style={{ width: 100, height: 200, paddingTop: 20 }}>
                    <VerticalSlider
                        value={value}
                        min={0}
                        max={100}
                        step={1}
                        onChange={(v) => {
                            changeCount++
                            setValue(v)
                        }}
                        onChangeEnd={(v) => {
                            changeEndCount++
                            lastChangeEndValue = v
                        }}
                        testID="vslider"
                    />
                </View>
            )
        }

        mountTestHarness(<TestHarness />)

        // Perform a drag
        const trackRect = getRect("vslider-track")
        const startX = trackRect.x + trackRect.width / 2
        const startY = trackRect.y + trackRect.height / 2

        pointerSequence([{ type: "down", x: startX, y: startY }])
        pointerSequence([{ type: "move", x: startX, y: startY - 20 }])
        pointerSequence([{ type: "move", x: startX, y: startY - 40 }])

        const changesDuringDrag = changeCount

        pointerSequence([{ type: "up", x: startX, y: startY - 40 }])

        // onChange should have fired during drag
        expect(changesDuringDrag).toBeGreaterThan(0)
        // onChangeEnd should have fired exactly once on release
        expect(changeEndCount).toBe(1)
        expect(lastChangeEndValue).toBeGreaterThanOrEqual(0)
    })
})

// Keyboard Interaction Tests

describe("VerticalSlider - Keyboard", () => {
    test("ArrowUp increases and commits the value by one step", () => {
        let lastValue = 50
        const committed: number[] = []

        function TestHarness() {
            const [value, setValue] = useState(50)
            lastValue = value
            return (
                <View style={{ width: 100, height: 200 }}>
                    <VerticalSlider
                        value={value}
                        min={0}
                        max={100}
                        step={1}
                        onChange={(v) => setValue(v)}
                        onChangeEnd={(v) => committed.push(v)}
                        testID="vslider"
                    />
                </View>
            )
        }

        mountTestHarness(<TestHarness />)

        // Focus the track for keyboard events
        magerie.setFocusByTestId("vslider-track")
        flushAll()

        pressKey("ArrowUp", "ArrowUp")

        expect(lastValue).toBe(51)
        expect(committed).toEqual([51])
    })

    test("ArrowDown decreases value by step", () => {
        let lastValue = 50

        function TestHarness() {
            const [value, setValue] = useState(50)
            lastValue = value
            return (
                <View style={{ width: 100, height: 200 }}>
                    <VerticalSlider
                        value={value}
                        min={0}
                        max={100}
                        step={1}
                        onChange={(v) => setValue(v)}
                        testID="vslider"
                    />
                </View>
            )
        }

        mountTestHarness(<TestHarness />)

        magerie.setFocusByTestId("vslider-track")
        flushAll()

        pressKey("ArrowDown", "ArrowDown")

        expect(lastValue).toBe(49)
    })

    test("Shift+ArrowUp increases value by 10x step", () => {
        let lastValue = 50

        function TestHarness() {
            const [value, setValue] = useState(50)
            lastValue = value
            return (
                <View style={{ width: 100, height: 200 }}>
                    <VerticalSlider
                        value={value}
                        min={0}
                        max={100}
                        step={1}
                        onChange={(v) => setValue(v)}
                        testID="vslider"
                    />
                </View>
            )
        }

        mountTestHarness(<TestHarness />)

        magerie.setFocusByTestId("vslider-track")
        flushAll()

        pressKey("ArrowUp", "ArrowUp", magerie.Modifier.Shift)

        expect(lastValue).toBe(60)
    })

    test("Shift+ArrowDown decreases value by 10x step", () => {
        let lastValue = 50

        function TestHarness() {
            const [value, setValue] = useState(50)
            lastValue = value
            return (
                <View style={{ width: 100, height: 200 }}>
                    <VerticalSlider
                        value={value}
                        min={0}
                        max={100}
                        step={1}
                        onChange={(v) => setValue(v)}
                        testID="vslider"
                    />
                </View>
            )
        }

        mountTestHarness(<TestHarness />)

        magerie.setFocusByTestId("vslider-track")
        flushAll()

        pressKey("ArrowDown", "ArrowDown", magerie.Modifier.Shift)

        expect(lastValue).toBe(40)
    })

    test("Home key sets value to min", () => {
        let lastValue = 50

        function TestHarness() {
            const [value, setValue] = useState(50)
            lastValue = value
            return (
                <View style={{ width: 100, height: 200 }}>
                    <VerticalSlider
                        value={value}
                        min={0}
                        max={100}
                        step={1}
                        onChange={(v) => setValue(v)}
                        testID="vslider"
                    />
                </View>
            )
        }

        mountTestHarness(<TestHarness />)

        magerie.setFocusByTestId("vslider-track")
        flushAll()

        pressKey("Home", "Home")

        expect(lastValue).toBe(0)
    })

    test("End key sets value to max", () => {
        let lastValue = 50

        function TestHarness() {
            const [value, setValue] = useState(50)
            lastValue = value
            return (
                <View style={{ width: 100, height: 200 }}>
                    <VerticalSlider
                        value={value}
                        min={0}
                        max={100}
                        step={1}
                        onChange={(v) => setValue(v)}
                        testID="vslider"
                    />
                </View>
            )
        }

        mountTestHarness(<TestHarness />)

        magerie.setFocusByTestId("vslider-track")
        flushAll()

        pressKey("End", "End")

        expect(lastValue).toBe(100)
    })
})

// Value Clamping and Step Tests

describe("VerticalSlider - Value Clamping", () => {
    test("value is clamped to min/max range", () => {
        let lastValue = 50

        function TestHarness() {
            const [value, setValue] = useState(50)
            lastValue = value
            return (
                <View style={{ width: 100, height: 200 }}>
                    <VerticalSlider
                        value={value}
                        min={10}
                        max={90}
                        step={1}
                        onChange={(v) => setValue(v)}
                        testID="vslider"
                    />
                </View>
            )
        }

        mountTestHarness(<TestHarness />)

        magerie.setFocusByTestId("vslider-track")
        flushAll()

        // Try to go below min via keyboard
        for (let i = 0; i < 50; i++) {
            pressKey("ArrowDown", "ArrowDown")
        }

        expect(lastValue).toBe(10)

        // Try to go above max via keyboard
        for (let i = 0; i < 100; i++) {
            pressKey("ArrowUp", "ArrowUp")
        }

        expect(lastValue).toBe(90)
    })

    test("custom step size is respected", () => {
        let lastValue = 50

        function TestHarness() {
            const [value, setValue] = useState(50)
            lastValue = value
            return (
                <View style={{ width: 100, height: 200 }}>
                    <VerticalSlider
                        value={value}
                        min={0}
                        max={100}
                        step={5}
                        onChange={(v) => setValue(v)}
                        testID="vslider"
                    />
                </View>
            )
        }

        mountTestHarness(<TestHarness />)

        magerie.setFocusByTestId("vslider-track")
        flushAll()

        pressKey("ArrowUp", "ArrowUp")

        expect(lastValue).toBe(55)
        // Value should be a multiple of 5
        expect(lastValue % 5).toBe(0)
    })
})

// Disabled State Tests

describe("VerticalSlider - Disabled", () => {
    test("disabled state prevents click interaction", () => {
        let changeCount = 0

        function TestHarness() {
            const [value, setValue] = useState(50)
            return (
                <View style={{ width: 100, height: 200 }}>
                    <VerticalSlider
                        value={value}
                        min={0}
                        max={100}
                        disabled={true}
                        onChange={(v) => {
                            changeCount++
                            setValue(v)
                        }}
                        testID="vslider"
                    />
                </View>
            )
        }

        mountTestHarness(<TestHarness />)

        click("vslider-track")

        expect(changeCount).toBe(0)
    })

    test("disabled state prevents keyboard interaction", () => {
        let changeCount = 0

        function TestHarness() {
            const [value, setValue] = useState(50)
            return (
                <View style={{ width: 100, height: 200 }}>
                    <VerticalSlider
                        value={value}
                        min={0}
                        max={100}
                        disabled={true}
                        onChange={(v) => {
                            changeCount++
                            setValue(v)
                        }}
                        testID="vslider"
                    />
                </View>
            )
        }

        mountTestHarness(<TestHarness />)

        magerie.setFocusByTestId("vslider-track")
        flushAll()

        pressKey("ArrowUp", "ArrowUp")

        expect(changeCount).toBe(0)
    })
})

// Layout Tests

describe("VerticalSlider - Layout", () => {
    test("slider is visible with correct dimensions and structure", () => {
        mountTestHarness(
            <View testID="wrapper" style={{ width: 100, height: 200, backgroundColor: "#1a1a2e", padding: 20 }}>
                <VerticalSlider
                    value={50}
                    min={0}
                    max={100}
                    onChange={() => {}}
                    testID="vslider"
                />
            </View>
        )

        expectElement("vslider").toBeVisible()
        expectElement("vslider").toHaveNonZeroSize()
        expectElement("vslider").toHaveRect({ width: 28, height: 100 })
        expectElement("vslider").toBeInsideOf("wrapper")
        // Track and label are visible, contained, and correctly ordered
        expectElement("vslider-track").toBeVisible()
        expectElement("vslider-track").toBeInsideOf("vslider")
        expectElement("vslider-label").toBeVisible()
        // Label overlays on the track (not below it)
        expectElement("vslider-label").toBeInsideOf("vslider")
        expectElement("vslider-label").toMeetWCAG("AA", "wrapper")
        // Slider fill area may fail auto-detected contrast — check label explicitly above
        const errors = auditLayout("vslider", { checkContrast: false }).filter(i => i.severity === "error")
        expect(errors).toHaveLength(0)
    })
})
