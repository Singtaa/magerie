// Clipping Tests
// Tests overflow:hidden clipping and clip-aware hit testing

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
    getText,
} from "./framework"

// Test Harness Component

interface ClippingState {
    visibleClicks: number
    partialClicks: number
    hiddenClicks: number
    nestedClicks: number
    unclippedClicks: number
}

function ClippingTestHarness() {
    const [state, setState] = useState<ClippingState>({
        visibleClicks: 0,
        partialClicks: 0,
        hiddenClicks: 0,
        nestedClicks: 0,
        unclippedClicks: 0,
    })

    return (
        <View testID="harness" style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 20, gap: 16 }}>
            {/* Clip container with fully visible child */}
            <View
                testID="clip-container-visible"
                style={{
                    width: 150,
                    height: 80,
                    backgroundColor: "#2a2a3e",
                    borderRadius: 8,
                    overflow: "hidden",
                }}
            >
                <Pressable
                    testID="visible-child"
                    onPress={() => setState(s => ({ ...s, visibleClicks: s.visibleClicks + 1 }))}
                    style={{
                        width: 100,
                        height: 50,
                        backgroundColor: "#22c55e",
                        borderRadius: 4,
                        margin: 10,
                        justifyContent: "center",
                        alignItems: "center",
                    }}
                >
                    <Text style={{ color: "#fff", fontSize: 12 }}>Visible</Text>
                </Pressable>
            </View>

            {/* Clip container with partially visible child */}
            <View
                testID="clip-container-partial"
                style={{
                    width: 100,
                    height: 60,
                    backgroundColor: "#2a2a3e",
                    borderRadius: 8,
                    overflow: "hidden",
                }}
            >
                <Pressable
                    testID="partial-child"
                    onPress={() => setState(s => ({ ...s, partialClicks: s.partialClicks + 1 }))}
                    style={{
                        width: 150,
                        height: 80,
                        backgroundColor: "#3b82f6",
                        borderRadius: 4,
                        justifyContent: "center",
                        alignItems: "center",
                    }}
                >
                    <Text style={{ color: "#fff", fontSize: 12 }}>Partial</Text>
                </Pressable>
            </View>

            {/* Clip container with child positioned outside */}
            <View
                testID="clip-container-hidden"
                style={{
                    width: 100,
                    height: 60,
                    backgroundColor: "#2a2a3e",
                    borderRadius: 8,
                    overflow: "hidden",
                }}
            >
                <Pressable
                    testID="hidden-child"
                    onPress={() => setState(s => ({ ...s, hiddenClicks: s.hiddenClicks + 1 }))}
                    style={{
                        position: "absolute",
                        left: 120,
                        top: 10,
                        width: 80,
                        height: 40,
                        backgroundColor: "#ef4444",
                        borderRadius: 4,
                        justifyContent: "center",
                        alignItems: "center",
                    }}
                >
                    <Text style={{ color: "#fff", fontSize: 12 }}>Hidden</Text>
                </Pressable>
            </View>

            {/* Nested clipping */}
            <View
                testID="outer-clip"
                style={{
                    width: 120,
                    height: 80,
                    backgroundColor: "#3a3a4e",
                    borderRadius: 12,
                    overflow: "hidden",
                    padding: 8,
                }}
            >
                <View
                    testID="inner-clip"
                    style={{
                        width: 150,
                        height: 100,
                        backgroundColor: "#4a4a5e",
                        borderRadius: 8,
                        overflow: "hidden",
                        padding: 8,
                    }}
                >
                    <Pressable
                        testID="nested-child"
                        onPress={() => setState(s => ({ ...s, nestedClicks: s.nestedClicks + 1 }))}
                        style={{
                            width: 60,
                            height: 40,
                            backgroundColor: "#ec4899",
                            borderRadius: 4,
                            justifyContent: "center",
                            alignItems: "center",
                        }}
                    >
                        <Text style={{ color: "#fff", fontSize: 10 }}>Nested</Text>
                    </Pressable>
                </View>
            </View>

            {/* Unclipped container for comparison */}
            <View
                testID="unclipped-container"
                style={{
                    width: 100,
                    height: 60,
                    backgroundColor: "#2a2a3e",
                    borderRadius: 8,
                    // No overflow: hidden
                }}
            >
                <Pressable
                    testID="unclipped-child"
                    onPress={() => setState(s => ({ ...s, unclippedClicks: s.unclippedClicks + 1 }))}
                    style={{
                        width: 150,
                        height: 80,
                        backgroundColor: "#f97316",
                        borderRadius: 4,
                        justifyContent: "center",
                        alignItems: "center",
                    }}
                >
                    <Text style={{ color: "#fff", fontSize: 12 }}>Overflow</Text>
                </Pressable>
            </View>

            {/* State display */}
            <View style={{ gap: 4 }}>
                <Text testID="visible-clicks" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.visibleClicks.toString()}
                </Text>
                <Text testID="partial-clicks" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.partialClicks.toString()}
                </Text>
                <Text testID="hidden-clicks" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.hiddenClicks.toString()}
                </Text>
                <Text testID="nested-clicks" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.nestedClicks.toString()}
                </Text>
                <Text testID="unclipped-clicks" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.unclippedClicks.toString()}
                </Text>
            </View>
        </View>
    )
}

