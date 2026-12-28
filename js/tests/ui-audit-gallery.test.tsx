// UI Belief Audit gallery - smoke + screenshot test
//
// Mounts each gallery section from the shared content module
// (js/src/examples/recipes/ui-audit-gallery-content.tsx), asserts the layout
// audit is clean, and captures a per-section screenshot for review.
//
// After the belief-review pass, corrected metrics get pinned here as concrete
// rect/style assertions (this file is the regression net for the corrections).

import React from "react"
import { View } from "magerie-react"
import {
    describe,
    test,
    expect,
    afterEach,
    mountTestHarness,
    getElement,
    expectElement,
    auditLayout,
    screenshot,
    withAppProviders,
} from "./framework"
import { AppOverlayProvider } from "../src/components"
import { carbonTheme } from "../src/theme"
import { GALLERY_SECTIONS, UiAuditGallery, Tb5PillRows } from "../src/examples/recipes/ui-audit-gallery-content"

function mountSpecimen(children: React.ReactNode) {
    mountTestHarness(withAppProviders(
        <AppOverlayProvider>
            <View style={{ flex: 1, backgroundColor: "#292929", padding: 24 }}>
                {children}
            </View>
        </AppOverlayProvider>,
        { theme: carbonTheme }
    ))
}

describe("UI belief audit gallery", () => {
    test("TB5 rows: pill baselines match their row labels exactly (user-reported 1px sink)", () => {
        // Mount JUST the pill rows so they sit in the top ~120px of the
        // window: on Windows, setWindowSize grows the logical layout but not
        // the physical readback framebuffer (~630px ceiling), and a
        // full-section mount pushed rows 2-3 below it (readPixel returned
        // black; Win verification 2026-07-24). The rows are the same
        // component instance the gallery renders.
        magerie.setWindowSize(1280, 960)
        mountTestHarness(withAppProviders(
            <AppOverlayProvider>
                <View style={{ flex: 1, backgroundColor: "#292929", padding: 24 }}>
                    <Tb5PillRows />
                </View>
            </AppOverlayProvider>,
            { theme: carbonTheme }
        ))
        magerie.forceRender()
        const isBright = (p: { r: number; g: number; b: number }) => p.r + p.g + p.b > 400
        // Baseline probe: scan the LAST 8px of each element - the label ends
        // in ":" and the pill in "n", both of which sit ON the baseline (no
        // descender in the probe window), so ink-bottom == baseline row.
        const baselineOf = (id: string): number => {
            const e = getElement(id)
            if (!e) throw new Error(`missing ${id}`)
            const r = e.getScreenRect()
            let bottom = -1
            for (let y = Math.round(r.y - 4); y <= Math.round(r.y + r.height + 6); y++) {
                for (let x = Math.round(r.x + r.width - 8); x <= Math.round(r.x + r.width); x++) {
                    const p = magerie.readPixel(x, y)
                    if (p && isBright(p)) { bottom = y; break }
                }
            }
            expect(bottom).not.toBe(-1)
            return bottom
        }
        for (const row of ["r1", "r2", "r3"] as const) {
            const label = baselineOf(`tb5-${row}-label`)
            const pill = baselineOf(`tb5-${row}-pill`)
            // The user-visible invariant: on one alignItems-center row, the
            // pill text's baseline equals the plain label's baseline. Was 1px
            // low (Yoga forceCeil phase inflation); fixed by grid-quantized
            // Measure heights + the Render re-centering + #489 atlas path.
            expect(pill - label).toBe(0)
        }
    })

    // No afterEach size restore: the runner resets the window to its startup
    // size before every top-level suite. (The old restore here set 800x600,
    // BELOW the real startup size, and clipped right-edge elements in whatever
    // suite followed in the shard.)

    test("full page mounts and scrolls", () => {
        magerie.setWindowSize(1280, 960)
        mountTestHarness(withAppProviders(
            <AppOverlayProvider>
                <UiAuditGallery />
            </AppOverlayProvider>,
            { theme: carbonTheme }
        ))
        expectElement("gallery-scroll").toBeVisible()
        expectElement("gallery-section-type-scale").toBeVisible()
    })

    for (const section of GALLERY_SECTIONS) {
        test(`section ${section.id} renders with a clean layout audit`, () => {
            magerie.setWindowSize(1280, 960)
            mountSpecimen(<section.Component />)
            expectElement(`gallery-section-${section.id}`).toBeVisible()
            const errors = auditLayout(`gallery-section-${section.id}`)
                .filter((i) => i.severity === "error")
                .map((i) => `${i.testId ?? "(unnamed)"}: ${i.message}`)
            expect(errors).toEqual([])
            screenshot(`ui-audit-${section.id}`)
        })
    }
})
