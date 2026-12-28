// Settings Module Tests
// Tests settings storage, defaults, provider context, and font size scaling

import React, { useState } from "react"
import { View, Text } from "magerie-react"
import {
    describe,
    test,
    expect,
    beforeEach,
    afterEach,
    mountTestHarness,
    click,
    getText,
} from "./framework"
import {
    getDefaultSettings,
    loadSettings,
    saveSettings,
    CACHE_PRESETS,
    SettingsProvider,
    useSettings,
} from "../src/settings"
import type { AppSettings } from "../src/settings"
import { scaleTypography, DEFAULT_FONT_SIZE, typography } from "../src/theme"

// Default Settings Tests

describe("Settings - Defaults", () => {
    test("getDefaultSettings returns expected defaults", () => {
        const defaults = getDefaultSettings()
        expect(defaults.theme).toBe("carbon")
        expect(defaults.fontSize).toBe(14)
        expect(defaults.codeFontSize).toBe(14)
        expect(defaults.userKeybindings).toEqual([])
    })

    test("getDefaultSettings includes new settings fields", () => {
        const defaults = getDefaultSettings()
        expect(defaults.gridSnapEnabled).toBe(false)
        expect(defaults.gridSize).toBe(20)
        expect(defaults.gridMajorEvery).toBe(5)
        expect(defaults.autoSaveEnabled).toBe(true)
        expect(defaults.autoSaveIntervalSec).toBe(30)
        expect(defaults.defaultCanvasWidth).toBe(1024)
        expect(defaults.defaultCanvasHeight).toBe(1024)
        expect(defaults.undoHistoryDepth).toBe(100)
        expect(defaults.cacheCapacity).toBe("medium")
    })

    test("getDefaultSettings returns a fresh object each call", () => {
        const a = getDefaultSettings()
        const b = getDefaultSettings()
        // Different references
        expect(a).not.toBe(b)
        // Same values
        expect(a).toEqual(b)
    })

    test("default userKeybindings is an empty array", () => {
        const defaults = getDefaultSettings()
        expect(Array.isArray(defaults.userKeybindings)).toBe(true)
        expect(defaults.userKeybindings.length).toBe(0)
    })
})

// Cache Presets

describe("Settings - CACHE_PRESETS", () => {
    test("low preset has smaller limits than medium", () => {
        expect(CACHE_PRESETS.low.maxSize).toBeLessThan(CACHE_PRESETS.medium.maxSize)
        expect(CACHE_PRESETS.low.maxEntries).toBeLessThan(CACHE_PRESETS.medium.maxEntries)
    })

    test("medium preset has smaller limits than high", () => {
        expect(CACHE_PRESETS.medium.maxSize).toBeLessThan(CACHE_PRESETS.high.maxSize)
        expect(CACHE_PRESETS.medium.maxEntries).toBeLessThan(CACHE_PRESETS.high.maxEntries)
    })

    test("presets have expected values", () => {
        expect(CACHE_PRESETS.low.maxSize).toBe(256 * 1024 * 1024)
        expect(CACHE_PRESETS.medium.maxSize).toBe(512 * 1024 * 1024)
        expect(CACHE_PRESETS.high.maxSize).toBe(1024 * 1024 * 1024)
    })
})

// loadSettings Tests

describe("Settings - loadSettings", () => {
    test("loadSettings returns an AppSettings object with expected fields", () => {
        const settings = loadSettings()
        expect(typeof settings.theme).toBe("string")
        expect(settings.fontSize).toBeGreaterThan(0)
        expect(Array.isArray(settings.userKeybindings)).toBe(true)
    })

    test("loadSettings includes all default keys", () => {
        const settings = loadSettings()
        const defaults = getDefaultSettings()
        // All default keys should be present in loaded settings
        for (const key of Object.keys(defaults)) {
            expect(typeof (settings as any)[key]).toBe(typeof (defaults as any)[key])
        }
    })
})

// loadSettings clamping (gridMajorEvery is the new field; cover its bounds)

describe("Settings - loadSettings clamping", () => {
    afterEach(() => {
        saveSettings(getDefaultSettings())
    })

    test("gridMajorEvery below minimum is reset to default", () => {
        saveSettings({ ...getDefaultSettings(), gridMajorEvery: 1 })
        expect(loadSettings().gridMajorEvery).toBe(5)
    })

    test("gridMajorEvery above maximum is reset to default", () => {
        saveSettings({ ...getDefaultSettings(), gridMajorEvery: 100 })
        expect(loadSettings().gridMajorEvery).toBe(5)
    })

    test("gridMajorEvery NaN is reset to default", () => {
        saveSettings({ ...getDefaultSettings(), gridMajorEvery: Number.NaN })
        expect(loadSettings().gridMajorEvery).toBe(5)
    })

    test("gridMajorEvery within range is preserved", () => {
        saveSettings({ ...getDefaultSettings(), gridMajorEvery: 10 })
        expect(loadSettings().gridMajorEvery).toBe(10)
    })
})

// SettingsProvider Tests

