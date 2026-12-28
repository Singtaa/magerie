// Tests for new testing infrastructure utilities
// Verifies: rightClick, rightClickAt, assertPixelColor, assertElementColor,
// getComputedLayout, console capture, snapshots

import React, { useState } from "react"
import { View, Text, Pressable } from "magerie-react"
import {
    describe,
    test,
    expect,
    beforeEach,
    mountTestHarness,
    advanceFrames,
    getRect,
    click,
    rightClick,
    rightClickAt,
    assertPixelColor,
    assertElementColor,
    getComputedLayout,
    captureConsole,
    expectNoConsoleErrors,
    elementExists,
    flushAll,
    getText,
} from "./framework"
import { createSpy } from "./framework/test"

// Test Harness Components

function UtilsTestHarness() {
    const [count, setCount] = useState(0)
    const [rightClicked, setRightClicked] = useState(false)

    return (
        <View testID="harness" style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 20, gap: 16 }}>
            <View
                testID="red-box"
                style={{
                    width: 100,
                    height: 100,
                    backgroundColor: "#e94560",
                    borderRadius: 8,
                    borderWidth: 2,
                    borderColor: "#ffffff",
                    opacity: 0.9,
                }}
            />
            <Pressable testID="counter-btn" onPress={() => setCount(c => c + 1)}>
                <Text testID="counter-text" style={{ color: "#fff" }}>{String(count)}</Text>
            </Pressable>
            <View
                testID="right-click-target"
                style={{ width: 80, height: 40, backgroundColor: "#3b82f6" }}
                onPointerDown={(e: any) => {
                    if (e.button === 2) setRightClicked(true)
                }}
            />
            <Text testID="right-click-status" style={{ color: "#fff" }}>
                {rightClicked ? "right-clicked" : "waiting"}
            </Text>
        </View>
    )
}

// rightClick Tests

describe("rightClick utility", () => {
    beforeEach(() => {
        mountTestHarness(<UtilsTestHarness />)
        advanceFrames(2)
    })

    test("rightClick dispatches button 2 event", () => {
        rightClick("right-click-target")
        expect(getText("right-click-status")).toBe("right-clicked")
    })

    test("rightClickAt dispatches at coordinates", () => {
        const rect = getRect("right-click-target")
        rightClickAt(rect.x + rect.width / 2, rect.y + rect.height / 2)
        expect(getText("right-click-status")).toBe("right-clicked")
    })
})

// assertPixelColor Tests

describe("assertPixelColor utility", () => {
    beforeEach(() => {
        mountTestHarness(<UtilsTestHarness />)
        advanceFrames(2)
    })

    test("assertPixelColor does not throw for matching color", () => {
        // The red box is at the top — read its center pixel
        const rect = getRect("red-box")
        const cx = Math.round(rect.x + rect.width / 2)
        const cy = Math.round(rect.y + rect.height / 2)

        // Force render and check pixel exists
        magerie.forceRender()
        const pixel = magerie.readPixel(cx, cy)
        expect(pixel).not.toBeNull()

        // Should not throw — the pixel should be reddish
        assertPixelColor(cx, cy, { r: pixel!.r, g: pixel!.g, b: pixel!.b }, 10)
    })

    test("assertPixelColor throws for mismatched color", () => {
        const rect = getRect("red-box")
        const cx = Math.round(rect.x + rect.width / 2)
        const cy = Math.round(rect.y + rect.height / 2)

        magerie.forceRender()
        const pixel = magerie.readPixel(cx, cy)
        expect(pixel).not.toBeNull()

        // Expect the opposite color — should throw
        expect(() => {
            assertPixelColor(cx, cy, { r: 0, g: 255, b: 0 }, 2)
        }).toThrow(`screen pixel (${cx}, ${cy})`)
        // The message says which channels are off, and by how much.
        expect(() => assertPixelColor(cx, cy, { r: 0, g: 255, b: 0 }, 2)).toThrow("g off by")
    })

    test("assertElementColor reads from element center", () => {
        magerie.forceRender()
        const pixel = magerie.readPixel(10, 10)
        expect(pixel).not.toBeNull()

        // Should not throw (just verifying the utility calls through)
        const rect = getRect("red-box")
        const cx = Math.round(rect.x + rect.width / 2)
        const cy = Math.round(rect.y + rect.height / 2)
        const centerPixel = magerie.readPixel(cx, cy)
        expect(centerPixel).not.toBeNull()
        assertElementColor("red-box", { r: centerPixel!.r, g: centerPixel!.g, b: centerPixel!.b }, 10)
    })
})

// getComputedLayout Tests

describe("getComputedLayout utility", () => {
    beforeEach(() => {
        mountTestHarness(<UtilsTestHarness />)
        advanceFrames(2)
    })

    test("returns position and size", () => {
        const layout = getComputedLayout("red-box")
        expect(layout.width).toBe(100)
        expect(layout.height).toBe(100)
        expect(layout.x).toBeGreaterThanOrEqual(0)
        expect(layout.y).toBeGreaterThanOrEqual(0)
    })

    test("returns visual properties", () => {
        const layout = getComputedLayout("red-box")
        expect(layout.backgroundColor).toBe("#e94560")
        expect(layout.borderWidth).toBe(2)
        expect(layout.borderRadius).toBe(8)
        expect(layout.visible).toBe(true)
    })

    test("returns opacity", () => {
        const layout = getComputedLayout("red-box")
        expect(layout.opacity).toBeCloseTo(0.9, 1)
    })
})

// Console Capture Tests

describe("console capture utility", () => {
    test("captures console.error calls", () => {
        const captured = captureConsole()
        console.error("test error message")
        expect(captured.errors).toHaveLength(1)
        expect(captured.errors[0]).toContain("test error message")
        captured.restore()
    })

    test("captures console.warn calls", () => {
        const captured = captureConsole()
        console.warn("test warning")
        expect(captured.warnings).toHaveLength(1)
        expect(captured.warnings[0]).toContain("test warning")
        captured.restore()
    })

    test("restore returns console to original behavior", () => {
        const outer = captureConsole() // Shield runner from the deliberate error below
        const captured = captureConsole()
        captured.restore()
        // After restore, new errors should NOT be captured by the inner capture
        console.error("after restore")
        expect(captured.errors).toHaveLength(0)
        outer.restore()
    })

    test("expectNoConsoleErrors passes when no errors", () => {
        const captured = captureConsole()
        // No errors emitted
        expectNoConsoleErrors(captured)
        captured.restore()
    })

    test("expectNoConsoleErrors throws when errors exist", () => {
        const captured = captureConsole()
        console.error("unexpected error")
        expect(() => expectNoConsoleErrors(captured)).toThrow("Unexpected console errors")
        captured.restore()
    })
})

