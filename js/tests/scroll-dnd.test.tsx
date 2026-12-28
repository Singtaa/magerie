// Tests for scroll + drag and drop behavior
import React, { useState, useCallback, useRef } from "react"
import { describe, test, expect, beforeEach, mountTestHarness, pointerSequence } from "./framework"
import { View, Text } from "magerie-react"

// Declare test APIs
declare const magerie: {
    flushLayout: () => void
    injectPointerEvent: (type: string, x: number, y: number, options?: any) => void
    findElementByTestId: (testId: string) => any
}

const ROW_HEIGHT = 32
const ITEM_COUNT = 20
const VISIBLE_HEIGHT = 200

function ScrollDndTestComponent({ onDebug }: { onDebug?: (info: any) => void }) {
    const [dragState, setDragState] = useState({
        isDragging: false,
        draggedIndex: null as number | null,
        dropTargetIndex: null as number | null,
    })

    const containerRef = useRef<any>(null)
    const isPotentialDragRef = useRef(false)
    const dragStartYRef = useRef(0)
    const draggedIndexRef = useRef<number | null>(null)

    const handleItemPointerDown = useCallback((index: number, y: number) => {
        isPotentialDragRef.current = true
        dragStartYRef.current = y
        draggedIndexRef.current = index
        containerRef.current?.setPointerCapture?.()
    }, [])

    const handlePointerMove = useCallback((e: any) => {
        if (!isPotentialDragRef.current) return

        // scrollY is provided directly in the event - cumulative scroll offset
        // from scroll-enabled ancestors in the bubble path
        const scrollY = e.scrollY ?? 0

        // Check drag threshold
        if (!dragState.isDragging) {
            const dy = Math.abs(e.y - dragStartYRef.current)
            if (dy < 5) return

            setDragState(prev => ({
                ...prev,
                isDragging: true,
                draggedIndex: draggedIndexRef.current,
            }))
        }

        // Calculate drop target - containerY + scrollY
        const adjustedY = e.containerY + scrollY
        const itemIndex = Math.floor(adjustedY / ROW_HEIGHT)

        // Report debug info
        onDebug?.({
            scrollY,
            containerY: e.containerY,
            adjustedY,
            itemIndex,
            hasScrollY: e.scrollY !== undefined,
        })

        let dropTargetIndex: number | null = null
        if (itemIndex >= 0 && itemIndex < ITEM_COUNT && itemIndex !== draggedIndexRef.current) {
            dropTargetIndex = itemIndex
        }

        setDragState(prev => ({
            ...prev,
            dropTargetIndex,
        }))
    }, [dragState.isDragging, onDebug])

    const handlePointerUp = useCallback(() => {
        isPotentialDragRef.current = false
        containerRef.current?.releasePointerCapture?.()
        setDragState({
            isDragging: false,
            draggedIndex: null,
            dropTargetIndex: null,
        })
        draggedIndexRef.current = null
    }, [])

    const contentHeight = ITEM_COUNT * ROW_HEIGHT

    return (
        <View
            testID="scroll-dnd-container"
            ref={containerRef}
            style={{ height: VISIBLE_HEIGHT, width: 300 }}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
        >
            <View
                testID="scroll-view"
                style={{ flex: 1 }}
                scrollEnabled={true}
                contentSize={{ width: 300, height: contentHeight }}
            >
                {Array.from({ length: ITEM_COUNT }, (_, i) => (
                    <View
                        key={i}
                        testID={`item-${i}`}
                        style={{
                            position: "absolute",
                            top: i * ROW_HEIGHT,
                            left: 0,
                            right: 0,
                            height: ROW_HEIGHT,
                            backgroundColor: dragState.dropTargetIndex === i ? "#4fc3f7" : "#2a2a3e",
                        }}
                        onPointerDown={(e: any) => handleItemPointerDown(i, e.y)}
                    >
                        <Text style={{ color: "#fff" }}>Item {i}</Text>
                    </View>
                ))}
            </View>
        </View>
    )
}

