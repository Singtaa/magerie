// The element snapshot sees what paints (#922 M20): a box's fill, border and
// corner radius, a text's colour, the order elements paint in, and hover and
// pressed state; and diffFrames reports a change to any of them. Before, a
// snapshot (and so captureAndDiff, explore's act() and the frame debugger)
// was blind to a colour or a hover that changed nothing else.

import React, { useState } from "react"
import { View, Text, Pressable } from "magerie-react"
import { describe, test, expect, mountTestHarness, flushAll, click, hover } from "./framework"
import { captureFrame, diffFrames } from "../src/frame-debugger"
import type { ElementSnapshot } from "../src/frame-debugger"

function search(tree: ElementSnapshot, testId: string): ElementSnapshot | null {
    if (tree.testId === testId) return tree
    for (const child of tree.children) {
        const found = search(child, testId)
        if (found) return found
    }
    return null
}

function find(tree: ElementSnapshot, testId: string): ElementSnapshot {
    const found = search(tree, testId)
    if (!found) throw new Error(`no "${testId}" in the snapshot`)
    return found
}

function snap(testId: string): ElementSnapshot {
    flushAll()
    return find(magerie.snapshotElementTree()!, testId)
}

describe("element snapshot style (#922 M20)", () => {
    test("a box carries its fill, border and corner radius", () => {
        mountTestHarness(
            <View testID="m20-box" style={{ width: 60, height: 40, backgroundColor: "#336699", borderWidth: 2, borderColor: "#ff0000", borderRadius: 6 }} />
        )
        expect(snap("m20-box").style).toEqual({ bg: "#336699ff", border: { width: 2, color: "#ff0000ff" }, radius: 6 })
    })

    test("a plain box says so: no fill, no border, square", () => {
        mountTestHarness(<View testID="m20-plain" style={{ width: 60, height: 40 }} />)
        expect(snap("m20-plain").style).toEqual({ bg: "#00000000", border: null, radius: 0 })
    })

    test("a text carries its colour", () => {
        mountTestHarness(<Text testID="m20-label" style={{ color: "#80ff40" }}>Label</Text>)
        expect(snap("m20-label").style).toEqual({ fg: "#80ff40ff" })
    })

    test("paintIndex follows zIndex, not document order", () => {
        mountTestHarness(
            <View testID="m20-row" style={{ width: 200, height: 40, flexDirection: "row" }}>
                <View testID="m20-first" style={{ width: 50, height: 40 }} />
                <View testID="m20-under" style={{ width: 50, height: 40, zIndex: -1 }} />
                <View testID="m20-last" style={{ width: 50, height: 40 }} />
            </View>
        )
        const index = (id: string) => snap(id).paintIndex!
        expect(index("m20-row")).toBeLessThan(index("m20-under"))
        expect(index("m20-under")).toBeLessThan(index("m20-first"))
        expect(index("m20-first")).toBeLessThan(index("m20-last"))
    })
})

function Swatch() {
    const [on, setOn] = useState(false)
    return (
        <View testID="m20-root" style={{ padding: 20 }}>
            <Pressable testID="m20-swatch" onPress={() => setOn(v => !v)}
                style={({ hovered }: { hovered: boolean }) => ({
                    width: 80, height: 40,
                    backgroundColor: on ? "#20c040" : "#202020",
                    borderWidth: hovered ? 2 : 0, borderColor: "#ffffff",
                })}>
                <View style={{ flex: 1 }} />
            </Pressable>
        </View>
    )
}

describe("diffFrames sees colour and hover (#922 M20)", () => {
    test("a fill that changes and nothing else is a change", () => {
        mountTestHarness(<Swatch />)
        flushAll()
        const before = captureFrame()
        click("m20-swatch")
        flushAll()
        const after = captureFrame()
        const changes = diffFrames(before, after).changed.filter(c => c.testId === "m20-swatch")
        const bg = changes.find(c => c.property === "style.bg")
        expect(bg?.from).toBe("#202020ff")
        expect(bg?.to).toBe("#20c040ff")
    })

    test("hovering is a change, and its border with it", () => {
        mountTestHarness(<Swatch />)
        flushAll()
        const before = captureFrame()
        expect(find(before.tree, "m20-swatch").hovered).toBe(false)
        hover("m20-swatch")
        flushAll()
        const after = captureFrame()
        expect(find(after.tree, "m20-swatch").hovered).toBe(true)
        const props = diffFrames(before, after).changed.filter(c => c.testId === "m20-swatch").map(c => c.property)
        expect(props.includes("hovered")).toBe(true)
        expect(props.includes("style.border")).toBe(true)
    })
})

function Stack({ raised, extra }: { raised: boolean; extra?: boolean }) {
    return (
        <View testID="m20-stack" style={{ width: 200, height: 60 }}>
            {extra ? <View testID="m20-extra" style={{ width: 10, height: 10 }} /> : null}
            <View testID="m20-a" style={{ position: "absolute", width: 40, height: 40, zIndex: raised ? 1 : 0 }} />
            <View testID="m20-b" style={{ position: "absolute", width: 40, height: 40 }} />
        </View>
    )
}

describe("diffFrames sees paint order (#922 M20)", () => {
    const orderChanges = (raised: boolean, extra: boolean) => {
        mountTestHarness(<Stack raised={false} />)
        flushAll()
        const before = captureFrame()
        mountTestHarness(<Stack raised={raised} extra={extra} />)
        flushAll()
        const after = captureFrame()
        return diffFrames(before, after).changed.filter(c => c.property === "paintOrder")
    }

    test("raising an element over its sibling is a change for both", () => {
        const changes = orderChanges(true, false)
        expect(changes.map(c => c.testId).sort()).toEqual(["m20-a", "m20-b"])
        const a = changes.find(c => c.testId === "m20-a")!
        const b = changes.find(c => c.testId === "m20-b")!
        expect(a.from as number).toBeLessThan(b.from as number)
        expect(a.to as number).toBeGreaterThan(b.to as number)
    })

    test("an element mounting earlier in the tree reorders nothing", () => {
        // Liveness: the extra element really does mount (and so shifts every raw paintIndex after it).
        mountTestHarness(<Stack raised={false} extra />)
        expect(snap("m20-extra").paintIndex).toBeLessThan(snap("m20-a").paintIndex!)
        expect(orderChanges(false, true)).toHaveLength(0)
    })
})
