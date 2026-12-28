// Pins vertical centering of the number text inside the Crop / Resize dialog
// preset pills (PresetButton) across UI font scales.
//
// The bug: the pills used the default cap-trimmed Text inside a `paddingVertical`
// box, which bottom-anchors the digits. At every non-default UI font size the
// digits sat ~1px low (visibly "more space on top than bottom"). The fix uses a
// fixed-height, flex-centred box so the digit mass lands on the pill's optical
// centre at every scale.
//
// This test sweeps several UI font sizes (the bug only showed above the default
// scale, so a single-size check missed it) and scans the digit ink, asserting
// it is centred and — directionally — never biased toward "more space on top".

import React from "react"
import { describe, test, expect, mountWithProviders, getElement, expectElement, auditLayout, getText } from "./framework"
import { getTheme, scaleTypography } from "../src/theme"
import { CropDialog } from "../src/node-graph/ResizeCropDialog"
import { ResizeDialog } from "../src/node-graph/ResizeDialog"

// Longest lit run across columns inside the pill — isolates a digit stem and is
// robust against neighbouring text bleeding into the scan band. Threshold 400
// (sum of r+g+b) separates the white digit ink (#ffffff = 765) from the pill
// border (#3c3c3c = 180) and background (#282828 = 120).
function inkRange(rect: { x: number; y: number; width: number; height: number }, threshold = 400) {
    let best: { top: number; bottom: number } | null = null
    const xS = Math.round(rect.x), xE = Math.round(rect.x + rect.width)
    const yS = Math.ceil(rect.y), yE = Math.floor(rect.y + rect.height)
    for (let x = xS; x < xE; x++) {
        let top = -1, bottom = -1
        for (let y = yS; y <= yE; y++) {
            const p = magerie.readPixel(x, y)
            if (p && p.r + p.g + p.b >= threshold) { if (top < 0) top = y; bottom = y }
        }
        if (top >= 0 && (!best || bottom - top > best.bottom - best.top)) best = { top, bottom }
    }
    return best
}

// Signed vertical offset of the digit ink centre from the pill centre, in px.
// Positive = ink sits low (more space on top) — the defect we are guarding
// against. Negative = ink sits high.
function pillLowOffset(pillTestID: string): number {
    const pill = getElement(pillTestID).getScreenRect()
    const ink = inkRange(pill)
    expect(ink).not.toBeNull()
    if (!ink) throw new Error(`no ink found in ${pillTestID}`)
    const inkCentre = (ink.top + ink.bottom) / 2
    const pillCentre = pill.y + pill.height / 2
    return inkCentre - pillCentre
}

function themeAtScale(settingsFontSize: number) {
    const base = getTheme("carbon")
    return { ...base, typography: scaleTypography(base.typography, settingsFontSize) }
}

// Default (14) plus bumped scales where the original bug appeared.
const UI_FONT_SIZES = [14, 15, 16, 18, 20]

describe("Crop/Resize preset pill text centering", () => {
    for (const sfs of UI_FONT_SIZES) {
        test(`Crop dialog pills are centred (not low) @ UI fontSize ${sfs}`, () => {
            magerie.setWindowSize(900, 760)
            // currentWidth 800 is not a preset, so every width pill is inactive
            // (white digits on a dark pill) — clean for the luminance scan.
            mountWithProviders(
                <CropDialog currentWidth={800} currentHeight={600} onConfirm={() => {}} onCancel={() => {}} />,
                { theme: themeAtScale(sfs) }
            )
            magerie.forceRender()

            const offset = pillLowOffset("preset-w-512")
            // Overall sanity: within the engine's accepted centering tolerance
            // (matches text-cap-mass-centering.test.tsx).
            expect(Math.abs(offset)).toBeLessThanOrEqual(1.5)
            // Directional pin: the digits must not be biased toward "more space
            // on top". The fix keeps this <= ~0.5px; the old cap-trim + padding
            // construction sat a full +1px low at these scales.
            expect(offset).toBeLessThanOrEqual(0.75)
        })

        test(`Resize dialog pills are centred (not low) @ UI fontSize ${sfs}`, () => {
            magerie.setWindowSize(900, 760)
            mountWithProviders(
                <ResizeDialog currentWidth={800} currentHeight={600} onConfirm={() => {}} onCancel={() => {}} />,
                { theme: themeAtScale(sfs) }
            )
            magerie.forceRender()

            const offset = pillLowOffset("resize-preset-512")
            expect(Math.abs(offset)).toBeLessThanOrEqual(1.5)
            expect(offset).toBeLessThanOrEqual(0.75)
        })
    }

    // Layout sanity for the fixed-height pill: visible, sized, contained, and no
    // layout-audit errors (guards against the fixed height clipping/breaking the
    // pill or its row).
    test("Crop dialog pills lay out cleanly", () => {
        magerie.setWindowSize(900, 760)
        mountWithProviders(
            <CropDialog currentWidth={800} currentHeight={600} onConfirm={() => {}} onCancel={() => {}} />,
            { theme: themeAtScale(16) }
        )
        magerie.forceRender()
        expectElement("preset-w-512").toBeVisible()
        expectElement("preset-w-512").toHaveNonZeroSize()
        expectElement("preset-w-512").toBeInsideOf("resize-crop-dialog")
        // "Current:" subtitle renders a real multiplication sign, not the literal
        // "×" escape that JSX text does not interpret (the old source had it).
        const current = getText("resize-crop-current")
        expect(current).toContain(String.fromCharCode(0x00d7)) // real ×
        expect(current.includes("\\")).toBe(false)             // no stray backslash
        // No audited errors — incl. contrast: the subtitle now uses colors.text
        // (was textSecondary, 4.22 ratio, failed WCAG AA).
        expect(auditLayout("resize-crop-backdrop").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("Resize dialog pills lay out cleanly", () => {
        magerie.setWindowSize(900, 760)
        mountWithProviders(
            <ResizeDialog currentWidth={800} currentHeight={600} onConfirm={() => {}} onCancel={() => {}} />,
            { theme: themeAtScale(16) }
        )
        magerie.forceRender()
        expectElement("resize-preset-512").toBeVisible()
        expectElement("resize-preset-512").toHaveNonZeroSize()
        expectElement("resize-preset-512").toBeInsideOf("resize-dialog")
        expect(auditLayout("resize-dialog-backdrop").filter(i => i.severity === "error")).toHaveLength(0)
    })
})