describe("Scroll + DnD", () => {
    let debugInfo: any = null

    beforeEach(() => {
        debugInfo = null
        mountTestHarness(<ScrollDndTestComponent onDebug={(info) => { debugInfo = info }} />)
        magerie.flushLayout()
    })

    test("scroll view ref is available and has getScrollOffset", () => {
        const scrollView = magerie.findElementByTestId("scroll-view")
        if (!scrollView) {
            throw new Error("scroll-view element not found")
        }

        // Check if getScrollOffset exists
        if (typeof scrollView.getScrollOffset !== "function") {
            throw new Error(`getScrollOffset is not a function, got: ${typeof scrollView.getScrollOffset}`)
        }

        // Check initial scroll offset
        const offset = scrollView.getScrollOffset()
        if (!offset) {
            throw new Error("getScrollOffset returned falsy value")
        }
        expect(offset.x).toBe(0)
        expect(offset.y).toBe(0)
    })

    test("setScrollOffset changes scroll position", () => {
        const scrollView = magerie.findElementByTestId("scroll-view")

        scrollView.setScrollOffset(0, 100)
        magerie.flushLayout()

        // Verify it changed
        const offset = scrollView.getScrollOffset()
        expect(offset.y).toBe(100)
    })

    test("drag without scroll - drop target matches visual position", () => {
        const item0Rect = magerie.findElementByTestId("item-0").getScreenRect()
        const startX = item0Rect.x + 10
        const startY = item0Rect.y + ROW_HEIGHT / 2

        // Start drag on item 0
        pointerSequence([{ type: "down", x: startX, y: startY }], { flush: "layout" })

        // Move to item 2 position (2 * ROW_HEIGHT from top)
        const targetY = item0Rect.y + 2 * ROW_HEIGHT + ROW_HEIGHT / 2
        pointerSequence([{ type: "move", x: startX, y: startY + 10 }], { flush: "none" }) // Cross threshold
        pointerSequence([{ type: "move", x: startX, y: targetY }], { flush: "layout" })

        // Check debug info
        expect(debugInfo).toBeTruthy()
        expect(debugInfo.scrollY).toBe(0)
        expect(debugInfo.itemIndex).toBe(2)

        // End drag
        pointerSequence([{ type: "up", x: startX, y: targetY }], { flush: "layout" })
    })

    test("drag with scroll offset - drop target accounts for scroll", () => {
        const scrollView = magerie.findElementByTestId("scroll-view")
        const container = magerie.findElementByTestId("scroll-dnd-container")
        if (!scrollView) throw new Error("scroll-view not found")
        if (!container) throw new Error("container not found")

        const containerRect = container.getScreenRect()

        // Scroll down 3 items (96px)
        const scrollAmount = 3 * ROW_HEIGHT  // 96px
        scrollView.setScrollOffset(0, scrollAmount)
        magerie.flushLayout()

        // Verify scroll offset was set
        const offset = scrollView.getScrollOffset()
        if (offset.y !== scrollAmount) {
            throw new Error(`setScrollOffset failed: expected ${scrollAmount}, got ${offset.y}`)
        }

        // Now the first visible item should be item 3
        // Start drag at top of visible area
        const startX = containerRect.x + 10
        const startY = containerRect.y + ROW_HEIGHT / 2  // Middle of first visible row

        // First, pointer down on item
        pointerSequence([{ type: "down", x: startX, y: startY }], { flush: "layout" })

        // Move past threshold to start drag
        pointerSequence([{ type: "move", x: startX, y: startY + 10 }], { flush: "layout" })

        // Check debug info
        if (!debugInfo) {
            throw new Error("debugInfo is null - onPointerMove handler not called or onDebug not invoked")
        }

        // Verify scrollY is provided in the pointer event
        if (!debugInfo.hasScrollY) {
            throw new Error("scrollY not available in pointer event")
        }

        // Check values
        const info = `scrollY=${debugInfo.scrollY}, containerY=${debugInfo.containerY}, adjustedY=${debugInfo.adjustedY}, itemIndex=${debugInfo.itemIndex}`

        if (debugInfo.scrollY !== scrollAmount) {
            throw new Error(`scrollY mismatch: expected ${scrollAmount}, got ${debugInfo.scrollY}. ${info}`)
        }

        // itemIndex should be 3 (first visible after scrolling 3 items)
        // Because: adjustedY = containerY + scrollY, itemIndex = floor(adjustedY / ROW_HEIGHT)
        // If containerY ≈ 16 (middle of first visible row), adjustedY = 16 + 96 = 112, itemIndex = floor(112/32) = 3
        if (debugInfo.itemIndex !== 3) {
            throw new Error(`itemIndex mismatch: expected 3, got ${debugInfo.itemIndex}. ${info}`)
        }

        pointerSequence([{ type: "up", x: startX, y: startY + 10 }], { flush: "layout" })
    })

    test("drag to item below visible area triggers correct index", () => {
        const scrollView = magerie.findElementByTestId("scroll-view")
        const container = magerie.findElementByTestId("scroll-dnd-container")
        const containerRect = container.getScreenRect()

        // Scroll to middle of list
        const scrollAmount = 5 * ROW_HEIGHT
        scrollView.setScrollOffset(0, scrollAmount)
        magerie.flushLayout()

        // Start drag on visible item (item 5 is at top)
        const startX = containerRect.x + 10
        const startY = containerRect.y + ROW_HEIGHT / 2

        pointerSequence([
            { type: "down", x: startX, y: startY },
            { type: "move", x: startX, y: startY + 10 },
        ], { flush: "layout" })

        // Move down 3 rows within the visible area
        const targetY = containerRect.y + 3 * ROW_HEIGHT + ROW_HEIGHT / 2
        pointerSequence([{ type: "move", x: startX, y: targetY }], { flush: "layout" })

        // Should be item 8 (5 + 3)
        expect(debugInfo.itemIndex).toBe(8)

        pointerSequence([{ type: "up", x: startX, y: targetY }], { flush: "none" })
    })
})
