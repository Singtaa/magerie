// Text vs TextInput vertical alignment inside a flex row.
//
// Both elements now use cap-height optical centering (see
// `src/core/elements/TextInputElement.cpp` — `textY = rect.y +
// (rect.height - capHeight)/2 - capTrimOffset`; and TextElement's default
// `textBoxTrim = true` which trims the element rect down to capHeight and
// offsets the draw origin to land the cap top at rect.y). Under that model:
//
//     cap_center = rect.y + rect.height / 2   (true for BOTH elements)
//
// So cap centers align as long as the element RECT CENTERS align — which
// alignItems:"center" guarantees automatically, regardless of the rects'
// individual heights.
//
// Forcing `textBoxTrim: "none"` on the Text (which we used to do) aligned
// the RECT tops/bottoms but put the cap center ~1–2px ABOVE the rect center
// for Latin text — visually, "username:" floated above the input text. The
// chat input bar had this regression several times. These tests pin the
// correct invariant: cap centers (≈ rect centers) align.
//
// Limitation: the test harness exposes `getRect`, not glyph metrics. We
// verify cap-center alignment via (rect.y + rect.height/2), which is only
// valid because both elements' cap centers coincide with their rect centers.
// If that coincidence ever changes (either side tweaks its vertical
// centering math), this assertion stops proving what its name says.

import React from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    getRect,
} from "./framework"
import { View, Text, TextInput } from "magerie-react"

function rectCenterY(testID: string): number {
    const r = getRect(testID)
    return r.y + r.height / 2
}

describe("Text vs TextInput alignment", () => {
    test("rect heights differ (Text cap-trims, TextInput keeps full glyph height)", () => {
        mountTestHarness(
            <View
                testID="row"
                style={{
                    position: "absolute",
                    left: 0,
                    top: 100,
                    width: 500,
                    height: 34,
                    flexDirection: "row",
                    alignItems: "center",
                    paddingHorizontal: 10,
                }}
            >
                <Text testID="text" style={{ fontSize: 16, marginRight: 6 }}>dev:</Text>
                <TextInput
                    testID="input"
                    value=""
                    placeholder="Say something..."
                    onChangeText={() => {}}
                    style={{
                        flex: 1,
                        fontSize: 16,
                        paddingHorizontal: 0,
                        paddingVertical: 0,
                    }}
                />
            </View>
        )

        // Default Text trims the rect to capHeight; TextInput's rect is
        // ascent + descent. So the TextInput rect is taller. This is
        // EXPECTED and not a bug — the cap centers still align because
        // alignItems:center centers each rect in the row.
        expect(getRect("input").height).toBeGreaterThan(getRect("text").height)
    })

    test("cap centers align at the row midline (default Text + TextInput)", () => {
        mountTestHarness(
            <View
                testID="row"
                style={{
                    position: "absolute",
                    left: 0,
                    top: 100,
                    width: 500,
                    height: 34,
                    flexDirection: "row",
                    alignItems: "center",
                    paddingHorizontal: 10,
                }}
            >
                <Text testID="text" style={{ fontSize: 16, marginRight: 6 }}>dev:</Text>
                <TextInput
                    testID="input"
                    value=""
                    placeholder="Say something..."
                    onChangeText={() => {}}
                    style={{
                        flex: 1,
                        fontSize: 16,
                        paddingHorizontal: 0,
                        paddingVertical: 0,
                    }}
                />
            </View>
        )

        // Cap center coincides with rect center for both cap-trimmed Text
        // and TextInput. alignItems:center aligns rect centers at the row
        // midline → cap centers align.
        // Tolerance allows up to a half-pixel diff in either direction:
        // DirectWrite's cap-trimmed Text height rounds to the nearest int
        // separately from TextInput's ascent+descent height, so on
        // odd-vs-even parities the center can land 0.5px apart. The cap
        // centers are still visually aligned at the user's eye.
        expect(Math.abs(rectCenterY("text") - rectCenterY("input"))).toBeLessThanOrEqual(0.5)
    })

    test("chat-input-bar replica: username label's cap center aligns with input's cap center", () => {
        mountTestHarness(
            <View
                testID="row"
                style={{
                    position: "absolute",
                    left: 0,
                    top: 100,
                    width: 520,
                    height: 34,
                    flexDirection: "row",
                    alignItems: "center",
                    paddingHorizontal: 10,
                    backgroundColor: "rgba(0, 0, 0, 0.3)",
                    borderRadius: 6,
                }}
            >
                <Text
                    testID="text"
                    style={{
                        fontSize: 16,
                        color: "#a0a0a0",
                        marginRight: 6,
                        textShadow: { offsetX: 1, offsetY: 1, blurRadius: 0, color: "#000000" },
                        // Intentionally NO textBoxTrim override — default
                        // cap-trim matches TextInput's cap-height centering.
                    }}
                >
                    dev:
                </Text>
                <TextInput
                    testID="input"
                    value=""
                    placeholder="Say something..."
                    onChangeText={() => {}}
                    style={{
                        flex: 1,
                        fontSize: 16,
                        color: "#ffffff",
                        placeholderColor: "rgba(255, 255, 255, 0.25)",
                        backgroundColor: "transparent",
                        focusedBorderColor: "transparent",
                        paddingHorizontal: 0,
                        paddingVertical: 0,
                    }}
                />
            </View>
        )

        // Tolerance allows up to a half-pixel diff in either direction:
        // DirectWrite's cap-trimmed Text height rounds to the nearest int
        // separately from TextInput's ascent+descent height, so on
        // odd-vs-even parities the center can land 0.5px apart. The cap
        // centers are still visually aligned at the user's eye.
        expect(Math.abs(rectCenterY("text") - rectCenterY("input"))).toBeLessThanOrEqual(0.5)
    })
})
