// Aligned-text geometry — regression tests for #420 item 4 (finding D).
//
// The engine's geometry-query paths (HitTest, GetLineInfo, GetOffsetForIndex)
// built their attributed strings WITHOUT textAlign, so click-to-caret mapping
// and selection rects assumed left alignment while Draw centered or
// right-aligned the glyphs. They now share one QueryFrame builder that
// mirrors Draw's routing (alignment forces the frame path) and report
// box-absolute x (line origin + intra-line offset), and TextElement's
// Measure-based single-line x math starts from the same aligned origin.
//
// Runs on both platforms: DirectWriteEngine's geometry queries now share the
// same alignment-aware layout as Draw (#420 Windows follow-up), fill
// LineInfo.originX, and apply the natural-mode hit-test shift.

import { View, Text } from "magerie-react"
import {
    describe,
    test,
    expect,
    beforeEach,
    advanceFrames,
    mountTestHarness,
    getTextElement,
} from "./framework"

const BG = { r: 16, g: 16, b: 24 } // #101018

function AlignGeometryHarness() {
    return (
        <View testID="harness" style={{ flex: 1, backgroundColor: "#101018", padding: 20, gap: 16 }}>
            <Text
                testID="centered-wrapped"
                selectable
                style={{ fontSize: 13, color: "#ffffff", width: 300, textAlign: "center" }}
            >
                {"Hi\nAlpha Beta Gamma"}
            </Text>
            <Text
                testID="centered-single"
                selectable
                style={{ fontSize: 13, color: "#ffffff", width: 300, textAlign: "center" }}
            >
                Word
            </Text>
        </View>
    )
}

function ensureMounted() {
    mountTestHarness(<AlignGeometryHarness />)
    advanceFrames(2)
}

/** Scan a pixel row left-to-right inside the element; return the first x
 *  whose color differs from the harness background, or -1 if none. */
function firstNonBackgroundX(rect: { x: number; width: number }, y: number): number {
    for (let x = Math.round(rect.x) + 1; x < rect.x + rect.width - 1; x += 2) {
        const px = magerie.readPixel(x, Math.round(y))
        if (!px) continue
        if (Math.abs(px.r - BG.r) > 12 || Math.abs(px.g - BG.g) > 12 || Math.abs(px.b - BG.b) > 12) {
            return x
        }
    }
    return -1
}

describe("Text alignment geometry (hit-test + selection)", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("double-click on centered wrapped text selects the word under the cursor", () => {
        const elem = getTextElement("centered-wrapped") as any
        const rect = elem.getScreenRect()
        const fm = magerie.getFontMetrics({ fontSize: 13 })
        const stride = fm.ascent + fm.descent

        // Box-center x on line 2 ("Alpha Beta Gamma", centered in 300px)
        // lands inside "Beta". Before the fix the hit-test frame was built
        // left-aligned, so the same click mapped ~22 chars in and snapped to
        // the last word ("Gamma").
        const clickX = rect.x + rect.width / 2
        const clickY = rect.y + stride * 1.5
        elem.handleSelectClick(clickX, clickY)
        elem.handleSelectClick(clickX, clickY) // double-click: word select
        magerie.flushLayout()

        expect(elem.getSelectedText().trim()).toBe("Beta")
    })

    test("selection highlight on centered wrapped text starts at the glyphs, not the box edge", () => {
        const elem = getTextElement("centered-wrapped") as any
        elem.selectAll()
        magerie.forceRender()

        const rect = elem.getScreenRect()

        // Locate line 2's painted band empirically: the framesetter's line
        // advance includes per-font leading, so predicting the row from
        // ascent+descent alone can land in the inter-line gap. Probe the
        // center column (which crosses both lines' highlight) and take a row
        // near the bottom-most ink, which belongs to line 2.
        const cx = Math.round(rect.x + rect.width / 2)
        let lastInkY = -1
        for (let y = Math.round(rect.y); y < rect.y + rect.height + 16; y++) {
            const px = magerie.readPixel(cx, y)
            if (px && (Math.abs(px.r - BG.r) > 12 || Math.abs(px.g - BG.g) > 12 || Math.abs(px.b - BG.b) > 12)) {
                lastInkY = y
            }
        }
        expect(lastInkY).not.toBe(-1)

        // The line is ~110px wide centered in 300, so painted content
        // (highlight or glyphs) must not begin until well past the left box
        // edge. Before the fix, fully-selected lines highlighted from x = 0.
        const firstX = firstNonBackgroundX(rect, lastInkY - 2)
        expect(firstX).not.toBe(-1)
        expect(firstX).toBeGreaterThan(rect.x + 40)
    })

    test("selection highlight on centered single-line text starts at the glyphs", () => {
        const elem = getTextElement("centered-single") as any
        elem.selectAll()
        magerie.forceRender()

        const rect = elem.getScreenRect()
        const fm = magerie.getFontMetrics({ fontSize: 13 })

        // "Word" is ~32px wide centered in 300px; nothing should paint in
        // the first ~130px. Before the fix the single-line selection branch
        // measured from the box left edge.
        const rowY = rect.y + fm.capHeight * 0.5
        const firstX = firstNonBackgroundX(rect, rowY)
        expect(firstX).not.toBe(-1)
        expect(firstX).toBeGreaterThan(rect.x + 40)
    })
})
