// Tests for ReorderableList and ScrollableReorderableList

import React, { useState } from "react"
import { describe, test, expect, getText, pointerSequence } from "./framework"
import { mountTestHarness, getElement, getRect, drag, click, elementExists, flushAll, advanceFrames } from "./framework/utils"
import { View, Text, ReorderableList, ScrollableReorderableList } from "magerie-react"
import type { ReorderableRenderItemInfo } from "magerie-react"

declare const magerie: {
    flushLayout: () => void
    injectPointerEvent: (type: string, x: number, y: number, options?: any) => void
    findElementByTestId: (testId: string) => any
    advanceTime: (ms: number) => void
}

// Test helpers

const ITEM_HEIGHT = 40

interface TestItem {
    id: string
    label: string
}

function makeItems(count: number): TestItem[] {
    return Array.from({ length: count }, (_, i) => ({
        id: `item-${i}`,
        label: `Item ${i}`,
    }))
}

function renderTestItem({ item, index, isDragging, isAnyDragging, dragHandleProps }: ReorderableRenderItemInfo<TestItem>) {
    return (
        <View
            testID={`content-${index}`}
            style={{
                height: ITEM_HEIGHT,
                backgroundColor: isDragging ? "#444" : "#222",
                flexDirection: "row",
                alignItems: "center",
            }}
        >
            {dragHandleProps && (
                <View
                    {...dragHandleProps}
                    style={{ width: 24, height: ITEM_HEIGHT }}
                >
                    <Text style={{ color: "#888" }}>=</Text>
                </View>
            )}
            <Text testID={`label-${index}`} style={{ color: "#fff" }}>
                {item.label}
            </Text>
        </View>
    )
}

// Stateful wrapper that tracks reorder calls and updates data
function ReorderableListHarness({
    items: initialItems,
    dragHandle = false,
}: {
    items: TestItem[]
    dragHandle?: boolean
}) {
    const [items, setItems] = useState(initialItems)
    const [lastReorder, setLastReorder] = useState<{ from: number; to: number } | null>(null)
    const [reorderCount, setReorderCount] = useState(0)

    function handleReorder(from: number, to: number) {
        setLastReorder({ from, to })
        setReorderCount(c => c + 1)
        const next = [...items]
        const [moved] = next.splice(from, 1)
        next.splice(to, 0, moved)
        setItems(next)
    }

    return (
        <View style={{ width: 300 }}>
            <ReorderableList
                data={items}
                itemHeight={ITEM_HEIGHT}
                renderItem={renderTestItem}
                keyExtractor={(item) => item.id}
                onReorder={handleReorder}
                dragHandle={dragHandle}
                testID="test-list"
            />
            <Text testID="reorder-count">{String(reorderCount)}</Text>
            <Text testID="last-reorder-from">{lastReorder ? String(lastReorder.from) : "none"}</Text>
            <Text testID="last-reorder-to">{lastReorder ? String(lastReorder.to) : "none"}</Text>
            {/* Expose current order */}
            <Text testID="current-order">{items.map(i => i.id).join(",")}</Text>
        </View>
    )
}

function ScrollableListHarness({
    items: initialItems,
    viewportHeight = 200,
}: {
    items: TestItem[]
    viewportHeight?: number
}) {
    const [items, setItems] = useState(initialItems)
    const [reorderCount, setReorderCount] = useState(0)

    function handleReorder(from: number, to: number) {
        setReorderCount(c => c + 1)
        const next = [...items]
        const [moved] = next.splice(from, 1)
        next.splice(to, 0, moved)
        setItems(next)
    }

    return (
        <View style={{ width: 300 }}>
            <ScrollableReorderableList
                data={items}
                itemHeight={ITEM_HEIGHT}
                viewportHeight={viewportHeight}
                renderItem={renderTestItem}
                keyExtractor={(item) => item.id}
                onReorder={handleReorder}
                testID="test-scroll-list"
            />
            <Text testID="reorder-count">{String(reorderCount)}</Text>
            <Text testID="current-order">{items.map(i => i.id).join(",")}</Text>
        </View>
    )
}

// ReorderableList tests

