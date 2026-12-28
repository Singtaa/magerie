// ColorPickerPanel Tests
// Verifies the shared in-app color picker popover used by PaintToolbar and
// GradientStopsEditor.

import React, { useEffect, useState } from "react"
import {
    describe,
    test,
    expect,
    expectElement,
    auditLayout,
    mountTestHarness,
    click,
    type as typeText,
    pressKey,
    clearInput,
    elementExists,
    getRect,
    flushAll,
    beforeEach,
    afterEach,
    getText,
    getTextElement,
    pointerSequence,
} from "./framework"
import { View, Text } from "magerie-react"
import { ColorPickerPanel, ColorPickerPopover, COLOR_PICKER_POPOVER_WIDTH } from "../src/components"
import { SettingsProvider, getDefaultSettings, loadSettings, saveSettings, useSettings } from "../src/settings"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider, useKeybindings } from "../src/keybindings"

const emptyRegistry = new CommandRegistry<{}>()
const KeybindingsHarness = ({ children }: { children: React.ReactNode }) => (
    <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
        <KeybindingsProvider>{children}</KeybindingsProvider>
    </CommandProvider>
)

// Stateful wrappers

interface HarnessProps {
    initial: string
    onValues?: (values: string[]) => void
}

function ColorHarness({ initial, onValues }: HarnessProps) {
    const [color, setColor] = useState(initial)
    const [closed, setClosed] = useState(false)
    const changes: string[] = []
    return (
        <View testID="wrapper" style={{ width: 240, padding: 8 }}>
            <ColorPickerPanel
                color={color}
                onChangeEnd={(hex) => {
                    setColor(hex)
                    changes.push(hex)
                    onValues?.(changes)
                }}
                onChange={(hex) => {
                    changes.push(`interim:${hex}`)
                    onValues?.(changes)
                }}
                onClose={() => setClosed(true)}
            />
            <Text testID="current-color">{color}</Text>
            <Text testID="closed">{closed ? "true" : "false"}</Text>
        </View>
    )
}

// Rendering

describe("ColorPickerPanel - rendering", () => {
    test("renders with default testID and hex input", () => {
        mountTestHarness(<ColorHarness initial="#ff0000" />)
        expect(elementExists("color-picker-panel")).toBe(true)
        expect(elementExists("color-picker-panel-hex-input")).toBe(true)
        expect(elementExists("color-picker-panel-hsv")).toBe(true)
    })
})

// Hex input

describe("ColorPickerPanel - hex input", () => {
    test("submitting valid 6-digit hex commits to parent", () => {
        mountTestHarness(<ColorHarness initial="#ff0000" />)
        click("color-picker-panel-hex-input")
        clearInput("color-picker-panel-hex-input")
        typeText("color-picker-panel-hex-input", "00ff00")
        pressKey("Enter", "Enter")
        expect(getText("current-color")).toBe("#00ff00")
    })

    test("3-digit hex normalizes to 6-digit on submit", () => {
        mountTestHarness(<ColorHarness initial="#ff0000" />)
        click("color-picker-panel-hex-input")
        clearInput("color-picker-panel-hex-input")
        typeText("color-picker-panel-hex-input", "abc")
        pressKey("Enter", "Enter")
        expect(getText("current-color")).toBe("#aabbcc")
    })

    test("invalid hex input is ignored on submit", () => {
        mountTestHarness(<ColorHarness initial="#ff0000" />)
        click("color-picker-panel-hex-input")
        clearInput("color-picker-panel-hex-input")
        typeText("color-picker-panel-hex-input", "not-a-color")
        pressKey("Enter", "Enter")
        // Color unchanged (invalid input doesn't commit)
        expect(getText("current-color")).toBe("#ff0000")
    })

    // ESC dismissal is covered in the "ColorPickerPanel - escape dismiss"
    // describe block below — both with and without a focused channel input.
})

// Keyboard dismissal at the panel level
//
// The panel registers a callback shortcut (Escape, in its overlay scope) at
// the keybindings layer because the global key handler runs before React
// event handlers, and node-graph's GRAPH_CANCEL command would otherwise eat ESC
// whenever the panel is opened inside an active node-graph context. Tests
// must wrap in <KeybindingsProvider> for the registration to take effect.

