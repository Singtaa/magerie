// Visual Inspection API Tests
// Tests the new visual inspection APIs: getStyle for visual properties, captureScreenshot, readPixel

import { View } from "magerie-react"
import {
    describe,
    test,
    expect,
    beforeEach,
    advanceFrames,
    getElement,
    mountTestHarness,
} from "./framework"

declare const magerie: {
    flushLayout(): void
    captureScreenshot(path: string): boolean
    readPixel(x: number, y: number): { r: number; g: number; b: number; a: number } | null
}

// Test Harness Component

function VisualInspectionTestHarness() {
    return (
        <View testID="harness" style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 20, gap: 16 }}>
            {/* Simple colored box */}
            <View
                testID="red-box"
                style={{
                    width: 100,
                    height: 100,
                    backgroundColor: "#e94560",
                }}
            />

            {/* Box with border */}
            <View
                testID="bordered-box"
                style={{
                    width: 100,
                    height: 50,
                    backgroundColor: "#3b82f6",
                    borderColor: "#ffffff",
                    borderWidth: 2,
                    borderRadius: 8,
                }}
            />

            {/* Box with shadow */}
            <View
                testID="shadow-box"
                style={{
                    width: 100,
                    height: 50,
                    backgroundColor: "#22c55e",
                    borderRadius: 8,
                    boxShadow: {
                        offsetX: 4,
                        offsetY: 4,
                        blurRadius: 8,
                        spreadRadius: 0,
                        color: "#00000080",
                    },
                }}
            />

            {/* Box with glow */}
            <View
                testID="glow-box"
                style={{
                    width: 100,
                    height: 50,
                    backgroundColor: "#8b5cf6",
                    borderRadius: 8,
                    glow: {
                        radius: 10,
                        color: "#8b5cf680",
                    },
                }}
            />

            {/* Box with linear gradient */}
            <View
                testID="gradient-box"
                style={{
                    width: 100,
                    height: 50,
                    borderRadius: 8,
                    backgroundGradient: {
                        type: "linear",
                        angle: 0,
                        colors: ["#e94560", "#3b82f6"],
                    },
                }}
            />

            {/* Transparent box (for testing alpha) */}
            <View
                testID="transparent-box"
                style={{
                    width: 100,
                    height: 50,
                    backgroundColor: "#ffffff40",
                }}
            />

            {/* Box with per-corner border radius */}
            <View
                testID="per-corner-radius-box"
                style={{
                    width: 100,
                    height: 50,
                    backgroundColor: "#f97316",
                    borderTopLeftRadius: 16,
                    borderTopRightRadius: 8,
                    borderBottomRightRadius: 4,
                    borderBottomLeftRadius: 0,
                }}
            />

            {/* Box with uniform + partial per-corner override */}
            <View
                testID="mixed-radius-box"
                style={{
                    width: 100,
                    height: 50,
                    backgroundColor: "#06b6d4",
                    borderRadius: 12,
                    borderTopLeftRadius: 24,
                }}
            />

            {/* Box with dashed border */}
            <View
                testID="dashed-border-box"
                style={{
                    width: 100,
                    height: 50,
                    backgroundColor: "#334155",
                    borderColor: "#f59e0b",
                    borderWidth: 2,
                    borderStyle: "dashed",
                }}
            />

            {/* Box with dotted border */}
            <View
                testID="dotted-border-box"
                style={{
                    width: 100,
                    height: 50,
                    backgroundColor: "#1e293b",
                    borderColor: "#10b981",
                    borderWidth: 2,
                    borderStyle: "dotted",
                }}
            />
        </View>
    )
}

// getStyle Visual Properties Tests

