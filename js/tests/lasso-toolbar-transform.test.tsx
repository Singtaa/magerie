// LassoToolbar — Transform button tests.
//
// Verifies the toggle button's enabled-state gating (depends on selection
// presence), its toggle behaviour, and that the divider separates the
// drawing-mode radio from the Transform sub-mode toggle.
//
// The App-level Cmd+T routing and auto-exit-on-tool-change effect are
// exercised separately via integration tests once the App testing
// harness exists.

import React, { useState } from "react"
import { Text } from "magerie-react"
import { LassoToolbar, type LassoMode } from "../src/lasso"
import { ThemeProvider } from "../src/theme"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    elementExists,
    click,
    expectElement,
    getText,
} from "./framework"

interface HarnessProps {
    initialMode?: LassoMode
    selectionExists: boolean
    initialTransformActive?: boolean
}

// Wraps LassoToolbar with self-contained state so click() can drive the
// component the same way the App does (controlled props).
function Harness({ initialMode = "freeform", selectionExists, initialTransformActive = false }: HarnessProps) {
    const [mode, setMode] = useState<LassoMode>(initialMode)
    const [transformActive, setTransformActive] = useState(initialTransformActive)
    return (
        <ThemeProvider>
            <LassoToolbar
                mode={mode}
                onModeChange={setMode}
                transformActive={transformActive}
                selectionExists={selectionExists}
                onTransformToggle={() => setTransformActive(prev => !prev)}
            />
            {/* Probe so the test can read the latest transformActive value. */}
            <Text testID="probe-transform-active">{transformActive ? "1" : "0"}</Text>
        </ThemeProvider>
    )
}

function probeActive(): string {
    return getText("probe-transform-active")
}

describe("LassoToolbar - Transform button", () => {
    test("renders all three buttons (freeform, rect, transform) and a divider", () => {
        mountTestHarness(<Harness selectionExists={true} />)
        expect(elementExists("lasso-mode-freeform")).toBe(true)
        expect(elementExists("lasso-mode-rect")).toBe(true)
        expect(elementExists("lasso-toolbar-divider")).toBe(true)
        expect(elementExists("lasso-transform-toggle")).toBe(true)
    })

    test("Transform button stays visible but dimmed when no selection exists", () => {
        mountTestHarness(<Harness selectionExists={false} />)
        // Element is rendered (so the user can see the affordance) but at
        // 0.35 opacity and ignores presses. The toggle stays "off."
        expectElement("lasso-transform-toggle").toBeVisible()
        expect(probeActive()).toBe("0")
    })

    test("clicking Transform with no selection is a silent no-op", () => {
        mountTestHarness(<Harness selectionExists={false} />)
        click("lasso-transform-toggle")
        expect(probeActive()).toBe("0")
    })

    test("clicking Transform with a selection toggles the active state", () => {
        mountTestHarness(<Harness selectionExists={true} />)
        expect(probeActive()).toBe("0")
        click("lasso-transform-toggle")
        expect(probeActive()).toBe("1")
        click("lasso-transform-toggle")
        expect(probeActive()).toBe("0")
    })

    test("Transform stays toggled when initially active and selection exists", () => {
        mountTestHarness(
            <Harness selectionExists={true} initialTransformActive={true} />,
        )
        expect(probeActive()).toBe("1")
    })

    test("clicking a drawing-mode button does not toggle Transform", () => {
        mountTestHarness(<Harness selectionExists={true} />)
        click("lasso-mode-rect")
        expect(probeActive()).toBe("0")
        click("lasso-mode-freeform")
        expect(probeActive()).toBe("0")
    })
})