describe("ColorPickerPanel - escape dismiss", () => {
    test("Escape calls onClose when no input is focused", () => {
        mountTestHarness(
            <KeybindingsHarness>
                <ColorHarness initial="#ff0000" />
            </KeybindingsHarness>
        )
        pressKey("Escape", "Escape")
        expect(getText("closed")).toBe("true")
    })

    test("Escape calls onClose even when a hex input is focused", () => {
        mountTestHarness(
            <KeybindingsHarness>
                <ColorHarness initial="#ff0000" />
            </KeybindingsHarness>
        )
        click("color-picker-panel-hex-input")
        pressKey("Escape", "Escape")
        expect(getText("closed")).toBe("true")
    })

    // Regression: this is the test that would have caught the original bug.
    // The panel's Escape lives in its overlay scope, over any lower Escape (the
    // board's GRAPH_CANCEL, an app key); a lower one taking ESC first would
    // leave the panel open. A competing app-scope Escape stands for them.
    test("panel's overlay-scope Escape wins over a competing app-scope Escape", () => {
        let competingCalls = 0
        function CompetingRegistrar() {
            const kb = useKeybindings()
            useEffect(() => {
                kb.registerCallbackShortcut({
                    shortcut: "Escape",
                    id: "test-competing-escape",
                    callback: () => { competingCalls++ },
                    scope: "app",
                })
                return () => kb.unregisterCallbackShortcut("test-competing-escape")
            }, [kb])
            return null
        }
        mountTestHarness(
            <KeybindingsHarness>
                <CompetingRegistrar />
                <ColorHarness initial="#ff0000" />
            </KeybindingsHarness>
        )
        pressKey("Escape", "Escape")
        expect(getText("closed")).toBe("true")
        expect(competingCalls).toBe(0)
    })
})

// Double-click on HSV wheel dismisses the panel

describe("ColorPickerPanel - double-click dismiss", () => {
    test("two rapid onChangeEnd events within 400ms call onClose", () => {
        mountTestHarness(<ColorHarness initial="#ff0000" />)
        // Click on the SV area twice in quick succession. Each click is a
        // pointer-down → pointer-up pair which fires onChangeEnd.
        const svRect = getRect("color-picker-panel-hsv-sv-area")
        const midX = svRect.x + svRect.width / 2
        const midY = svRect.y + svRect.height / 2
        magerie.injectClick(midX, midY)
        flushAll()
        magerie.injectClick(midX, midY)
        flushAll()
        expect(getText("closed")).toBe("true")
    })

    test("a single click on the wheel does NOT call onClose", () => {
        mountTestHarness(<ColorHarness initial="#ff0000" />)
        const svRect = getRect("color-picker-panel-hsv-sv-area")
        magerie.injectClick(svRect.x + svRect.width / 2, svRect.y + svRect.height / 2)
        flushAll()
        expect(getText("closed")).toBe("false")
    })
})

// External color prop sync

// Recent colors strip

function RecentsSpy() {
    const { settings } = useSettings()
    const recents = settings.recentColors ?? []
    return (
        <>
            <Text testID="recents-json">{JSON.stringify(recents)}</Text>
            <Text testID="recents-count">{recents.length.toString()}</Text>
        </>
    )
}

/**
 * Mounts ColorPickerPanel in a toggleable wrapper — clicking "unmount-trigger"
 * unmounts the panel, firing its useEffect cleanup (where recents are recorded).
 */
function ToggleHarness({ initial }: { initial: string }) {
    const [mounted, setMounted] = useState(true)
    const [color, setColor] = useState(initial)
    return (
        <View testID="toggle-wrapper" style={{ width: 240, padding: 8 }}>
            {mounted && (
                <ColorPickerPanel
                    color={color}
                    onChangeEnd={setColor}
                    onClose={() => { /* noop */ }}
                />
            )}
            <View
                testID="unmount-trigger"
                onPointerDown={() => setMounted(false)}
                style={{ width: 40, height: 20 }}
            />
            <Text testID="current-color">{color}</Text>
        </View>
    )
}

