// Isolated test for drag and drop with scrolling
// Debug: scroll offset tracking, drop target calculation, visual indicators

import React, { useState, useCallback, useRef, useMemo } from "react"
import { createApp, View, Text } from "magerie-react"

const ROW_HEIGHT = 32
const ITEM_COUNT = 30
const VISIBLE_HEIGHT = 400

interface DragState {
    isDragging: boolean
    draggedIndex: number | null
    dropTargetIndex: number | null
    dropPosition: "before" | "after" | "inside" | null
    cursorY: number
}

// Generate test items
const items = Array.from({ length: ITEM_COUNT }, (_, i) => ({
    id: `item-${i}`,
    name: `Item ${i}`,
    isFolder: i % 5 === 0,  // Every 5th item is a folder
}))

function ScrollDndTest() {
    const [dragState, setDragState] = useState<DragState>({
        isDragging: false,
        draggedIndex: null,
        dropTargetIndex: null,
        dropPosition: null,
        cursorY: 0,
    })

    // Refs for drag tracking
    const getContainerEl = () => magerie.findElementByTestId("scroll-dnd-container")
    const isPotentialDragRef = useRef(false)
    const dragStartYRef = useRef(0)
    const draggedIndexRef = useRef<number | null>(null)

    const [debugInfo, setDebugInfo] = useState({
        scrollY: 0,
        containerY: 0,
        adjustedY: 0,
        itemIndex: -1,
    })

    // Get scroll view element for auto-scroll (setScrollOffset)
    const getScrollViewElement = useCallback(() => {
        return magerie?.findElementByTestId?.("scroll-dnd-list")
    }, [])

    const handlePointerDown = useCallback((index: number, y: number) => {
        isPotentialDragRef.current = true
        dragStartYRef.current = y
        draggedIndexRef.current = index
        getContainerEl()?.setPointerCapture?.()
    }, [])

    const handlePointerMove = useCallback((e: { x: number; y: number; containerY: number; scrollX: number; scrollY: number }) => {
        if (!isPotentialDragRef.current) return

        // scrollY is provided directly in the event - cumulative scroll offset from ancestors
        let currentScrollY = e.scrollY

        // Check drag threshold
        if (!dragState.isDragging) {
            const dy = Math.abs(e.y - dragStartYRef.current)
            if (dy < 5) return  // Haven't crossed threshold yet

            // Start dragging
            setDragState(prev => ({
                ...prev,
                isDragging: true,
                draggedIndex: draggedIndexRef.current,
            }))
        }

        // Auto-scroll when near edges
        const SCROLL_EDGE = 40
        const SCROLL_SPEED = 8
        const maxScroll = Math.max(0, ITEM_COUNT * ROW_HEIGHT - VISIBLE_HEIGHT)

        // For auto-scroll, we still need the element to call setScrollOffset
        const scrollViewElement = getScrollViewElement()
        if (e.containerY < SCROLL_EDGE && currentScrollY > 0) {
            const newScrollY = Math.max(0, currentScrollY - SCROLL_SPEED)
            scrollViewElement?.setScrollOffset?.(0, newScrollY)
            currentScrollY = newScrollY
        } else if (e.containerY > VISIBLE_HEIGHT - SCROLL_EDGE && currentScrollY < maxScroll) {
            const newScrollY = Math.min(maxScroll, currentScrollY + SCROLL_SPEED)
            scrollViewElement?.setScrollOffset?.(0, newScrollY)
            currentScrollY = newScrollY
        }

        // Calculate drop target
        // containerY is relative to the container with the handler
        // scrollY gives us the cumulative scroll offset to convert to content position
        const adjustedY = e.containerY + currentScrollY
        const itemIndex = Math.floor(adjustedY / ROW_HEIGHT)

        // Update debug info
        setDebugInfo({
            scrollY: currentScrollY,
            containerY: e.containerY,
            adjustedY,
            itemIndex,
        })

        // Calculate drop position
        let dropPosition: "before" | "after" | "inside" | null = null
        let dropTargetIndex: number | null = null

        if (itemIndex >= 0 && itemIndex < ITEM_COUNT && itemIndex !== draggedIndexRef.current) {
            dropTargetIndex = itemIndex
            const yInRow = adjustedY % ROW_HEIGHT
            const isFolder = items[itemIndex].isFolder

            if (isFolder && yInRow > 8 && yInRow < 24) {
                dropPosition = "inside"
            } else if (yInRow < ROW_HEIGHT / 2) {
                dropPosition = "before"
            } else {
                dropPosition = "after"
            }
        }

        setDragState(prev => ({
            ...prev,
            dropTargetIndex,
            dropPosition,
            cursorY: e.y,
        }))
    }, [dragState.isDragging, getScrollViewElement])

    const handlePointerUp = useCallback(() => {
        isPotentialDragRef.current = false
        getContainerEl()?.releasePointerCapture?.()

        if (dragState.isDragging && dragState.dropTargetIndex !== null) {
            console.log(`Drop: item ${dragState.draggedIndex} -> ${dragState.dropPosition} item ${dragState.dropTargetIndex}`)
        }

        setDragState({
            isDragging: false,
            draggedIndex: null,
            dropTargetIndex: null,
            dropPosition: null,
            cursorY: 0,
        })
        draggedIndexRef.current = null
    }, [dragState])

    const contentHeight = ITEM_COUNT * ROW_HEIGHT

    return (
        <View style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 20 }}>
            <Text style={{ color: "#fff", fontSize: 16, marginBottom: 10 }}>
                Scroll + DnD Test
            </Text>

            {/* Debug info */}
            <View style={{ marginBottom: 10, padding: 10, backgroundColor: "#2a2a3e", borderRadius: 4 }}>
                <Text style={{ color: "#888", fontSize: 11 }}>
                    scrollY: {debugInfo.scrollY} | containerY: {debugInfo.containerY} | adjustedY: {debugInfo.adjustedY} | itemIndex: {debugInfo.itemIndex}
                </Text>
                <Text style={{ color: "#888", fontSize: 11 }}>
                    isDragging: {dragState.isDragging ? "yes" : "no"} | draggedIndex: {dragState.draggedIndex ?? "none"} | dropTarget: {dragState.dropTargetIndex ?? "none"} ({dragState.dropPosition ?? "none"})
                </Text>
            </View>

            {/* Scrollable list container */}
            <View
                testID="scroll-dnd-container"
                style={{
                    height: VISIBLE_HEIGHT,
                    backgroundColor: "#252540",
                    borderRadius: 4,
                    overflow: "hidden",
                }}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
            >
                <View
                    testID="scroll-dnd-list"
                    style={{ flex: 1 }}
                    scrollEnabled={true}
                    contentSize={{ width: 300, height: contentHeight }}
                >
                    {items.map((item, index) => {
                        const isDropTarget = dragState.dropTargetIndex === index
                        const isDragged = dragState.draggedIndex === index

                        return (
                            <View
                                key={item.id}
                                style={{
                                    position: "absolute",
                                    top: index * ROW_HEIGHT,
                                    left: 0,
                                    right: 0,
                                    height: ROW_HEIGHT,
                                }}
                            >
                                <ListItem
                                    item={item}
                                    index={index}
                                    isDropTarget={isDropTarget}
                                    dropPosition={isDropTarget ? dragState.dropPosition : null}
                                    isDragged={isDragged}
                                    isDragging={dragState.isDragging}
                                    onPointerDown={handlePointerDown}
                                />
                            </View>
                        )
                    })}
                </View>
            </View>

            {/* Drag preview */}
            {dragState.isDragging && dragState.draggedIndex !== null && (
                <View
                    style={{
                        position: "absolute",
                        left: 100,
                        top: dragState.cursorY - 16,
                        backgroundColor: "#4a4a6a",
                        paddingHorizontal: 12,
                        paddingVertical: 6,
                        borderRadius: 4,
                        opacity: 0.9,
                        pointerEvents: "none",
                    }}
                >
                    <Text style={{ color: "#fff", fontSize: 13 }}>
                        {items[dragState.draggedIndex].name}
                    </Text>
                </View>
            )}
        </View>
    )
}