describe("Settings - SettingsProvider", () => {
    beforeEach(() => {
        // Reset persisted settings to defaults so tests don't depend on prior state
        saveSettings(getDefaultSettings())
    })

    afterEach(() => {
        // Reset again after each test to cancel any pending debounced saves
        // that would write test values (e.g. fontSize: 18) to disk
        saveSettings(getDefaultSettings())
    })

    test("useSettings provides current settings", () => {
        function TestComponent() {
            const { settings } = useSettings()
            return (
                <View>
                    <Text testID="theme">{settings.theme}</Text>
                    <Text testID="font-size">{settings.fontSize.toString()}</Text>
                </View>
            )
        }

        mountTestHarness(
            <SettingsProvider>
                <TestComponent />
            </SettingsProvider>
        )

        expect(getText("theme")).toBe("carbon")
        expect(getText("font-size")).toBe("14")
    })

    test("updateSettings merges partial updates", () => {
        function TestComponent() {
            const { settings, updateSettings } = useSettings()
            return (
                <View>
                    <Text testID="font-size">{settings.fontSize.toString()}</Text>
                    <View
                        testID="update-btn"
                        onPointerDown={() => updateSettings({ fontSize: 18 })}
                    >
                        <Text>Update</Text>
                    </View>
                </View>
            )
        }

        mountTestHarness(
            <SettingsProvider>
                <TestComponent />
            </SettingsProvider>
        )

        // Click the update button
        click("update-btn")

        expect(getText("font-size")).toBe("18")
    })

    test("updateSettings preserves other fields", () => {
        function TestComponent() {
            const { settings, updateSettings } = useSettings()
            return (
                <View>
                    <Text testID="theme">{settings.theme}</Text>
                    <Text testID="font-size">{settings.fontSize.toString()}</Text>
                    <View
                        testID="update-btn"
                        onPointerDown={() => updateSettings({ fontSize: 20 })}
                    >
                        <Text>Update</Text>
                    </View>
                </View>
            )
        }

        mountTestHarness(
            <SettingsProvider>
                <TestComponent />
            </SettingsProvider>
        )

        click("update-btn")

        // Theme should still be "dark"
        expect(getText("theme")).toBe("carbon")
        // Font size should have changed
        expect(getText("font-size")).toBe("20")
    })

    test("resetSettings restores defaults", () => {
        function TestComponent() {
            const { settings, updateSettings, resetSettings } = useSettings()
            return (
                <View>
                    <Text testID="font-size">{settings.fontSize.toString()}</Text>
                    <View
                        testID="change-btn"
                        onPointerDown={() => updateSettings({ fontSize: 99 })}
                    >
                        <Text>Change</Text>
                    </View>
                    <View
                        testID="reset-btn"
                        onPointerDown={() => resetSettings()}
                    >
                        <Text>Reset</Text>
                    </View>
                </View>
            )
        }

        mountTestHarness(
            <SettingsProvider>
                <TestComponent />
            </SettingsProvider>
        )

        // Change the value
        click("change-btn")
        expect(getText("font-size")).toBe("99")

        // Reset to defaults
        click("reset-btn")
        expect(getText("font-size")).toBe("14")
    })

    test("updateSettings changes codeFontSize independently", () => {
        function TestComponent() {
            const { settings, updateSettings } = useSettings()
            return (
                <View>
                    <Text testID="font-size">{settings.fontSize.toString()}</Text>
                    <Text testID="code-font-size">{settings.codeFontSize.toString()}</Text>
                    <View
                        testID="update-btn"
                        onPointerDown={() => updateSettings({ codeFontSize: 16 })}
                    >
                        <Text>Update</Text>
                    </View>
                </View>
            )
        }

        mountTestHarness(
            <SettingsProvider>
                <TestComponent />
            </SettingsProvider>
        )

        click("update-btn")

        // codeFontSize should change
        expect(getText("code-font-size")).toBe("16")
        // fontSize should be unchanged
        expect(getText("font-size")).toBe("14")
    })

    test("updateSettings changes fontSize independently", () => {
        function TestComponent() {
            const { settings, updateSettings } = useSettings()
            return (
                <View>
                    <Text testID="font-size">{settings.fontSize.toString()}</Text>
                    <Text testID="theme">{settings.theme}</Text>
                    <View
                        testID="update-btn"
                        onPointerDown={() => updateSettings({ fontSize: 18 })}
                    >
                        <Text>Update</Text>
                    </View>
                </View>
            )
        }

        mountTestHarness(
            <SettingsProvider>
                <TestComponent />
            </SettingsProvider>
        )

        click("update-btn")

        expect(getText("font-size")).toBe("18")
        // theme unchanged
        expect(getText("theme")).toBe("carbon")
    })

    test("updateSettings with immediate: true writes synchronously (no debounce)", () => {
        // Regression: critical milestones like authToken must survive a
        // quick quit. The default debounced save would drop them if the
        // user quits within 300ms — concretely, /logout immediately followed
        // by quitting the app left a stale authToken on disk so the next
        // launch auto-reconnected as the supposedly-signed-out user. With
        // `{ immediate: true }` the save is synchronous and the value is on
        // disk before the call returns.
        function TestComponent() {
            const { updateSettings } = useSettings()
            return (
                <View
                    testID="touch"
                    onPointerDown={() => updateSettings({ authToken: "tok-immediate" }, { immediate: true })}
                >
                    <Text>touch</Text>
                </View>
            )
        }

        mountTestHarness(
            <SettingsProvider>
                <TestComponent />
            </SettingsProvider>
        )
        click("touch")

        // No flushAll, no waiting — the file should be written before
        // updateSettings returns when immediate is true.
        const persisted = loadSettings()
        expect(persisted.authToken).toBe("tok-immediate")
    })

    test("updateSettings without immediate is debounced (not yet on disk)", () => {
        // Counter-test for the assertion above: a default updateSettings
        // call leaves the value in React state but NOT on disk yet. Reading
        // loadSettings() right after returns the pre-update value.
        function TestComponent() {
            const { settings, updateSettings } = useSettings()
            return (
                <View
                    testID="touch"
                    onPointerDown={() => updateSettings({ undoHistoryDepth: 333 })}
                >
                    <Text testID="depth">{settings.undoHistoryDepth?.toString() ?? ""}</Text>
                </View>
            )
        }

        mountTestHarness(
            <SettingsProvider>
                <TestComponent />
            </SettingsProvider>
        )
        click("touch")

        // React state updated immediately
        expect(getText("depth")).toBe("333")
        // ...but disk still has the pre-touch value
        const persisted = loadSettings()
        expect(persisted.undoHistoryDepth).toBe(100)
    })

    test("useSettings throws outside SettingsProvider", () => {
        let threwError = false

        function TestComponent() {
            try {
                useSettings()
            } catch (e: any) {
                threwError = true
            }
            return <Text testID="result">{threwError ? "threw" : "no-throw"}</Text>
        }

        // Render WITHOUT SettingsProvider
        mountTestHarness(<TestComponent />)

        expect(getText("result")).toBe("threw")
    })
})

