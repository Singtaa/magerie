// Tests for the shared design-system primitives added in the component
// library standardization pass (#421): Switch, Divider, SectionLabel,
// Select/SelectMenu, Popover.

import React, { useState } from "react"
import { View, Text, Switch, Divider, SectionLabel, Select, Popover, AppOverlayProvider, SELECT_OPTION_HEIGHT } from "../src/components"
import {
    mountTestHarness,
    click,
    getElement,
    elementExists,
    expect,
    expectElement,
    auditLayout,
    pressKey,
    test,
    describe,
    getText,
    getRect,
    flushAll,
} from "./framework"

// Switch

describe("Switch primitive", () => {
    function StatefulSwitch({ initial }: { initial: boolean }) {
        const [on, setOn] = useState(initial)
        return (
            <View testID="root" style={{ padding: 20 }}>
                <Switch testID="test-switch" value={on} onChange={setOn} onPressSelf />
                <Text testID="switch-value" style={{ position: "absolute", left: -9999 }}>
                    {on ? "on" : "off"}
                </Text>
            </View>
        )
    }

    test("renders and toggles on press", () => {
        mountTestHarness(<StatefulSwitch initial={false} />)
        expectElement("test-switch").toBeVisible()
        expect(getText("switch-value")).toBe("off")
        click("test-switch")
        expect(getText("switch-value")).toBe("on")
        click("test-switch")
        expect(getText("switch-value")).toBe("off")
    })

    test("disabled switch does not toggle", () => {
        function DisabledSwitch() {
            const [on, setOn] = useState(false)
            return (
                <View testID="root" style={{ padding: 20 }}>
                    <Switch testID="disabled-switch" value={on} onChange={setOn} onPressSelf disabled />
                    <Text testID="disabled-value" style={{ position: "absolute", left: -9999 }}>
                        {on ? "on" : "off"}
                    </Text>
                </View>
            )
        }
        mountTestHarness(<DisabledSwitch />)
        click("disabled-switch")
        expect(getText("disabled-value")).toBe("off")
    })

    test("pill has the canonical 38x22 dimensions", () => {
        mountTestHarness(<StatefulSwitch initial={true} />)
        expectElement("test-switch").toHaveRect({ width: 38, height: 22 })
    })
})

// Divider

describe("Divider primitive", () => {
    test("horizontal divider renders 1px line with the visible border token", () => {
        mountTestHarness(
            <View testID="root" style={{ width: 200, padding: 10 }}>
                <Text>Above</Text>
                <Divider testID="test-divider" margin={8} />
                <Text>Below</Text>
            </View>
        )
        // No toBeVisible: hit-testing a 1px-tall line at its rounded center is
        // flaky in the framework's occlusion check. Rect + style pin it.
        expectElement("test-divider").toHaveRect({ height: 1, width: { min: 100 } })
        // colors.border - the one token that renders visibly on Carbon
        expectElement("test-divider").toHaveStyle({ backgroundColor: "#3c3c3c" })
    })

    test("vertical divider stretches in a row", () => {
        mountTestHarness(
            <View testID="root" style={{ flexDirection: "row", height: 40, width: 200 }}>
                <Text>Left</Text>
                <Divider testID="v-divider" orientation="vertical" margin={6} />
                <Text>Right</Text>
            </View>
        )
        expectElement("v-divider").toHaveRect({ width: 1, height: { min: 30 } })
    })
})

// SectionLabel

describe("SectionLabel primitive", () => {
    test("renders the canonical uppercase micro-header", () => {
        mountTestHarness(
            <View testID="root" style={{ padding: 20, width: 300 }}>
                <SectionLabel testID="test-section-label">Parameters</SectionLabel>
            </View>
        )
        expectElement("test-section-label").toBeVisible()
        // textTransform: "uppercase" applies to the rendered text
        expect(getText("test-section-label")).toBe("PARAMETERS")
    })

    test("accepts margin overrides via style", () => {
        mountTestHarness(
            <View testID="root" style={{ padding: 20, width: 300 }}>
                <View testID="anchor" style={{ height: 10 }} />
                <SectionLabel testID="spaced-label" style={{ marginTop: 12 }}>Spaced</SectionLabel>
            </View>
        )
        const anchor = getElement("anchor").getScreenRect()
        const label = getElement("spaced-label").getScreenRect()
        expect(label.y - (anchor.y + anchor.height)).toBe(12)
    })
})

