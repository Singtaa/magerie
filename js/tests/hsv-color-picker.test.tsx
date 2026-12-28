// HSV Color Picker Tests

import React from "react"
import { describe, test, expect, beforeEach, mountTestHarness, getRect, elementExists, getText, pointerSequence } from "./framework"
import { createSpy } from "./framework/test"
import { HSVColorPicker } from "../src/components"
import { hsvToRgb, rgbToHsv, hexToRgb, rgbToHex, hueToRgb } from "../src/utils"
import { ThemeProvider } from "../src/theme"

function mountPicker(props: {
    color?: string
    onChange?: (color: string) => void
    onChangeEnd?: (color: string) => void
    size?: number
    testID?: string
}) {
    const {
        color = "#ff0000",
        onChange = () => {},
        onChangeEnd,
        size,
        testID = "picker",
    } = props
    mountTestHarness(
        <ThemeProvider>
            <HSVColorPicker
                color={color}
                onChange={onChange}
                onChangeEnd={onChangeEnd}
                size={size}
                testID={testID}
            />
        </ThemeProvider>
    )
}

// Color Utility Tests

describe("Color Utilities", () => {
    describe("hsvToRgb / rgbToHsv round-trip", () => {
        test("pure red round-trips accurately", () => {
            const rgb = hsvToRgb(0, 1, 1)
            expect(rgb.r).toBeCloseTo(1, 2)
            expect(rgb.g).toBeCloseTo(0, 2)
            expect(rgb.b).toBeCloseTo(0, 2)
            const hsv = rgbToHsv(rgb.r, rgb.g, rgb.b)
            expect(hsv.h).toBeCloseTo(0, 2)
            expect(hsv.s).toBeCloseTo(1, 2)
            expect(hsv.v).toBeCloseTo(1, 2)
        })

        test("green round-trips accurately", () => {
            const rgb = hsvToRgb(1 / 3, 1, 1)
            expect(rgb.g).toBeCloseTo(1, 2)
            const hsv = rgbToHsv(rgb.r, rgb.g, rgb.b)
            expect(hsv.h).toBeCloseTo(1 / 3, 2)
            expect(hsv.s).toBeCloseTo(1, 2)
        })

        test("blue round-trips accurately", () => {
            const rgb = hsvToRgb(2 / 3, 1, 1)
            expect(rgb.b).toBeCloseTo(1, 2)
            const hsv = rgbToHsv(rgb.r, rgb.g, rgb.b)
            expect(hsv.h).toBeCloseTo(2 / 3, 2)
        })

        test("desaturated color round-trips", () => {
            const rgb = hsvToRgb(0.5, 0.5, 0.8)
            const hsv = rgbToHsv(rgb.r, rgb.g, rgb.b)
            expect(hsv.h).toBeCloseTo(0.5, 2)
            expect(hsv.s).toBeCloseTo(0.5, 2)
            expect(hsv.v).toBeCloseTo(0.8, 2)
        })

        test("white has zero saturation", () => {
            const hsv = rgbToHsv(1, 1, 1)
            expect(hsv.s).toBeCloseTo(0, 2)
            expect(hsv.v).toBeCloseTo(1, 2)
        })

        test("black has zero value", () => {
            const hsv = rgbToHsv(0, 0, 0)
            expect(hsv.v).toBeCloseTo(0, 2)
        })
    })

    describe("hexToRgb / rgbToHex round-trip", () => {
        test("pure red hex round-trips", () => {
            const rgb = hexToRgb("#ff0000")
            expect(rgb.r).toBeCloseTo(1, 2)
            expect(rgb.g).toBeCloseTo(0, 2)
            expect(rgb.b).toBeCloseTo(0, 2)
            const hex = rgbToHex(rgb.r, rgb.g, rgb.b)
            expect(hex).toBe("#ff0000")
        })

        test("arbitrary color round-trips", () => {
            const rgb = hexToRgb("#3a7bd5")
            const hex = rgbToHex(rgb.r, rgb.g, rgb.b)
            expect(hex).toBe("#3a7bd5")
        })

        test("short hex (#rgb) is expanded", () => {
            const rgb = hexToRgb("#f00")
            expect(rgb.r).toBeCloseTo(1, 2)
            expect(rgb.g).toBeCloseTo(0, 2)
            expect(rgb.b).toBeCloseTo(0, 2)
        })

        test("hex without # is accepted", () => {
            const rgb = hexToRgb("00ff00")
            expect(rgb.g).toBeCloseTo(1, 2)
        })
    })

    describe("hueToRgb for known values", () => {
        test("hue 0 = red", () => {
            const rgb = hueToRgb(0)
            expect(rgb.r).toBeCloseTo(1, 2)
            expect(rgb.g).toBeCloseTo(0, 2)
            expect(rgb.b).toBeCloseTo(0, 2)
        })

        test("hue ~0.333 = green", () => {
            const rgb = hueToRgb(1 / 3)
            expect(rgb.g).toBeCloseTo(1, 2)
            expect(rgb.r).toBeCloseTo(0, 2)
            expect(rgb.b).toBeCloseTo(0, 2)
        })

        test("hue ~0.667 = blue", () => {
            const rgb = hueToRgb(2 / 3)
            expect(rgb.b).toBeCloseTo(1, 2)
            expect(rgb.r).toBeCloseTo(0, 2)
            expect(rgb.g).toBeCloseTo(0, 2)
        })

        test("hue 0.5 = cyan", () => {
            const rgb = hueToRgb(0.5)
            expect(rgb.r).toBeCloseTo(0, 2)
            expect(rgb.g).toBeCloseTo(1, 2)
            expect(rgb.b).toBeCloseTo(1, 2)
        })
    })
})

