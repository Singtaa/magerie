// BodyText — Text for wrapping prose, defaults textBoxTrim to "none".
//
// The default cap-trim Text box reserves only capHeight per line; BodyText
// reserves the full glyph box (symPad above the cap, descent below the
// baseline) so a wrapped final line's descender stays inside the box instead
// of spilling onto whatever sits below. These tests pin that contract via the
// layout box height (cap-trim is shorter; the override restores it) and that
// all Text props pass through. The end-to-end ink-overflow behavior is covered
// by tooltip-description-wrap.test.tsx.

import React from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    getElement,
    advanceFrames,
    getText,
} from "./framework"
import { View, Text, BodyText } from "../src/magerie-react"

describe("BodyText", () => {
    test("reserves a taller box than default cap-trim Text (textBoxTrim none)", () => {
        mountTestHarness(
            <View testID="root">
                <Text testID="captrim" style={{ fontSize: 17 }}>Apply</Text>
                <BodyText testID="body" style={{ fontSize: 17 }}>Apply</BodyText>
            </View>
        )
        advanceFrames(2)
        const cap = getElement("captrim").getScreenRect()
        const body = getElement("body").getScreenRect()
        // textBoxTrim "none" reserves symPad above the cap and the descent below
        // the baseline, so the box is taller than the cap-trimmed default.
        expect(body.height).toBeGreaterThan(cap.height + 3)
    })

    test("caller style can override the baked-in trim back to cap", () => {
        mountTestHarness(
            <View testID="root">
                <Text testID="captrim" style={{ fontSize: 17 }}>Apply</Text>
                <BodyText testID="override" style={{ fontSize: 17, textBoxTrim: "cap" }}>Apply</BodyText>
            </View>
        )
        advanceFrames(2)
        const cap = getElement("captrim").getScreenRect()
        const override = getElement("override").getScreenRect()
        // Explicit textBoxTrim in style wins, collapsing back to the cap box.
        expect(Math.abs(override.height - cap.height)).toBeLessThanOrEqual(1)
    })

    test("forwards children and testID through to the underlying Text", () => {
        mountTestHarness(
            <View testID="root">
                <BodyText testID="body">Hello prose</BodyText>
            </View>
        )
        advanceFrames(2)
        expect(getText("body")).toBe("Hello prose")
    })
})
