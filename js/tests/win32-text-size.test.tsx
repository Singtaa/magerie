// Windows: Settings > Accessibility > Text size scales Magerie's text (#889).
//
// The slider writes HKCU\Software\Microsoft\Accessibility\TextScaleFactor (a
// percent, 100-225) and broadcasts WM_SETTINGCHANGE. Before #889 the engine's
// RefreshFontScale was fixed at 1.0, so only display DPI scaled the UI.
//
// A test must not move the real setting, so under --test the engine reads the
// percent from WM_MAGERIE_TEST_INPUT's kTestTextScale op instead of the
// registry, and a run starts pinned at 100 (a person's Text size never skews
// the suite's measurements). The change still arrives the way the slider's
// does: a real WM_SETTINGCHANGE through WindowProc, then App::RefreshFontScale
// re-measures every text element.
//
// The second block holds the UI to the top of the range (225%): the layout
// survey that found these is on the issue.
//
// The third pins the default: the OS Text size scales app
// chrome only. The board has its own zoom, so node chrome and document text
// under node-graph-world keep their size, including text added later.

import React, { useState } from "react"
import { View, Text } from "magerie-react"
import { describeIf, test, expect, mountTestHarness, getRect, getText, afterEach, elementExists, flushAll, click } from "./framework"
import { AboutDialog } from "../src/app"
import { SettingsPage } from "../src/settings"
import { getDefaultSettings } from "../src/settings"
import { ThemeProvider, getTheme } from "../src/theme"
import { NodeGraphWithProviders } from "./node-graph-utils"
import type { Graph } from "../src/node-graph/types"

// WinMain.cpp, "Test-only input (#767)".
const WM_MAGERIE_TEST_INPUT = 0x8000 + 0x767
const TEST_TEXT_SCALE = 18
const WM_SETTINGCHANGE = 0x001A

const canSend = magerie._sendNativeMessageForTests?.(0, 0, 0) === true

const SAMPLE = "Text size"
const FONT_SIZE = 13

// What the Text size slider does: store the percent, then broadcast.
function setTextSize(percent: number): void {
    expect(magerie._sendNativeMessageForTests(WM_MAGERIE_TEST_INPUT, TEST_TEXT_SCALE, percent)).toBe(true)
    expect(magerie._sendNativeMessageForTests(WM_SETTINGCHANGE, 0, 0)).toBe(true)
}

// Columns of white glyph ink inside the probe's rect, on the black backdrop.
function inkWidth(rect: { x: number; y: number; width: number; height: number }): number {
    let left = -1, right = -1
    const y0 = Math.floor(rect.y), y1 = Math.ceil(rect.y + rect.height)
    for (let x = Math.floor(rect.x); x <= Math.ceil(rect.x + rect.width); x++) {
        for (let y = y0; y <= y1; y++) {
            const p = magerie.readPixel(x, y)
            if (p && p.r + p.g + p.b >= 384) {
                if (left < 0) left = x
                right = x
                break
            }
        }
    }
    return left < 0 ? 0 : right - left + 1
}

function mountProbe(): void {
    mountTestHarness(
        <View style={{ padding: 30, backgroundColor: "#000", flexDirection: "row", alignItems: "flex-start" }}>
            <Text testID="text-size-probe" style={{ fontSize: FONT_SIZE, color: "#ffffff" }}>{SAMPLE}</Text>
        </View>
    )
    magerie.forceRender()
}