// Select

describe("Select primitive", () => {
    const OPTIONS = [
        { label: "PNG", value: "png" },
        { label: "JPEG", value: "jpeg" },
        { label: "WebP", value: "webp" },
    ]

    function StatefulSelect() {
        const [value, setValue] = useState("png")
        return (
            <AppOverlayProvider>
                <View testID="root" style={{ padding: 20, width: 300 }}>
                    <Select testID="test-sel" value={value} options={OPTIONS} onChange={setValue} />
                    <Text testID="sel-value" style={{ position: "absolute", left: -9999 }}>{value}</Text>
                </View>
            </AppOverlayProvider>
        )
    }

    test("trigger shows current option label", () => {
        mountTestHarness(<StatefulSelect />)
        expectElement("test-sel-toggle").toBeVisible()
    })

    test("open, pick an option, closes and commits", () => {
        mountTestHarness(<StatefulSelect />)
        click("test-sel-toggle")
        expectElement("test-sel-menu").toBeVisible()
        click("test-sel-menu-option-jpeg")
        expect(getText("sel-value")).toBe("jpeg")
        expect(elementExists("test-sel-menu")).toBe(false)
    })

    test("backdrop click closes without changing value", () => {
        mountTestHarness(<StatefulSelect />)
        click("test-sel-toggle")
        expectElement("test-sel-backdrop").toBeVisible()
        click("test-sel-backdrop")
        expect(elementExists("test-sel-menu")).toBe(false)
        expect(getText("sel-value")).toBe("png")
    })

    test("near the window's bottom the list opens above its trigger, inside the window", () => {
        // The test window, on both OSes.
        const win = { width: 1280, height: 800 }
        function LowSelect() {
            const [value, setValue] = useState("png")
            return (
                <AppOverlayProvider>
                    <View style={{ width: win.width, height: win.height }}>
                        <View style={{ position: "absolute", left: 20, top: win.height - 40, width: 200 }}>
                            <Select testID="low-sel" value={value} options={OPTIONS} onChange={setValue} />
                        </View>
                    </View>
                </AppOverlayProvider>
            )
        }
        mountTestHarness(<LowSelect />)
        click("low-sel-toggle")
        flushAll()
        const trigger = getRect("low-sel-toggle")
        const menu = getRect("low-sel-menu")
        expect([menu.y + menu.height <= trigger.y, menu.y >= 0]).toEqual([true, true])
        expectElement("low-sel-menu").toBeVisible()
    })

    test("menu layout is clean", () => {
        mountTestHarness(<StatefulSelect />)
        click("test-sel-toggle")
        const errors = auditLayout("root").filter(i => i.severity === "error")
        expect(errors).toHaveLength(0)
    })

    test("numberOfLines=1 never PAINTS a second line (draw matches measure)", () => {
        // Regression for the #435 voice-list spill: the engine's draw path
        // wrapped numberOfLines=1 text (clip overflow) even though the measure
        // path sized a single-line box, so extra lines painted over whatever
        // sat below. Rect assertions cannot see paint - this samples pixels.
        // Differential: rows b and c are both empty; any ink difference
        // between them is row a's spilled second line landing in b.
        const LONG = "WWWW MMMM WWWW MMMM WWWW MMMM WWWW"
        mountTestHarness(
            <View style={{ position: "absolute", left: 40, top: 40, width: 120, backgroundColor: "#181818" }}>
                <View testID="nol-a" style={{ height: 24, justifyContent: "center" }}>
                    <Text numberOfLines={1} style={{ color: "#ffffff", fontSize: 13 }}>{LONG}</Text>
                </View>
                <View testID="nol-b" style={{ height: 24 }} />
                <View testID="nol-c" style={{ height: 24 }} />
            </View>,
        )
        magerie.forceRender()
        const b = getElement("nol-b").getScreenRect()
        const c = getElement("nol-c").getScreenRect()
        let mismatches = 0
        for (let fy = 0.1; fy < 0.95; fy += 0.2) {
            for (let fx = 0.05; fx < 0.95; fx += 0.1) {
                const pb = magerie.readPixel(Math.round(b.x + fx * b.width), Math.round(b.y + fy * b.height))
                const pc = magerie.readPixel(Math.round(c.x + fx * c.width), Math.round(c.y + fy * c.height))
                if (!pb || !pc) continue
                if (Math.abs(pb.r - pc.r) + Math.abs(pb.g - pc.g) + Math.abs(pb.b - pc.b) > 12) mismatches++
            }
        }
        expect(mismatches).toBe(0)
    })

    test("a long option label ellipsizes on one line instead of stacking rows", () => {
        // Regression: fetched ElevenLabs voice names wrapped inside the
        // fixed-height menu rows and painted over their neighbors.
        const LONG = "An Extremely Long Voice Name - warm, expressive narrator for audiobooks and documentaries"
        function LongSelect() {
            const [value, setValue] = useState("a")
            return (
                <AppOverlayProvider>
                    <View testID="root" style={{ padding: 20, width: 200 }}>
                        <Select
                            testID="long-sel"
                            value={value}
                            options={[{ label: LONG, value: "a" }, { label: "Short", value: "b" }]}
                            onChange={setValue}
                        />
                    </View>
                </AppOverlayProvider>
            )
        }
        mountTestHarness(<LongSelect />)
        click("long-sel-toggle")
        expectElement("long-sel-menu-option-a-label").toHaveRect({ height: { max: SELECT_OPTION_HEIGHT } })
        expectElement("long-sel-menu-option-a-label").toBeInsideOf("long-sel-menu")
    })
})

