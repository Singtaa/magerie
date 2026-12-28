// Trailing-newline virtual line — regression tests for #420 item 1.
//
// A multiline TextInput whose text ends with '\n' has its caret on an empty
// "virtual" line that the text engines emit no line entry for (CoreText /
// DirectWrite fold a trailing newline into the preceding line). Before the
// fix, the sites that compare content height against the viewport disagreed
// about whether that row existed: the Yoga measure and the render/wheel
// scroll clamps said no, EnsureCursorVisibleMultiline said yes. Net effect:
// pressing Enter on the last line left the caret below the box (auto-grow)
// or clamped exactly onto the clip edge (fixed height + scrolled), i.e.
// invisible until the next keystroke.

import { View, TextInput } from "magerie-react"
import {
    describe,
    test,
    expect,
    beforeEach,
    advanceFrames,
    mountTestHarness,
    getText,
    getTextInputElement,
} from "./framework"

const AUTOGROW_INITIAL = "line one"

function TrailingNewlineHarness() {
    return (
        <View testID="harness" style={{ flex: 1, backgroundColor: "#101018", padding: 20, gap: 16 }}>
            {/* Intrinsic height: grows with content */}
            <TextInput
                testID="autogrow-input"
                defaultValue={AUTOGROW_INITIAL}
                multiline
                onChangeText={() => {}}
                style={{
                    width: 220,
                    backgroundColor: "#202030",
                    paddingHorizontal: 8,
                    paddingVertical: 6,
                    fontSize: 13,
                }}
            />

            {/* Fixed height: content overflows, editor scrolls */}
            <TextInput
                testID="scroll-input"
                defaultValue={"l1\nl2\nl3\nl4\nl5\nl6"}
                multiline
                onChangeText={() => {}}
                style={{
                    width: 220,
                    height: 64,
                    backgroundColor: "#202030",
                    paddingHorizontal: 8,
                    paddingVertical: 6,
                    fontSize: 13,
                    cursorColor: "#ff00ff",
                }}
            />
        </View>
    )
}

function ensureMounted() {
    mountTestHarness(<TrailingNewlineHarness />)
    advanceFrames(2)
}

describe("TextInput multiline - trailing newline virtual line", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("Enter at the end grows an intrinsic-height input immediately", () => {
        magerie.setFocusByTestId("autogrow-input")
        magerie.flushLayout()
        advanceFrames(1)

        const elem = getTextInputElement("autogrow-input")
        const h1 = elem.getScreenRect().height

        elem.setCursorPosition(AUTOGROW_INITIAL.length)
        elem.insertTextAtCursor("\n")
        magerie.flushLayout()
        advanceFrames(1)

        // The caret's empty row must be reserved as soon as Enter is pressed,
        // not when the first character lands on the new line.
        const h2 = elem.getScreenRect().height
        expect(h2).toBeGreaterThan(h1 + 6)

        // Typing the first character on the new line must not change the
        // height again — the row was already reserved (no visual jump).
        elem.insertTextAtCursor("x")
        magerie.flushLayout()
        advanceFrames(1)
        const h3 = elem.getScreenRect().height
        expect(Math.abs(h3 - h2)).toBeLessThan(1.5)
    })

    test("caret stays visible after Enter on the last line of a scrolled editor", () => {
        magerie.setFocusByTestId("scroll-input")
        magerie.flushLayout()
        advanceFrames(1)

        const elem = getTextInputElement("scroll-input")
        elem.setCursorPosition(elem.getText().length)
        elem.insertTextAtCursor("\n") // runs EnsureCursorVisibleMultiline
        magerie.flushLayout()
        // Re-set the cursor at the same spot to reset the blink phase so the
        // caret is guaranteed drawn on the next frame.
        elem.setCursorPosition(elem.getText().length)
        magerie.forceRender()

        // The caret sits at column 0 of the trailing empty line, which after
        // the clamp fix is the bottom-most visible row. Scan a short strip at
        // the left text edge (paddingHorizontal = 8, caret is 1.5px wide) in
        // the lower half of the input for a magenta caret pixel. Before the
        // fix the render clamp pulled the scroll back one row and the caret
        // landed exactly on the clip edge — no magenta anywhere.
        const rect = elem.getScreenRect()
        let found = false
        const samples: string[] = []
        for (const dx of [8, 9]) {
            const x = Math.round(rect.x + dx)
            for (let y = Math.round(rect.y + rect.height / 2); y < rect.y + rect.height - 2; y++) {
                const px = magerie.readPixel(x, y)
                if (px && px.r > 200 && px.g < 80 && px.b > 200) {
                    found = true
                    break
                }
                if (samples.length < 40) {
                    samples.push(`(${x},${y})=${px ? `${px.r},${px.g},${px.b}` : "null"}`)
                }
            }
            if (found) break
        }
        if (!found) {
            throw new Error(
                `caret pixel not found; rect=${JSON.stringify(rect)} samples: ${samples.join(" ")}`
            )
        }
        expect(found).toBe(true)
    })
})
