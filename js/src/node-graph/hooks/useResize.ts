import { useState, useCallback, useRef } from "react"
import type { PointerEvent } from "../../styles"
import {
    MIN_NODE_WIDTH,
    MIN_NODE_HEIGHT,
    MAX_NODE_WIDTH,
    MAX_NODE_HEIGHT,
} from "../types"
import { snapToGrid } from "../../graph-model"
import { useGridSnap } from "../GridSnapContext"
import type { ResizeCorner, UseResizeOptions, UseResizeResult } from "./types"

/** Snaps the DRAGGED CORNER'S WORLD position, the opposite corner anchored.
 *  Rotated nodes: drag and snap in world space, then project back to local
 *  for the size. */
function computeCornerResize(
    corner: ResizeCorner,
    startX: number,
    startY: number,
    startW: number,
    startH: number,
    rotation: number,
    worldDx: number,
    worldDy: number,
    minWidth: number,
    minHeight: number,
    snap: boolean,
    gridSize: number | undefined,
): { x: number; y: number; width: number; height: number } {
    const signX = corner === "tr" || corner === "br" ? 1 : -1
    const signY = corner === "bl" || corner === "br" ? 1 : -1

    const cosR = Math.cos(rotation)
    const sinR = Math.sin(rotation)

    const oldCenterX = startX + startW / 2
    const oldCenterY = startY + startH / 2
    const oldDraggedLocalX = signX * startW / 2
    const oldDraggedLocalY = signY * startH / 2
    const oldOppositeLocalX = -oldDraggedLocalX
    const oldOppositeLocalY = -oldDraggedLocalY
    const oldDraggedWorldX = oldCenterX + oldDraggedLocalX * cosR - oldDraggedLocalY * sinR
    const oldDraggedWorldY = oldCenterY + oldDraggedLocalX * sinR + oldDraggedLocalY * cosR
    const oppositeWorldX = oldCenterX + oldOppositeLocalX * cosR - oldOppositeLocalY * sinR
    const oppositeWorldY = oldCenterY + oldOppositeLocalX * sinR + oldOppositeLocalY * cosR

    let newDraggedWorldX = oldDraggedWorldX + worldDx
    let newDraggedWorldY = oldDraggedWorldY + worldDy
    if (snap) {
        newDraggedWorldX = snapToGrid(newDraggedWorldX, gridSize)
        newDraggedWorldY = snapToGrid(newDraggedWorldY, gridSize)
    }

    // Locally the diagonal is (signX * newW, signY * newH).
    const diagWorldX = newDraggedWorldX - oppositeWorldX
    const diagWorldY = newDraggedWorldY - oppositeWorldY
    const diagLocalX = diagWorldX * cosR + diagWorldY * sinR
    const diagLocalY = -diagWorldX * sinR + diagWorldY * cosR

    let newW = signX * diagLocalX
    let newH = signY * diagLocalY

    // Past the anchor (negative size) pins to the minimum.
    newW = Math.max(minWidth, Math.min(MAX_NODE_WIDTH, newW))
    newH = Math.max(minHeight, Math.min(MAX_NODE_HEIGHT, newH))

    const clampedDiagLocalX = signX * newW
    const clampedDiagLocalY = signY * newH
    const clampedDiagWorldX = clampedDiagLocalX * cosR - clampedDiagLocalY * sinR
    const clampedDiagWorldY = clampedDiagLocalX * sinR + clampedDiagLocalY * cosR
    const finalDraggedWorldX = oppositeWorldX + clampedDiagWorldX
    const finalDraggedWorldY = oppositeWorldY + clampedDiagWorldY

    const newCenterX = (finalDraggedWorldX + oppositeWorldX) / 2
    const newCenterY = (finalDraggedWorldY + oppositeWorldY) / 2

    return {
        x: newCenterX - newW / 2,
        y: newCenterY - newH / 2,
        width: newW,
        height: newH,
    }
}

