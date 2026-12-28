// Tooltip HUD — a wrapped description must not paint onto the bottom border.
//
// The Grid Settings description "Configure the canvas grid and snap behavior"
// wraps to two lines. The default cap-trim text box reserves only capHeight per
// line, so the last wrapped line's ink sits ~1px from the bottom border and, on
// Windows (taller DirectWrite glyphs) or with a descender, paints onto it. The
// fix mirrors the codebase idiom for wrapping prose (SettingsRow / chat /
// markdown): textBoxTrim "none" on the description, which reserves the full
// glyph box (descender included) so ink keeps a full-padding gap from the border.
//
// This is a real ink-level guard (readPixel), not a layout-box check: the box
// rect fits inside the tooltip even in the buggy cap-trim case (the ink spills
// past the box, not the box past the tooltip), so a rect-only assertion would
// false-pass. macOS is the reference; on Windows the same fix holds by
// construction (the non-cap-trim box reserves symPad >= descent per side).

import React from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    hover,
    getElement,
    advanceFrames,
    flushAll,
    expectElement,
    auditLayout,
    getText,
} from "./framework"
import { View, Text } from "../src/magerie-react"
import { Tooltip, TooltipProvider, DWELL_DEFAULT_MS } from "../src/tooltip"

const BORDER = 1
const FONT_BODY = 17
// Cap-trim leaves the last line ~1px off the border; textBoxTrim "none" leaves
// ~10px (a full bottom padding) on macOS and more on Windows. 4px cleanly
// separates "fixed" from "touching".
const MIN_CLEARANCE = 4

function harness(child: React.ReactNode) {
    return (
        <TooltipProvider>
            <View testID="root" style={{ flex: 1, backgroundColor: "#1a1a2e" }}>
                {child}
            </View>
        </TooltipProvider>
    )
}

function showTooltip(title: string, description: string) {
    mountTestHarness(harness(
        <Tooltip title={title} description={description} testID="trigger">
            <View testID="btn" style={{ width: 32, height: 32, marginTop: 40, marginLeft: 40 }}>
                <Text style={{ color: "#fff" }}>T</Text>
            </View>
        </Tooltip>
    ))
    advanceFrames(2)
    hover("trigger")
    magerie.advanceTime(DWELL_DEFAULT_MS + 220)  // past the open dwell → shown
    flushAll()
    advanceFrames(2)
    magerie.forceRender()
}

// Pixels between the lowest description glyph ink and the tooltip's inner
// border. The bordered box fill and the border itself are dark (sum < ~200);
// description text is light (sum > ~600), so a 400 threshold isolates glyph ink.
function inkToBorderClearance(): number {
    const tip = getElement("tooltip").getScreenRect()
    const desc = getElement("tooltip-description").getScreenRect()
    const borderInner = tip.y + tip.height - BORDER
    const x0 = Math.round(desc.x)
    const x1 = Math.round(desc.x + desc.width)
    let lowestInk = -1
    for (let y = Math.round(desc.y); y <= Math.round(tip.y + tip.height); y++) {
        for (let x = x0; x <= x1; x++) {
            const p = magerie.readPixel(x, y)
            if (p && p.r + p.g + p.b > 400) { lowestInk = y; break }
        }
    }
    return borderInner - lowestInk
}

describe("TooltipHUD - wrapped description containment", () => {
    test("Grid Settings description wraps and keeps its ink off the bottom border", () => {
        showTooltip("Grid Settings", "Configure the canvas grid and snap behavior")

        expectElement("tooltip-description").toBeVisible()
        expect(getText("tooltip-description")).toBe(
            "Configure the canvas grid and snap behavior",
        )

        // Sanity: it actually wraps to two lines (a single line would be ~capH).
        const capLine = magerie.getFontMetrics({ fontSize: FONT_BODY }).capHeight
        const desc = getElement("tooltip-description").getScreenRect()
        expect(desc.height).toBeGreaterThan(capLine * 1.5)

        // The real guard: the last line clears the border (fails under cap-trim).
        expect(inkToBorderClearance()).toBeGreaterThanOrEqual(MIN_CLEARANCE)
    })

    test("a wrapped last line with descenders stays clear of the border", () => {
        // 'spacing'/'snapping' carry p/g descenders — the case that paints onto
        // the border even on macOS under cap-trim.
        showTooltip("Grid", "Configure the canvas grid spacing and snapping toggles")

        const capLine = magerie.getFontMetrics({ fontSize: FONT_BODY }).capHeight
        const desc = getElement("tooltip-description").getScreenRect()
        expect(desc.height).toBeGreaterThan(capLine * 1.5)  // wrapped
        expect(inkToBorderClearance()).toBeGreaterThanOrEqual(MIN_CLEARANCE)
    })

    test("title-less tooltip bottom spacing matches its top + a titled tooltip (#410 round 7)", () => {
        const insets = () => {
            const tip = getElement("tooltip").getScreenRect()
            const desc = getElement("tooltip-description").getScreenRect()
            return {
                top: (desc.y) - (tip.y),
                bottom: (tip.y + tip.height) - (desc.y + desc.height),
            }
        }
        showTooltip("Optimize", "Playing optimized media")
        const titledBottom = insets().bottom
        showTooltip("", "Playing optimized media")
        const titleless = insets()
        // A title-less description is not bottom-tight: its bottom inset matches
        // its own top inset AND the titled tooltip's bottom inset (within 1px).
        expect(Math.abs(titleless.bottom - titleless.top)).toBeLessThanOrEqual(1)
        expect(Math.abs(titleless.bottom - titledBottom)).toBeLessThanOrEqual(1)
    })

    test("layout audit is clean for the Grid Settings tooltip", () => {
        showTooltip("Grid Settings", "Configure the canvas grid and snap behavior")
        const errors = auditLayout("tooltip").filter((i) => i.severity === "error")
        expect(errors).toHaveLength(0)
    })
})
