// Transform Hit Test
// Tests that hover and click events correctly hit-test transformed elements
// (translated, rotated, scaled, and combinations)

import { useState } from "react"
import { View, Text, Pressable } from "magerie-react"
import {
    describe,
    test,
    expect,
    beforeEach,
    advanceFrames,
    getRect,
    mountTestHarness,
    click,
    hover,
    getText,
    pointerSequence,
} from "./framework"

// Test Harness

function HitBox({ testID, transform }: { testID: string; transform?: any[] }) {
    const [hovered, setHovered] = useState(false)
    const [clicks, setClicks] = useState(0)

    // Use a tall spacer between the Pressable and status text to avoid
    // z-order overlap when the Pressable is translated/scaled/rotated.
    // The spacer ensures the text elements (which are later in the children
    // array and thus higher in z-order) don't visually overlap the Pressable.
    return (
        <View style={{ width: 120, height: 140 }}>
            <Pressable
                testID={testID}
                onPress={() => setClicks(c => c + 1)}
                onPointerEnter={() => setHovered(true)}
                onPointerLeave={() => setHovered(false)}
                style={{
                    width: 60,
                    height: 60,
                    backgroundColor: hovered ? "#22c55e" : "#3b82f6",
                    transform,
                }}
            />
            <View style={{ height: 60, pointerEvents: "none" }} />
            <Text testID={`${testID}-hovered`} style={{ color: "#fff", fontSize: 8, pointerEvents: "none" }}>
                {hovered ? "yes" : "no"}
            </Text>
            <Text testID={`${testID}-clicks`} style={{ color: "#fff", fontSize: 8, pointerEvents: "none" }}>
                {clicks.toString()}
            </Text>
        </View>
    )
}

function TransformHitTestHarness() {
    return (
        <View testID="harness" style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 20, gap: 4 }}>
            <View style={{ flexDirection: "row", gap: 10, flexWrap: "wrap" }}>
                <HitBox testID="none" />
                <HitBox testID="tx" transform={[{ translateX: 30 }]} />
                <HitBox testID="ty" transform={[{ translateY: 30 }]} />
                <HitBox testID="scale-up" transform={[{ scale: 1.5 }]} />
                <HitBox testID="scale-down" transform={[{ scale: 0.5 }]} />
                <HitBox testID="rotate" transform={[{ rotate: "45deg" }]} />
                <HitBox testID="tx-rotate" transform={[{ translateX: 20 }, { rotate: "30deg" }]} />
                <HitBox testID="scale-rotate" transform={[{ scale: 0.8 }, { rotate: "45deg" }]} />
                <HitBox testID="all" transform={[{ translateX: 15 }, { scale: 1.2 }, { rotate: "25deg" }]} />
            </View>
        </View>
    )
}

// Mount

function ensureMounted() {
    mountTestHarness(<TransformHitTestHarness />)
    advanceFrames(2)
}

// Helpers

function getClicks(testID: string): number {
    return parseInt(getText(`${testID}-clicks`) ?? "0", 10)
}

function isHovered(testID: string): boolean {
    return getText(`${testID}-hovered`) === "yes"
}

// Tests: Click on transformed elements

describe("Transform Hit Test - Click", () => {
    beforeEach(() => ensureMounted())

    test("baseline: no transform click works", () => {
        const before = getClicks("none")
        click("none")
        expect(getClicks("none")).toBe(before + 1)
    })

    test("translateX click works", () => {
        const before = getClicks("tx")
        click("tx")
        expect(getClicks("tx")).toBe(before + 1)
    })

    test("translateY click works", () => {
        const before = getClicks("ty")
        const rect = getRect("ty")
        const noneRect = getRect("none")
        const result = click("ty")
        const after = getClicks("ty")
        if (after !== before + 1) {
            throw new Error(
                `translateY click failed. before=${before} after=${after} clickResult=${result} ` +
                `tyRect={x:${rect.x.toFixed(1)},y:${rect.y.toFixed(1)},w:${rect.width.toFixed(1)},h:${rect.height.toFixed(1)}} ` +
                `noneRect={x:${noneRect.x.toFixed(1)},y:${noneRect.y.toFixed(1)},w:${noneRect.width.toFixed(1)},h:${noneRect.height.toFixed(1)}}`
            )
        }
    })

    test("scale up click works", () => {
        const before = getClicks("scale-up")
        click("scale-up")
        expect(getClicks("scale-up")).toBe(before + 1)
    })

    test("scale down click works", () => {
        const before = getClicks("scale-down")
        click("scale-down")
        expect(getClicks("scale-down")).toBe(before + 1)
    })

    test("rotate click works", () => {
        const before = getClicks("rotate")
        click("rotate")
        expect(getClicks("rotate")).toBe(before + 1)
    })

    test("translate + rotate click works", () => {
        const before = getClicks("tx-rotate")
        click("tx-rotate")
        expect(getClicks("tx-rotate")).toBe(before + 1)
    })

    test("scale + rotate click works", () => {
        const before = getClicks("scale-rotate")
        click("scale-rotate")
        expect(getClicks("scale-rotate")).toBe(before + 1)
    })

    test("translate + scale + rotate click works", () => {
        const before = getClicks("all")
        click("all")
        expect(getClicks("all")).toBe(before + 1)
    })
})