export function useResize(options: UseResizeOptions): UseResizeResult {
    // Events fire before React re-renders with new callbacks.
    const isResizingRef = useRef(false)
    const [isResizing, setIsResizing] = useState(false)
    // One update per move, not four. Valid only while resizing.
    const [currentRect, setCurrentRect] = useState(() => ({
        x: options.initialX,
        y: options.initialY,
        width: options.initialWidth,
        height: options.initialHeight,
    }))
    const startPos = useRef<{ x: number; y: number } | null>(null)
    const startRect = useRef<{ x: number; y: number; width: number; height: number } | null>(null)
    const startRotation = useRef(0)

    const corner: ResizeCorner = options.corner ?? "br"
    const gridSnap = useGridSnap()
    const gridSnapEnabled = options.gridSnapEnabled ?? gridSnap.enabled
    const gridSize = options.gridSize ?? gridSnap.gridSize

    const onPointerDown = useCallback((e: PointerEvent) => {
        if (e.button !== 0) return

        startPos.current = { x: e.x, y: e.y }
        startRect.current = {
            x: options.initialX,
            y: options.initialY,
            width: options.initialWidth,
            height: options.initialHeight,
        }
        startRotation.current = options.rotation ?? 0
        isResizingRef.current = true
        setIsResizing(true)
        setCurrentRect({
            x: options.initialX,
            y: options.initialY,
            width: options.initialWidth,
            height: options.initialHeight,
        })

        e.currentTarget?.setPointerCapture?.()

        options.onResizeStart?.()
        e.stopPropagation()
    }, [options.initialX, options.initialY, options.initialWidth, options.initialHeight, options.rotation, options.onResizeStart])

    const onPointerMove = useCallback((e: PointerEvent) => {
        if (!isResizingRef.current || !startPos.current || !startRect.current) return

        const screenDx = e.x - startPos.current.x
        const screenDy = e.y - startPos.current.y
        const scale = options.getScale()
        const worldDx = screenDx / scale
        const worldDy = screenDy / scale

        const effectiveMinWidth = options.minWidth ?? MIN_NODE_WIDTH
        const effectiveMinHeight = options.minHeight ?? MIN_NODE_HEIGHT
        const shouldSnap = gridSnapEnabled ? !e.shiftKey : e.shiftKey
        const result = computeCornerResize(
            corner,
            startRect.current.x,
            startRect.current.y,
            startRect.current.width,
            startRect.current.height,
            startRotation.current,
            worldDx,
            worldDy,
            effectiveMinWidth,
            effectiveMinHeight,
            shouldSnap,
            gridSize,
        )

        setCurrentRect(result)
        lastResizeRectRef.current = result
        options.onResize(result.x, result.y, result.width, result.height)
    }, [corner, gridSnapEnabled, gridSize, options.getScale, options.minWidth, options.minHeight, options.onResize])

    // A capture loss has no pointer position: it ends at this rect.
    const lastResizeRectRef = useRef<{ x: number; y: number; width: number; height: number } | null>(null)

    const onPointerUp = useCallback((e: PointerEvent) => {
        if (!isResizingRef.current || !startPos.current || !startRect.current) return

        const screenDx = e.x - startPos.current.x
        const screenDy = e.y - startPos.current.y
        const scale = options.getScale()
        const worldDx = screenDx / scale
        const worldDy = screenDy / scale

        const effectiveMinWidth = options.minWidth ?? MIN_NODE_WIDTH
        const effectiveMinHeight = options.minHeight ?? MIN_NODE_HEIGHT
        const shouldSnap = gridSnapEnabled ? !e.shiftKey : e.shiftKey
        const result = computeCornerResize(
            corner,
            startRect.current.x,
            startRect.current.y,
            startRect.current.width,
            startRect.current.height,
            startRotation.current,
            worldDx,
            worldDy,
            effectiveMinWidth,
            effectiveMinHeight,
            shouldSnap,
            gridSize,
        )

        isResizingRef.current = false
        setIsResizing(false)
        startPos.current = null
        startRect.current = null
        lastResizeRectRef.current = null

        options.onResizeEnd?.(result.x, result.y, result.width, result.height)
    }, [corner, gridSnapEnabled, gridSize, options.getScale, options.minWidth, options.minHeight, options.onResizeEnd])

    // No pointer-up will come (alt-tab, modal). Unended, NodeGraph's interim
    // flag stuck and its sync dropped every undo-restored graph.
    const onLostPointerCapture = useCallback(() => {
        if (!isResizingRef.current) return
        const last = lastResizeRectRef.current ?? startRect.current
        isResizingRef.current = false
        setIsResizing(false)
        startPos.current = null
        startRect.current = null
        lastResizeRectRef.current = null
        if (last) options.onResizeEnd?.(last.x, last.y, last.width, last.height)
    }, [options.onResizeEnd])

    return {
        isResizing,
        currentWidth: currentRect.width,
        currentHeight: currentRect.height,
        currentX: currentRect.x,
        currentY: currentRect.y,
        handlers: {
            onPointerDown,
            onPointerMove,
            onPointerUp,
            onLostPointerCapture,
        },
    }
}