describeIf(canSend, "Win32: the Accessibility Text size setting scales the UI text (#889)", () => {
    afterEach(() => {
        setTextSize(100)
    })

    test("a test run starts at 100%, whatever the machine's Text size", () => {
        expect(magerie.getFontScale()).toBe(1)
    })

    for (const percent of [150, 225]) {
        test(`Text size ${percent}% scales measured, laid-out and drawn text by ${percent / 100}`, () => {
            const scale = percent / 100
            mountProbe()
            const before = magerie.measureText(SAMPLE, { fontSize: FONT_SIZE })
            const rectBefore = getRect("text-size-probe")
            const inkBefore = inkWidth(rectBefore)
            expect(before !== null && before.width > 0).toBe(true)
            expect(inkBefore).toBeGreaterThan(0)

            setTextSize(percent)
            magerie.forceRender()

            // The engine took the new percent from the settings broadcast.
            expect(Math.abs(magerie.getFontScale() - scale)).toBeLessThan(0.001)
            // Measure scales with it (glyph advances are near-linear in size).
            const after = magerie.measureText(SAMPLE, { fontSize: FONT_SIZE })
            expect(Math.abs(after!.width / before!.width - scale)).toBeLessThan(0.06)
            // The mounted Text re-measured: its layout box grew in both axes
            // (the height is a pixel-rounded cap box, so it lands a little
            // under the exact ratio: 2.1 measured at 225%).
            const rectAfter = getRect("text-size-probe")
            expect(Math.abs(rectAfter.width / rectBefore.width - scale)).toBeLessThan(0.06)
            expect(rectAfter.height / rectBefore.height).toBeGreaterThan(scale * 0.9)
            // And it drew bigger: the glyph ink spans the scaled width.
            expect(Math.abs(inkWidth(rectAfter) / inkBefore - scale)).toBeLessThan(0.1)

            // Back to 100% on the next broadcast: nothing stays scaled.
            setTextSize(100)
            magerie.forceRender()
            expect(magerie.getFontScale()).toBe(1)
            expect(Math.abs(getRect("text-size-probe").width - rectBefore.width)).toBeLessThan(0.5)
        })
    }
}, { platformGated: magerie.platform !== "windows" })

type Rect = { x: number; y: number; width: number; height: number }

function within(inner: Rect, outer: Rect, slack = 0.5): boolean {
    return inner.x >= outer.x - slack && inner.y >= outer.y - slack
        && inner.x + inner.width <= outer.x + outer.width + slack
        && inner.y + inner.height <= outer.y + outer.height + slack
}

const NAV_IDS = ["account", "general", "node-graph", "painting", "performance", "integrations", "models", "shortcuts"]

describeIf(canSend, "Win32: the UI holds together at Text size 225% (#889)", () => {
    afterEach(() => {
        setTextSize(100)
    })

    test("an explicit lineHeight grows with the text, so lines do not overlap", () => {
        mountTestHarness(
            <View style={{ padding: 30, alignItems: "flex-start" }}>
                <Text testID="line-height-probe" style={{ fontSize: 13, lineHeight: 18, textBoxTrim: "none" }}>{"One\nTwo\nThree"}</Text>
            </View>
        )
        magerie.forceRender()
        const before = getRect("line-height-probe").height

        setTextSize(150)
        magerie.forceRender()
        expect(Math.abs(magerie.getFontScale() - 1.5)).toBeLessThan(0.001)
        // Three lines of an 18 px line height at 1.5: 81 px, not 54.
        expect(Math.abs(getRect("line-height-probe").height / before - 1.5)).toBeLessThan(0.08)
    })

    test("the Settings sidebar fits every section name on its own row", () => {
        setTextSize(225)
        const settings = getDefaultSettings()
        mountTestHarness(
            <ThemeProvider theme={getTheme(settings.theme)}>
                <View style={{ width: 1280, height: 800 }}>
                    <SettingsPage settings={settings} onSettingsChange={() => {}} />
                </View>
            </ThemeProvider>
        )
        magerie.forceRender()
        expect(Math.abs(magerie.getFontScale() - 2.25)).toBeLessThan(0.001)

        const rows = NAV_IDS.filter(id => elementExists(`settings-nav-${id}`))
        expect(rows.length).toBeGreaterThan(6)
        let lastBottom = -Infinity
        for (const id of rows) {
            const row = getRect(`settings-nav-${id}`)
            const label = getRect(`settings-nav-${id}-label`)
            // The name sits inside its row...
            expect(within(label, row)).toBe(true)
            // ...on one line: a wrapped name is narrower than the name measured
            // unwrapped (Performance broke as "Performanc / e" at 225%).
            // 15: the full-screen fontSizeMd (useFullScreenTypography).
            const whole = magerie.measureText(getText(`settings-nav-${id}-label`), { fontSize: 15 })
            expect(label.width).toBeGreaterThan(whole!.width - 1)
            // ...and the rows stack without overlapping.
            expect(row.y).toBeGreaterThan(lastBottom - 0.5)
            lastBottom = row.y + row.height
        }
    })

    test("the About dialog keeps its version and Check for Updates inside it", () => {
        setTextSize(225)
        mountTestHarness(<AboutDialog onClose={() => {}} onCheckForUpdates={() => {}} />)
        magerie.forceRender()
        expect(Math.abs(magerie.getFontScale() - 2.25)).toBeLessThan(0.001)

        const dialog = getRect("about-dialog")
        expect(within(getRect("about-dialog-title"), dialog)).toBe(true)
        expect(within(getRect("about-dialog-version"), dialog)).toBe(true)
        expect(within(getRect("about-dialog-check-updates"), dialog)).toBe(true)
    })
}, { platformGated: magerie.platform !== "windows" })