// Mount the test harness
function ensureMounted() {
    mountTestHarness(<ClippingTestHarness />)
    advanceFrames(2)
}

// Tests

describe("Clipping - Container Rendering", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("clip container renders with correct dimensions", () => {
        const rect = getRect("clip-container-visible")
        expect(rect.width).toBe(150)
        expect(rect.height).toBe(80)
    })

    test("outer clip container in nested setup renders correctly", () => {
        const rect = getRect("outer-clip")
        expect(rect.width).toBe(120)
        expect(rect.height).toBe(80)
    })
})

describe("Clipping - Visible Children", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("fully visible child inside clip is clickable", () => {
        const initialClicks = parseInt(getText("visible-clicks") ?? "0", 10)

        magerie.injectClickOnElement("visible-child")
        magerie.flushLayout()
        advanceFrames(1)

        const newClicks = parseInt(getText("visible-clicks") ?? "0", 10)
        expect(newClicks).toBe(initialClicks + 1)
    })

    test("visible child can be clicked multiple times", () => {
        const initialClicks = parseInt(getText("visible-clicks") ?? "0", 10)

        magerie.injectClickOnElement("visible-child")
        magerie.flushLayout()
        magerie.injectClickOnElement("visible-child")
        magerie.flushLayout()
        advanceFrames(1)

        const newClicks = parseInt(getText("visible-clicks") ?? "0", 10)
        expect(newClicks).toBe(initialClicks + 2)
    })
})

describe("Clipping - Partial Children", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("partially visible child is clickable in visible area", () => {
        const initialClicks = parseInt(getText("partial-clicks") ?? "0", 10)

        // Click on the partial child - the visible part should be clickable
        magerie.injectClickOnElement("partial-child")
        magerie.flushLayout()
        advanceFrames(1)

        const newClicks = parseInt(getText("partial-clicks") ?? "0", 10)
        expect(newClicks).toBe(initialClicks + 1)
    })
})

describe("Clipping - Nested Clipping", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("nested child inside multiple clips is clickable", () => {
        const initialClicks = parseInt(getText("nested-clicks") ?? "0", 10)

        magerie.injectClickOnElement("nested-child")
        magerie.flushLayout()
        advanceFrames(1)

        const newClicks = parseInt(getText("nested-clicks") ?? "0", 10)
        expect(newClicks).toBe(initialClicks + 1)
    })
})

describe("Clipping - Unclipped Overflow", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("child overflowing unclipped container is clickable", () => {
        const initialClicks = parseInt(getText("unclipped-clicks") ?? "0", 10)

        magerie.injectClickOnElement("unclipped-child")
        magerie.flushLayout()
        advanceFrames(1)

        const newClicks = parseInt(getText("unclipped-clicks") ?? "0", 10)
        expect(newClicks).toBe(initialClicks + 1)
    })
})

describe("Clipping - Screen Rect", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("visible child has expected dimensions", () => {
        const rect = getRect("visible-child")
        expect(rect.width).toBe(100)
        expect(rect.height).toBe(50)
    })

    test("partial child is larger than its clip container", () => {
        const containerRect = getRect("clip-container-partial")
        const childRect = getRect("partial-child")
        // The child (150x80) overflows its container (100x60)
        expect(childRect.width).toBeGreaterThan(containerRect.width)
        expect(childRect.height).toBeGreaterThan(containerRect.height)
    })

    test("nested child is positioned inside outer clip", () => {
        const outerRect = getRect("outer-clip")
        const childRect = getRect("nested-child")
        // nested child should be within the outer clip container
        expect(childRect.x).toBeGreaterThanOrEqual(outerRect.x)
        expect(childRect.y).toBeGreaterThanOrEqual(outerRect.y)
    })
})
