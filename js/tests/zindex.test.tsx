// zIndex — paint + hit-test stacking among siblings (#314).
//
// The native engine sorts each parent's children into a stable paint-order
// view (lowest zIndex first, ties keep document order); the render loop
// iterates it forward and hit-testing iterates it in reverse, so the
// topmost-painted sibling always wins the click. Layout (Yoga) ignores
// zIndex entirely.
//
// Checks:
//   1. Default (no zIndex): document order paints, later sibling on top.
//   2. zIndex flips paint order: earlier sibling with zIndex 1 covers a
//      later sibling, verified by readPixel.
//   3. Hit-testing follows paint order: the zIndex-raised sibling receives
//      the click even though it's earlier in document order.
//   4. Dynamic change: flipping zIndex via setState restacks immediately.
//   5. Zero-size pass-through wrapper (the node-graph slot shape): zIndex on
//      the wrapper raises ALL its children as a group, and clicks pass
//      through to wrapper children (pointerEvents box-none).

import React, { useState } from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    advanceFrames,
    flushAll,
    click,
} from "./framework"
import { View, Text, Pressable } from "../src/components"

const RED = { r: 230, g: 30, b: 30 }
const BLUE = { r: 30, g: 30, b: 230 }

function renderAndRead(x: number, y: number): { r: number; g: number; b: number; a: number } {
    advanceFrames(2)
    magerie.flushLayout()
    magerie.forceRender()
    return magerie.readPixel(x, y)
}

function expectClose(actual: number, expected: number) {
    expect(Math.abs(actual - expected) <= 48).toBe(true)
}

function Overlap({ redZ, blueZ }: { redZ?: number; blueZ?: number }) {
    // Red is FIRST in document order, blue second. Both overlap at 75,75.
    return (
        <View style={{ position: "absolute", left: 0, top: 0, width: 200, height: 200, backgroundColor: "#000000" }}>
            <View
                testID="red"
                style={{ position: "absolute", left: 25, top: 25, width: 100, height: 100, backgroundColor: "#e61e1e", zIndex: redZ }}
            />
            <View
                testID="blue"
                style={{ position: "absolute", left: 50, top: 50, width: 100, height: 100, backgroundColor: "#1e1ee6", zIndex: blueZ }}
            />
        </View>
    )
}

describe("zIndex — paint order", () => {
    test("without zIndex, later sibling paints on top (document order)", () => {
        mountTestHarness(<Overlap />)
        const px = renderAndRead(75, 75)
        expectClose(px.r, BLUE.r)
        expectClose(px.b, BLUE.b)
    })

    test("zIndex raises an earlier sibling above a later one", () => {
        mountTestHarness(<Overlap redZ={1} />)
        const px = renderAndRead(75, 75)
        expectClose(px.r, RED.r)
        expectClose(px.b, RED.b)
    })

    test("equal zIndex keeps document order (stable ties)", () => {
        mountTestHarness(<Overlap redZ={3} blueZ={3} />)
        const px = renderAndRead(75, 75)
        expectClose(px.r, BLUE.r)
        expectClose(px.b, BLUE.b)
    })

    test("dynamic zIndex change restacks immediately", () => {
        function Dynamic() {
            const [raised, setRaised] = useState(false)
            return (
                <>
                    <Overlap redZ={raised ? 5 : 0} />
                    <Pressable testID="raise" onPress={() => setRaised(true)}
                        style={{ position: "absolute", left: 0, top: 250, width: 60, height: 30 }}>
                        <Text>raise</Text>
                    </Pressable>
                </>
            )
        }
        mountTestHarness(<Dynamic />)
        let px = renderAndRead(75, 75)
        expectClose(px.b, BLUE.b)

        click("raise")
        flushAll()
        px = renderAndRead(75, 75)
        expectClose(px.r, RED.r)
    })
})

describe("zIndex — hit-testing", () => {
    function HitOverlap({ firstZ }: { firstZ?: number }) {
        // Two overlapping Views; "hit-first" is earlier in document order.
        // No children, so hitTestAt returns the view's own testID.
        return (
            <View style={{ position: "absolute", left: 0, top: 0, width: 200, height: 200 }}>
                <View
                    testID="hit-first"
                    style={{ position: "absolute", left: 25, top: 25, width: 100, height: 100, backgroundColor: "#e61e1e", zIndex: firstZ }}
                />
                <View
                    testID="hit-second"
                    style={{ position: "absolute", left: 50, top: 50, width: 100, height: 100, backgroundColor: "#1e1ee6" }}
                />
            </View>
        )
    }

    test("without zIndex, later sibling wins the overlapping click", () => {
        mountTestHarness(<HitOverlap />)
        flushAll()
        expect(magerie.hitTestAt(75, 75)).toBe("hit-second")
    })

    test("zIndex-raised earlier sibling wins the overlapping click", () => {
        mountTestHarness(<HitOverlap firstZ={2} />)
        flushAll()
        expect(magerie.hitTestAt(75, 75)).toBe("hit-first")
    })
})

describe("zIndex — zero-size pass-through wrapper (slot shape)", () => {
    function WrappedGroups({ groupAZ }: { groupAZ?: number }) {
        // Mirrors the node-graph slot wrapper: zero-size absolute wrapper,
        // pointerEvents box-none, zIndex on the wrapper raises its whole
        // group. Group A is earlier in document order.
        return (
            <View style={{ position: "absolute", left: 0, top: 0, width: 200, height: 200, backgroundColor: "#000000" }}>
                <View style={{ position: "absolute", left: 0, top: 0, width: 0, height: 0, pointerEvents: "box-none", zIndex: groupAZ }}>
                    <View
                        testID="group-a-body"
                        style={{ position: "absolute", left: 25, top: 25, width: 100, height: 100, backgroundColor: "#e61e1e" }}
                    />
                </View>
                <View style={{ position: "absolute", left: 0, top: 0, width: 0, height: 0, pointerEvents: "box-none" }}>
                    <View
                        testID="group-b-body"
                        style={{ position: "absolute", left: 50, top: 50, width: 100, height: 100, backgroundColor: "#1e1ee6" }}
                    />
                </View>
            </View>
        )
    }

    test("clicks pass through zero-size wrappers to children", () => {
        mountTestHarness(<WrappedGroups />)
        flushAll()
        expect(magerie.hitTestAt(35, 35)).toBe("group-a-body")
    })

    test("zIndex on the wrapper raises the whole group: paint + hit", () => {
        mountTestHarness(<WrappedGroups groupAZ={4} />)
        flushAll()
        const px = renderAndRead(75, 75)
        expectClose(px.r, RED.r)
        expect(magerie.hitTestAt(75, 75)).toBe("group-a-body")
    })

    test("without wrapper zIndex, later group stays on top", () => {
        mountTestHarness(<WrappedGroups />)
        flushAll()
        const px = renderAndRead(75, 75)
        expectClose(px.b, BLUE.b)
    })
})