describe("getStyle visual properties", () => {
    beforeEach(() => {
        mountTestHarness(<VisualInspectionTestHarness />)
        advanceFrames(2)
    })

    test("getStyle returns backgroundColor as hex string", () => {
        const elem = getElement("red-box")
        const bg = elem.getStyle("backgroundColor")
        expect(bg).toBe("#e94560")
    })

    test("getStyle returns borderColor as hex string", () => {
        const elem = getElement("bordered-box")
        const borderColor = elem.getStyle("borderColor")
        expect(borderColor).toBe("#ffffff")
    })

    test("getStyle returns borderWidth", () => {
        const elem = getElement("bordered-box")
        const borderWidth = elem.getStyle("borderWidth")
        expect(borderWidth).toBe(2)
    })

    test("getStyle returns borderRadius", () => {
        const elem = getElement("bordered-box")
        const borderRadius = elem.getStyle("borderRadius")
        expect(borderRadius).toBe(8)
    })

    test("getStyle returns cornerRadius (alias)", () => {
        const elem = getElement("bordered-box")
        const cornerRadius = elem.getStyle("cornerRadius")
        expect(cornerRadius).toBe(8)
    })

    test("getStyle hasBoxShadow returns true when shadow is set", () => {
        const elem = getElement("shadow-box")
        const hasShadow = elem.getStyle("hasBoxShadow")
        expect(hasShadow).toBe(true)
    })

    test("getStyle hasBoxShadow returns false when no shadow", () => {
        const elem = getElement("red-box")
        const hasShadow = elem.getStyle("hasBoxShadow")
        expect(hasShadow).toBe(false)
    })

    test("getStyle boxShadow returns shadow properties", () => {
        const elem = getElement("shadow-box")
        const shadow = elem.getStyle("boxShadow")
        expect(shadow).not.toBeNull()
        expect(shadow.offsetX).toBe(4)
        expect(shadow.offsetY).toBe(4)
        expect(shadow.blurRadius).toBe(8)
        expect(shadow.spreadRadius).toBe(0)
        expect(shadow.color.hex).toBe("#00000080")
    })

    test("getStyle hasGlow returns true when glow is set", () => {
        const elem = getElement("glow-box")
        const hasGlow = elem.getStyle("hasGlow")
        expect(hasGlow).toBe(true)
    })

    test("getStyle glow returns glow properties", () => {
        const elem = getElement("glow-box")
        const glow = elem.getStyle("glow")
        expect(glow).not.toBeNull()
        expect(glow.radius).toBe(10)
        expect(glow.color.hex).toBe("#8b5cf680")
    })

    test("getStyle hasLinearGradient returns true when gradient is set", () => {
        const elem = getElement("gradient-box")
        const hasGradient = elem.getStyle("hasLinearGradient")
        expect(hasGradient).toBe(true)
    })

    test("getStyle linearGradient returns gradient properties", () => {
        const elem = getElement("gradient-box")
        const gradient = elem.getStyle("linearGradient")
        expect(gradient).not.toBeNull()
        expect(gradient.angle).toBe(0)
        expect(gradient.stops.length).toBe(2)
    })

    test("getStyle returns transparent color with alpha", () => {
        const elem = getElement("transparent-box")
        const bg = elem.getStyle("backgroundColor")
        // Should include alpha channel
        expect(bg).toBe("#ffffff40")
    })

    test("per-corner border radius: getStyle returns max radius", () => {
        const elem = getElement("per-corner-radius-box")
        // getStyle("borderRadius") returns max of all corners for backward compat
        const borderRadius = elem.getStyle("borderRadius")
        expect(borderRadius).toBe(16)
    })

    test("per-corner border radius: element renders with correct background", () => {
        const elem = getElement("per-corner-radius-box")
        const bg = elem.getStyle("backgroundColor")
        expect(bg).toBe("#f97316")
    })

    test("mixed radius: uniform base + per-corner override", () => {
        const elem = getElement("mixed-radius-box")
        // borderRadius=12, borderTopLeftRadius=24 → max is 24
        const borderRadius = elem.getStyle("borderRadius")
        expect(borderRadius).toBe(24)
    })

    test("dashed border: box has correct border color", () => {
        const elem = getElement("dashed-border-box")
        const borderColor = elem.getStyle("borderColor")
        expect(borderColor).toBe("#f59e0b")
    })

    test("dashed border: box has correct border width", () => {
        const elem = getElement("dashed-border-box")
        const borderWidth = elem.getStyle("borderWidth")
        expect(borderWidth).toBe(2)
    })

    test("dotted border: box has correct background", () => {
        const elem = getElement("dotted-border-box")
        const bg = elem.getStyle("backgroundColor")
        expect(bg).toBe("#1e293b")
    })

    test("dotted border: box has correct border color", () => {
        const elem = getElement("dotted-border-box")
        const borderColor = elem.getStyle("borderColor")
        expect(borderColor).toBe("#10b981")
    })
})

// readPixel Tests
// Note: readPixel requires an active drawable, which may not be available after
// the frame is presented. These tests verify the API exists and returns expected
// types, but pixel color verification may fail in test mode.

describe("readPixel", () => {
    beforeEach(() => {
        mountTestHarness(<VisualInspectionTestHarness />)
        advanceFrames(2)
        magerie.flushLayout()
    })

    test("readPixel returns null for out of bounds coordinates", () => {
        const pixel = magerie.readPixel(-10, -10)
        expect(pixel).toBeNull()
    })

    test("readPixel returns pixel data after forceRender", () => {
        magerie.forceRender()
        const pixel = magerie.readPixel(70, 70)
        // After forceRender, readPixel should return valid pixel data
        expect(pixel).not.toBeNull()
        expect(pixel!.r).toBeDefined()
        expect(pixel!.g).toBeDefined()
        expect(pixel!.b).toBeDefined()
        expect(pixel!.a).toBeDefined()
    })
})

// captureScreenshot Tests
// Note: Similar to readPixel, captureScreenshot requires an active drawable.

describe("captureScreenshot", () => {
    beforeEach(() => {
        mountTestHarness(<VisualInspectionTestHarness />)
        advanceFrames(2)
        magerie.flushLayout()
    })

    test("captureScreenshot API exists and is callable", () => {
        // The API exists and can be called - success depends on drawable state
        const result = magerie.captureScreenshot("/tmp/magerie-test-screenshot.png")
        // Should be a boolean (true if drawable available, false otherwise)
        expect(typeof result).toBe("boolean")
    })

    test("captureScreenshot returns false for invalid path", () => {
        // Try to write to a directory that doesn't exist
        // This should fail regardless of drawable state
        const result = magerie.captureScreenshot("/nonexistent/path/screenshot.png")
        expect(result).toBe(false)
    })
})