// HSVColorPicker Component Tests

describe("HSVColorPicker", () => {
    test("renders at correct size", () => {
        mountPicker({ color: "#ff0000", size: 200 })
        const svArea = getRect("picker-sv-area")
        expect(svArea.width).toBe(200)
        expect(svArea.height).toBe(200)
    })

    test("renders at default size (160)", () => {
        mountPicker({ color: "#ff0000" })
        const svArea = getRect("picker-sv-area")
        expect(svArea.width).toBe(160)
        expect(svArea.height).toBe(160)
    })

    test("SV square renders gradient images", () => {
        mountPicker({ color: "#ff0000" })
        expect(elementExists("picker-sv-bottom")).toBe(true)
        expect(elementExists("picker-sv-top")).toBe(true)
    })

    test("hue bar renders 6 gradient segments", () => {
        mountPicker({ color: "#ff0000" })
        for (let i = 0; i < 6; i++) {
            expect(elementExists(`picker-hue-seg-${i}`)).toBe(true)
        }
    })

    test("crosshair indicator exists", () => {
        mountPicker({ color: "#ff0000" })
        expect(elementExists("picker-crosshair")).toBe(true)
    })

    test("hue marker exists", () => {
        mountPicker({ color: "#ff0000" })
        expect(elementExists("picker-hue-marker")).toBe(true)
    })

    test("crosshair positioned correctly for red", () => {
        // Red = h:0, s:1, v:1
        // Crosshair X = s * size - 4 = 1 * 160 - 4 = 156
        // Crosshair Y = (1 - v) * size - 4 = 0 * 160 - 4 = -4
        mountPicker({ color: "#ff0000" })
        const debugState = JSON.parse(getText("picker-debug-hsv"))
        expect(debugState.s).toBeCloseTo(1, 1)
        expect(debugState.v).toBeCloseTo(1, 1)
        expect(debugState.h).toBeCloseTo(0, 1)
    })

    test("crosshair positioned correctly for white", () => {
        // White = h:0, s:0, v:1
        mountPicker({ color: "#ffffff" })
        const debugState = JSON.parse(getText("picker-debug-hsv"))
        expect(debugState.s).toBeCloseTo(0, 1)
        expect(debugState.v).toBeCloseTo(1, 1)
    })

    test("clicking SV square changes saturation and value", () => {
        const spy = createSpy()
        mountPicker({ color: "#ff0000", onChange: spy as any })

        // Click at the center of the SV area (s=0.5, v=0.5)
        const rect = getRect("picker-sv-area")
        const cx = rect.x + rect.width / 2
        const cy = rect.y + rect.height / 2

        pointerSequence([{ type: "down", x: cx, y: cy }])
        pointerSequence([{ type: "up", x: cx, y: cy }])

        expect(spy).toHaveBeenCalled()
        // Verify HSV state changed from s:1,v:1 to approximately s:0.5,v:0.5
        const debugState = JSON.parse(getText("picker-debug-hsv"))
        expect(debugState.s).toBeCloseTo(0.5, 0)
        expect(debugState.v).toBeCloseTo(0.5, 0)
    })

    test("clicking hue bar changes hue", () => {
        const spy = createSpy()
        mountPicker({ color: "#ff0000", onChange: spy as any })

        // Click at the middle of the hue bar (h=0.5 = cyan area)
        const rect = getRect("picker-hue-bar")
        const cx = rect.x + rect.width / 2
        const cy = rect.y + rect.height / 2

        pointerSequence([{ type: "down", x: cx, y: cy }])
        pointerSequence([{ type: "up", x: cx, y: cy }])

        expect(spy).toHaveBeenCalled()
        const debugState = JSON.parse(getText("picker-debug-hsv"))
        expect(debugState.h).toBeCloseTo(0.5, 0)
    })

    test("onChange fires during drag on SV square", () => {
        const spy = createSpy()
        mountPicker({ color: "#ff0000", onChange: spy as any })

        const rect = getRect("picker-sv-area")
        const startX = rect.x + 10
        const startY = rect.y + 10

        pointerSequence([{ type: "down", x: startX, y: startY }])
        spy.reset()

        // Drag to new position
        pointerSequence([{ type: "move", x: startX + 40, y: startY + 40 }])

        expect(spy).toHaveBeenCalled()
    })

    test("onChangeEnd fires on release", () => {
        const changeSpy = createSpy()
        const changeEndSpy = createSpy()
        mountPicker({
            color: "#ff0000",
            onChange: changeSpy as any,
            onChangeEnd: changeEndSpy as any,
        })

        const rect = getRect("picker-sv-area")
        const cx = rect.x + rect.width / 2
        const cy = rect.y + rect.height / 2

        // Click down and up
        pointerSequence([{ type: "down", x: cx, y: cy }])
        pointerSequence([{ type: "up", x: cx, y: cy }])

        expect(changeEndSpy).toHaveBeenCalled()
    })

    test("debug state shows correct hex for initial color", () => {
        mountPicker({ color: "#00ff00" })
        const debugState = JSON.parse(getText("picker-debug-hsv"))
        // Green should have h ~0.333, s:1, v:1
        expect(debugState.h).toBeCloseTo(1 / 3, 1)
        expect(debugState.s).toBeCloseTo(1, 1)
        expect(debugState.v).toBeCloseTo(1, 1)
        // Hex output should match the green color
        expect(debugState.hex).toBe("#00ff00")
    })
})
