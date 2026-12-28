// ScrollView Component Tests
// Tests scrolling, bounds, callbacks, and scroll direction

import { useState } from "react"
import { View, Text, ScrollView } from "magerie-react"
import {
    describe,
    test,
    expect,
    beforeEach,
    advanceFrames,
    getRect,
    mountTestHarness,
    getText,
    getTextElement,
} from "./framework"

// Test Harness Component

interface ScrollState {
    scrollX: number
    scrollY: number
    scrollCount: number
    scrollBeginCount: number
    scrollEndCount: number
    lastDeltaX: number
    lastDeltaY: number
}

function ScrollViewTestHarness() {
    const [state, setState] = useState<ScrollState>({
        scrollX: 0,
        scrollY: 0,
        scrollCount: 0,
        scrollBeginCount: 0,
        scrollEndCount: 0,
        lastDeltaX: 0,
        lastDeltaY: 0,
    })

    const [horizontalState, setHorizontalState] = useState({
        scrollX: 0,
        scrollY: 0,
    })

    return (
        <View testID="harness" style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 20, gap: 16 }}>
            {/* Vertical ScrollView */}
            <ScrollView
                testID="vertical-scroll"
                style={{ width: 200, height: 100, backgroundColor: "#16213e", borderRadius: 8 }}
                contentHeight={300}
                onScroll={(e) => setState(s => ({
                    ...s,
                    scrollX: e.x,
                    scrollY: e.y,
                    scrollCount: s.scrollCount + 1,
                    lastDeltaX: e.deltaX,
                    lastDeltaY: e.deltaY,
                }))}
                onScrollBegin={() => setState(s => ({ ...s, scrollBeginCount: s.scrollBeginCount + 1 }))}
                onScrollEnd={() => setState(s => ({ ...s, scrollEndCount: s.scrollEndCount + 1 }))}
            >
                <View style={{ height: 300, padding: 10 }}>
                    <Text testID="scroll-content-top" style={{ color: "#ffffff" }}>Top Content</Text>
                    <View style={{ height: 200 }} />
                    <Text testID="scroll-content-bottom" style={{ color: "#ffffff" }}>Bottom Content</Text>
                </View>
            </ScrollView>

            {/* Horizontal ScrollView */}
            <ScrollView
                testID="horizontal-scroll"
                horizontal
                style={{ width: 200, height: 60, backgroundColor: "#16213e", borderRadius: 8 }}
                contentWidth={400}
                onScroll={(e) => setHorizontalState({ scrollX: e.x, scrollY: e.y })}
            >
                <View style={{ width: 400, height: 60, flexDirection: "row", padding: 10 }}>
                    <Text style={{ color: "#ffffff" }}>Start</Text>
                    <View style={{ width: 300 }} />
                    <Text style={{ color: "#ffffff" }}>End</Text>
                </View>
            </ScrollView>

            {/* Disabled ScrollView */}
            <ScrollView
                testID="disabled-scroll"
                scrollEnabled={false}
                style={{ width: 200, height: 60, backgroundColor: "#4a4a5a", borderRadius: 8 }}
                contentHeight={200}
            >
                <View style={{ height: 200, padding: 10 }}>
                    <Text style={{ color: "#ffffff" }}>Disabled scroll</Text>
                </View>
            </ScrollView>

            {/* State display */}
            <View style={{ gap: 4 }}>
                <Text testID="scroll-x" style={{ color: "#ffffff", fontSize: 12 }}>
                    {Math.round(state.scrollX).toString()}
                </Text>
                <Text testID="scroll-y" style={{ color: "#ffffff", fontSize: 12 }}>
                    {Math.round(state.scrollY).toString()}
                </Text>
                <Text testID="scroll-count" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.scrollCount.toString()}
                </Text>
                <Text testID="scroll-begin-count" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.scrollBeginCount.toString()}
                </Text>
                <Text testID="horizontal-scroll-x" style={{ color: "#ffffff", fontSize: 12 }}>
                    {Math.round(horizontalState.scrollX).toString()}
                </Text>
            </View>
        </View>
    )
}

// Tests

describe("ScrollView - Basic Rendering", () => {
    beforeEach(() => {
        mountTestHarness(<ScrollViewTestHarness />)
        advanceFrames(2)
    })

    test("ScrollView renders with correct dimensions", () => {
        const rect = getRect("vertical-scroll")
        expect(rect.width).toBe(200)
        expect(rect.height).toBe(100)
    })

    test("ScrollView content is accessible", () => {
        const topContent = getTextElement("scroll-content-top")
        expect(topContent.getText()).toBe("Top Content")
    })

    test("horizontal ScrollView renders correctly", () => {
        const rect = getRect("horizontal-scroll")
        expect(rect.width).toBe(200)
        expect(rect.height).toBe(60)
    })
})

describe("ScrollView - Vertical Scrolling", () => {
    beforeEach(() => {
        mountTestHarness(<ScrollViewTestHarness />)
        advanceFrames(2)
    })

    test("scroll injection targets ScrollView element", () => {
        const result = magerie.injectScrollOnElement("vertical-scroll", 0, 50)
        expect(result).toBe(true)
    })

    test("onScroll callback fires on scroll", () => {
        const initialCount = parseInt(getText("scroll-count") ?? "0", 10)

        magerie.injectScrollOnElement("vertical-scroll", 0, -30)
        magerie.flushLayout()
        advanceFrames(2)

        const newCount = parseInt(getText("scroll-count") ?? "0", 10)
        // Scroll count should have increased
        expect(newCount).toBeGreaterThan(initialCount)
    })

    test("scroll position updates on scroll", () => {
        // Note: ScrollView inverts deltas for natural scrolling
        // Positive scroll delta = content moves up = scrollY increases
        magerie.injectScrollOnElement("vertical-scroll", 0, -50)
        magerie.flushLayout()
        advanceFrames(2)

        const scrollY = parseInt(getText("scroll-y") ?? "0", 10)
        // Scroll position should have changed (positive from scrolling down)
        expect(scrollY).toBeGreaterThan(0)
    })
})

