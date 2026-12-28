// R1d-2 — the pen-pressure calibration wizard (#399).
//
// Covers the two halves R1d-1 could not:
//
//  1. shouldCalibrateStroke, the input-boundary gate. R1d-1 gated on the
//     stroke's DEVICE CLASS, which silently swept in MCP/scripted strokes
//     (they class as "pen" so the mouse taper can't reshape them) - inert only
//     because no curve could be stored. The wizard makes curves storable, so
//     the gate has to be pinned before it can bite.
//  2. The wizard flow itself: sample -> fit -> test -> persist.
//
// Injection gotcha this file depends on: `magerie.injectPointerEvent` has NO
// pointerType option. An event is promoted to Pen ONLY when it carries tilt
// (TestInjectionBindings.cpp). Every stroke below therefore passes a tiltX,
// and `injects a mouse stroke` deliberately omits it. Without that, the
// wizard's pen-class filter would discard every sample and the flow tests
// would pass for the wrong reason.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, getElement, expectElement, elementExists, auditLayout, click, getText, pointerSequence } from "./framework"
import { PenCalibrationWizard, SettingsOverlay } from "../src/app"
import { shouldCalibrateStroke, fitPressureCalibration } from "../src/brush"
import type { CurvePoint } from "../src/brush"
import { ThemeProvider, getTheme } from "../src/theme"
import { SettingsProvider } from "../src/settings"

function rectOf(testId: string): { x: number; y: number; width: number; height: number } {
    return (getElement(testId) as unknown as { getScreenRect(): { x: number; y: number; width: number; height: number } }).getScreenRect()
}

/** A light-handed artist: most of the range spent between 0.1 and 0.45. */
function lightHandedPressures(n: number): number[] {
    const out: number[] = []
    for (let i = 0; i < n; i++) out.push(0.08 + 0.38 * (i % 17) / 16)
    return out
}

/**
 * Inject one pen stroke across the scratch surface. `tiltX` is what makes the
 * injected events class as pen; without it the wizard ignores every sample.
 */
function injectPenStroke(pressures: number[], row: number): void {
    const rect = rectOf("pressure-scratch-canvas")
    const y = rect.y + 20 + row * 12
    const x0 = rect.x + 10
    const step = Math.max(1, (rect.width - 20) / Math.max(1, pressures.length - 1))
    pointerSequence([{ type: "down", x: x0, y, pressure: pressures[0], tiltX: 0.2 }], { flush: "none" })
    for (let i = 1; i < pressures.length; i++) {
        pointerSequence([{ type: "move", x: x0 + i * step, y, pressure: pressures[i], tiltX: 0.2 }], { flush: "none" })
    }
    pointerSequence([{ type: "up", x: x0 + (pressures.length - 1) * step, y, pressure: 0, tiltX: 0.2 }])
}

function mountWizard(): { saved: CurvePoint[][]; closed: number[] } {
    const saved: CurvePoint[][] = []
    const closed: number[] = []
    mountTestHarness(
        <PenCalibrationWizard
            onSave={(curve) => saved.push(curve)}
            onClose={() => closed.push(1)}
        />
    )
    return { saved, closed }
}

/** Draw enough pen input to satisfy the gate (3 strokes, >= 200 samples). */
function drawQualifyingSamples(): void {
    for (let row = 0; row < 3; row++) injectPenStroke(lightHandedPressures(90), row)
}