describe("ColorPickerPanel - recent colors", () => {
    beforeEach(() => { saveSettings(getDefaultSettings()) })
    afterEach(() => { saveSettings(getDefaultSettings()) })

    test("strip is hidden when there are no recents", () => {
        mountTestHarness(
            <SettingsProvider>
                <ColorHarness initial="#ff0000" />
                <RecentsSpy />
            </SettingsProvider>
        )
        expect(elementExists("color-picker-panel-recents")).toBe(false)
    })

    test("records on unmount when color changed", () => {
        mountTestHarness(
            <SettingsProvider>
                <ToggleHarness initial="#ff0000" />
                <RecentsSpy />
            </SettingsProvider>
        )
        // Pick a new color via hex input, then unmount.
        click("color-picker-panel-hex-input")
        clearInput("color-picker-panel-hex-input")
        typeText("color-picker-panel-hex-input", "00ff00")
        pressKey("Enter", "Enter")
        flushAll()
        // Still shouldn't be recorded — recording happens on unmount.
        expect(JSON.parse(getText("recents-json"))).toEqual([])
        click("unmount-trigger")
        flushAll()
        expect(JSON.parse(getText("recents-json"))).toEqual(["#00ff00"])
    })

    // The board closing with the picker open: the picker records its pick in
    // its own unmount, after the provider's. The pick is written at once, and
    // no save timer outlives the provider (#897).
    test("a pick recorded as the whole board closes is saved at once, with no timer left", () => {
        mountTestHarness(
            <SettingsProvider>
                <ToggleHarness initial="#ff0000" />
            </SettingsProvider>
        )
        click("color-picker-panel-hex-input")
        clearInput("color-picker-panel-hex-input")
        typeText("color-picker-panel-hex-input", "00ff00")
        pressKey("Enter", "Enter")
        flushAll()
        mountTestHarness(<View />)
        const left = magerie.getActivityCounters()!.pendingTimers.filter(t => t.name === "saveSettingsSoon").length
        expect(`saved: ${JSON.stringify(loadSettings().recentColors ?? [])}, left: ${left}`).toBe('saved: ["#00ff00"], left: 0')
    })

    test("does NOT record on unmount when color unchanged", () => {
        mountTestHarness(
            <SettingsProvider>
                <ToggleHarness initial="#ff0000" />
                <RecentsSpy />
            </SettingsProvider>
        )
        click("unmount-trigger")
        flushAll()
        expect(JSON.parse(getText("recents-json"))).toEqual([])
    })

    test("scrubbing through many HSV picks only records the final one", () => {
        mountTestHarness(
            <SettingsProvider>
                <ToggleHarness initial="#ff0000" />
                <RecentsSpy />
            </SettingsProvider>
        )
        // Fake three picks via the hex input — each commits localColor, but
        // only the final localColor should land in recents.
        for (const hex of ["00ff00", "0000ff", "abcdef"]) {
            click("color-picker-panel-hex-input")
            clearInput("color-picker-panel-hex-input")
            typeText("color-picker-panel-hex-input", hex)
            pressKey("Enter", "Enter")
            flushAll()
        }
        click("unmount-trigger")
        flushAll()
        expect(JSON.parse(getText("recents-json"))).toEqual(["#abcdef"])
    })

    test("clicking a swatch commits that color", () => {
        saveSettings({ ...getDefaultSettings(), recentColors: ["#112233", "#445566"] })
        mountTestHarness(
            <SettingsProvider>
                <ColorHarness initial="#ff0000" />
                <RecentsSpy />
            </SettingsProvider>
        )
        click("color-picker-panel-recent-1")
        expect(getText("current-color")).toBe("#445566")
    })

    test("duplicate colors move to front without stacking", () => {
        saveSettings({ ...getDefaultSettings(), recentColors: ["#111111", "#222222", "#333333"] })
        mountTestHarness(
            <SettingsProvider>
                <ToggleHarness initial="#ff0000" />
                <RecentsSpy />
            </SettingsProvider>
        )
        click("color-picker-panel-hex-input")
        clearInput("color-picker-panel-hex-input")
        typeText("color-picker-panel-hex-input", "333333")
        pressKey("Enter", "Enter")
        flushAll()
        click("unmount-trigger")
        flushAll()
        expect(JSON.parse(getText("recents-json"))).toEqual(["#333333", "#111111", "#222222"])
    })

    test("recents cap at 22 — oldest is dropped", () => {
        const seed = Array.from({ length: 22 }, (_, i) => `#${i.toString(16).padStart(2, "0").repeat(3)}`)
        saveSettings({ ...getDefaultSettings(), recentColors: seed })
        mountTestHarness(
            <SettingsProvider>
                <ToggleHarness initial="#ff0000" />
                <RecentsSpy />
            </SettingsProvider>
        )
        click("color-picker-panel-hex-input")
        clearInput("color-picker-panel-hex-input")
        typeText("color-picker-panel-hex-input", "abcdef")
        pressKey("Enter", "Enter")
        flushAll()
        click("unmount-trigger")
        flushAll()
        const recents = JSON.parse(getText("recents-json")) as string[]
        expect(recents.length).toBe(22)
        expect(recents[0]).toBe("#abcdef")
        expect(recents).not.toContain(seed[21])
    })
})

// RGB / HSL channel inputs