// Font Size Scaling Tests

describe("Settings - scaleTypography", () => {
    test("returns original object at default font size", () => {
        const result = scaleTypography(typography, DEFAULT_FONT_SIZE)
        expect(result).toBe(typography) // same reference, no allocation
    })

    test("scales all font sizes proportionally", () => {
        // 18/14 ≈ 1.286
        const scaled = scaleTypography(typography, 18)
        expect(scaled.fontSizeXs).toBe(Math.round(11 * 18 / 14))  // 14
        expect(scaled.fontSizeSm).toBe(Math.round(12 * 18 / 14))  // 15
        expect(scaled.fontSizeBase).toBe(Math.round(13 * 18 / 14)) // 17
        expect(scaled.fontSizeMd).toBe(Math.round(14 * 18 / 14))  // 18
        expect(scaled.fontSizeLg).toBe(Math.round(15 * 18 / 14))  // 19
        expect(scaled.fontSizeXl).toBe(Math.round(17 * 18 / 14))  // 22
        expect(scaled.fontSize2xl).toBe(Math.round(19 * 18 / 14)) // 24
        expect(scaled.fontSize3xl).toBe(Math.round(26 * 18 / 14)) // 33
    })

    test("scales down for smaller font size", () => {
        const scaled = scaleTypography(typography, 10)
        expect(scaled.fontSizeMd).toBe(Math.round(14 * 10 / 14)) // 10
        expect(scaled.fontSizeXl).toBe(Math.round(17 * 10 / 14)) // 12
    })

    test("preserves non-size properties", () => {
        const scaled = scaleTypography(typography, 20)
        expect(scaled.fontFamily).toBe(typography.fontFamily)
        expect(scaled.fontFamilyMono).toBe(typography.fontFamilyMono)
        expect(scaled.fontWeightNormal).toBe(typography.fontWeightNormal)
        expect(scaled.fontWeightBold).toBe(typography.fontWeightBold)
        expect(scaled.lineHeightNormal).toBe(typography.lineHeightNormal)
    })

    test("DEFAULT_FONT_SIZE matches settings default", () => {
        const defaults = getDefaultSettings()
        expect(DEFAULT_FONT_SIZE).toBe(defaults.fontSize)
    })

    test("returns original object for invalid input", () => {
        expect(scaleTypography(typography, NaN)).toBe(typography)
        expect(scaleTypography(typography, 0)).toBe(typography)
        expect(scaleTypography(typography, -5)).toBe(typography)
        expect(scaleTypography(typography, Infinity)).toBe(typography)
    })

    test("clamps minimum font size at 7px", () => {
        const scaled = scaleTypography(typography, 8) // scale = 8/14 = 0.571
        // fontSizeXs: round(11 * 0.571) = 6 → clamped to 7
        expect(scaled.fontSizeXs).toBe(7)
        // fontSizeSm: round(12 * 0.571) = 7 → passes
        expect(scaled.fontSizeSm).toBe(7)
    })
})

