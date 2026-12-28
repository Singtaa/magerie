// TitleBar Color Control Tests (#356)
//
// The global paint/draw color swatch lives in the TitleBar tools pill. It is
// always visible (regardless of active tool), opens a ColorPickerPanel popover
// on click, commits flow through onColorChangeEnd, and the swatch doubles as the
// Color Drop drag source. Color state itself is lifted to App level; here we
// test the TitleBar wiring in isolation.

import React, { useRef, useState } from "react"
import { View, Text } from "magerie-react"
import { TitleBar } from "../src/panels"
import { ThemeProvider } from "../src/theme"
import { SettingsProvider } from "../src/settings"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { registerUiIcons, registerAppIcons } from "../src/components"
import { setInterimBrushSettings, clearInterimBrushSettings, getInterimBrushSettings } from "../src/brush"
import { hexToRgb } from "../src/utils"
import { flushAll } from "./framework/utils"
import {
    describe,
    test,
    expect,
    beforeEach,
    mountTestHarness,
    click,
    drag,
    getElement,
    expectElement,
    type as typeText,
    clearInput,
    pressKey,
    elementExists,
    getText,
    pointerSequence,
} from "./framework"

registerUiIcons()
registerAppIcons()

const emptyRegistry = new CommandRegistry<{}>()

/** Records the Color Drop adapter calls the swatch drag emits. */
interface ColorDropSpy {
    begins: Array<{ r: number; g: number; b: number }>
    moves: number
    ends: number
    cancels: number
}

function makeColorDropSpy(): ColorDropSpy {
    return { begins: [], moves: 0, ends: 0, cancels: 0 }
}

function TitleBarColorHarness({
    initialColor = "#ff0000",
    onColorChangeSpy,
    onColorInterimSpy,
    colorDropSpy,
}: {
    initialColor?: string
    onColorChangeSpy?: (hex: string) => void
    /** When set, wires the live onColorChange the way the App does (#503
     *  P0-F): interim -> brush store only, commit -> clear + state. */
    onColorInterimSpy?: (hex: string) => void
    colorDropSpy?: ColorDropSpy
}) {
    const [color, setColor] = useState(initialColor)
    const colorDropApiRef = useRef<any>(null)
    if (colorDropSpy && !colorDropApiRef.current) {
        colorDropApiRef.current = {
            begin: (c: { r: number; g: number; b: number }) => colorDropSpy.begins.push(c),
            move: () => { colorDropSpy.moves++ },
            end: () => { colorDropSpy.ends++ },
            cancel: () => { colorDropSpy.cancels++ },
        }
    }

    return (
        <SettingsProvider>
            <ThemeProvider>
                <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
                    <KeybindingsProvider>
                        <View testID="app-root" style={{ width: 1200, height: 600 }}>
                            <TitleBar
                                documentName="Test Document"
                                isDirty={false}
                                onAction={() => {}}
                                activeTool="pointer"
                                currentColor={color}
                                onColorChangeEnd={(hex) => {
                                    clearInterimBrushSettings()
                                    setColor(hex)
                                    onColorChangeSpy?.(hex)
                                }}
                                onColorChange={onColorInterimSpy ? (hex) => {
                                    setInterimBrushSettings({ color: hexToRgb(hex) })
                                    onColorInterimSpy(hex)
                                } : undefined}
                                colorDropApiRef={colorDropApiRef}
                            />
                            <View style={{ position: "absolute", left: -9999, top: -9999 }}>
                                <Text testID="debug-color">{color}</Text>
                            </View>
                        </View>
                    </KeybindingsProvider>
                </CommandProvider>
            </ThemeProvider>
        </SettingsProvider>
    )
}

