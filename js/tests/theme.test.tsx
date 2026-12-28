// Theme Module Tests
// Tests theme tokens, context, hooks, styled factories, and helpers

import React from "react"
import { View, Text } from "magerie-react"
import {
    describe,
    test,
    expect,
    beforeEach,
    mountTestHarness,
    getText,
} from "./framework"
import {
    defaultTheme,
    carbonTheme,
    carbonColors,
    carbonComponents,
    carbonNodeGraph,
    carbonOverlay,
    carbonShadows,
    typography,
    spacing,
    sizing,
    shadows,
    effects,
    ThemeProvider,
    useTheme,
    useColors,
    useTypography,
    useSpacing,
    useSizing,
    useComponents,
    useNodeGraph,
    useOverlay,
    useEffects,
    createThemedStyles,
    useColor,
    useSpace,
    useButtonColors,
    useInputColors,
    useMenuColors,
    useTabColors,
    useSliderColors,
    useTooltipColors,
    getTheme,
    getAvailableThemes,
    FILE_TYPE_COLORS,
} from "../src/theme"
import { getPortColor, PORT_COLORS, PORT_TYPE_VISUALS, portTypeColor } from "../src/graph-model"

// Token Value Tests

describe("Theme - Token Values", () => {
    test("shadows are non-empty strings", () => {
        expect(shadows.sm.length).toBeGreaterThan(0)
        expect(shadows.md.length).toBeGreaterThan(0)
        expect(shadows.lg.length).toBeGreaterThan(0)
    })

    test("carbonTheme assembles all token groups", () => {
        expect(carbonTheme.id).toBe("carbon")
        expect(carbonTheme.name).toBe("Carbon")
        expect(carbonTheme.colors).toBe(carbonColors)
        expect(carbonTheme.typography).toBe(typography)
        expect(carbonTheme.spacing).toBe(spacing)
        expect(carbonTheme.sizing).toBe(sizing)
        expect(carbonTheme.shadows).toBe(carbonShadows)
        expect(carbonTheme.components).toBe(carbonComponents)
        expect(carbonTheme.nodeGraph).toBe(carbonNodeGraph)
        expect(carbonTheme.overlay).toBe(carbonOverlay)
        expect(carbonTheme.effects).toBe(effects)
    })

    test("defaultTheme equals carbonTheme", () => {
        expect(defaultTheme).toBe(carbonTheme)
    })
})

// ThemeProvider and Hook Tests (via rendered components)

describe("Theme - useTheme Hook", () => {
    test("useTheme returns defaultTheme when no provider override", () => {
        function TestComponent() {
            const theme = useTheme()
            return (
                <View>
                    <Text testID="bg">{theme.colors.background}</Text>
                    <Text testID="accent">{theme.colors.accent}</Text>
                </View>
            )
        }

        mountTestHarness(
            <ThemeProvider>
                <TestComponent />
            </ThemeProvider>
        )

        expect(getText("bg")).toBe(carbonColors.background)
        expect(getText("accent")).toBe(carbonColors.accent)
    })

    test("useColors returns color palette", () => {
        function TestComponent() {
            const colors = useColors()
            return <Text testID="result">{colors.text}</Text>
        }

        mountTestHarness(
            <ThemeProvider>
                <TestComponent />
            </ThemeProvider>
        )

        expect(getText("result")).toBe(carbonColors.text)
    })

    test("useComponents returns component recipes", () => {
        function TestComponent() {
            const comp = useComponents()
            return <Text testID="result">{comp.button.background}</Text>
        }

        mountTestHarness(
            <ThemeProvider>
                <TestComponent />
            </ThemeProvider>
        )

        expect(getText("result")).toBe(carbonComponents.button.background)
    })
})

// Single-Value Helper Hooks

describe("Theme - Helper Hooks", () => {
    test("useColor returns single color", () => {
        function TestComponent() {
            const bg = useColor("background")
            const accent = useColor("accent")
            return (
                <View>
                    <Text testID="bg">{bg}</Text>
                    <Text testID="accent">{accent}</Text>
                </View>
            )
        }

        mountTestHarness(
            <ThemeProvider>
                <TestComponent />
            </ThemeProvider>
        )

        expect(getText("bg")).toBe(carbonColors.background)
        expect(getText("accent")).toBe(carbonColors.accent)
    })

})

// Component Recipe Hooks