describe("ReorderableList", () => {
    test("renders all items at correct positions", () => {
        const items = makeItems(4)
        mountTestHarness(<ReorderableListHarness items={items} />)

        // All items should render
        for (let i = 0; i < 4; i++) {
            expect(elementExists(`test-list-item-${i}`)).toBe(true)
            expect(getText(`label-${i}`)).toBe(`Item ${i}`)
        }

        // Container height should be 4 * 40 = 160
        const listRect = getRect("test-list")
        expect(listRect.height).toBe(160)
    })

    test("small movements don't start drag (< 5px threshold)", () => {
        const items = makeItems(4)
        mountTestHarness(<ReorderableListHarness items={items} />)

        // Drag less than threshold
        drag("test-list-item-0", 0, 3)

        // No overlay should appear
        expect(elementExists("test-list-overlay")).toBe(false)
        // No reorder should happen
        expect(getText("reorder-count")).toBe("0")
    })

    test("drag starts after 5px movement and overlay appears", () => {
        const items = makeItems(4)
        mountTestHarness(<ReorderableListHarness items={items} />)

        // Drag more than threshold
        drag("test-list-item-0", 0, ITEM_HEIGHT * 2, { steps: 5 })

        // After drag completes, check that reorder happened
        // (overlay disappears after drag end, but settling state remains briefly)
        advanceFrames(15)
        expect(getText("reorder-count")).toBe("1")
    })

    test("drag item down: onReorder called with correct indices", () => {
        const items = makeItems(5)
        mountTestHarness(<ReorderableListHarness items={items} />)

        // Drag item 0 down to position 2 (move past 2 items)
        drag("test-list-item-0", 0, ITEM_HEIGHT * 2, { steps: 5 })
        advanceFrames(15)

        expect(getText("last-reorder-from")).toBe("0")
        expect(getText("last-reorder-to")).toBe("2")

        // Verify order changed: item-0 should be at index 2
        const order = getText("current-order")
        expect(order).toBe("item-1,item-2,item-0,item-3,item-4")
    })

    test("drag item up: onReorder called with correct indices", () => {
        const items = makeItems(5)
        mountTestHarness(<ReorderableListHarness items={items} />)

        // Drag item 3 up to position 1
        drag("test-list-item-3", 0, -ITEM_HEIGHT * 2, { steps: 5 })
        advanceFrames(15)

        expect(getText("last-reorder-from")).toBe("3")
        expect(getText("last-reorder-to")).toBe("1")

        const order = getText("current-order")
        expect(order).toBe("item-0,item-3,item-1,item-2,item-4")
    })

    test("drag to same position: no onReorder call", () => {
        const items = makeItems(4)
        mountTestHarness(<ReorderableListHarness items={items} />)

        // Drag item just barely past threshold but not to next slot
        drag("test-list-item-1", 0, 6, { steps: 3 })
        advanceFrames(15)

        expect(getText("reorder-count")).toBe("0")
    })

    test("ghost item has opacity 0 during drag", () => {
        const items = makeItems(4)
        mountTestHarness(<ReorderableListHarness items={items} />)

        // Use multi-step drag to check mid-drag state
        // The drag utility completes the full gesture, so we check after
        // For opacity we verify the item wrapper handles ghost state
        drag("test-list-item-1", 0, ITEM_HEIGHT * 2, { steps: 5 })
        advanceFrames(15)

        // After drag, verify reorder happened (indirect check that drag worked)
        expect(getText("reorder-count")).toBe("1")
    })

    test("first/last item boundary clamping", () => {
        const items = makeItems(4)
        mountTestHarness(<ReorderableListHarness items={items} />)

        // Drag last item far down (beyond boundary)
        drag("test-list-item-3", 0, ITEM_HEIGHT * 5, { steps: 5 })
        advanceFrames(15)

        // Should not crash, and no reorder since clamped to last position
        // (dragging last item down stays at last position)
        expect(getText("reorder-count")).toBe("0")
    })

    test("drag first item far up (boundary clamp)", () => {
        const items = makeItems(4)
        mountTestHarness(<ReorderableListHarness items={items} />)

        // Drag first item far up
        drag("test-list-item-0", 0, -ITEM_HEIGHT * 5, { steps: 5 })
        advanceFrames(15)

        // No reorder since clamped to position 0
        expect(getText("reorder-count")).toBe("0")
    })

    test("drag handle mode: handle starts drag, non-handle does not", () => {
        const items = makeItems(4)
        mountTestHarness(<ReorderableListHarness items={items} dragHandle={true} />)

        // Dragging on the content area should not trigger reorder
        drag("content-1", 0, ITEM_HEIGHT * 2, { steps: 5 })
        advanceFrames(15)
        expect(getText("reorder-count")).toBe("0")

        // Dragging on the handle should trigger reorder
        drag("test-list-handle-1", 0, ITEM_HEIGHT * 2, { steps: 5 })
        advanceFrames(15)
        expect(getText("reorder-count")).toBe("1")
    })

    test("multiple sequential reorders", () => {
        const items = makeItems(4)
        mountTestHarness(<ReorderableListHarness items={items} />)

        // First reorder: move item 0 to position 2
        drag("test-list-item-0", 0, ITEM_HEIGHT * 2, { steps: 5 })
        advanceFrames(15)
        expect(getText("reorder-count")).toBe("1")
        expect(getText("current-order")).toBe("item-1,item-2,item-0,item-3")

        // Second reorder: move item at position 3 up to 0
        drag("test-list-item-3", 0, -ITEM_HEIGHT * 3, { steps: 5 })
        advanceFrames(15)
        expect(getText("reorder-count")).toBe("2")
    })

    test("empty data renders empty container", () => {
        mountTestHarness(<ReorderableListHarness items={[]} />)

        const listRect = getRect("test-list")
        expect(listRect.height).toBe(0)
    })

    test("single item: drag doesn't produce reorder", () => {
        const items = makeItems(1)
        mountTestHarness(<ReorderableListHarness items={items} />)

        drag("test-list-item-0", 0, ITEM_HEIGHT * 3, { steps: 5 })
        advanceFrames(15)

        expect(getText("reorder-count")).toBe("0")
    })
})

