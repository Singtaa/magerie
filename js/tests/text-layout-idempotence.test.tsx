// Layout must be a FIXED POINT: re-laying out a subtree that did not change
// has to leave it exactly where it was.
//
// Yoga's pixel-grid rounding pass (src/core/layout/yoga/algorithm/PixelGrid.cpp)
// reads each node's position from the layout it then overwrites, and it re-runs
// on EVERY CalculateLayout. Positions are the exposed half: unlike dimensions
// (which `calculateLayoutInternal` refreshes from `measuredDimensions` on every
// performLayout pass), a position written by the rounding pass survives into the
// next pass whenever the flex algorithm serves that subtree from its layout
// cache. So the rounding write is re-entrant, and it must be a fixed point.
//
// It wasn't. Text position rounded with forceFloor while its parent rounded to
// nearest, so a Text under a parent at a fractional absolute got
// floor(childAbs) - round(parentAbs) — strictly below its true local. The next
// pass started from the lowered value and floored again, and the node walked one
// pixel per layout, forever. Users saw UI text "fly off": typing in the Settings
// email field walked the neighbouring "Send link" label straight out of its own
// button, and dragging a selected vector object did the same to its style bar.
//
// THE CACHED SIBLING IS LOAD-BEARING. A re-render that dirties the whole tree
// recomputes every position from scratch and hides this completely (fixtures
// that bump root state pass even against the broken engine). Each test here
// re-renders a SIBLING of the thing it measures, which is what leaves the
// measured subtree cached — exactly what typing next to a button does.

import React, { useState } from "react"
import {
    describe, test, expect, mountTestHarness, advanceFrames,
    getRect, getText, type as typeText,
} from "./framework"
import { View, Text, TextInput } from "magerie-react"
import { withAppProviders } from "./framework/providers"
import { Button } from "../src/components"

/** Rect as a stable string, so a failure names the edge that moved. */
function snap(testID: string): string {
    const r = getRect(testID)
    return `${r.x},${r.y},${r.width},${r.height}`
}

/**
 * Topmost framebuffer row carrying the Button's white label ink, scanned over a
 * band well outside the button so ESCAPED ink is still found. Read from pixels
 * rather than a rect because Button's label has no testID (adding one changes
 * auditLayout coverage app-wide), and because the symptom users reported was a
 * paint position, which is what this measures.
 */
function labelInkTop(buttonTestID: string): number {
    const r = getRect(buttonTestID)
    magerie.forceRender()
    for (let y = Math.round(r.y) - 25; y < Math.round(r.y + r.height) + 25; y++) {
        for (let x = Math.round(r.x); x < Math.round(r.x + r.width); x++) {
            const p = magerie.readPixel(x, y)
            if (p && p.r > 230 && p.g > 230 && p.b > 230) return y
        }
    }
    return -1
}

/**
 * The Settings sign-in row, reduced to its layout essentials: a 32px input
 * beside a 27px Button in an `alignItems: "center"` row, which lands the
 * Button — and therefore the Text inside it — on a half-pixel absolute y.
 */
function SignInRow({ trailing }: { trailing?: React.ReactNode }) {
    const [v, setV] = useState("")
    return (
        <View testID="ir-root" style={{ width: 700, height: 300, padding: 20 }}>
            <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
                <TextInput
                    testID="ir-input"
                    value={v}
                    onChangeText={setV}
                    style={{ width: 260, height: 32, fontSize: 15, paddingVertical: 4, paddingHorizontal: 8 }}
                />
                <Button testID="ir-btn" label="Send link" intent="primary" size="md" onPress={() => {}} />
            </View>
            {trailing}
            <Text testID="ir-echo" style={{ position: "absolute", left: -9999, top: -9999 }}>{v}</Text>
        </View>
    )
}

function typeChars(text: string): void {
    for (const ch of text) {
        typeText("ir-input", ch)
        advanceFrames(1)
    }
}

describe("layout idempotence - a cached subtree must not drift", () => {
    test("typing beside a Button does not move the Button's label", () => {
        mountTestHarness(withAppProviders(<SignInRow />))
        advanceFrames(3)

        const btn0 = snap("ir-btn")
        const ink0 = labelInkTop("ir-btn")
        expect(ink0).toBeGreaterThan(0)   // the label is actually painted

        typeChars("artist@example.org")

        expect(getText("ir-echo")).toBe("artist@example.org")
        expect(snap("ir-btn")).toBe(btn0)
        // Pre-fix this walked 1px per keystroke: 16 chars -> 16px, which put
        // the label completely outside its own button.
        expect(labelInkTop("ir-btn")).toBe(ink0)
    })

    test("the label is still inside its button after typing", () => {
        mountTestHarness(withAppProviders(<SignInRow />))
        advanceFrames(3)
        typeChars("artist@example.org")

        // Containment, not just stability — a fixed point in the wrong place
        // would satisfy the test above.
        const btn = getRect("ir-btn")
        const ink = labelInkTop("ir-btn")
        expect(ink).toBeGreaterThanOrEqual(btn.y)
        expect(ink).toBeLessThanOrEqual(btn.y + btn.height)
    })

    test("a Text under a fractionally-offset ancestor does not drift", () => {
        mountTestHarness(withAppProviders(
            <SignInRow
                trailing={
                    // Half-pixel offsets forced directly, so this fixture keeps
                    // testing the rounding path even if Button metrics change.
                    <View style={{ position: "absolute", left: 40.5, top: 120.5, width: 220 }}>
                        <View style={{ paddingTop: 3.5, paddingLeft: 7.25, width: 200 }}>
                            <Text testID="ir-deep" style={{ fontSize: 13 }}>Nested label</Text>
                        </View>
                    </View>
                }
            />,
        ))
        advanceFrames(3)

        const deep0 = snap("ir-deep")
        typeChars("abcdefghijklmnop")
        expect(snap("ir-deep")).toBe(deep0)
    })
})