// Tests: Hover on transformed elements

describe("Transform Hit Test - Hover", () => {
    beforeEach(() => ensureMounted())

    test("baseline: no transform hover works", () => {
        hover("none")
        expect(isHovered("none")).toBe(true)
    })

    test("translateX hover works", () => {
        hover("tx")
        expect(isHovered("tx")).toBe(true)
    })

    test("translateY hover works", () => {
        hover("ty")
        expect(isHovered("ty")).toBe(true)
    })

    test("scale up hover works", () => {
        hover("scale-up")
        expect(isHovered("scale-up")).toBe(true)
    })

    test("scale down hover works", () => {
        hover("scale-down")
        expect(isHovered("scale-down")).toBe(true)
    })

    test("rotate hover works", () => {
        hover("rotate")
        expect(isHovered("rotate")).toBe(true)
    })

    test("translate + rotate hover works", () => {
        hover("tx-rotate")
        expect(isHovered("tx-rotate")).toBe(true)
    })

    test("scale + rotate hover works", () => {
        hover("scale-rotate")
        expect(isHovered("scale-rotate")).toBe(true)
    })

    test("translate + scale + rotate hover works", () => {
        hover("all")
        expect(isHovered("all")).toBe(true)
    })
})

// Tests: Coordinate-based hit testing (inject pointer at screen coords)

describe("Transform Hit Test - Coordinate Click", () => {
    beforeEach(() => ensureMounted())

    test("click at center of translateX element registers", () => {
        const rect = getRect("tx")
        const before = getClicks("tx")
        magerie.injectClick(rect.x + rect.width / 2, rect.y + rect.height / 2)
        magerie.flushLayout()
        advanceFrames(1)
        expect(getClicks("tx")).toBe(before + 1)
    })

    test("click at center of scaled-up element registers", () => {
        const rect = getRect("scale-up")
        const before = getClicks("scale-up")
        magerie.injectClick(rect.x + rect.width / 2, rect.y + rect.height / 2)
        magerie.flushLayout()
        advanceFrames(1)
        expect(getClicks("scale-up")).toBe(before + 1)
    })

    test("click at center of rotated element registers", () => {
        const rect = getRect("rotate")
        const before = getClicks("rotate")
        magerie.injectClick(rect.x + rect.width / 2, rect.y + rect.height / 2)
        magerie.flushLayout()
        advanceFrames(1)
        expect(getClicks("rotate")).toBe(before + 1)
    })

    test("click at center of combined transform element registers", () => {
        const rect = getRect("all")
        const before = getClicks("all")
        magerie.injectClick(rect.x + rect.width / 2, rect.y + rect.height / 2)
        magerie.flushLayout()
        advanceFrames(1)
        expect(getClicks("all")).toBe(before + 1)
    })

    test("click at center of translateY element registers", () => {
        const rect = getRect("ty")
        const before = getClicks("ty")
        magerie.injectClick(rect.x + rect.width / 2, rect.y + rect.height / 2)
        magerie.flushLayout()
        advanceFrames(1)
        expect(getClicks("ty")).toBe(before + 1)
    })
})

// Tests: Coordinate-based hover

describe("Transform Hit Test - Coordinate Hover", () => {
    beforeEach(() => ensureMounted())

    test("hover at center of translateX element triggers enter", () => {
        const rect = getRect("tx")
        pointerSequence([{ type: "move", x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }], { flush: "layout" })
        advanceFrames(1)
        expect(isHovered("tx")).toBe(true)
    })

    test("hover at center of rotated element triggers enter", () => {
        const rect = getRect("rotate")
        pointerSequence([{ type: "move", x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }], { flush: "layout" })
        advanceFrames(1)
        expect(isHovered("rotate")).toBe(true)
    })

    test("hover at center of combined transform triggers enter", () => {
        const rect = getRect("all")
        pointerSequence([{ type: "move", x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }], { flush: "layout" })
        advanceFrames(1)
        expect(isHovered("all")).toBe(true)
    })

    test("hover away from element triggers leave", () => {
        hover("tx")
        expect(isHovered("tx")).toBe(true)

        pointerSequence([{ type: "move", x: 0, y: 0 }], { flush: "layout" })
        advanceFrames(1)
        expect(isHovered("tx")).toBe(false)
    })
})