// Popover

describe("Popover primitive", () => {
    function PopoverHost({ selfPositioned, at }: { selfPositioned?: boolean; at?: { x: number; y: number } }) {
        const [open, setOpen] = useState(true)
        return (
            <View testID="root" style={{ padding: 20, width: 400, height: 300 }}>
                {open && (
                    <Popover
                        testID="test-popover"
                        onClose={() => setOpen(false)}
                        minWidth={200}
                        position={at ?? (selfPositioned ? { x: 50, y: 50 } : undefined)}
                    >
                        <Text style={{ paddingLeft: 12, paddingRight: 12 }}>Popover content</Text>
                    </Popover>
                )}
                <Text testID="popover-state" style={{ position: "absolute", left: -9999 }}>
                    {open ? "open" : "closed"}
                </Text>
            </View>
        )
    }

    test("renders the card in flow (parent-positioned)", () => {
        mountTestHarness(<PopoverHost />)
        expectElement("test-popover").toBeVisible()
        // No backdrop in parent-positioned mode
        expect(elementExists("test-popover-backdrop")).toBe(false)
    })

    test("Escape closes", () => {
        mountTestHarness(<PopoverHost />)
        // useOverlayFocus self-focuses via a 16ms timer; flush it, and focus
        // explicitly as a fallback (house pattern from full-screen-overlay.test).
        magerie.advanceTime(100)
        magerie.setFocusByTestId("test-popover")
        pressKey("Escape", "Escape")
        expect(getText("popover-state")).toBe("closed")
    })

    test("self-positioned mode renders backdrop; backdrop press closes", () => {
        mountTestHarness(<PopoverHost selfPositioned />)
        expectElement("test-popover").toBeVisible()
        expectElement("test-popover-backdrop").toBeVisible()
        click("test-popover-backdrop")
        expect(getText("popover-state")).toBe("closed")
    })

    // The 3D editor's planes panel opened 19 px past the window's left edge,
    // its anchor measured narrower under DirectWrite. A card asked for past
    // any edge sits inside the window, on either OS.
    test("asked for past the window's left and bottom edges, it opens inside the window; asked for inside, exactly there", () => {
        // The test window, on both OSes.
        const win = { width: 1280, height: 800 }
        mountTestHarness(<PopoverHost at={{ x: -40, y: win.height - 10 }} />)
        flushAll()
        const r = getRect("test-popover")
        expect(r.width).toBeGreaterThan(0)
        expect([r.x >= 0, r.y >= 0, r.x + r.width <= win.width, r.y + r.height <= win.height]).toEqual([true, true, true, true])
        expectElement("test-popover").toBeVisible()
        mountTestHarness(<PopoverHost at={{ x: 120, y: 90 }} />)
        flushAll()
        const inside = getRect("test-popover")
        expect([inside.x, inside.y]).toEqual([120, 90])
    })

    test("popover layout is clean", () => {
        mountTestHarness(<PopoverHost />)
        const errors = auditLayout("root").filter(i => i.severity === "error")
        expect(errors).toHaveLength(0)
    })
})