function boardGraph(): Graph {
    return {
        nodes: [
            {
                id: "node-a", type: "noise", x: 50, y: 50, width: 160, height: 80, label: "Alpha Node",
                inputs: [], outputs: [{ id: "out", name: "Output", type: "image" }],
            },
        ],
        connections: [],
    }
}

describeIf(canSend, "Win32: the OS Text size scales app chrome, not the board (#889)", () => {
    afterEach(() => {
        setTextSize(100)
    })

    test("a View marked osTextScaleExempt keeps its text, and text added under it later, at 100%", () => {
        let addLater: () => void = () => {}
        function Probe() {
            const [later, setLater] = useState(false)
            addLater = () => setLater(true)
            return (
                <View style={{ padding: 20, alignItems: "flex-start", gap: 10 }}>
                    <Text testID="chrome-probe" style={{ fontSize: FONT_SIZE }}>{SAMPLE}</Text>
                    <View osTextScaleExempt style={{ alignItems: "flex-start", gap: 10 }}>
                        <View>
                            <Text testID="exempt-probe" style={{ fontSize: FONT_SIZE, lineHeight: 18 }}>{SAMPLE}</Text>
                        </View>
                        {later && <Text testID="exempt-later" style={{ fontSize: FONT_SIZE }}>{SAMPLE}</Text>}
                    </View>
                </View>
            )
        }
        mountTestHarness(<Probe />)
        magerie.forceRender()
        const chrome = getRect("chrome-probe")
        const exempt = getRect("exempt-probe")

        setTextSize(150)
        magerie.forceRender()
        // Liveness: app chrome did scale.
        expect(Math.abs(getRect("chrome-probe").width / chrome.width - 1.5)).toBeLessThan(0.06)
        // The exempt subtree did not, in either axis.
        expect(Math.abs(getRect("exempt-probe").width - exempt.width)).toBeLessThan(0.5)
        expect(Math.abs(getRect("exempt-probe").height - exempt.height)).toBeLessThan(0.5)

        // Future text: mounted under the exempt View while the OS size is 150%.
        addLater()
        flushAll()
        magerie.forceRender()
        expect(Math.abs(getRect("exempt-later").width - exempt.width)).toBeLessThan(0.5)

        // measureText's opt-out matches what an exempt Text lays out at.
        const unscaled = magerie.measureText(SAMPLE, { fontSize: FONT_SIZE, osTextScale: false })
        expect(Math.abs(unscaled!.width - exempt.width)).toBeLessThan(1)
    })

    test("on the board, node chrome and a Text added under node-graph-world keep their size", () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={boardGraph()} />)
        magerie.flushLayout()
        magerie.forceRender()
        const titleBefore = getRect("node-title-node-a")
        expect(titleBefore.width).toBeGreaterThan(0)

        setTextSize(150)
        magerie.flushLayout()
        magerie.forceRender()
        expect(Math.abs(magerie.getFontScale() - 1.5)).toBeLessThan(0.001)
        // The node title, laid out in world space, did not grow.
        expect(Math.abs(getRect("node-title-node-a").width - titleBefore.width)).toBeLessThan(0.5)

        // A Text that a future node adds: created natively, straight under the
        // world, the way the reconciler mounts one.
        const world = magerie.findElementByTestId("node-graph-world")!
        expect(world).toBeDefined()
        const text = magerie.createTextElement()
        text.setText(SAMPLE)
        text.setFontSize(FONT_SIZE)
        text.setTestId("world-later")
        world.addChild(text)
        magerie.flushLayout()
        const at150 = text.getScreenRect().width
        // Back to 100%: an exempt Text measures the same at both sizes (one
        // that scaled would shrink by 1.5 here).
        setTextSize(100)
        magerie.flushLayout()
        const at100 = text.getScreenRect().width
        world.removeChild(text)
        expect(at100).toBeGreaterThan(0)
        expect(Math.abs(at150 - at100)).toBeLessThan(0.5)
    })
}, { platformGated: magerie.platform !== "windows" })

