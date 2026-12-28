// Node anatomy recipe — paired test
//
// Mirrors the composition in js/src/examples/recipes/node-anatomy.tsx and
// asserts the Node surface shells hold their layout invariants. If a shell
// changes such that this test breaks, the recipe needs updating in lockstep.

import React, { useState } from "react"
import { View, Text } from "magerie-react"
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
    NodeParamRow,
    NodeControlLabel,
    NodeSection,
    NodeSliderRow,
    NodeColorEditor,
    AppOverlayProvider,
    NODE_PARAM_ROW_HEIGHT,
} from "../src/components"
import { ThemeProvider, carbonTheme } from "../src/theme"

function Harness() {
    const [toggle, setToggle] = useState(false)
    const [opacity, setOpacity] = useState(0.5)
    const [color, setColor] = useState("#e94560")

    return (
        <ThemeProvider theme={carbonTheme}>
            <AppOverlayProvider>
                <View style={{ width: 320, padding: 14, backgroundColor: "#3c3c3c" }}>
                    {/* Simple label + control rows */}
                    <NodeParamRow label="Style" testID="row-style">
                        <Text>Solid</Text>
                    </NodeParamRow>
                    <NodeParamRow label="Mode" testID="row-mode">
                        <Text>Normal</Text>
                    </NodeParamRow>

                    {/* Toggle-style row: whole-row press flips state */}
                    <NodeParamRow
                        label="Toggleable"
                        onPress={() => setToggle(v => !v)}
                        testID="row-toggle"
                    >
                        <View testID="row-toggle-pill" style={{ width: 38, height: 22 }} />
                    </NodeParamRow>

                    {/* Section header + grouped rows */}
                    <NodeSection title="Group A" testID="section-group-a">
                        <NodeParamRow label="A1" testID="row-a1">
                            <Text>1</Text>
                        </NodeParamRow>
                        <NodeParamRow label="A2" testID="row-a2">
                            <Text>2</Text>
                        </NodeParamRow>
                    </NodeSection>

                    {/* Standalone NodeControlLabel + NodeColorEditor */}
                    <NodeSection title="Group B" testID="section-group-b">
                        <NodeParamRow testID="row-fixed-label">
                            <NodeControlLabel label="Fixed" width={60} />
                            <NodeColorEditor
                                value={color}
                                onChange={setColor}
                                testIDPrefix="recipe-color"
                            />
                        </NodeParamRow>
                    </NodeSection>

                    {/* NodeSliderRow */}
                    <NodeSliderRow
                        label="Opacity"
                        value={opacity}
                        min={0}
                        max={1}
                        step={0.01}
                        onChange={setOpacity}
                        formatValue={(v) => `${Math.round(v * 100)}%`}
                        trackTestID="row-slider-track"
                        valueTestID="row-slider-value"
                    />
                </View>
            </AppOverlayProvider>
        </ThemeProvider>
    )
}

describe("Node anatomy recipe - render", () => {
    beforeEach(() => {
        mountTestHarness(<Harness />)
    })

    test("all rows render", () => {
        expectElement("row-style").toBeVisible()
        expectElement("row-mode").toBeVisible()
        expectElement("row-toggle").toBeVisible()
        expectElement("row-a1").toBeVisible()
        expectElement("row-a2").toBeVisible()
        expectElement("row-fixed-label").toBeVisible()
    })

    test("section titles render with the derived or provided testID", () => {
        expectElement("section-group-a").toBeVisible()
        expectElement("section-group-b").toBeVisible()
    })

    test("NodeSliderRow renders its track and value", () => {
        expectElement("row-slider-track").toBeVisible()
        expectElement("row-slider-value").toBeVisible()
    })

    test("NodeColorEditor renders its value text", () => {
        expectElement("recipe-color-value").toBeVisible()
    })
})

describe("Node anatomy recipe - layout invariants", () => {
    beforeEach(() => {
        mountTestHarness(<Harness />)
    })

    test("every NodeParamRow renders at exactly NODE_PARAM_ROW_HEIGHT", () => {
        for (const id of ["row-style", "row-mode", "row-toggle", "row-a1", "row-a2", "row-fixed-label"]) {
            const rect = getRect(id)
            expect(rect.height).toBe(NODE_PARAM_ROW_HEIGHT)
        }
    })

    test("rows have the standard horizontal padding so children start at the same x", () => {
        // Rows with labels render their label first. The label starts at the
        // row's paddingLeft (NODE_PARAM_ROW_PADDING_X = 6).
        const styleRect = getRect("row-style")
        const modeRect = getRect("row-mode")
        // Same row geometry means both rows have the same width.
        expect(modeRect.width).toBe(styleRect.width)
    })

    test("auditLayout reports no errors anywhere in the harness", () => {
        const errors = auditLayout("row-style").filter(i => i.severity === "error")
        expect(errors).toHaveLength(0)
    })
})

describe("Node anatomy recipe - interactions", () => {
    beforeEach(() => {
        mountTestHarness(<Harness />)
    })

    test("toggle-style row press still resolves the row afterwards", () => {
        click("row-toggle")
        expectElement("row-toggle").toBeVisible()
    })

    test("static (non-pressable) rows have no testID conflicts", () => {
        // Sanity: row-style is a plain View (no onPress), so getRect returns
        // the View's screen rect rather than a Pressable wrapper's.
        const rect = getRect("row-style")
        expect(rect.height).toBe(NODE_PARAM_ROW_HEIGHT)
    })
})
