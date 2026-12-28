// Auto-grow multiline height fidelity — regression tests for the AI Image
// Generator prompt field ("each new line clips a bit more and the field
// becomes scrollable").
//
// Root cause: CoreText's framesetter advances wrapped lines by
// ascent + descent + LEADING, but Measure's natural multi-line height used
// (N-1) * (ascent + descent), so an intrinsically-sized multiline TextInput
// came out (N-1) * leading shorter than its drawn content. The render clamp
// then allowed scrolling and EnsureCursorVisibleMultiline pushed the first
// line under the top clip. Measure now reserves the frame's actual baseline
// span, and getFontMetrics exposes `leading` so JS max-height math can use
// the true stride (TextControl's multiline max-lines cap). On Windows
// leading is 0 (UNIFORM spacing drops lineGap), so these formulas hold on
// both platforms.

import { View, TextInput } from "magerie-react"
import {
    describe,
    test,
    expect,
    beforeEach,
    advanceFrames,
    getElement,
    mountTestHarness,
    getText,
    getTextInputElement,
} from "./framework"
import { TextControl } from "../src/node-graph"

const FIVE_LINES = "Line A\nLine B\nLine C\nLine D\ngoing"

function AutogrowHarness() {
    return (
        <View testID="harness" style={{ flex: 1, backgroundColor: "#101018", padding: 20, gap: 16 }}>
            {/* Intrinsic height: must grow to fit content exactly */}
            <TextInput
                testID="autogrow-input"
                defaultValue=""
                multiline
                onChangeText={() => {}}
                style={{
                    width: 220,
                    backgroundColor: "#202030",
                    paddingHorizontal: 8,
                    paddingVertical: 6,
                    fontSize: 13,
                    cursorColor: "#ff00ff",
                }}
            />

            {/* TextControl multiline (a multiline prompt-style field):
                grows to MULTILINE_MAX_LINES then scrolls */}
            <View style={{ width: 240 }}>
                <TextControl
                    label="Prompt"
                    paramKey="prompt"
                    value={"p1\np2\np3\np4\np5\np6\np7\np8\np9\np10"}
                    multiline
                    onChange={() => {}}
                />
            </View>
        </View>
    )
}

function ensureMounted() {
    mountTestHarness(<AutogrowHarness />)
    advanceFrames(2)
}

describe("TextInput multiline - auto-grow height fidelity", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("auto-grown input fits its content exactly: box matches the real line stride, no hidden scroll", () => {
        magerie.setFocusByTestId("autogrow-input")
        magerie.flushLayout()
        advanceFrames(1)

        const elem = getTextInputElement("autogrow-input")
        elem.insertTextAtCursor(FIVE_LINES) // cursor ends at end; ensure-visible runs
        magerie.flushLayout()
        elem.setCursorPosition(elem.getText().length) // reset blink phase
        magerie.forceRender()

        const rect = elem.getScreenRect()
        const fm = magerie.getFontMetrics({ fontSize: 13 })
        const stride = fm.ascent + fm.descent + fm.leading
        const symPad = Math.max(fm.ascent - fm.capHeight, fm.descent)

        // Box = padding + capH + 2*symPad + 4 real line strides. Before the
        // fix the box missed 4 * leading (~9px at fs13 on Mac) and the field
        // was silently scrollable.
        const expected = 12 + fm.capHeight + 2 * symPad + 4 * stride
        if (Math.abs(rect.height - expected) >= 1.5) {
            throw new Error(
                `height mismatch: rect.h=${rect.height} expected=${expected.toFixed(2)} ` +
                `fm=${JSON.stringify(fm)} symPad=${symPad.toFixed(2)} stride=${stride.toFixed(2)}`
            )
        }
        expect(Math.abs(rect.height - expected)).toBeLessThan(1.5)

        // No top clipping: the first line's cap top sits ~symPad below the
        // content top. Before the fix, ensure-cursor-visible scrolled the
        // under-reserved box and line 1 was cut off at the top clip edge.
        let firstInkY = -1
        for (let y = Math.round(rect.y); y < rect.y + 20 && firstInkY === -1; y++) {
            for (const dx of [8, 9, 10, 11]) {
                const px = magerie.readPixel(Math.round(rect.x) + dx, y)
                if (px && px.r > 100 && px.g > 100) {
                    firstInkY = y
                    break
                }
            }
        }
        expect(firstInkY).not.toBe(-1)
        expect(firstInkY).toBeGreaterThan(rect.y + 6 + 1.5)

        // Caret visible on the last line (magenta, after "going").
        const m = magerie.measureText("going", { fontSize: 13 })!
        const caretX = Math.round(rect.x + 8 + m.width)
        let caretFound = false
        const bandTop = Math.round(rect.y + rect.height - 6 - stride - 2)
        for (let y = bandTop; y < rect.y + rect.height && !caretFound; y++) {
            for (const dx of [0, 1, 2]) {
                const px = magerie.readPixel(caretX + dx, y)
                if (px && px.r > 200 && px.g < 80 && px.b > 200) {
                    caretFound = true
                    break
                }
            }
        }
        expect(caretFound).toBe(true)
    })

    test("TextControl multiline caps at its max-lines height, then scrolls", () => {
        const input = getElement("text-control-prompt") as any
        const rect = input.getScreenRect()

        // Mirror of TextControl's multilineMaxHeight(): 6 visual lines at
        // fontSize 14 with 6px vertical padding.
        const fm = magerie.getFontMetrics({ fontSize: 14 })
        const stride = fm.ascent + fm.descent + fm.leading
        const symPad = Math.max(fm.ascent - fm.capHeight, fm.descent)
        const expectedMax = Math.ceil(12 + fm.capHeight + 2 * symPad + 5 * stride)

        // 10 lines of content, but the box clamps at the 6-line ceiling.
        expect(Math.abs(rect.height - expectedMax)).toBeLessThan(1.5)
    })
})