describe("ColorPickerPanel - RGB/HSL inputs", () => {
    test("editing R commits a new color", () => {
        mountTestHarness(<ColorHarness initial="#000000" />)
        click("color-picker-panel-r-input")
        clearInput("color-picker-panel-r-input")
        typeText("color-picker-panel-r-input", "255")
        pressKey("Enter", "Enter")
        flushAll()
        expect(getText("current-color")).toBe("#ff0000")
    })

    test("editing HSL commits a new color", () => {
        mountTestHarness(<ColorHarness initial="#000000" />)
        click("color-picker-panel-h-input")
        clearInput("color-picker-panel-h-input")
        typeText("color-picker-panel-h-input", "0")
        click("color-picker-panel-s-input")
        clearInput("color-picker-panel-s-input")
        typeText("color-picker-panel-s-input", "100")
        click("color-picker-panel-l-input")
        clearInput("color-picker-panel-l-input")
        typeText("color-picker-panel-l-input", "50")
        pressKey("Enter", "Enter")
        flushAll()
        expect(getText("current-color")).toBe("#ff0000")
    })

    test("R/G/B inputs reflect external color changes", () => {
        function Harness() {
            const [color, setColor] = useState("#000000")
            return (
                <View testID="wrapper" style={{ width: 240, padding: 8 }}>
                    <ColorPickerPanel color={color} onChangeEnd={() => {}} onClose={() => {}} />
                    <View testID="set-ext" onPointerDown={() => setColor("#ff0000")} style={{ width: 40, height: 20 }} />
                </View>
            )
        }
        mountTestHarness(<Harness />)
        click("set-ext")
        flushAll()
        expect(getText("color-picker-panel-r-input")).toBe("255")
    })
})

describe("ColorPickerPanel - external sync", () => {
    test("changing the color prop re-syncs the local mirror", () => {
        function Harness() {
            const [color, setColor] = useState("#ff0000")
            return (
                <View testID="wrapper" style={{ width: 240, padding: 8 }}>
                    <ColorPickerPanel
                        color={color}
                        onChangeEnd={() => {}}
                        onClose={() => {}}
                    />
                    <View
                        testID="set-external"
                        onPointerDown={() => setColor("#00ff00")}
                        style={{ width: 40, height: 20 }}
                    />
                </View>
            )
        }
        mountTestHarness(<Harness />)
        // The hex input should start at "FF0000" (the initial color)
        // After the external change, it should re-sync to "00FF00"
        click("set-external")
        flushAll()
        // The localColor state in the panel is internal — we can't inspect it
        // directly, but the hex input's value should update.
        const input = getTextElement("color-picker-panel-hex-input")
        expect(input.getText?.() ?? "").toContain("00FF00")
    })
})

// Live updates during HSV drag

describe("ColorPickerPanel - live drag updates", () => {
    test("hex/RGB/HSL inputs update mid-drag, before pointer-up", () => {
        mountTestHarness(<ColorHarness initial="#ff0000" />)
        const sv = getRect("color-picker-panel-hsv-sv-area")
        const midX = sv.x + sv.width / 2
        const midY = sv.y + sv.height / 2

        // Pointer down in the middle of the SV square. This fires onChange
        // (handlePickerChange) but NOT onChangeEnd. With live updates, the
        // R/G/B/H/S/L/hex inputs should reflect the new color immediately.
        pointerSequence([{ type: "down", x: midX, y: midY }])

        const hexMid = getText("color-picker-panel-hex-input")
        const rMid = getText("color-picker-panel-r-input")
        expect(hexMid).not.toBe("FF0000")
        expect(rMid).not.toBe("255")

        // Release — fires onChangeEnd and finalizes.
        pointerSequence([{ type: "up", x: midX, y: midY }])
    })
})

// Visual: layout + contrast

/** Mounts the panel inside an omni-styled wrapper so contrast is measured
 *  against the real popover background, not a transparent parent. */
function PopoverHarness() {
    const [color, setColor] = useState("#c0ffee")
    return (
        <View
            testID="popover-wrapper"
            style={{
                width: 220,
                padding: 10,
                backgroundColor: "#1a1a1a",
                borderRadius: 12,
                borderWidth: 1,
                borderColor: "#2e2e2e",
            }}
        >
            <ColorPickerPanel
                color={color}
                onChangeEnd={setColor}
                onClose={() => { /* noop */ }}
            />
        </View>
    )
}