describe("R1d-2 Settings entry point", () => {
    // The wizard tests below mount the wizard directly, which skips the seam
    // that actually makes it reachable: the Painting section row, and
    // SettingsOverlay owning the wizard's open state.
    function mountSettings() {
        mountTestHarness(
            <ThemeProvider theme={getTheme("carbon")}>
                <SettingsProvider>
                    <SettingsOverlay
                        onClose={() => {}}
                        auth={{
                            authState: { isAuthenticated: false },
                            onSignedIn: () => {},
                            onSignOut: () => {},
                        }}
                    />
                </SettingsProvider>
            </ThemeProvider>
        )
        flushAll()
    }

    test("Painting section offers Calibrate, and it opens the wizard", () => {
        mountSettings()
        click("settings-nav-painting")
        flushAll()

        expectElement("settings-pen-pressure").toBeVisible()
        expectElement("settings-pen-pressure-calibrate").toBeVisible()
        // Uncalibrated by default, so the button offers the first-run wording
        // ("Recalibrate..." once a curve is stored).
        expect(getText("settings-pen-pressure-calibrate-label")).toBe("Calibrate...")
        expect(elementExists("pen-calibration-wizard")).toBe(false)

        click("settings-pen-pressure-calibrate")
        flushAll()
        expectElement("pen-calibration-wizard").toBeVisible()

        // Closing hands back to Settings rather than dismissing everything.
        click("pen-calibration-cancel")
        flushAll()
        expect(elementExists("pen-calibration-wizard")).toBe(false)
        expectElement("settings-pen-pressure").toBeVisible()
    })
})

describe("R1d-2 calibration gate (shouldCalibrateStroke)", () => {
    test("only an explicit OS pen event opts into calibration", () => {
        expect(shouldCalibrateStroke("pen")).toBe(true)
        expect(shouldCalibrateStroke("mouse")).toBe(false)
        expect(shouldCalibrateStroke("touch")).toBe(false)
    })

    test("scripted and programmatic strokes are NOT calibrated", () => {
        // The bug R1d-1 shipped with: useGraphCommandBridge passed literal
        // "pen" for MCP strokes so the mouse taper would leave them alone,
        // which also opted them into a curve fitted to a human hand. They now
        // pass "scripted" - same device class downstream, no calibration.
        expect(shouldCalibrateStroke("scripted")).toBe(false)
        // Absent = a direct programmatic beginStroke (spot heal, harnesses).
        expect(shouldCalibrateStroke(undefined)).toBe(false)
    })
})