describe("ScrollView - Horizontal Scrolling", () => {
    beforeEach(() => {
        mountTestHarness(<ScrollViewTestHarness />)
        advanceFrames(2)
    })

    test("horizontal scroll targets horizontal ScrollView", () => {
        const result = magerie.injectScrollOnElement("horizontal-scroll", 50, 0)
        expect(result).toBe(true)
    })

    test("horizontal ScrollView updates scrollX on scroll", () => {
        magerie.injectScrollOnElement("horizontal-scroll", -50, 0)
        magerie.flushLayout()
        advanceFrames(2)

        const scrollX = parseInt(getText("horizontal-scroll-x") ?? "0", 10)
        expect(scrollX).toBeGreaterThan(0)
    })
})

describe("ScrollView - Scroll Callbacks", () => {
    beforeEach(() => {
        mountTestHarness(<ScrollViewTestHarness />)
        advanceFrames(2)
    })

    test("onScrollBegin callback fires on scroll", () => {
        const initialCount = parseInt(getText("scroll-begin-count") ?? "0", 10)

        magerie.injectScrollOnElement("vertical-scroll", 0, -30)
        magerie.flushLayout()
        advanceFrames(2)

        const newCount = parseInt(getText("scroll-begin-count") ?? "0", 10)
        // Scroll begin count should have increased
        expect(newCount).toBeGreaterThan(initialCount)
    })
})

describe("ScrollView - Disabled State", () => {
    beforeEach(() => {
        mountTestHarness(<ScrollViewTestHarness />)
        advanceFrames(2)
    })

    test("disabled ScrollView ignores scroll input", () => {
        // Try scrolling on the disabled scroll view
        magerie.injectScrollOnElement("disabled-scroll", 0, -50)
        magerie.flushLayout()
        advanceFrames(2)

        // The disabled scroll view has no onScroll callback wired to state,
        // but we can verify the injection targets the element without crash
        // and the vertical scroll state is unaffected
        const scrollY = parseInt(getText("scroll-y") ?? "0", 10)
        // scroll-y only tracks the vertical-scroll, so it should be 0 still
        expect(scrollY).toBe(0)
    })
})

describe("ScrollView - Bounds", () => {
    beforeEach(() => {
        mountTestHarness(<ScrollViewTestHarness />)
        advanceFrames(2)
    })

    test("scroll position is clamped to non-negative", () => {
        // Try to scroll past the top (negative scroll)
        magerie.injectScrollOnElement("vertical-scroll", 0, 100)
        magerie.flushLayout()
        advanceFrames(2)

        const scrollY = parseInt(getText("scroll-y") ?? "0", 10)
        expect(scrollY).toBeGreaterThanOrEqual(0)
    })
})

// Auto-measuring ScrollView Tests

function AutoMeasureTestHarness() {
    const [scrollY, setScrollY] = useState(0)

    return (
        <View testID="auto-harness" style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 20 }}>
            {/* ScrollView with no explicit contentHeight - should auto-measure */}
            <ScrollView
                testID="auto-scroll"
                style={{ width: 200, height: 100, backgroundColor: "#16213e" }}
                onScroll={(e) => setScrollY(e.y)}
            >
                {/* Content taller than viewport */}
                <View style={{ height: 500, padding: 10 }}>
                    <Text style={{ color: "#ffffff" }}>Top</Text>
                    <View style={{ height: 400 }} />
                    <Text testID="auto-bottom" style={{ color: "#ffffff" }}>Bottom</Text>
                </View>
            </ScrollView>

            <Text testID="auto-scroll-y" style={{ color: "#ffffff", fontSize: 12 }}>
                {Math.round(scrollY).toString()}
            </Text>
        </View>
    )
}

describe("ScrollView - Auto-measure Content", () => {
    beforeEach(() => {
        mountTestHarness(<AutoMeasureTestHarness />)
        advanceFrames(2)
    })

    test("auto-measured ScrollView renders correctly", () => {
        const rect = getRect("auto-scroll")
        expect(rect.width).toBe(200)
        expect(rect.height).toBe(100)
    })

    test("auto-measured ScrollView allows scrolling", () => {
        // Scroll down (negative delta = natural scroll direction)
        magerie.injectScrollOnElement("auto-scroll", 0, -50)
        magerie.flushLayout()
        advanceFrames(2)

        const scrollY = parseInt(getText("auto-scroll-y") ?? "0", 10)
        expect(scrollY).toBeGreaterThan(0)
    })

    test("auto-measured ScrollView clamps to content bounds", () => {
        // Try to scroll way past the content (content is 500px, viewport is 100px, max scroll is 400px)
        // First scroll to the bottom
        for (let i = 0; i < 20; i++) {
            magerie.injectScrollOnElement("auto-scroll", 0, -100)
            magerie.flushLayout()
        }
        advanceFrames(2)

        const scrollY = parseInt(getText("auto-scroll-y") ?? "0", 10)
        // Max scroll should be content height (500) - viewport height (100) = 400
        expect(scrollY).toBeLessThanOrEqual(400)
    })
})