describe("ColorPickerPanel - visual audit", () => {
    beforeEach(() => {
        saveSettings({
            ...getDefaultSettings(),
            recentColors: ["#ff0000", "#00ff00", "#0000ff"],
        })
    })
    afterEach(() => { saveSettings(getDefaultSettings()) })

    test("hex field and RGB/HSL inputs are visible and contained", () => {
        mountTestHarness(
            <SettingsProvider>
                <PopoverHarness />
            </SettingsProvider>
        )
        expectElement("color-picker-panel-hex-input").toBeVisible()
        expectElement("color-picker-panel-r-input").toBeVisible()
        expectElement("color-picker-panel-g-input").toBeVisible()
        expectElement("color-picker-panel-b-input").toBeVisible()
        expectElement("color-picker-panel-h-input").toBeVisible()
        expectElement("color-picker-panel-s-input").toBeVisible()
        expectElement("color-picker-panel-l-input").toBeVisible()
        expectElement("color-picker-panel-hsv").toBeInsideOf("popover-wrapper")
        expectElement("color-picker-panel-r-input").toBeInsideOf("popover-wrapper")
        expectElement("color-picker-panel-recents").toBeInsideOf("popover-wrapper")
    })

    test("channel labels meet WCAG AA contrast against the popover surface", () => {
        mountTestHarness(
            <SettingsProvider>
                <PopoverHarness />
            </SettingsProvider>
        )
        // The small 10-11px channel labels are the highest-risk text in the
        // panel — guard their contrast explicitly.
        expectElement("color-picker-panel").toMeetWCAG("AA")
    })

    test("auditLayout has no errors on the popover", () => {
        mountTestHarness(
            <SettingsProvider>
                <PopoverHarness />
            </SettingsProvider>
        )
        const errors = auditLayout("popover-wrapper").filter(i => i.severity === "error")
        expect(errors).toHaveLength(0)
    })
})

// ColorPickerPopover — chrome + edge clamp

/** Mounts the shell at a caller-requested position inside a fixed container. */
function ClampHarness({ left, top }: { left: number; top: number }) {
    const [color, setColor] = useState("#c0ffee")
    return (
        <View testID="app-root" style={{ width: 640, height: 480 }}>
            <ColorPickerPopover testID="clamp-popover" left={left} top={top}>
                <ColorPickerPanel
                    testID="clamp-panel"
                    color={color}
                    onChangeEnd={setColor}
                    onClose={() => { /* noop */ }}
                />
            </ColorPickerPopover>
        </View>
    )
}

/** Mount + settle. The clamp runs off onLayout, and mountTestHarness's flush
 *  ends AT the layout pass — the state it queues needs one more cycle. */
function mountClamp(left: number, top: number) {
    mountTestHarness(
        <SettingsProvider>
            <KeybindingsHarness>
                <ClampHarness left={left} top={top} />
            </KeybindingsHarness>
        </SettingsProvider>
    )
    flushAll()
}

describe("ColorPickerPopover - viewport clamp", () => {
    beforeEach(() => {
        saveSettings({ ...getDefaultSettings(), recentColors: [] })
    })

    test("an in-bounds position is left alone", () => {
        mountClamp(40, 30)
        const popover = getRect("clamp-popover")
        const root = getRect("app-root")
        expect(popover.x - root.x).toBe(40)
        expect(popover.y - root.y).toBe(30)
    })

    test("a position past the right edge is pulled back inside", () => {
        // 600 + the popover box would run ~180px past the 640-wide container.
        mountClamp(600, 30)
        expectElement("clamp-popover").toBeInsideOf("app-root")
        expectElement("clamp-panel").toBeInsideOf("app-root")
    })

    test("a position past the bottom edge is pulled back inside", () => {
        mountClamp(40, 420)
        expectElement("clamp-popover").toBeInsideOf("app-root")
        expectElement("clamp-panel").toBeInsideOf("app-root")
    })

    test("the clamp measures the real box, not the size estimate", () => {
        // A full recents list adds wrapped swatch rows the COLOR_PICKER_HEIGHT
        // estimate doesn't model. The measured clamp has to absorb that.
        saveSettings({
            ...getDefaultSettings(),
            recentColors: Array.from({ length: 22 }, (_, i) => `#${i.toString(16).padStart(2, "0")}00ff`),
        })
        mountClamp(40, 400)
        expectElement("clamp-popover").toBeInsideOf("app-root")
        expectElement("clamp-panel-recents").toBeInsideOf("app-root")
    })

    test("a full recents list wraps instead of stretching the box", () => {
        // The recents row is flexWrap; without a definite width on the shell it
        // lays out in one line and blows the popover to ~460px wide.
        saveSettings({
            ...getDefaultSettings(),
            recentColors: Array.from({ length: 22 }, (_, i) => `#${i.toString(16).padStart(2, "0")}00ff`),
        })
        mountClamp(40, 30)
        expect(getRect("clamp-popover").width).toBe(COLOR_PICKER_POPOVER_WIDTH)
        expectElement("clamp-panel-recent-21").toBeInsideOf("clamp-popover")
    })
})
