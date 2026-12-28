// Scroll Hit Testing Integration Tests
// Verifies that hit testing works correctly when scroll offset is non-zero

import React, { useState } from "react"
import { describe, test, expect, beforeEach, mountTestHarness, getElement, advanceFrames, getText } from "./framework"
import { View, Text, ScrollView } from "magerie-react"

// Declare test APIs
declare const magerie: {
    flushLayout: () => void
    injectClick: (x: number, y: number) => void
    injectClickOnElement: (testId: string) => boolean
    injectHoverOnElement: (testId: string) => boolean
    injectScrollOnElement: (testId: string, deltaX: number, deltaY: number) => boolean
    findElementByTestId: (testId: string) => { getScreenRect: () => { x: number; y: number; width: number; height: number } } | undefined
}

// Test Components

const ITEM_HEIGHT = 40
const CONTAINER_HEIGHT = 200
const NUM_ITEMS = 20

interface TestState {
    clickedId: string | null
    hoveredId: string | null
    clickCount: number
}

function ScrollHitTestHarness() {
    const [state, setState] = useState<TestState>({
        clickedId: null,
        hoveredId: null,
        clickCount: 0,
    })

    const items = Array.from({ length: NUM_ITEMS }, (_, i) => ({
        id: `item-${i}`,
        label: `Item ${i}`,
    }))

    return (
        <View testID="harness" style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 20 }}>
            <ScrollView
                testID="scroll-container"
                style={{ width: 300, height: CONTAINER_HEIGHT, backgroundColor: "#16213e" }}
                contentHeight={NUM_ITEMS * ITEM_HEIGHT}
            >
                <View style={{ height: NUM_ITEMS * ITEM_HEIGHT }}>
                    {items.map((item, index) => (
                        <View
                            key={item.id}
                            testID={item.id}
                            style={{
                                position: "absolute",
                                top: index * ITEM_HEIGHT,
                                left: 0,
                                right: 0,
                                height: ITEM_HEIGHT,
                                backgroundColor: state.hoveredId === item.id ? "#2a3a5e" : "#1e2e4e",
                                justifyContent: "center",
                                paddingLeft: 12,
                            }}
                            onPointerDown={() => setState(s => ({
                                ...s,
                                clickedId: item.id,
                                clickCount: s.clickCount + 1,
                            }))}
                            onPointerEnter={() => setState(s => ({ ...s, hoveredId: item.id }))}
                            onPointerLeave={() => setState(s => ({
                                ...s,
                                hoveredId: s.hoveredId === item.id ? null : s.hoveredId,
                            }))}
                        >
                            <Text style={{ color: "#ffffff" }}>{item.label}</Text>
                        </View>
                    ))}
                </View>
            </ScrollView>

            {/* State display for testing */}
            <View style={{ marginTop: 20, gap: 4 }}>
                <Text testID="clicked-id" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.clickedId ?? "none"}
                </Text>
                <Text testID="hovered-id" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.hoveredId ?? "none"}
                </Text>
                <Text testID="click-count" style={{ color: "#ffffff", fontSize: 12 }}>
                    {state.clickCount.toString()}
                </Text>
            </View>
        </View>
    )
}

// Tests

describe("Scroll Hit Testing - Click", () => {
    beforeEach(() => {
        mountTestHarness(<ScrollHitTestHarness />)
        magerie.flushLayout()
        advanceFrames(2)
    })

    test("clicking item at scroll offset 0 works", () => {
        // Click on item-0 (first item, should be visible)
        const result = magerie.injectClickOnElement("item-0")
        magerie.flushLayout()

        expect(result).toBe(true)
        expect(getText("clicked-id")).toBe("item-0")
    })

    test("clicking item-2 at scroll offset 0 works", () => {
        // Click on item-2 (third item, should be visible in 200px container)
        const result = magerie.injectClickOnElement("item-2")
        magerie.flushLayout()

        expect(result).toBe(true)
        expect(getText("clicked-id")).toBe("item-2")
    })

    test("clicking after scrolling hits correct item", () => {
        // Scroll down by 100px (2.5 items)
        magerie.injectScrollOnElement("scroll-container", 0, -100)
        magerie.flushLayout()
        advanceFrames(2)

        // Now item-0 should be partially scrolled out
        // item-2 should be near the top, item-3 should be visible

        // Click on what is now the second visible item (item-3)
        const result = magerie.injectClickOnElement("item-3")
        magerie.flushLayout()

        expect(result).toBe(true)
        expect(getText("clicked-id")).toBe("item-3")
    })

    test("clicking by coordinates after scrolling hits correct item", () => {
        // Get container position
        const containerRect = getElement("scroll-container").getScreenRect()

        // Scroll down by 80px (2 items)
        magerie.injectScrollOnElement("scroll-container", 0, -80)
        magerie.flushLayout()
        advanceFrames(2)

        // After scrolling 80px down:
        // - item-0 is at visual position -80 (off screen)
        // - item-1 is at visual position -40 (partially off screen)
        // - item-2 is at visual position 0 (top of container)
        // - item-3 is at visual position 40

        // Click at containerTop + 20 (should hit item-2, which is now at top)
        const clickY = containerRect.y + 20
        const clickX = containerRect.x + 50
        magerie.injectClick(clickX, clickY)
        magerie.flushLayout()

        expect(getText("clicked-id")).toBe("item-2")
    })

    test("clicking at bottom of visible area after scrolling", () => {
        const container = magerie.findElementByTestId("scroll-container")
        expect(container).toBeDefined()
        const containerRect = container!.getScreenRect()

        // Scroll down by 120px (3 items)
        magerie.injectScrollOnElement("scroll-container", 0, -120)
        magerie.flushLayout()
        advanceFrames(2)

        // After scrolling 120px:
        // - item-3 is at visual position 0 (top)
        // - item-4 is at visual position 40
        // - item-5 is at visual position 80
        // - item-6 is at visual position 120
        // - item-7 is at visual position 160

        // Click near bottom of container (y = 180) should hit item-7
        const clickY = containerRect.y + 180
        const clickX = containerRect.x + 50
        magerie.injectClick(clickX, clickY)
        magerie.flushLayout()

        expect(getText("clicked-id")).toBe("item-7")
    })
})