describeIf(canSend, "Win32: the Cache capacity labels and the About title (#889)", () => {
    afterEach(() => {
        setTextSize(100)
    })

    function mountPerformance(): void {
        const settings = getDefaultSettings()
        mountTestHarness(
            <ThemeProvider theme={getTheme(settings.theme)}>
                <View style={{ width: 1280, height: 800 }}>
                    <SettingsPage settings={settings} onSettingsChange={() => {}} />
                </View>
            </ThemeProvider>
        )
        click("settings-nav-performance")
        flushAll()
        magerie.forceRender()
    }

    for (const percent of [100, 225]) {
        test(`at ${percent}% each Cache capacity label is one line inside its segment`, () => {
            setTextSize(percent)
            mountPerformance()
            const values = ["low", "medium", "high"]
            for (const v of values) {
                const seg = getRect(`settings-cache-capacity-${v}`)
                const label = getRect(`settings-cache-capacity-${v}-label`)
                expect(within(label, seg)).toBe(true)
                // Horizontally inside the content (the row may sit below the fold).
                const content = getRect("settings-content")
                expect(seg.x + seg.width).toBeLessThan(content.x + content.width + 0.5)
                // One line: a wrapped label is two lines tall. (Its width can
                // land a pixel under measureText's ceiled one on the pixel grid.)
                const line = magerie.measureText(getText(`settings-cache-capacity-${v}-label`), { fontSize: 15 })
                expect(label.height).toBeLessThan(line!.height * 1.5)
            }
        })
    }

    test("the About title's descender clears the version row at 225%", () => {
        setTextSize(225)
        mountTestHarness(<AboutDialog onClose={() => {}} onCheckForUpdates={() => {}} />)
        magerie.forceRender()
        const title = getRect("about-dialog-title")
        const row = getRect("about-dialog-version-row")
        // fontSize3xl, bold (AboutDialog); the metrics come back OS-scaled, like the text.
        const fm = magerie.getFontMetrics({ fontSize: 26, fontWeight: magerie.FontWeight.Bold })
        // Both trim modes centre the cap in the box, so the baseline sits at
        // y + (height + capHeight) / 2; the "g" reaches descent below it.
        const baseline = title.y + (title.height + fm.capHeight) / 2
        expect(row.y).toBeGreaterThan(baseline + fm.descent - 0.5)
    })
}, { platformGated: magerie.platform !== "windows" })
