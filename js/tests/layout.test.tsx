// Layout Tests
// Tests flex layout, gap, padding, margins, and onLayout callback

import { useState } from "react"
import { View, Text } from "magerie-react"
import type { LayoutEvent } from "magerie-react"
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

interface LayoutState {
    layoutCallCount: number
    lastLayoutWidth: number
    lastLayoutHeight: number
    lastLayoutX: number
    lastLayoutY: number
}

function LayoutTestHarness() {
    const [state, setState] = useState<LayoutState>({
        layoutCallCount: 0,
        lastLayoutWidth: 0,
        lastLayoutHeight: 0,
        lastLayoutX: 0,
        lastLayoutY: 0,
    })

    const handleLayout = (event: LayoutEvent) => {
        setState(s => ({
            ...s,
            layoutCallCount: s.layoutCallCount + 1,
            lastLayoutWidth: event.width,
            lastLayoutHeight: event.height,
            lastLayoutX: event.x,
            lastLayoutY: event.y,
        }))
    }

    return (
        <View testID="harness" style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 20 }}>
            {/* Fixed size element */}
            <View
                testID="fixed-size"
                style={{
                    width: 100,
                    height: 50,
                    backgroundColor: "#e94560",
                }}
            />

            {/* Flex row with gap */}
            <View
                testID="flex-row"
                style={{
                    flexDirection: "row",
                    gap: 10,
                    marginTop: 16,
                }}
            >
                <View testID="row-child-1" style={{ width: 60, height: 40, backgroundColor: "#22c55e" }} />
                <View testID="row-child-2" style={{ width: 60, height: 40, backgroundColor: "#3b82f6" }} />
                <View testID="row-child-3" style={{ width: 60, height: 40, backgroundColor: "#8b5cf6" }} />
            </View>

            {/* Flex column with gap */}
            <View
                testID="flex-column"
                style={{
                    flexDirection: "column",
                    gap: 8,
                    marginTop: 16,
                }}
            >
                <View testID="col-child-1" style={{ width: 100, height: 30, backgroundColor: "#f97316" }} />
                <View testID="col-child-2" style={{ width: 100, height: 30, backgroundColor: "#06b6d4" }} />
            </View>

            {/* Element with padding */}
            <View
                testID="padded"
                style={{
                    padding: 20,
                    backgroundColor: "#2a2a3e",
                    marginTop: 16,
                }}
            >
                <View testID="padded-child" style={{ width: 80, height: 40, backgroundColor: "#ec4899" }} />
            </View>

            {/* Element with margins */}
            <View
                testID="margin-container"
                style={{
                    backgroundColor: "#1f1f2e",
                    marginTop: 16,
                }}
            >
                <View
                    testID="margined"
                    style={{
                        width: 80,
                        height: 40,
                        backgroundColor: "#eab308",
                        marginLeft: 30,
                        marginTop: 15,
                    }}
                />
            </View>

            {/* Flex grow */}
            <View
                testID="flex-grow-container"
                style={{
                    flexDirection: "row",
                    width: 200,
                    marginTop: 16,
                }}
            >
                <View testID="flex-grow-1" style={{ flex: 1, height: 30, backgroundColor: "#10b981" }} />
                <View testID="flex-grow-2" style={{ flex: 2, height: 30, backgroundColor: "#6366f1" }} />
            </View>

            {/* Element with onLayout */}
            <View
                testID="layout-callback"
                style={{
                    width: 120,
                    height: 60,
                    backgroundColor: "#7c3aed",
                    marginTop: 16,
                }}
                onLayout={handleLayout}
            />

            {/* Percentage-based width with absolute positioning */}
            <View
                testID="percent-container"
                style={{
                    width: 200,
                    height: 100,
                    backgroundColor: "#1f2937",
                    marginTop: 16,
                }}
            >
                <View
                    testID="percent-child"
                    style={{
                        position: "absolute",
                        width: "50%",
                        height: "75%",
                        backgroundColor: "#f43f5e",
                    }}
                />
            </View>

            {/* State display */}
            <View style={{ gap: 4, marginTop: 16 }}>
                <Text testID="layout-call-count" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.layoutCallCount.toString()}
                </Text>
                <Text testID="layout-width" style={{ color: "#ffffff", fontSize: 12 }}>
                    {Math.round(state.lastLayoutWidth).toString()}
                </Text>
                <Text testID="layout-height" style={{ color: "#ffffff", fontSize: 12 }}>
                    {Math.round(state.lastLayoutHeight).toString()}
                </Text>
            </View>
        </View>
    )
}