describe("R1d-2 calibration wizard", () => {
    test("opens on the sample stage with Next gated", () => {
        mountWizard()
        expectElement("pen-calibration-wizard").toBeVisible()
        expectElement("pressure-scratch-canvas").toBeVisible()
        expect(getText("pen-calibration-title")).toBe("Calibrate Pen Pressure")
        expect(getText("pen-calibration-hint")).toBe("0 of 3 strokes")
        // Gate closed: no samples yet.
        expectElement("pen-calibration-next").toBeVisible()
        click("pen-calibration-next")
        flushAll()
        // Still on stage 1 — a disabled Next must not advance.
        expect(getText("pen-calibration-title")).toBe("Calibrate Pen Pressure")
    })

    test("pen strokes accumulate and open the gate; Next fits and advances", () => {
        mountWizard()
        drawQualifyingSamples()

        // Liveness gate FIRST: prove the injection actually reached the
        // collector before asserting anything about the stage transition.
        // Without this, an injection that missed the surface entirely would
        // make the stage assertion below meaningless.
        expect(getText("pen-calibration-hint")).toBe("3 strokes recorded")

        click("pen-calibration-next")
        flushAll()
        expect(getText("pen-calibration-title")).toBe("Test the Response")
        expectElement("pen-calibration-lighter").toBeVisible()
        expectElement("pen-calibration-done").toBeVisible()
    })

    test("Done persists the fitted curve; Cancel persists nothing", () => {
        const { saved, closed } = mountWizard()
        drawQualifyingSamples()
        expect(getText("pen-calibration-hint")).toBe("3 strokes recorded")
        click("pen-calibration-next")
        flushAll()

        click("pen-calibration-done")
        flushAll()
        expect(saved).toHaveLength(1)
        expect(closed).toHaveLength(1)

        const curve = saved[0]
        // Endpoints pinned, strictly increasing: the contract the LUT builder
        // and the brush pressureCurve both assume.
        expect(curve[0].x).toBe(0)
        expect(curve[0].y).toBe(0)
        expect(curve[curve.length - 1].x).toBe(1)
        expect(curve[curve.length - 1].y).toBe(1)
        for (let i = 1; i < curve.length; i++) {
            expect(curve[i].x > curve[i - 1].x).toBe(true)
            expect(curve[i].y >= curve[i - 1].y).toBe(true)
        }
        // A light hand's mid pressure must map UP: that is the whole point of
        // calibrating, and an identity fit would have been rejected upstream.
        const mid = curve.find(p => Math.abs(p.y - 0.5) < 1e-6)
        expect(mid !== undefined).toBe(true)
        expect((mid as CurvePoint).x < 0.5).toBe(true)
    })

    test("Cancel on the test stage saves nothing", () => {
        const { saved, closed } = mountWizard()
        drawQualifyingSamples()
        expect(getText("pen-calibration-hint")).toBe("3 strokes recorded")
        click("pen-calibration-next")
        flushAll()
        expect(getText("pen-calibration-title")).toBe("Test the Response")

        click("pen-calibration-cancel")
        flushAll()
        expect(saved).toHaveLength(0)
        expect(closed).toHaveLength(1)
    })

    test("Lighter and Firmer move the response and Reset restores the fit", () => {
        const { saved } = mountWizard()
        drawQualifyingSamples()
        expect(getText("pen-calibration-hint")).toBe("3 strokes recorded")
        click("pen-calibration-next")
        flushAll()

        click("pen-calibration-lighter")
        flushAll()
        click("pen-calibration-done")
        flushAll()
        const lightened = saved[0]

        // Re-run the fit from the same distribution to get the un-nudged
        // baseline, and confirm Lighter actually raised the mid output.
        const baseline = fitPressureCalibration(lightHandedPressures(270))
        expect(baseline !== null).toBe(true)
        const baseMid = (baseline as CurvePoint[])[2]
        const lightMid = lightened[2]
        expect(lightMid.y > baseMid.y).toBe(true)
    })

    test("Reset to natural undoes the nudges", () => {
        const { saved } = mountWizard()
        drawQualifyingSamples()
        expect(getText("pen-calibration-hint")).toBe("3 strokes recorded")
        click("pen-calibration-next")
        flushAll()

        click("pen-calibration-firmer")
        flushAll()
        click("pen-calibration-firmer")
        flushAll()
        click("pen-calibration-reset-natural")
        flushAll()
        click("pen-calibration-done")
        flushAll()

        const restored = saved[0]
        const baseline = fitPressureCalibration(lightHandedPressures(270)) as CurvePoint[]
        expect(baseline !== null).toBe(true)
        for (let i = 0; i < restored.length; i++) {
            expect(Math.abs(restored[i].y - baseline[i].y) < 1e-9).toBe(true)
        }
    })

    test("Advanced is collapsed by default and reveals the curve editor", () => {
        mountWizard()
        drawQualifyingSamples()
        expect(getText("pen-calibration-hint")).toBe("3 strokes recorded")
        click("pen-calibration-next")
        flushAll()

        // Default per the signed-off design: nudges are the visible controls,
        // the graph is opt-in.
        expect(elementExists("pen-calibration-advanced")).toBe(false)
        click("pen-calibration-advanced-toggle")
        flushAll()
        expectElement("pen-calibration-advanced").toBeVisible()
        expectElement("pen-calibration-curve").toBeVisible()
    })

    test("a mouse stroke contributes no samples and says so", () => {
        mountWizard()
        // No tilt => classes as mouse => the pen-only filter drops every
        // sample, and three "strokes" still leave the gate shut.
        const rect = rectOf("pressure-scratch-canvas")
        const y = rect.y + 30
        for (let s = 0; s < 3; s++) {
            pointerSequence([{ type: "down", x: rect.x + 10, y: y + s * 10 }], { flush: "none" })
            for (let i = 1; i < 40; i++) magerie.injectPointerEvent("move", rect.x + 10 + i * 5, y + s * 10)
            pointerSequence([{ type: "up", x: rect.x + 10 + 39 * 5, y: y + s * 10 }], { flush: "none" })
        }
        flushAll()

        expect(getText("pen-calibration-hint")).toBe("No pen detected. Pressure calibration needs a pen or tablet.")
        click("pen-calibration-next")
        flushAll()
        expect(getText("pen-calibration-title")).toBe("Calibrate Pen Pressure")
    })

    // Structural audit only. Contrast is asserted per-element below, because
    // auditLayout also grades DISABLED button labels (Button paints those with
    // textDisabled by design) and WCAG 1.4.3 exempts inactive controls.
    function structuralIssues(): string {
        return JSON.stringify(auditLayout("pen-calibration-wizard", { checkContrast: false }).filter(i => i.severity === "error"))
    }

    test("layout is clean and the copy is readable on both stages", () => {
        mountWizard()
        expect(structuralIssues()).toBe("[]")
        expectElement("pen-calibration-title").toMeetWCAG("AA")
        expectElement("pen-calibration-instruction").toMeetWCAG("AA")
        expectElement("pen-calibration-hint").toMeetWCAG("AA")
        expectElement("pressure-scratch-canvas").toBeInsideOf("pen-calibration-wizard")
        expectElement("pen-calibration-next").toBeInsideOf("pen-calibration-wizard")

        drawQualifyingSamples()
        expect(getText("pen-calibration-hint")).toBe("3 strokes recorded")
        click("pen-calibration-next")
        flushAll()
        expect(structuralIssues()).toBe("[]")
        expectElement("pen-calibration-done").toBeInsideOf("pen-calibration-wizard")

        // The Advanced disclosure adds a 150px plot; the card has to stay
        // inside the window with it open, not just closed.
        click("pen-calibration-advanced-toggle")
        flushAll()
        expect(structuralIssues()).toBe("[]")
        expectElement("pen-calibration-curve").toBeInsideOf("pen-calibration-wizard")
        // The card is fixed-size around a 560x260 surface; with the plot open
        // it must still fit the window. The backdrop is inset-0, so "inside the
        // backdrop" IS "on screen". Windows renders this text ~1.5x taller
        // (DirectWrite tax), which is exactly how a fixed-height overlay
        // silently runs off the bottom on one platform only.
        expectElement("pen-calibration-wizard").toBeInsideOf("pen-calibration-backdrop")
        // Budget pin: no bigger than the Settings modal (760x560), the
        // sibling full-screen surface. Without this the card silently grows
        // past the window on the next control added to the test stage.
        const card = rectOf("pen-calibration-wizard")
        expect(card.width <= 760).toBe(true)
        expect(card.height <= 560).toBe(true)
    })

    test("the scratch surface actually inks, and Redraw wipes the pixels", () => {
        mountWizard()
        const rect = rectOf("pressure-scratch-canvas")
        // One firm stroke straight down the middle, so the sampled row is
        // unambiguously on the stroke path.
        const y = Math.round(rect.y + rect.height / 2)
        const x0 = Math.round(rect.x + 20)
        const x1 = Math.round(rect.x + rect.width - 20)
        pointerSequence([{ type: "down", x: x0, y, pressure: 0.9, tiltX: 0.2 }], { flush: "none" })
        for (let x = x0 + 8; x <= x1; x += 8) {
            pointerSequence([{ type: "move", x, y, pressure: 0.9, tiltX: 0.2 }], { flush: "none" })
        }
        pointerSequence([{ type: "up", x: x1, y, pressure: 0.9, tiltX: 0.2 }])

        // Liveness: the stroke reached the collector at all.
        expect(getText("pen-calibration-hint")).toBe("1 of 3 strokes")

        magerie.forceRender()
        const mid = magerie.readPixel(Math.round(rect.x + rect.width / 2), y)
        // Paper is #ffffff; ink is near-black. Anything meaningfully darker
        // than paper means dabs actually landed on the native canvas - the
        // structural assertions above all pass on a blank white surface.
        expect(mid !== null && mid.r < 200).toBe(true)

        click("pen-calibration-redraw")
        flushAll()
        magerie.forceRender()
        const wiped = magerie.readPixel(Math.round(rect.x + rect.width / 2), y)
        expect(wiped !== null && wiped.r > 240).toBe(true)
    })

    test("Redraw clears the collected distribution", () => {
        mountWizard()
        drawQualifyingSamples()
        expect(getText("pen-calibration-hint")).toBe("3 strokes recorded")

        click("pen-calibration-redraw")
        flushAll()
        expect(getText("pen-calibration-hint")).toBe("0 of 3 strokes")
        // And the gate is shut again.
        click("pen-calibration-next")
        flushAll()
        expect(getText("pen-calibration-title")).toBe("Calibrate Pen Pressure")
    })
})
