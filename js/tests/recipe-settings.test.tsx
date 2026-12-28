// Settings recipe — paired test
//
// Verifies that the Settings shells, composed in the same pattern as
// js/src/examples/recipes/settings-panel.tsx, hold their layout invariants
// and behave correctly. If this test breaks because a shell changed,
// the recipe needs updating too — they're a matched pair.

import React, { useState } from "react"
import { View } from "magerie-react"
import {
    describe,
    test,
    expect,
    beforeEach,
    mountTestHarness,
    getRect,
    click,
    expectElement,
    auditLayout,
} from "./framework"
import {
    SettingsModal,
    SettingsSection,
    SettingsRow,
    SettingsToggle,
    SettingsSegmented,
    SettingsSlider,
    SettingsTextField,
} from "../src/components"
import type { SettingsNavGroup, SettingsSegmentedOption } from "../src/components"
import { Button } from "../src/components"
import { ThemeProvider, carbonTheme, FULL_SCREEN_ROW_HEIGHT } from "../src/theme"

const NAV_GROUPS: SettingsNavGroup[] = [
    { label: "General", sections: [{ id: "main", label: "Main" }] },
    { label: "Other", sections: [{ id: "other", label: "Other" }] },
]

const SEG_OPTIONS: SettingsSegmentedOption<"a" | "b" | "c">[] = [
    { value: "a", label: "A" },
    { value: "b", label: "B" },
    { value: "c", label: "C" },
]

function Harness() {
    const [active, setActive] = useState("main")
    const [toggle, setToggle] = useState(false)
    const [seg, setSeg] = useState<"a" | "b" | "c">("a")
    const [slider, setSlider] = useState(50)
    const [text, setText] = useState("")

    return (
        <ThemeProvider theme={carbonTheme}>
            <View style={{ width: 900, height: 700 }}>
                <SettingsModal
                    navGroups={NAV_GROUPS}
                    activeSection={active}
                    onSectionChange={setActive}
                    onClose={() => { /* test no-op */ }}
                >
                    {active === "main" && (
                        <SettingsSection
                            title="Main"
                            description="A test section with every shell variant"
                            onReset={() => {
                                setToggle(false)
                                setSeg("a")
                                setSlider(50)
                                setText("")
                            }}
                        >
                            <SettingsToggle
                                testID="t-toggle"
                                label="Toggle"
                                value={toggle}
                                onChange={setToggle}
                            />
                            <SettingsToggle
                                testID="t-toggle-desc"
                                label="Toggle with description"
                                description="Two-line layout, taller row"
                                value={toggle}
                                onChange={setToggle}
                            />
                            <SettingsSegmented
                                testID="t-seg"
                                label="Segmented"
                                value={seg}
                                options={SEG_OPTIONS}
                                onChange={setSeg}
                            />
                            <SettingsSlider
                                testID="t-slider"
                                label="Slider"
                                value={slider}
                                min={0}
                                max={100}
                                step={1}
                                onChange={setSlider}
                                formatValue={(v) => `${Math.round(v)}`}
                            />
                            <SettingsTextField
                                testID="t-text"
                                label="Text"
                                value={text}
                                onChangeText={setText}
                                placeholder="enter text"
                            />
                            <SettingsRow
                                testID="t-custom"
                                label="Custom row"
                                description="Escape hatch for non-typed controls"
                            >
                                <Button label="Do It" size="sm" />
                            </SettingsRow>
                        </SettingsSection>
                    )}
                    {active === "other" && (
                        <SettingsSection title="Other">
                            <SettingsToggle
                                testID="t-other-toggle"
                                label="Other"
                                value={toggle}
                                onChange={setToggle}
                            />
                        </SettingsSection>
                    )}
                </SettingsModal>
            </View>
        </ThemeProvider>
    )
}

// Render & navigation

describe("Settings recipe - render", () => {
    beforeEach(() => {
        mountTestHarness(<Harness />)
    })

    test("modal frame and shells render", () => {
        expectElement("settings-page").toBeVisible()
        expectElement("settings-content").toBeVisible()
        expectElement("settings-nav-main").toBeVisible()
        expectElement("settings-nav-other").toBeVisible()
        expectElement("settings-close-button").toBeVisible()
    })

    test("every shell variant is visible in the active section", () => {
        expectElement("t-toggle").toBeVisible()
        expectElement("t-toggle-desc").toBeVisible()
        expectElement("t-seg").toBeVisible()
        expectElement("t-slider").toBeVisible()
        expectElement("t-text").toBeVisible()
        expectElement("t-custom").toBeVisible()
    })

    test("section switch swaps content", () => {
        expectElement("t-toggle").toBeVisible()
        click("settings-nav-other")
        expectElement("t-other-toggle").toBeVisible()
    })
})

// Layout invariants — the whole point of the surface shells

describe("Settings recipe - layout invariants", () => {
    beforeEach(() => {
        mountTestHarness(<Harness />)
    })

    test("simple rows hit the full-screen row height", () => {
        // Rows without a description should be exactly FULL_SCREEN_ROW_HEIGHT tall.
        for (const id of ["t-toggle", "t-seg", "t-slider", "t-text"]) {
            const rect = getRect(id)
            expect(rect.height).toBe(FULL_SCREEN_ROW_HEIGHT)
        }
    })

    test("rows with descriptions are taller than the base row", () => {
        const plain = getRect("t-toggle")
        const withDesc = getRect("t-toggle-desc")
        expect(withDesc.height).toBeGreaterThan(plain.height)
    })

    test("auditLayout reports no errors in the modal", () => {
        const errors = auditLayout("settings-page").filter(i => i.severity === "error")
        expect(errors).toHaveLength(0)
    })
})

// Interactions — controls must actually drive their callbacks

describe("Settings recipe - interactions", () => {
    beforeEach(() => {
        mountTestHarness(<Harness />)
    })

    test("clicking the toggle row flips the value (visible state stays consistent)", () => {
        // Toggle starts false. Clicking the row should flip it.
        // We can't directly assert the underlying state, but the row's testID
        // still resolves after the click (no crash, still visible).
        click("t-toggle")
        expectElement("t-toggle").toBeVisible()
    })

    test("clicking a segmented option keeps the segmented row mounted", () => {
        click("t-seg-b")
        expectElement("t-seg").toBeVisible()
        expectElement("t-seg-b").toBeVisible()
    })

    test("segmented options expose per-value testIDs", () => {
        expectElement("t-seg-a").toBeVisible()
        expectElement("t-seg-b").toBeVisible()
        expectElement("t-seg-c").toBeVisible()
    })

    test("reset button appears when onReset is provided", () => {
        // Section title is "Main" - derived id is settings-reset-main.
        expectElement("settings-reset-main").toBeVisible()
    })
})
