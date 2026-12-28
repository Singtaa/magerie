import { useState, useCallback, useRef } from "react"
import type { PointerEvent } from "../../styles"
import type { UseDragOptions, UseDragResult } from "./types"

/** px; click jitter otherwise nudges nodes and breaks double-click. The OS
 *  default. */
const DRAG_THRESHOLD = 5

export function useDrag(options: UseDragOptions): UseDragResult {
    // Events fire before React re-renders the callbacks.
    const isDraggingRef = useRef(false)
    const hasMovedRef = useRef(false)
    const [isDragging, setIsDragging] = useState(false)
    const startPos = useRef<{ x: number; y: number } | null>(null)
    const lastPos = useRef<{ x: number; y: number } | null>(null)

    const captureTestIdRef = useRef(options.captureTestId)
    captureTestIdRef.current = options.captureTestId

    const onPointerDown = useCallback((e: PointerEvent) => {
        if (e.button !== 0) return

        startPos.current = { x: e.x, y: e.y }
        lastPos.current = { x: e.x, y: e.y }
        isDraggingRef.current = true
        hasMovedRef.current = false
        setIsDragging(true)

        if (captureTestIdRef.current) {
            const element = magerie.findElementByTestId(captureTestIdRef.current)
            element?.setPointerCapture?.()
        } else {
            e.currentTarget?.setPointerCapture?.()
        }

        options.onDragStart?.(e)
        e.stopPropagation()
    }, [options.onDragStart])

    const endDrag = useCallback((e: PointerEvent, unseenUp: boolean) => {
        if (!isDraggingRef.current) return

        isDraggingRef.current = false
        setIsDragging(false)
        startPos.current = null
        lastPos.current = null

        if (captureTestIdRef.current) {
            const element = magerie.findElementByTestId(captureTestIdRef.current)
            element?.releasePointerCapture?.()
        }

        options.onDragEnd?.(e, { hasMoved: hasMovedRef.current, unseenUp })
    }, [options.onDragEnd])

    const onPointerMove = useCallback((e: PointerEvent) => {
        if (!isDraggingRef.current || !lastPos.current || !startPos.current) return
        // The button came up where this window never saw it: focus went to
        // another app mid-press (a link the press opened in the browser), so
        // the up went there. The drag ends here, and the press is no click
        // (else the node followed the cursor, and the next click opened the
        // link again). Mouse only: a pen's hover reads no buttons.
        if (e.pointerType === "mouse" && e.buttons === 0) {
            endDrag(e, true)
            return
        }

        if (!hasMovedRef.current) {
            const totalDx = e.x - startPos.current.x
            const totalDy = e.y - startPos.current.y
            if (totalDx * totalDx + totalDy * totalDy < DRAG_THRESHOLD * DRAG_THRESHOLD) return
            hasMovedRef.current = true
        }

        const dx = e.x - lastPos.current.x
        const dy = e.y - lastPos.current.y

        if (dx !== 0 || dy !== 0) {
            lastPos.current = { x: e.x, y: e.y }
            options.onDrag({ dx, dy }, e)
        }
    }, [options.onDrag, endDrag])

    const onPointerUp = useCallback((e: PointerEvent) => endDrag(e, false), [endDrag])

    const onLostPointerCapture = useCallback((_e: PointerEvent) => {
        // Aborted, not completed: no onDragEnd.
        if (!isDraggingRef.current) return
        isDraggingRef.current = false
        hasMovedRef.current = false
        setIsDragging(false)
        startPos.current = null
        lastPos.current = null
        options.onCaptureLost?.()
    }, [options.onCaptureLost])

    const dragChildStyle = { pointerEvents: isDragging ? "none" as const : "auto" as const }

    return {
        isDragging,
        handlers: {
            onPointerDown,
            onPointerMove,
            onPointerUp,
            onLostPointerCapture,
        },
        dragChildStyle,
    }
}