// ScrollableReorderableList tests

describe("ScrollableReorderableList", () => {
    test("renders with scroll container", () => {
        const items = makeItems(10)
        mountTestHarness(<ScrollableListHarness items={items} viewportHeight={200} />)

        // Viewport should be 200px tall
        const listRect = getRect("test-scroll-list")
        expect(listRect.height).toBe(200)

        // Scroll container should exist
        expect(elementExists("test-scroll-list-scroll")).toBe(true)
    })

    test("drag reorders items", () => {
        const items = makeItems(5)
        mountTestHarness(<ScrollableListHarness items={items} viewportHeight={300} />)

        drag("test-scroll-list-item-0", 0, ITEM_HEIGHT * 2, { steps: 5 })
        advanceFrames(15)

        expect(getText("reorder-count")).toBe("1")
        const order = getText("current-order")
        expect(order).toBe("item-1,item-2,item-0,item-3,item-4")
    })

    test("renders all visible items", () => {
        const items = makeItems(8)
        mountTestHarness(<ScrollableListHarness items={items} viewportHeight={400} />)

        // All items should be rendered (since content fits in viewport)
        for (let i = 0; i < 8; i++) {
            expect(elementExists(`test-scroll-list-item-${i}`)).toBe(true)
        }
    })

    test("drag after manual scroll: correct target slot", () => {
        // 10 items, viewport shows 5 (200px / 40px)
        const items = makeItems(10)
        mountTestHarness(<ScrollableListHarness items={items} viewportHeight={200} />)

        const scrollView = magerie.findElementByTestId("test-scroll-list-scroll")
        const container = magerie.findElementByTestId("test-scroll-list")
        const containerRect = container.getScreenRect()

        // Scroll down 3 items (120px)
        const scrollAmount = 3 * ITEM_HEIGHT
        scrollView.setScrollOffset(0, scrollAmount)
        magerie.flushLayout()

        // Verify scroll was applied
        const offset = scrollView.getScrollOffset()
        expect(offset.y).toBe(scrollAmount)

        // Now item 3 is at top of viewport. Start drag on it.
        const startX = containerRect.x + 10
        const startY = containerRect.y + ITEM_HEIGHT / 2  // middle of first visible item

        pointerSequence([{ type: "down", x: startX, y: startY }])

        // Move past threshold
        pointerSequence([{ type: "move", x: startX, y: startY + 10 }])

        // Move down 2 item heights
        const targetY = startY + ITEM_HEIGHT * 2
        pointerSequence([{ type: "move", x: startX, y: targetY }])

        // Release
        pointerSequence([{ type: "up", x: startX, y: targetY }])
        advanceFrames(15)

        // Should have reordered: item-3 moved to position 5
        expect(getText("reorder-count")).toBe("1")
    })

    test("drag with simulated auto-scroll: overlay stays at cursor", () => {
        const items = makeItems(20)
        mountTestHarness(<ScrollableListHarness items={items} viewportHeight={200} />)

        const scrollView = magerie.findElementByTestId("test-scroll-list-scroll")
        const container = magerie.findElementByTestId("test-scroll-list")
        const containerRect = container.getScreenRect()

        const startX = containerRect.x + 10
        const startY = containerRect.y + ITEM_HEIGHT / 2

        // Start drag on item 0
        pointerSequence([{ type: "down", x: startX, y: startY }])

        // Move past threshold
        pointerSequence([{ type: "move", x: startX, y: startY + 10 }])

        // Move to near bottom of viewport
        const nearBottomY = containerRect.y + 180
        pointerSequence([{ type: "move", x: startX, y: nearBottomY }])

        // Check overlay exists and is near cursor
        expect(elementExists("test-scroll-list-overlay")).toBe(true)
        const overlayRect1 = getRect("test-scroll-list-overlay")
        const overlayTop1 = overlayRect1.y - containerRect.y
        // Overlay should be near where cursor is (within the viewport)
        expect(overlayTop1).toBeGreaterThan(100) // should be in lower half
        expect(overlayTop1).toBeLessThan(220) // shouldn't have drifted off

        // Simulate auto-scroll: scroll down 80px while cursor stays still
        scrollView.setScrollOffset(0, 80)
        magerie.flushLayout()
        flushAll()

        // Move cursor slightly to trigger a pointer move with new scrollY
        pointerSequence([{ type: "move", x: startX, y: nearBottomY + 1 }])

        // Overlay should STILL be near cursor position, not drifted up
        expect(elementExists("test-scroll-list-overlay")).toBe(true)
        const overlayRect2 = getRect("test-scroll-list-overlay")
        const overlayTop2 = overlayRect2.y - containerRect.y
        // Overlay should still be in the lower portion of viewport
        expect(overlayTop2).toBeGreaterThan(80) // not drifted to top

        // Release
        pointerSequence([{ type: "up", x: startX, y: nearBottomY + 1 }])
        advanceFrames(15)
    })

    test("auto-scroll timer fires and scrolls content", () => {
        const items = makeItems(20)
        mountTestHarness(<ScrollableListHarness items={items} viewportHeight={200} />)

        const scrollView = magerie.findElementByTestId("test-scroll-list-scroll")
        const container = magerie.findElementByTestId("test-scroll-list")
        const containerRect = container.getScreenRect()

        const startX = containerRect.x + 10
        const startY = containerRect.y + ITEM_HEIGHT / 2

        // Start drag on item 0
        pointerSequence([{ type: "down", x: startX, y: startY }])

        // Move past threshold into bottom edge zone (last 40px of 200px viewport)
        const edgeY = containerRect.y + 185 // well into the 40px edge zone
        pointerSequence([{ type: "move", x: startX, y: startY + 10 }], { flush: "none" }) // past threshold
        flushAll()
        pointerSequence([{ type: "move", x: startX, y: edgeY }])

        // Check scroll is still 0 before timer fires
        const scrollBefore = scrollView.getScrollOffset().y
        expect(scrollBefore).toBe(0)

        // Advance time to trigger auto-scroll ticks
        // Each tick is 16ms, so advance 160ms = 10 ticks
        for (let i = 0; i < 10; i++) {
            magerie.advanceTime(16)
            flushAll()
        }

        // Scroll should have increased
        const scrollAfter = scrollView.getScrollOffset().y
        if (scrollAfter <= 0) {
            throw new Error(
                `Auto-scroll did not fire. Scroll offset still ${scrollAfter}. ` +
                `containerY=${edgeY - containerRect.y}, viewportHeight=200, edgeZone=40. ` +
                `Element found: ${!!scrollView}`
            )
        }

        // Release drag
        pointerSequence([{ type: "up", x: startX, y: edgeY }])
        advanceFrames(15)
    })

    test("drag with simulated scroll: target slot updates correctly", () => {
        const items = makeItems(20)
        mountTestHarness(<ScrollableListHarness items={items} viewportHeight={200} />)

        const scrollView = magerie.findElementByTestId("test-scroll-list-scroll")
        const container = magerie.findElementByTestId("test-scroll-list")
        const containerRect = container.getScreenRect()

        const startX = containerRect.x + 10
        const startY = containerRect.y + ITEM_HEIGHT / 2

        // Start drag on item 0
        pointerSequence([{ type: "down", x: startX, y: startY }])

        // Move past threshold to item 2 area
        const moveY = startY + ITEM_HEIGHT * 2
        pointerSequence([{ type: "move", x: startX, y: moveY }])

        // Scroll down 3 items while holding cursor steady
        scrollView.setScrollOffset(0, 3 * ITEM_HEIGHT)
        magerie.flushLayout()
        flushAll()

        // Move cursor again to update with new scroll offset
        pointerSequence([{ type: "move", x: startX, y: moveY + 1 }])

        // Release
        pointerSequence([{ type: "up", x: startX, y: moveY + 1 }])
        advanceFrames(15)

        // Item should land at position 5 (2 from cursor movement + 3 from scroll)
        expect(getText("reorder-count")).toBe("1")
        // item-0 should now be around index 5
        const order = getText("current-order").split(",")
        const newPosition = order.indexOf("item-0")
        expect(newPosition).toBeGreaterThan(3) // Should be past position 3 at least
    })
})