describe("TitleBar - Global Color Swatch (#356)", () => {
    test("swatch is always visible inside the tools pill", () => {
        mountTestHarness(<TitleBarColorHarness />)
        expectElement("titlebar-color-swatch").toBeVisible()
        expectElement("titlebar-color-swatch").toHaveNonZeroSize()
        expectElement("titlebar-color-swatch").toBeInsideOf("titlebar-tools-pill")
    })

    test("swatch reflects the current color", () => {
        mountTestHarness(<TitleBarColorHarness initialColor="#3b82f6" />)
        expect(getElement("titlebar-color-swatch").getStyle("backgroundColor")).toBe("#3b82f6")
    })

    test("clicking the swatch opens the picker; backdrop click closes it", () => {
        mountTestHarness(<TitleBarColorHarness />)
        expect(elementExists("titlebar-color-picker")).toBe(false)
        click("titlebar-color-swatch")
        expectElement("titlebar-color-picker").toBeVisible()
        click("titlebar-color-popover-backdrop")
        expect(elementExists("titlebar-color-picker")).toBe(false)
    })

    test("picker opens below the titlebar", () => {
        mountTestHarness(<TitleBarColorHarness />)
        click("titlebar-color-swatch")
        const popover = getElement("titlebar-color-popover").getScreenRect()
        // Anchored under the 56px titlebar (TITLEBAR_HEIGHT + 4).
        expect(popover.y).toBeGreaterThanOrEqual(56)
    })

    // The tools pill hugs the right edge of the titlebar on macOS, so the swatch
    // is the worst case for the popover's horizontal clamp. Regression: the
    // clamp used the *panel* width and left the shell's 2x10px padding
    // unaccounted, so the box overhung the window by 14px.
    test("picker box stays inside the window", () => {
        mountTestHarness(<TitleBarColorHarness />)
        click("titlebar-color-swatch")
        // The chrome box AND the panel inside it — a popover that fits only
        // because its own padding is unaccounted still clips the panel.
        expectElement("titlebar-color-popover").toBeInsideOf("app-root")
        expectElement("titlebar-color-picker").toBeInsideOf("app-root")
    })

    test("committing a color in the picker flows through onColorChangeEnd", () => {
        const seen: string[] = []
        mountTestHarness(<TitleBarColorHarness onColorChangeSpy={(hex) => seen.push(hex)} />)
        click("titlebar-color-swatch")
        clearInput("titlebar-color-picker-hex-input")
        typeText("titlebar-color-picker-hex-input", "00ff00")
        pressKey("Enter", "Enter")
        expect(seen).toContain("#00ff00")
        // The controlled swatch follows the committed color.
        expect(getText("debug-color")).toBe("#00ff00")
    })

    test("dragging the swatch fires the Color Drop gesture", () => {
        const colorDropSpy = makeColorDropSpy()
        mountTestHarness(<TitleBarColorHarness initialColor="#ff0000" colorDropSpy={colorDropSpy} />)
        // Drag far enough to cross the 4px threshold; released over the canvas
        // (no Action Bar present) so the fill commits via end().
        drag("titlebar-color-swatch", 300, 200)
        expect(colorDropSpy.begins.length).toBe(1)
        // Red (#ff0000) → {r:1, g:0, b:0} in 0..1 channels.
        expect(colorDropSpy.begins[0].r).toBeGreaterThan(0.99)
        expect(colorDropSpy.begins[0].g).toBeLessThan(0.01)
        expect(colorDropSpy.moves).toBeGreaterThan(0)
        expect(colorDropSpy.ends).toBe(1)
    })

    test("a plain click does not fire Color Drop (treated as picker toggle)", () => {
        const colorDropSpy = makeColorDropSpy()
        mountTestHarness(<TitleBarColorHarness colorDropSpy={colorDropSpy} />)
        click("titlebar-color-swatch")
        expect(colorDropSpy.begins.length).toBe(0)
        expect(colorDropSpy.ends).toBe(0)
        expectElement("titlebar-color-picker").toBeVisible()
    })

    test("dragging the swatch while the picker is open dismisses it in one gesture", () => {
        const colorDropSpy = makeColorDropSpy()
        mountTestHarness(<TitleBarColorHarness colorDropSpy={colorDropSpy} />)
        click("titlebar-color-swatch")
        expectElement("titlebar-color-picker").toBeVisible()
        // A single drag both dismisses the picker and runs the Color Drop —
        // no need to re-grab the swatch.
        drag("titlebar-color-swatch", 300, 200)
        expect(colorDropSpy.begins.length).toBe(1)
        expect(colorDropSpy.ends).toBe(1)
        expect(elementExists("titlebar-color-picker")).toBe(false)
    })

    test("the backdrop leaves the titlebar row uncovered (so the swatch stays grabbable)", () => {
        mountTestHarness(<TitleBarColorHarness />)
        click("titlebar-color-swatch")
        const backdrop = getElement("titlebar-color-popover-backdrop").getScreenRect()
        const swatch = getElement("titlebar-color-swatch").getScreenRect()
        // Backdrop starts at the titlebar height (56), below the swatch.
        expect(backdrop.y).toBeGreaterThanOrEqual(56)
        expect(swatch.y).toBeLessThan(backdrop.y)
    })
})

// Interim wheel drag (#503 P0-F): with the live onColorChange wired (as the App
// does), a wheel drag must NOT commit color state per move — interim rides
// the brush store (swatch chip subscribes), commit lands once on release.

describe("TitleBar color - interim wheel drag (#503 P0-F)", () => {
    function el(testID: string): { getScreenRect(): { x: number; y: number; width: number; height: number }; getStyle(k: string): unknown; getText(): string } {
        const e = getElement(testID)
        if (!e) throw new Error(`${testID} not found`)
        return e as unknown as ReturnType<typeof el>
    }

    test("wheel drag streams interim, swatch tracks live, one commit on release", () => {
        const commits: string[] = []
        const interims: string[] = []
        mountTestHarness(
            <TitleBarColorHarness
                initialColor="#ff0000"
                onColorChangeSpy={(hex) => commits.push(hex)}
                onColorInterimSpy={(hex) => interims.push(hex)}
            />
        )
        click("titlebar-color-swatch")
        expectElement("titlebar-color-picker").toBeVisible()

        const sv = el("titlebar-color-picker-hsv-sv-area").getScreenRect()
        const midX = sv.x + sv.width / 2
        const midY = sv.y + sv.height / 2

        // Down + move inside the SV square: interim stream only.
        pointerSequence([{ type: "down", x: midX, y: midY }])
        pointerSequence([{ type: "move", x: midX + 10, y: midY + 6 }])

        expect(interims.length >= 2).toBe(true)
        expect(commits.length).toBe(0)
        const lastInterim = interims[interims.length - 1] ?? ""
        // Store carries the live color; the swatch chip renders it.
        expect(getInterimBrushSettings()?.color != null).toBe(true)
        expect(el("titlebar-color-swatch").getStyle("backgroundColor")).toBe(lastInterim.toLowerCase())
        // Committed state untouched mid-drag.
        expect(el("debug-color").getText()).toBe("#ff0000")

        // Release: exactly one commit, store cleared, state landed.
        pointerSequence([{ type: "up", x: midX + 10, y: midY + 6 }])
        expect(commits.length).toBe(1)
        expect(getInterimBrushSettings()).toBe(null)
        expect(el("debug-color").getText()).toBe(commits[0])
        expect(el("titlebar-color-swatch").getStyle("backgroundColor")).toBe(commits[0])
    })
})
