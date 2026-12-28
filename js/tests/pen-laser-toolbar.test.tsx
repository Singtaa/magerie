// PenLaserToolbar — left-rail color + size controls for Pen / Laser.
//
// Verifies the controls that replaced the old titlebar dropdown picker:
// pen shows colors + sizes, laser shows colors only, and picking either
// dispatches the corresponding callback.

import React, { useState } from "react"
import { View, Text } from "magerie-react"
import { PenLaserToolbar, PEN_COLORS, LASER_COLORS, PEN_SIZES } from "../src/panels/PenLaserToolbar"
import { ThemeProvider } from "../src/theme"
import { SettingsProvider } from "../src/settings"
import { registerUiIcons } from "../src/components"
import {
    describe,
    test,
    expect,
    beforeEach,
    mountTestHarness,
    click,
    getElement,
    expectElement,
    auditLayout,
    getText,
} from "./framework"
import { elementExists } from "./framework/utils"

registerUiIcons()

function Harness({ variant = "pen" as "pen" | "laser" }: { variant?: "pen" | "laser" }) {
    const [color, setColor] = useState(variant === "pen" ? "#f5f5f5" : "#ef4444")
    const [size, setSize] = useState(4)
    const [lastColor, setLastColor] = useState("none")
    const [lastSize, setLastSize] = useState("none")
    return (
        <SettingsProvider>
            <ThemeProvider>
                <View testID="harness-root" style={{ width: 1000, height: 600 }}>
                    <PenLaserToolbar
                        variant={variant}
                        color={color}
                        size={size}
                        onColorChange={(c) => { setColor(c); setLastColor(c) }}
                        onSizeChange={(s) => { setSize(s); setLastSize(String(s)) }}
                    />
                    <View style={{ position: "absolute", left: -9999, top: -9999 }}>
                        <Text testID="debug-color">{color}</Text>
                        <Text testID="debug-size">{String(size)}</Text>
                        <Text testID="debug-last-color">{lastColor}</Text>
                        <Text testID="debug-last-size">{lastSize}</Text>
                    </View>
                </View>
            </ThemeProvider>
        </SettingsProvider>
    )
}

describe("PenLaserToolbar - Pen", () => {
    beforeEach(() => {
        mountTestHarness(<Harness variant="pen" />)
    })

    test("renders the pen color column and size column", () => {
        expect(getElement("pen-laser-toolbar")).toBeDefined()
        for (const c of PEN_COLORS) {
            expect(getElement(`pen-laser-color-${c}`)).toBeDefined()
        }
        for (const s of PEN_SIZES) {
            expect(getElement(`pen-laser-size-${s}`)).toBeDefined()
        }
    })

    test("clicking a color reports the new color", () => {
        click("pen-laser-color-#ef4444")
        expect(getText("debug-last-color")).toBe("#ef4444")
        expect(getText("debug-color")).toBe("#ef4444")
    })

    test("clicking a size reports the new size", () => {
        click("pen-laser-size-10")
        expect(getText("debug-last-size")).toBe("10")
        expect(getText("debug-size")).toBe("10")
    })

    test("swatches are contained in the toolbar and layout audit is clean", () => {
        expectElement("pen-laser-color-#ef4444").toBeInsideOf("pen-laser-toolbar")
        expectElement("pen-laser-size-2").toBeInsideOf("pen-laser-toolbar")
        const errors = auditLayout("harness-root").filter(i => i.severity === "error")
        expect(errors).toHaveLength(0)
    })
})

describe("PenLaserToolbar - Laser", () => {
    beforeEach(() => {
        mountTestHarness(<Harness variant="laser" />)
    })

    test("renders laser colors and NO size column", () => {
        for (const c of LASER_COLORS) {
            expect(getElement(`pen-laser-color-${c}`)).toBeDefined()
        }
        // Purple swaps in for near-white; no size ramp for laser.
        expect(elementExists("pen-laser-color-#a855f7")).toBe(true)
        expect(elementExists("pen-laser-color-#f5f5f5")).toBe(false)
        for (const s of PEN_SIZES) {
            expect(elementExists(`pen-laser-size-${s}`)).toBe(false)
        }
        expect(elementExists("pen-laser-toolbar-divider")).toBe(false)
    })

    test("clicking a laser color reports the new color", () => {
        click("pen-laser-color-#22c55e")
        expect(getText("debug-last-color")).toBe("#22c55e")
    })
})
