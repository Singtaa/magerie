// Transform Tests
// Tests transform application, hit testing with transforms, and combined transforms

import { useState } from "react"
import { View, Text, Pressable } from "magerie-react"
import {
    describe,
    test,
    expect,
    beforeEach,
    advanceFrames,
    getElement,
    getRect,
    mountTestHarness,
    getText,
} from "./framework"

// Test Harness Component

interface TransformState {
    noTransformClicks: number
    translatedClicks: number
    scaledClicks: number
    rotatedClicks: number
    combinedClicks: number
}

function TransformTestHarness() {
    const [state, setState] = useState<TransformState>({
        noTransformClicks: 0,
        translatedClicks: 0,
        scaledClicks: 0,
        rotatedClicks: 0,
        combinedClicks: 0,
    })

    return (
        <View testID="harness" style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 20, gap: 16 }}>
            {/* No transform (baseline) */}
            <Pressable
                testID="no-transform"
                onPress={() => setState(s => ({ ...s, noTransformClicks: s.noTransformClicks + 1 }))}
                style={{
                    width: 80,
                    height: 60,
                    backgroundColor: "#e94560",
                    borderRadius: 8,
                    justifyContent: "center",
                    alignItems: "center",
                }}
            >
                <Text style={{ color: "#fff", fontSize: 12 }}>None</Text>
            </Pressable>

            {/* Translated element */}
            <View style={{ height: 80 }}>
                <Pressable
                    testID="translated"
                    onPress={() => setState(s => ({ ...s, translatedClicks: s.translatedClicks + 1 }))}
                    style={{
                        width: 80,
                        height: 60,
                        backgroundColor: "#22c55e",
                        borderRadius: 8,
                        justifyContent: "center",
                        alignItems: "center",
                        transform: [{ translateX: 50 }, { translateY: 10 }],
                    }}
                >
                    <Text style={{ color: "#fff", fontSize: 12 }}>Translate</Text>
                </Pressable>
            </View>

            {/* Scaled element */}
            <View style={{ height: 80 }}>
                <Pressable
                    testID="scaled"
                    onPress={() => setState(s => ({ ...s, scaledClicks: s.scaledClicks + 1 }))}
                    style={{
                        width: 80,
                        height: 60,
                        backgroundColor: "#3b82f6",
                        borderRadius: 8,
                        justifyContent: "center",
                        alignItems: "center",
                        transform: [{ scale: 1.2 }],
                    }}
                >
                    <Text style={{ color: "#fff", fontSize: 12 }}>Scale</Text>
                </Pressable>
            </View>

            {/* Rotated element */}
            <View style={{ height: 80 }}>
                <Pressable
                    testID="rotated"
                    onPress={() => setState(s => ({ ...s, rotatedClicks: s.rotatedClicks + 1 }))}
                    style={{
                        width: 80,
                        height: 60,
                        backgroundColor: "#8b5cf6",
                        borderRadius: 8,
                        justifyContent: "center",
                        alignItems: "center",
                        transform: [{ rotate: "15deg" }],
                    }}
                >
                    <Text style={{ color: "#fff", fontSize: 12 }}>Rotate</Text>
                </Pressable>
            </View>

            {/* Combined transforms */}
            <View style={{ height: 100 }}>
                <Pressable
                    testID="combined"
                    onPress={() => setState(s => ({ ...s, combinedClicks: s.combinedClicks + 1 }))}
                    style={{
                        width: 80,
                        height: 60,
                        backgroundColor: "#ec4899",
                        borderRadius: 8,
                        justifyContent: "center",
                        alignItems: "center",
                        transform: [{ translateX: 30 }, { scale: 0.9 }, { rotate: "10deg" }],
                    }}
                >
                    <Text style={{ color: "#fff", fontSize: 12 }}>Combined</Text>
                </Pressable>
            </View>

            {/* State display */}
            <View style={{ gap: 4 }}>
                <Text testID="no-transform-clicks" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.noTransformClicks.toString()}
                </Text>
                <Text testID="translated-clicks" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.translatedClicks.toString()}
                </Text>
                <Text testID="scaled-clicks" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.scaledClicks.toString()}
                </Text>
                <Text testID="rotated-clicks" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.rotatedClicks.toString()}
                </Text>
                <Text testID="combined-clicks" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.combinedClicks.toString()}
                </Text>
            </View>
        </View>
    )
}

// Mount the test harness
function ensureMounted() {
    mountTestHarness(<TransformTestHarness />)
    advanceFrames(2)
}

// Tests

describe("Transforms - Basic Rendering", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("element without transform renders correctly", () => {
        const rect = getRect("no-transform")
        expect(rect.width).toBe(80)
        expect(rect.height).toBe(60)
    })

})