describe("Scroll Hit Testing - Hover", () => {
    beforeEach(() => {
        mountTestHarness(<ScrollHitTestHarness />)
        magerie.flushLayout()
        advanceFrames(2)
    })

    test("hover works at scroll offset 0", () => {
        const result = magerie.injectHoverOnElement("item-1")
        magerie.flushLayout()

        expect(result).toBe(true)
        expect(getText("hovered-id")).toBe("item-1")
    })

    test("hover works after scrolling", () => {
        // Scroll down by 80px
        magerie.injectScrollOnElement("scroll-container", 0, -80)
        magerie.flushLayout()
        advanceFrames(2)

        // Hover on item-4 (which should now be visible)
        const result = magerie.injectHoverOnElement("item-4")
        magerie.flushLayout()

        expect(result).toBe(true)
        expect(getText("hovered-id")).toBe("item-4")
    })
})

describe("Scroll Hit Testing - Screen Rect", () => {
    beforeEach(() => {
        mountTestHarness(<ScrollHitTestHarness />)
        magerie.flushLayout()
        advanceFrames(2)
    })

    test("getScreenRect reflects scroll offset", () => {
        const item0 = magerie.findElementByTestId("item-0")
        expect(item0).toBeDefined()

        const rectBefore = item0!.getScreenRect()

        // Scroll down by 60px
        magerie.injectScrollOnElement("scroll-container", 0, -60)
        magerie.flushLayout()
        advanceFrames(2)

        const rectAfter = item0!.getScreenRect()

        // item-0's screen Y should decrease by 60px after scrolling down
        expect(rectAfter.y).toBe(rectBefore.y - 60)
    })

    test("items scrolled out of view have correct screen rect", () => {
        const container = magerie.findElementByTestId("scroll-container")
        const item0 = magerie.findElementByTestId("item-0")
        expect(container).toBeDefined()
        expect(item0).toBeDefined()

        const containerRect = container!.getScreenRect()

        // Scroll down by 100px (item-0 should be above visible area)
        magerie.injectScrollOnElement("scroll-container", 0, -100)
        magerie.flushLayout()
        advanceFrames(2)

        const item0Rect = item0!.getScreenRect()

        // item-0 should now be above the container
        expect(item0Rect.y).toBeLessThan(containerRect.y)
    })
})

describe("Scroll Hit Testing - Multiple Scrolls", () => {
    beforeEach(() => {
        mountTestHarness(<ScrollHitTestHarness />)
        magerie.flushLayout()
        advanceFrames(2)
    })

    test("multiple scroll operations accumulate correctly", () => {
        const item0 = magerie.findElementByTestId("item-0")
        expect(item0).toBeDefined()

        const rectInitial = item0!.getScreenRect()

        // Scroll down 50px, then another 50px
        magerie.injectScrollOnElement("scroll-container", 0, -50)
        magerie.flushLayout()
        advanceFrames(2)

        magerie.injectScrollOnElement("scroll-container", 0, -50)
        magerie.flushLayout()
        advanceFrames(2)

        const rectAfter = item0!.getScreenRect()

        // Total scroll should be 100px
        expect(rectAfter.y).toBe(rectInitial.y - 100)
    })

    test("clicking works after scroll up and scroll down", () => {
        // Scroll down 200px
        magerie.injectScrollOnElement("scroll-container", 0, -200)
        magerie.flushLayout()
        advanceFrames(2)

        // Scroll back up 100px
        magerie.injectScrollOnElement("scroll-container", 0, 100)
        magerie.flushLayout()
        advanceFrames(2)

        // Net scroll is 100px down
        // item-2 should be near top, item-3 visible
        const result = magerie.injectClickOnElement("item-3")
        magerie.flushLayout()

        expect(result).toBe(true)
        expect(getText("clicked-id")).toBe("item-3")
    })
})