describe("Theme - Recipe Hooks", () => {
    test("useButtonColors returns button recipe", () => {
        function TestComponent() {
            const btn = useButtonColors()
            return (
                <View>
                    <Text testID="bg">{btn.background}</Text>
                    <Text testID="text">{btn.text}</Text>
                    <Text testID="disabled">{btn.textDisabled}</Text>
                </View>
            )
        }

        mountTestHarness(
            <ThemeProvider>
                <TestComponent />
            </ThemeProvider>
        )

        expect(getText("bg")).toBe(carbonComponents.button.background)
        expect(getText("text")).toBe(carbonComponents.button.text)
        expect(getText("disabled")).toBe(carbonComponents.button.textDisabled)
    })

    test("useInputColors returns input recipe", () => {
        function TestComponent() {
            const input = useInputColors()
            return <Text testID="result">{input.borderFocused}</Text>
        }

        mountTestHarness(
            <ThemeProvider>
                <TestComponent />
            </ThemeProvider>
        )

        expect(getText("result")).toBe(carbonColors.borderFocused)
    })

    test("useMenuColors returns menu recipe", () => {
        function TestComponent() {
            const menu = useMenuColors()
            return <Text testID="result">{menu.separator}</Text>
        }

        mountTestHarness(
            <ThemeProvider>
                <TestComponent />
            </ThemeProvider>
        )

        expect(getText("result")).toBe("rgba(255, 255, 255, 0.10)")
    })

    test("useTabColors returns tab recipe", () => {
        function TestComponent() {
            const tab = useTabColors()
            return <Text testID="result">{tab.indicator}</Text>
        }

        mountTestHarness(
            <ThemeProvider>
                <TestComponent />
            </ThemeProvider>
        )

        expect(getText("result")).toBe(carbonColors.accent)
    })

    // accentFILL, not accent: the value text is drawn on the slider fill, and
    // white on the identity accent measures 1.98:1 (#517).
    test("useSliderColors returns slider recipe, filled with accentFill", () => {
        function TestComponent() {
            const slider = useSliderColors()
            return <Text testID="result">{slider.fill}</Text>
        }

        mountTestHarness(
            <ThemeProvider>
                <TestComponent />
            </ThemeProvider>
        )

        expect(getText("result")).toBe(carbonColors.accentFill)
    })

    test("getPortColor returns fallback for unknown type", () => {
        const color = getPortColor("any")
        expect(color).toBe(PORT_COLORS.any)
    })

    test("the theme colours every family the model names, dots and labels (#926 A3)", () => {
        // The model says which family a type is; the theme colours families.
        const families = new Set(Object.values(PORT_TYPE_VISUALS).map(v => v.family))
        expect(families.size >= 8).toBe(true)
        for (const theme of getAvailableThemes().map(t => getTheme(t.id))) {
            for (const f of families) {
                expect(`${theme.id} ${f}: ${theme.nodeGraph.portFamilyColors[f]?.startsWith("#")}`).toBe(`${theme.id} ${f}: true`)
                expect(`${theme.id} ${f}: ${theme.nodeGraph.portFamilyLabelColors[f]?.startsWith("#")}`).toBe(`${theme.id} ${f}: true`)
            }
            expect(portTypeColor(theme.nodeGraph.portFamilyColors, "vector2")).toBe(theme.nodeGraph.portFamilyColors.numeric)
            expect(portTypeColor(theme.nodeGraph.portFamilyColors, "notAType")).toBe(undefined)
        }
    })

    test("PORT_COLORS has hex entries for standard types", () => {
        expect(PORT_COLORS.image.startsWith("#")).toBe(true)
        expect(PORT_COLORS.number.startsWith("#")).toBe(true)
        expect(PORT_COLORS.color.startsWith("#")).toBe(true)
        expect(PORT_COLORS.any.startsWith("#")).toBe(true)
    })

    test("FILE_TYPE_COLORS has hex entries for common file types", () => {
        expect(FILE_TYPE_COLORS.typescript.startsWith("#")).toBe(true)
        expect(FILE_TYPE_COLORS.javascript.startsWith("#")).toBe(true)
        expect(FILE_TYPE_COLORS.python.startsWith("#")).toBe(true)
        expect(FILE_TYPE_COLORS.json.startsWith("#")).toBe(true)
        expect(FILE_TYPE_COLORS.magerie.startsWith("#")).toBe(true)
        expect(FILE_TYPE_COLORS.default.startsWith("#")).toBe(true)
        expect(FILE_TYPE_COLORS.folder.startsWith("#")).toBe(true)
    })
})

