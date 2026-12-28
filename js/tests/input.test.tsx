// Input Simulation Tests
// Validates the input simulation APIs used for automated UI testing

import { useState, useRef } from "react"
import { View, Text, TextInput, ScrollView, Pressable } from "magerie-react"
import {
    describe,
    test,
    expect,
    beforeEach,
    advanceFrames,
    elementExists,
    getRect,
    mountTestHarness,
    getText,
    pointerSequence,
} from "./framework"

// Test Harness Component

interface TestState {
    clickCount: number
    lastClickPos: { x: number; y: number } | null
    isHovered: boolean
    hoverCount: number
    dragDelta: { x: number; y: number }
    isDragging: boolean
    scrollOffset: { x: number; y: number }
    typedText: string
    lastKey: string
    focusedElement: string | null
}

function InputTestHarness() {
    const [state, setState] = useState<TestState>({
        clickCount: 0,
        lastClickPos: null,
        isHovered: false,
        hoverCount: 0,
        dragDelta: { x: 0, y: 0 },
        isDragging: false,
        scrollOffset: { x: 0, y: 0 },
        typedText: "",
        lastKey: "",
        focusedElement: null,
    })

    const dragStartRef = useRef({ x: 0, y: 0 })

    return (
        <View testID="harness" style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 20, gap: 16 }}>
            {/* Click Target */}
            <Pressable
                testID="click-target"
                onPress={() => setState(s => ({ ...s, clickCount: s.clickCount + 1 }))}
                onPressIn={(e) => setState(s => ({ ...s, lastClickPos: { x: e.x, y: e.y } }))}
            >
                <View style={{ width: 100, height: 60, backgroundColor: "#e94560", borderRadius: 8 }}>
                    <Text testID="click-count" style={{ color: "#ffffff", fontSize: 14 }}>
                        {state.clickCount.toString()}
                    </Text>
                </View>
            </Pressable>

            {/* Hover Target */}
            <View
                testID="hover-target"
                style={{
                    width: 100,
                    height: 60,
                    backgroundColor: state.isHovered ? "#4a90d9" : "#2a2a4e",
                    borderRadius: 8,
                }}
                onPointerEnter={() => setState(s => ({ ...s, isHovered: true, hoverCount: s.hoverCount + 1 }))}
                onPointerLeave={() => setState(s => ({ ...s, isHovered: false }))}
            >
                <Text testID="hover-count" style={{ color: "#ffffff", fontSize: 14 }}>
                    {state.hoverCount.toString()}
                </Text>
                <Text testID="hover-state" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.isHovered ? "hovered" : "not-hovered"}
                </Text>
            </View>

            {/* Drag Target */}
            <View
                testID="drag-area"
                style={{ width: 200, height: 100, backgroundColor: "#16213e", borderRadius: 8 }}
                onPointerMove={(e) => {
                    if (state.isDragging) {
                        setState(s => ({
                            ...s,
                            dragDelta: {
                                x: e.x - dragStartRef.current.x,
                                y: e.y - dragStartRef.current.y,
                            },
                        }))
                    }
                }}
                onPointerUp={() => setState(s => ({ ...s, isDragging: false }))}
            >
                <View
                    testID="drag-target"
                    style={{
                        width: 50,
                        height: 50,
                        backgroundColor: state.isDragging ? "#6ab0f3" : "#4a90d9",
                        borderRadius: 8,
                        position: "absolute",
                        left: 10 + state.dragDelta.x,
                        top: 10 + state.dragDelta.y,
                    }}
                    onPointerDown={(e) => {
                        dragStartRef.current = { x: e.x, y: e.y }
                        setState(s => ({ ...s, isDragging: true }))
                    }}
                />
            </View>
            <Text testID="drag-delta" style={{ color: "#ffffff", fontSize: 12 }}>
                {`${Math.round(state.dragDelta.x)},${Math.round(state.dragDelta.y)}`}
            </Text>

            {/* Scroll Target */}
            <ScrollView
                testID="scroll-target"
                style={{ width: 200, height: 80, backgroundColor: "#16213e", borderRadius: 8 }}
                onScroll={(e) => setState(s => ({ ...s, scrollOffset: { x: e.x, y: e.y } }))}
            >
                <View style={{ height: 300, padding: 10 }}>
                    <Text style={{ color: "#ffffff" }}>Scroll content</Text>
                </View>
            </ScrollView>
            <Text testID="scroll-offset" style={{ color: "#ffffff", fontSize: 12 }}>
                {`${Math.round(state.scrollOffset.x)},${Math.round(state.scrollOffset.y)}`}
            </Text>

            {/* Text Input Target */}
            <TextInput
                testID="text-input"
                style={{ width: 200, backgroundColor: "#2a2a4e", borderRadius: 6, padding: 10 }}
                placeholder="Type here..."
                onChangeText={(text) => setState(s => ({ ...s, typedText: text }))}
            />
            <Text testID="typed-text" style={{ color: "#ffffff", fontSize: 12 }}>
                {state.typedText}
            </Text>

            {/* Key Event Target */}
            <View
                testID="key-target"
                style={{ width: 100, height: 40, backgroundColor: "#2a2a4e", borderRadius: 6 }}
                onKeyDown={(e) => setState(s => ({ ...s, lastKey: e.key }))}
            >
                <Text testID="last-key" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.lastKey || "none"}
                </Text>
            </View>
        </View>
    )
}