describe("Transforms - Hit Testing", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("non-transformed element is clickable", () => {
        const initialClicks = parseInt(getText("no-transform-clicks") ?? "0", 10)

        magerie.injectClickOnElement("no-transform")
        magerie.flushLayout()
        advanceFrames(1)

        const newClicks = parseInt(getText("no-transform-clicks") ?? "0", 10)
        expect(newClicks).toBe(initialClicks + 1)
    })

    test("translated element is clickable at transformed position", () => {
        const initialClicks = parseInt(getText("translated-clicks") ?? "0", 10)

        // Click on the translated element using testID (which should account for transform)
        magerie.injectClickOnElement("translated")
        magerie.flushLayout()
        advanceFrames(1)

        const newClicks = parseInt(getText("translated-clicks") ?? "0", 10)
        expect(newClicks).toBe(initialClicks + 1)
    })

    test("scaled element is clickable", () => {
        const initialClicks = parseInt(getText("scaled-clicks") ?? "0", 10)

        magerie.injectClickOnElement("scaled")
        magerie.flushLayout()
        advanceFrames(1)

        const newClicks = parseInt(getText("scaled-clicks") ?? "0", 10)
        expect(newClicks).toBe(initialClicks + 1)
    })

    test("rotated element is clickable", () => {
        const initialClicks = parseInt(getText("rotated-clicks") ?? "0", 10)

        magerie.injectClickOnElement("rotated")
        magerie.flushLayout()
        advanceFrames(1)

        const newClicks = parseInt(getText("rotated-clicks") ?? "0", 10)
        expect(newClicks).toBe(initialClicks + 1)
    })

    test("combined transform element is clickable", () => {
        const initialClicks = parseInt(getText("combined-clicks") ?? "0", 10)

        magerie.injectClickOnElement("combined")
        magerie.flushLayout()
        advanceFrames(1)

        const newClicks = parseInt(getText("combined-clicks") ?? "0", 10)
        expect(newClicks).toBe(initialClicks + 1)
    })
})

describe("Transforms - Screen Rect", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("translated element has offset screen position", () => {
        const baseRect = getRect("no-transform")
        const translatedRect = getRect("translated")
        // translateX: 50, so x should be offset from where it would be without transform
        expect(translatedRect.x).toBeGreaterThan(baseRect.x + 40)
    })

    test("scaled element has larger screen rect than layout size", () => {
        const rect = getRect("scaled")
        // scale: 1.2 applied to 80x60 element = 96x72 bounding box
        expect(rect.width).toBeGreaterThan(80)
        expect(rect.height).toBeGreaterThan(60)
    })

    test("combined transform element has offset x from translateX", () => {
        const baseRect = getRect("no-transform")
        const combinedRect = getRect("combined")
        // translateX: 30, so combined should be shifted right relative to baseline
        expect(combinedRect.x).toBeGreaterThan(baseRect.x + 20)
    })
})

describe("Transforms - Multiple Clicks", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("transformed elements handle multiple clicks", () => {
        const initialClicks = parseInt(getText("translated-clicks") ?? "0", 10)

        magerie.injectClickOnElement("translated")
        magerie.flushLayout()
        advanceFrames(1)

        magerie.injectClickOnElement("translated")
        magerie.flushLayout()
        advanceFrames(1)

        magerie.injectClickOnElement("translated")
        magerie.flushLayout()
        advanceFrames(1)

        const newClicks = parseInt(getText("translated-clicks") ?? "0", 10)
        expect(newClicks).toBe(initialClicks + 3)
    })
})

describe("getStyle API - Layout Properties", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("getStyle returns width", () => {
        const elem = getElement("no-transform")
        const width = elem.getStyle("width")
        expect(width).toBe(80)
    })

    test("getStyle returns height", () => {
        const elem = getElement("no-transform")
        const height = elem.getStyle("height")
        expect(height).toBe(60)
    })

    test("getStyle returns flexGrow", () => {
        const elem = getElement("harness")
        const flexGrow = elem.getStyle("flexGrow")
        // flex: 1 sets flexGrow to 1
        expect(flexGrow).toBe(1)
    })

    test("getStyle returns undefined for unknown property", () => {
        const elem = getElement("no-transform")
        const unknown = elem.getStyle("unknownProperty")
        expect(unknown).toBeUndefined()
    })
})

describe("getStyle API - Transform Properties", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("getStyle returns translateX", () => {
        const elem = getElement("translated")
        const tx = elem.getStyle("translateX")
        expect(tx).toBe(50)
    })

    test("getStyle returns translateY", () => {
        const elem = getElement("translated")
        const ty = elem.getStyle("translateY")
        expect(ty).toBe(10)
    })

    test("getStyle returns scaleX for scaled element", () => {
        const elem = getElement("scaled")
        const sx = elem.getStyle("scaleX")
        // Use toBeCloseTo for floating-point comparison
        expect(sx).toBeCloseTo(1.2, 1)
    })

    test("getStyle returns scaleY for scaled element", () => {
        const elem = getElement("scaled")
        const sy = elem.getStyle("scaleY")
        // Use toBeCloseTo for floating-point comparison
        expect(sy).toBeCloseTo(1.2, 1)
    })

    test("non-transformed element has default transform values", () => {
        const elem = getElement("no-transform")
        expect(elem.getStyle("translateX")).toBe(0)
        expect(elem.getStyle("translateY")).toBe(0)
        expect(elem.getStyle("scaleX")).toBe(1)
        expect(elem.getStyle("scaleY")).toBe(1)
        expect(elem.getStyle("rotation")).toBe(0)
    })
})

describe("getStyle API - Flex Properties", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("getStyle returns justifyContent", () => {
        const elem = getElement("no-transform")
        const jc = elem.getStyle("justifyContent")
        expect(jc).toBe("center")
    })

    test("getStyle returns alignItems", () => {
        const elem = getElement("no-transform")
        const ai = elem.getStyle("alignItems")
        expect(ai).toBe("center")
    })

    test("getStyle returns flexDirection", () => {
        const elem = getElement("harness")
        const fd = elem.getStyle("flexDirection")
        expect(fd).toBe("column")
    })
})

describe("getStyle API - Gap Properties", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("getStyle returns gap", () => {
        const elem = getElement("harness")
        const gap = elem.getStyle("gap")
        expect(gap).toBe(16)
    })
})