// Tests

describe("Layout - Fixed Dimensions", () => {
    beforeEach(() => {
        mountTestHarness(<LayoutTestHarness />)
        advanceFrames(2)
    })

    test("element with fixed width has correct width", () => {
        const rect = getRect("fixed-size")
        expect(rect.width).toBe(100)
    })

    test("element with fixed height has correct height", () => {
        const rect = getRect("fixed-size")
        expect(rect.height).toBe(50)
    })
})

describe("Layout - Flex Row", () => {
    beforeEach(() => {
        mountTestHarness(<LayoutTestHarness />)
        advanceFrames(2)
    })

    test("flex row children are positioned horizontally", () => {
        const child1 = getRect("row-child-1")
        const child2 = getRect("row-child-2")
        const child3 = getRect("row-child-3")

        // Children should be to the right of each other
        expect(child2.x).toBeGreaterThan(child1.x)
        expect(child3.x).toBeGreaterThan(child2.x)
    })

    test("flex row children have same y position", () => {
        const child1 = getRect("row-child-1")
        const child2 = getRect("row-child-2")
        const child3 = getRect("row-child-3")

        // Children should be aligned vertically
        expect(child1.y).toBe(child2.y)
        expect(child2.y).toBe(child3.y)
    })

    test("gap creates spacing between row children", () => {
        const child1 = getRect("row-child-1")
        const child2 = getRect("row-child-2")

        // Gap is 10, so second child should start 10px after first child ends
        const expectedGap = child2.x - (child1.x + child1.width)
        expect(expectedGap).toBe(10)
    })
})

describe("Layout - Flex Column", () => {
    beforeEach(() => {
        mountTestHarness(<LayoutTestHarness />)
        advanceFrames(2)
    })

    test("flex column children are positioned vertically", () => {
        const child1 = getRect("col-child-1")
        const child2 = getRect("col-child-2")

        // Children should be below each other
        expect(child2.y).toBeGreaterThan(child1.y)
    })

    test("flex column children have same x position", () => {
        const child1 = getRect("col-child-1")
        const child2 = getRect("col-child-2")

        // Children should be aligned horizontally
        expect(child1.x).toBe(child2.x)
    })

    test("gap creates spacing between column children", () => {
        const child1 = getRect("col-child-1")
        const child2 = getRect("col-child-2")

        // Gap is 8, so second child should start 8px after first child ends
        const expectedGap = child2.y - (child1.y + child1.height)
        expect(expectedGap).toBe(8)
    })
})

describe("Layout - Padding", () => {
    beforeEach(() => {
        mountTestHarness(<LayoutTestHarness />)
        advanceFrames(2)
    })

    test("padding offsets child position", () => {
        const parent = getRect("padded")
        const child = getRect("padded-child")

        // Child should be offset by padding (20px) from parent
        const offsetX = child.x - parent.x
        const offsetY = child.y - parent.y

        expect(offsetX).toBe(20)
        expect(offsetY).toBe(20)
    })
})

describe("Layout - Margins", () => {
    beforeEach(() => {
        mountTestHarness(<LayoutTestHarness />)
        advanceFrames(2)
    })

    test("marginLeft offsets element horizontally", () => {
        const container = getRect("margin-container")
        const margined = getRect("margined")

        // Element should be offset by marginLeft from container
        const offsetX = margined.x - container.x
        expect(offsetX).toBe(30)
    })

    test("marginTop offsets element vertically", () => {
        const container = getRect("margin-container")
        const margined = getRect("margined")

        // Element should be offset by marginTop from container
        const offsetY = margined.y - container.y
        expect(offsetY).toBe(15)
    })
})

describe("Layout - Flex Grow", () => {
    beforeEach(() => {
        mountTestHarness(<LayoutTestHarness />)
        advanceFrames(2)
    })

    test("flex grow distributes space proportionally", () => {
        const grow1 = getRect("flex-grow-1")
        const grow2 = getRect("flex-grow-2")

        // Container is 200px, flex: 1 and flex: 2
        // So grow1 should be ~66.67px and grow2 should be ~133.33px
        // Allow some tolerance for rounding
        const ratio = grow2.width / grow1.width
        expect(ratio).toBeGreaterThan(1.8)
        expect(ratio).toBeLessThan(2.2)
    })

    test("flex grow elements fill container width", () => {
        const container = getRect("flex-grow-container")
        const grow1 = getRect("flex-grow-1")
        const grow2 = getRect("flex-grow-2")

        // Combined width should equal container width
        const totalWidth = grow1.width + grow2.width
        expect(Math.abs(totalWidth - container.width)).toBeLessThan(2)
    })
})