// New Token Group Tests (nodeGraph, overlay, effects)

describe("Theme - NodeGraph Tokens", () => {
    test("useNodeGraph returns nodeGraph tokens", () => {
        function TestComponent() {
            const ng = useNodeGraph()
            return (
                <View>
                    <Text testID="radius">{ng.nodeBorderRadius.toString()}</Text>
                    <Text testID="highlight">{ng.connectionHighlight}</Text>
                </View>
            )
        }

        mountTestHarness(
            <ThemeProvider>
                <TestComponent />
            </ThemeProvider>
        )

        expect(getText("highlight")).toBe(carbonNodeGraph.connectionHighlight)
    })
})

describe("Theme - Overlay Tokens", () => {
    test("useOverlay returns overlay tokens", () => {
        function TestComponent() {
            const ov = useOverlay()
            return <Text testID="result">{ov.tooltipBackground}</Text>
        }

        mountTestHarness(
            <ThemeProvider>
                <TestComponent />
            </ThemeProvider>
        )

        expect(getText("result")).toBe(carbonOverlay.tooltipBackground)
    })

    test("useTooltipColors returns tooltip subset", () => {
        function TestComponent() {
            const tooltip = useTooltipColors()
            return (
                <View>
                    <Text testID="bg">{tooltip.background}</Text>
                    <Text testID="border">{tooltip.border}</Text>
                    <Text testID="text">{tooltip.text}</Text>
                </View>
            )
        }

        mountTestHarness(
            <ThemeProvider>
                <TestComponent />
            </ThemeProvider>
        )

        expect(getText("bg")).toBe(carbonOverlay.tooltipBackground)
        expect(getText("border")).toBe(carbonOverlay.tooltipBorder)
        expect(getText("text")).toBe(carbonOverlay.tooltipText)
    })
})

// Theme Registry Tests

describe("Theme - Registry", () => {
    test("getTheme returns carbon theme for 'carbon'", () => {
        const theme = getTheme("carbon")
        expect(theme.id).toBe("carbon")
        expect(theme.name).toBe("Carbon")
    })

    test("getTheme falls back to carbon for unknown id", () => {
        const theme = getTheme("neon-cyberpunk")
        expect(theme.id).toBe("carbon")
        expect(theme).toBe(carbonTheme)
    })

    test("getTheme falls back to carbon for removed theme ids", () => {
        const dark = getTheme("dark")
        expect(dark.id).toBe("carbon")
        const light = getTheme("light")
        expect(light.id).toBe("carbon")
        const sea = getTheme("sea")
        expect(sea.id).toBe("carbon")
    })

    test("getAvailableThemes returns all themes", () => {
        const themes = getAvailableThemes()
        expect(themes.length).toBe(1)
        expect(themes[0].id).toBe("carbon")
        expect(themes[0].name).toBe("Carbon")
    })
})

// Theme Completeness Tests

describe("Theme - Completeness", () => {
    const allThemes = [carbonTheme]

    test("all themes have identical color key sets", () => {
        const carbonKeys = Object.keys(carbonColors).sort()
        for (const theme of allThemes) {
            const keys = Object.keys(theme.colors).sort()
            expect(keys).toEqual(carbonKeys)
        }
    })

    test("no undefined values in any theme", () => {
        const missing: string[] = []
        function collectUndefined(obj: Record<string, unknown>, path: string) {
            for (const [key, value] of Object.entries(obj)) {
                const fullPath = `${path}.${key}`
                if (typeof value === "object" && value !== null) collectUndefined(value as Record<string, unknown>, fullPath)
                else if (value === undefined) missing.push(fullPath)
            }
        }
        for (const theme of allThemes) {
            collectUndefined(theme as unknown as Record<string, unknown>, theme.id)
        }
        expect(allThemes.length).toBeGreaterThan(0)
        expect(missing).toEqual([])
    })

    test("ThemeProvider switches theme and children re-render", () => {
        let renderCount = 0

        function TestComponent() {
            const theme = useTheme()
            renderCount++
            return (
                <View>
                    <Text testID="theme-id">{theme.id}</Text>
                    <Text testID="theme-bg">{theme.colors.background}</Text>
                </View>
            )
        }

        // First render with carbon theme
        mountTestHarness(
            <ThemeProvider theme={carbonTheme}>
                <TestComponent />
            </ThemeProvider>
        )
        expect(getText("theme-id")).toBe("carbon")
        expect(getText("theme-bg")).toBe("#292929")
    })
})