interface ListItemProps {
    item: { id: string; name: string; isFolder: boolean }
    index: number
    isDropTarget: boolean
    dropPosition: "before" | "after" | "inside" | null
    isDragged: boolean
    isDragging: boolean
    onPointerDown: (index: number, y: number) => void
}

function ListItem({
    item,
    index,
    isDropTarget,
    dropPosition,
    isDragged,
    isDragging,
    onPointerDown,
}: ListItemProps) {
    const [isHovered, setIsHovered] = useState(false)

    const handlePointerDown = useCallback((e: { x: number; y: number }) => {
        onPointerDown(index, e.y)
    }, [index, onPointerDown])

    // Determine background color
    const backgroundColor = isDropTarget && dropPosition === "inside"
        ? "rgba(79, 195, 247, 0.3)"
        : isDragged
        ? "#3d3d5c"
        : isHovered && !isDragging
        ? "#2a2a3e"
        : "transparent"

    // Border for folder drop target
    const borderStyle = isDropTarget && dropPosition === "inside"
        ? { borderWidth: 1, borderColor: "#4fc3f7" }
        : { borderWidth: 0 }

    return (
        <View
            style={{
                position: "relative",
                height: ROW_HEIGHT,
                flexDirection: "row",
                alignItems: "center",
                paddingHorizontal: 12,
                backgroundColor,
                ...borderStyle,
            }}
            onPointerEnter={() => setIsHovered(true)}
            onPointerLeave={() => setIsHovered(false)}
            onPointerDown={handlePointerDown}
        >
            {/* Drop indicator line */}
            {isDropTarget && dropPosition && dropPosition !== "inside" && (
                <View
                    style={{
                        position: "absolute",
                        left: 12,
                        right: 12,
                        height: 2,
                        backgroundColor: "#4fc3f7",
                        top: dropPosition === "before" ? 0 : ROW_HEIGHT - 2,
                    }}
                >
                    {/* Dot */}
                    <View
                        style={{
                            position: "absolute",
                            left: -4,
                            top: -3,
                            width: 8,
                            height: 8,
                            borderRadius: 4,
                            backgroundColor: "#4fc3f7",
                        }}
                    />
                </View>
            )}

            {/* Icon */}
            <View
                style={{
                    width: 20,
                    height: 20,
                    marginRight: 8,
                    backgroundColor: item.isFolder ? "#f4a261" : "#4a9eff",
                    borderRadius: item.isFolder ? 2 : 4,
                }}
            />

            {/* Name */}
            <Text style={{ color: "#e0e0f0", fontSize: 13 }}>
                {item.name} {item.isFolder ? "(folder)" : ""}
            </Text>
        </View>
    )
}

createApp(<ScrollDndTest />, { nativeTitlebar: true })