// Mount the test harness
function ensureMounted() {
    mountTestHarness(<InputTestHarness />)
    advanceFrames(2)
}

// Tests

describe("Input Simulation - Click", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("injectClickOnElement triggers click on element", () => {
        const initialCount = parseInt(getText("click-count") ?? "0", 10)

        const result = magerie.injectClickOnElement("click-target")
        magerie.flushLayout()
        advanceFrames(1)

        expect(result).toBe(true)
        const newCount = parseInt(getText("click-count") ?? "0", 10)
        expect(newCount).toBe(initialCount + 1)
    })

    test("injectClickOnElement returns false for non-existent element", () => {
        const result = magerie.injectClickOnElement("non-existent-element")
        expect(result).toBe(false)
    })

    test("injectClick triggers click at coordinates", () => {
        const rect = getRect("click-target")
        const centerX = rect.x + rect.width / 2
        const centerY = rect.y + rect.height / 2

        const initialCount = parseInt(getText("click-count") ?? "0", 10)

        const result = magerie.injectClick(centerX, centerY)
        magerie.flushLayout()
        advanceFrames(1)

        expect(result).toBe(true)
        const newCount = parseInt(getText("click-count") ?? "0", 10)
        expect(newCount).toBe(initialCount + 1)
    })

    test("multiple clicks increment count correctly", () => {
        const initialCount = parseInt(getText("click-count") ?? "0", 10)

        magerie.injectClickOnElement("click-target")
        magerie.flushLayout()
        advanceFrames(1)

        magerie.injectClickOnElement("click-target")
        magerie.flushLayout()
        advanceFrames(1)

        magerie.injectClickOnElement("click-target")
        magerie.flushLayout()
        advanceFrames(1)

        const newCount = parseInt(getText("click-count") ?? "0", 10)
        expect(newCount).toBe(initialCount + 3)
    })
})

describe("Input Simulation - Hover", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("injectHoverOnElement triggers hover state", () => {
        const result = magerie.injectHoverOnElement("hover-target")
        magerie.flushLayout()
        advanceFrames(1)

        expect(result).toBe(true)
        const hoverState = getText("hover-state")
        expect(hoverState).toBe("hovered")
    })

    test("injectHoverOnElement increments hover count", () => {
        // Move pointer away first to reset hover state
        pointerSequence([{ type: "move", x: 0, y: 0 }], { flush: "layout" })
        advanceFrames(1)

        const initialCount = parseInt(getText("hover-count") ?? "0", 10)

        magerie.injectHoverOnElement("hover-target")
        magerie.flushLayout()
        advanceFrames(1)

        const newCount = parseInt(getText("hover-count") ?? "0", 10)
        expect(newCount).toBe(initialCount + 1)
    })

})

describe("Input Simulation - Drag", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("injectDragOnElement performs drag operation", () => {
        const result = magerie.injectDragOnElement("drag-target", 50, 30, { steps: 5 })
        magerie.flushLayout()
        advanceFrames(1)

        expect(result).toBe(true)

        const delta = getText("drag-delta") ?? "0,0"
        const [dx, dy] = delta.split(",").map(Number)

        // Allow some tolerance for drag calculation
        expect(dx).toBeGreaterThan(40)
        expect(dx).toBeLessThan(60)
        expect(dy).toBeGreaterThan(20)
        expect(dy).toBeLessThan(40)
    })

})

describe("Input Simulation - Typing", () => {
    beforeEach(() => {
        ensureMounted()
    })

    test("setFocusByTestId sets focus to element", () => {
        const result = magerie.setFocusByTestId("text-input")
        magerie.flushLayout()

        expect(result).toBe(true)

        const focusedId = magerie.getFocusedTestId()
        expect(focusedId).toBe("text-input")
    })

    test("injectType types text into focused element", () => {
        magerie.setFocusByTestId("text-input")
        magerie.flushLayout()

        const result = magerie.injectType("Hello")
        magerie.flushLayout()
        advanceFrames(1)

        expect(result).toBe(true)

        const typedText = getText("typed-text")
        expect(typedText).toContain("Hello")
    })

})