describe("Layout - onLayout Callback", () => {
    beforeEach(() => {
        mountTestHarness(<LayoutTestHarness />)
        advanceFrames(2)
    })

    test("onLayout callback is called", () => {
        const callCount = parseInt(getText("layout-call-count") ?? "0", 10)
        expect(callCount).toBeGreaterThan(0)
    })

    test("onLayout provides correct width", () => {
        const width = parseInt(getText("layout-width") ?? "0", 10)
        expect(width).toBe(120)
    })

    test("onLayout provides correct height", () => {
        const height = parseInt(getText("layout-height") ?? "0", 10)
        expect(height).toBe(60)
    })
})

describe("Layout - Element Positioning", () => {
    beforeEach(() => {
        mountTestHarness(<LayoutTestHarness />)
        advanceFrames(2)
    })

    test("fixed-size element is offset by parent padding", () => {
        const rect = getRect("fixed-size")
        // Parent has padding: 20, so child should be at x=20, y=20
        expect(rect.x).toBe(20)
        expect(rect.y).toBe(20)
    })
})

describe("Layout - Percentage Dimensions", () => {
    beforeEach(() => {
        mountTestHarness(<LayoutTestHarness />)
        advanceFrames(2)
    })

    test("percentage width is calculated relative to parent", () => {
        const container = getRect("percent-container")
        const child = getRect("percent-child")

        // Child width should be 50% of container width (200 * 0.5 = 100)
        expect(child.width).toBe(100)
    })

    test("percentage height is calculated relative to parent", () => {
        const container = getRect("percent-container")
        const child = getRect("percent-child")

        // Child height should be 75% of container height (100 * 0.75 = 75)
        expect(child.height).toBe(75)
    })

    test("absolute positioned element with percentage size works", () => {
        const child = getRect("percent-child")

        // Should have valid dimensions
        expect(child.width).toBeGreaterThan(0)
        expect(child.height).toBeGreaterThan(0)
    })
})

// Position: Fixed Tests

function FixedPositionTestHarness() {
    return (
        <View testID="fixed-harness" style={{ flex: 1, backgroundColor: "#1a1a2e" }}>
            {/* Container at an offset position */}
            <View
                testID="offset-container"
                style={{
                    position: "absolute",
                    left: 100,
                    top: 80,
                    width: 400,
                    height: 300,
                    backgroundColor: "#2a2a3e",
                }}
            >
                {/* Fixed element inside the offset container */}
                <View
                    testID="fixed-element"
                    style={{
                        position: "fixed",
                        left: 50,
                        top: 40,
                        width: 120,
                        height: 60,
                        backgroundColor: "#e94560",
                    }}
                />

                {/* Absolute element for comparison */}
                <View
                    testID="absolute-element"
                    style={{
                        position: "absolute",
                        left: 50,
                        top: 40,
                        width: 120,
                        height: 60,
                        backgroundColor: "#22c55e",
                    }}
                />
            </View>
        </View>
    )
}

describe("Layout - Position Fixed", () => {
    beforeEach(() => {
        mountTestHarness(<FixedPositionTestHarness />)
        advanceFrames(2)
    })

    test("fixed element is positioned relative to viewport, not parent", () => {
        const fixed = getRect("fixed-element")

        // Fixed element at left:50, top:40 should be at viewport position 50, 40
        // (NOT offset by parent's position of 100, 80)
        expect(fixed.x).toBe(50)
        expect(fixed.y).toBe(40)
    })

    test("absolute element is positioned relative to parent", () => {
        const container = getRect("offset-container")
        const absolute = getRect("absolute-element")

        // Absolute element at left:50, top:40 should be offset from container
        expect(absolute.x).toBe(container.x + 50)
        expect(absolute.y).toBe(container.y + 40)
    })

    test("fixed and absolute elements have different screen positions", () => {
        const fixed = getRect("fixed-element")
        const absolute = getRect("absolute-element")

        // Fixed should be at viewport coords, absolute at parent-relative
        expect(fixed.x).not.toBe(absolute.x)
        expect(fixed.y).not.toBe(absolute.y)
    })

    test("fixed element has correct dimensions", () => {
        const fixed = getRect("fixed-element")
        expect(fixed.width).toBe(120)
        expect(fixed.height).toBe(60)
    })
})
