// idle -> pending -> dragging -> settling -> idle.
//
// The item or handle sets "pending" synchronously and lets the event bubble;
// the container's onPointerDown then captures on itself, so moves and the up
// arrive even outside its bounds.
//
// Scroll is read natively (getScrollOffset), since tracking it in refs
// desyncs. recalculateTarget lets auto-scroll ticks move the target while
// the cursor holds still at an edge.
//
// Deltas are in the container's layout space (utils/localPointer): on the
// zoomed board (the Layers popover) screen-px deltas pick the wrong slot.

import { useState, useCallback, useRef, useEffect } from "react"
import type { PointerEvent } from "../../styles"
import { localPointer } from "../../utils"
import type { ReorderDragState, UseReorderDragOptions, UseReorderDragResult } from "./types"

const DRAG_THRESHOLD = 5
const SETTLE_DURATION = 150 // ms, matches the CSS transition

const IDLE_STATE: ReorderDragState = {
    phase: "idle",
    sourceIndex: null,
    targetSlot: null,
    dragOffsetY: 0,
}

export function useReorderDrag({
    itemCount,
    itemHeight,
    dragHandle,
    onReorder,
    onDragMove,
    scrollElementTestId,
}: UseReorderDragOptions): UseReorderDragResult {
    const [state, setState] = useState<ReorderDragState>(IDLE_STATE)

    const phaseRef = useRef<ReorderDragState["phase"]>("idle")
    const sourceIndexRef = useRef<number | null>(null)
    const targetSlotRef = useRef<number | null>(null)
    // Screen y until the container captures and re-bases it.
    const dragStartY = useRef(0)
    const lastYRef = useRef(0)
    const capturedTarget = useRef<any>(null)
    const settlingTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
    const scrollOffsetAtStartRef = useRef(0)
    const itemCountRef = useRef(itemCount)
    const onReorderRef = useRef(onReorder)
    const onDragMoveRef = useRef(onDragMove)

    itemCountRef.current = itemCount
    onReorderRef.current = onReorder
    onDragMoveRef.current = onDragMove

    const getNativeScrollY = useCallback((): number => {
        if (!scrollElementTestId) return 0
        const el = magerie?.findElementByTestId?.(scrollElementTestId)
        return el?.getScrollOffset?.()?.y ?? 0
    }, [scrollElementTestId])

    useEffect(() => {
        return () => {
            if (settlingTimer.current) {
                clearTimeout(settlingTimer.current)
            }
        }
    }, [])

    const updateTargetSlot = useCallback((deltaY: number, sourceIdx: number) => {
        const currentScroll = getNativeScrollY()
        const scrollDelta = currentScroll - scrollOffsetAtStartRef.current
        const centerY = sourceIdx * itemHeight + itemHeight / 2 + deltaY + scrollDelta
        const newTargetSlot = Math.max(0, Math.min(itemCountRef.current - 1,
            Math.floor(centerY / itemHeight)
        ))

        targetSlotRef.current = newTargetSlot

        setState({
            phase: "dragging",
            sourceIndex: sourceIdx,
            targetSlot: newTargetSlot,
            dragOffsetY: deltaY,
        })
    }, [itemHeight, getNativeScrollY])

    // No capture here: the container's onPointerDown does it as the event
    // bubbles.
    const startPending = useCallback((index: number, screenY: number) => {
        if (settlingTimer.current) {
            clearTimeout(settlingTimer.current)
            settlingTimer.current = null
        }

        phaseRef.current = "pending"
        sourceIndexRef.current = index
        targetSlotRef.current = index
        dragStartY.current = screenY
        lastYRef.current = screenY
        scrollOffsetAtStartRef.current = getNativeScrollY()

        setState({
            phase: "pending",
            sourceIndex: index,
            targetSlot: index,
            dragOffsetY: 0,
        })
    }, [getNativeScrollY])

    // Runs after the item's handler (bubbling).
    const handlePointerDown = useCallback((e: PointerEvent) => {
        if (phaseRef.current !== "pending") return
        e.currentTarget.setPointerCapture()
        capturedTarget.current = e.currentTarget
        dragStartY.current = localPointer(e, capturedTarget.current).y
        lastYRef.current = dragStartY.current
        e.stopPropagation()
    }, [])

    const handlePointerMove = useCallback((e: PointerEvent) => {
        if (phaseRef.current === "idle" || phaseRef.current === "settling") return

        const y = capturedTarget.current ? localPointer(e, capturedTarget.current).y : e.y
        const deltaY = y - dragStartY.current
        lastYRef.current = y

        if (phaseRef.current === "pending") {
            if (Math.abs(deltaY) <= DRAG_THRESHOLD) return
            phaseRef.current = "dragging"
        }

        const sourceIdx = sourceIndexRef.current!
        updateTargetSlot(deltaY, sourceIdx)

        onDragMoveRef.current?.(localPointer(e, capturedTarget.current).y)
    }, [updateTargetSlot])

    const recalculateTarget = useCallback(() => {
        if (phaseRef.current !== "dragging") return
        const deltaY = lastYRef.current - dragStartY.current
        const sourceIdx = sourceIndexRef.current!
        updateTargetSlot(deltaY, sourceIdx)
    }, [updateTargetSlot])

    const handlePointerUp = useCallback(() => {
        if (phaseRef.current === "idle" || phaseRef.current === "settling") return

        if (capturedTarget.current) {
            capturedTarget.current.releasePointerCapture()
            capturedTarget.current = null
        }

        const sourceIdx = sourceIndexRef.current!
        const finalSlot = targetSlotRef.current!
        const didReorder = phaseRef.current === "dragging" && finalSlot !== sourceIdx

        // Settling before onReorder, so the re-render sees reset indices.
        phaseRef.current = "settling"
        sourceIndexRef.current = null
        targetSlotRef.current = null

        setState({
            phase: "settling",
            sourceIndex: null,
            targetSlot: null,
            dragOffsetY: 0,
        })

        settlingTimer.current = setTimeout(() => {
            phaseRef.current = "idle"
            setState(IDLE_STATE)
        }, SETTLE_DURATION)

        if (didReorder) {
            onReorderRef.current(sourceIdx, finalSlot)
        }
    }, [])

    // No stopPropagation: the container must receive it.
    const getItemPointerDown = useCallback((index: number) => {
        return (e: PointerEvent) => {
            if (e.button !== 0) return
            if (dragHandle) return
            startPending(index, e.y)
        }
    }, [dragHandle, startPending])

    const getHandlePointerDown = useCallback((index: number) => {
        return (e: PointerEvent) => {
            if (e.button !== 0) return
            startPending(index, e.y)
        }
    }, [startPending])

    const getDisplacement = useCallback((index: number): number => {
        if (state.phase !== "dragging" || state.sourceIndex === null || state.targetSlot === null) return 0
        if (index === state.sourceIndex) return 0

        const source = state.sourceIndex
        const target = state.targetSlot

        if (target > source) {
            if (index > source && index <= target) {
                return -itemHeight
            }
        }
        else if (target < source) {
            if (index >= target && index < source) {
                return itemHeight
            }
        }

        return 0
    }, [state.phase, state.sourceIndex, state.targetSlot, itemHeight])

    return {
        state,
        containerProps: {
            onPointerDown: handlePointerDown,
            onPointerMove: handlePointerMove,
            onPointerUp: handlePointerUp,
        },
        getItemPointerDown,
        getHandlePointerDown,
        getDisplacement,
        scrollOffsetAtStart: scrollOffsetAtStartRef.current,
        recalculateTarget,
    }
}
