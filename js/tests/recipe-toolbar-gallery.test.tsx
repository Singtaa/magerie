// Toolbar gallery recipe - paired test
//
// Mirrors the composition in js/src/examples/recipes/toolbar-gallery.tsx and
// asserts the Toolbar surface shells hold their layout invariants. If a shell
// changes such that this test breaks, the recipe needs updating in lockstep.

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
    Toolbar,
    ToolbarButton,
    ToolbarSeparator,
    TOOLBAR_BUTTON_SIZES,
    TOOLBAR_ROW_HEIGHT,
    TOOLBAR_COLUMN_WIDTH,
    registerUiIcons,
    registerAppIcons,
} from "../src/components"
import { ThemeProvider, carbonTheme } from "../src/theme"

registerUiIcons()
registerAppIcons()

function Harness() {
    const [tool, setTool] = useState<"a" | "b">("a")
    const [panel, setPanel] = useState(false)
    const [rail, setRail] = useState<"x" | "y" | null>("x")
    return (
        <ThemeProvider theme={carbonTheme}>
            <View style={{ width: 800, height: 600 }}>
                <Toolbar testID="t-row" direction="row" divider>
                    <ToolbarButton testID="t-row-sm-a" icon="ui-brush" size="sm" active={tool === "a"} onPress={() => setTool("a")} />
                    <ToolbarButton testID="t-row-sm-b" icon="ui-eraser" size="sm" active={tool === "b"} onPress={() => setTool("b")} />
                    <ToolbarSeparator orientation="vertical" />
                    <View style={{ flex: 1 }} />
                    <ToolbarButton testID="t-row-panel" icon="ui-playback" size="sm" active={panel} onPress={() => setPanel(p => !p)} />
                </Toolbar>

                <View style={{ flexDirection: "row", flex: 1 }}>
                    <Toolbar testID="t-col" direction="column" divider>
                        <ToolbarButton testID="t-col-x" icon="app-files" size="md" activeStyle="rail" active={rail === "x"} onPress={() => setRail("x")} />
                        <ToolbarButton testID="t-col-y" icon="ui-search" size="md" activeStyle="rail" active={rail === "y"} onPress={() => setRail("y")} />
                        <View style={{ flex: 1 }} />
                        <ToolbarButton testID="t-col-settings" icon="app-settings" size="md" activeStyle="rail" active={false} onPress={() => { /* noop */ }} />
                    </Toolbar>

                    <View style={{ flex: 1, padding: 20 }}>
                        <Toolbar testID="t-lg" direction="row" extent={60}>
                            <ToolbarButton testID="t-lg-a" icon="ui-brush" size="lg" active onPress={() => { /* noop */ }} />
                            <ToolbarButton testID="t-lg-b" icon="ui-eraser" size="lg" onPress={() => { /* noop */ }} />
                        </Toolbar>
                    </View>
                </View>
            </View>
        </ThemeProvider>
    )
}

// Render

describe("Toolbar recipe - render", () => {
    beforeEach(() => {
        mountTestHarness(<Harness />)
    })

    test("row toolbar + all its buttons render", () => {
        expectElement("t-row").toBeVisible()
        expectElement("t-row-sm-a").toBeVisible()
        expectElement("t-row-sm-b").toBeVisible()
        expectElement("t-row-panel").toBeVisible()
    })

    test("column toolbar + all its buttons render", () => {
        expectElement("t-col").toBeVisible()
        expectElement("t-col-x").toBeVisible()
        expectElement("t-col-y").toBeVisible()
        expectElement("t-col-settings").toBeVisible()
    })

    test("large toolbar buttons render", () => {
        expectElement("t-lg-a").toBeVisible()
        expectElement("t-lg-b").toBeVisible()
    })
})

// Layout invariants

describe("Toolbar recipe - layout invariants", () => {
    beforeEach(() => {
        mountTestHarness(<Harness />)
    })

    test("sm buttons match TOOLBAR_BUTTON_SIZES.sm", () => {
        const spec = TOOLBAR_BUTTON_SIZES.sm
        for (const id of ["t-row-sm-a", "t-row-sm-b", "t-row-panel"]) {
            const rect = getRect(id)
            expect(rect.width).toBe(spec.button)
            expect(rect.height).toBe(spec.button)
        }
    })

    test("md buttons match TOOLBAR_BUTTON_SIZES.md", () => {
        const spec = TOOLBAR_BUTTON_SIZES.md
        for (const id of ["t-col-x", "t-col-y", "t-col-settings"]) {
            const rect = getRect(id)
            expect(rect.width).toBe(spec.button)
            expect(rect.height).toBe(spec.button)
        }
    })

    test("lg buttons match TOOLBAR_BUTTON_SIZES.lg", () => {
        const spec = TOOLBAR_BUTTON_SIZES.lg
        for (const id of ["t-lg-a", "t-lg-b"]) {
            const rect = getRect(id)
            expect(rect.width).toBe(spec.button)
            expect(rect.height).toBe(spec.button)
        }
    })

    test("row toolbar height matches the default TOOLBAR_ROW_HEIGHT", () => {
        const rect = getRect("t-row")
        // Wrapper includes 1px divider when divider=true.
        expect(rect.height).toBeGreaterThanOrEqual(TOOLBAR_ROW_HEIGHT)
    })

    test("column toolbar width matches the default TOOLBAR_COLUMN_WIDTH", () => {
        const rect = getRect("t-col")
        // Wrapper includes 1px divider when divider=true.
        expect(rect.width).toBeGreaterThanOrEqual(TOOLBAR_COLUMN_WIDTH)
    })

    test("auditLayout reports no errors", () => {
        const errors = auditLayout("t-row").filter(i => i.severity === "error")
        expect(errors).toHaveLength(0)
    })
})

// Interactions

describe("Toolbar recipe - interactions", () => {
    beforeEach(() => {
        mountTestHarness(<Harness />)
    })

    test("clicking a fill-active button keeps the row visible", () => {
        click("t-row-sm-b")
        expectElement("t-row-sm-b").toBeVisible()
    })

    test("clicking a rail-active button keeps the rail visible", () => {
        click("t-col-y")
        expectElement("t-col-y").toBeVisible()
    })
})
