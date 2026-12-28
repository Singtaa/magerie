// #582 - toBeVisible()'s clip check must distinguish an ancestor that ACTUALLY
// clips from one that merely does not contain the element.
//
// It used to assume any non-containing ancestor clipped, because the element
// snapshot carried no overflow information. `overflow: "visible"` is the
// default, and below-node chrome (title pills, timeline inspectors, the
// material light panel) deliberately hangs outside its positioned parent - so
// every one of those reported "clipped by ancestor" while being plainly on
// screen and hit-testable.

import React from "react"
import { describe, test, expect, mountTestHarness, expectElement, getVisibility } from "./framework"
import { View, Text } from "../src/components"

/** A child positioned entirely BELOW its parent's box, the way a node's title
 *  pill and its panels sit below the node body. */
function harness(overflow: "hidden" | "visible") {
    return (
        <View testID="root" style={{ flex: 1, backgroundColor: "#101010" }}>
            <View
                testID="parent"
                style={{
                    position: "absolute", top: 40, left: 40, width: 120, height: 80,
                    backgroundColor: "#303030",
                    overflow,
                }}
            >
                <View
                    testID="below"
                    style={{
                        position: "absolute", top: 100, left: 0, width: 120, height: 40,
                        backgroundColor: "#c04040",
                    }}
                >
                    <Text style={{ color: "#ffffff" }}>panel</Text>
                </View>
            </View>
        </View>
    )
}

describe("visibility clip detection (#582)", () => {
    test("a non-clipping ancestor does NOT hide a child that hangs outside it", () => {
        mountTestHarness(harness("visible"))
        const v = getVisibility("below")
        expect(v.isClipped).toBe(false)
        expectElement("below").toBeVisible()
    })

    test("a clipping ancestor DOES hide a child that hangs outside it", () => {
        // The discrimination. If this passes only because the check was
        // disabled wholesale, the previous test is meaningless.
        mountTestHarness(harness("hidden"))
        const v = getVisibility("below")
        expect(v.isClipped).toBe(true)
        expect(v.reasons.some(r => r.includes("clipped by ancestor"))).toBe(true)
    })

    test("a clipping ancestor leaves a child INSIDE its box alone", () => {
        mountTestHarness(
            <View testID="root" style={{ flex: 1, backgroundColor: "#101010" }}>
                <View testID="parent" style={{
                    position: "absolute", top: 40, left: 40, width: 120, height: 80,
                    backgroundColor: "#303030", overflow: "hidden",
                }}>
                    <View testID="inside" style={{
                        position: "absolute", top: 10, left: 10, width: 40, height: 20,
                        backgroundColor: "#40c040",
                    }} />
                </View>
            </View>
        )
        expect(getVisibility("inside").isClipped).toBe(false)
        expectElement("inside").toBeVisible()
    })
})
