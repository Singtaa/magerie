import { useState, useCallback, useRef } from "react"
import type { BoxSelectState, UseBoxSelectOptions, UseBoxSelectResult } from "./types"

export function useBoxSelect(options: UseBoxSelectOptions = {}): UseBoxSelectResult {
    const { threshold = 3 } = options

    const [boxSelect, setBoxSelect] = useState<BoxSelectState | null>(null)
    const boxSelectRectRef = useRef<BoxSelectState | null>(null)
    const boxSelectStartPos = useRef<{ x: number; y: number } | null>(null)

    const updateBoxSelect = useCallback((containerX: number, containerY: number) => {
        // Ref only: the host bumps its marquee layer, no host re-render.
        const rect = boxSelectRectRef.current
        if (rect) {
            rect.currentX = containerX
            rect.currentY = containerY
        }
    }, [])

    const tryStartBoxSelect = useCallback((containerX: number, containerY: number): boolean => {
        if (!boxSelectStartPos.current) return false

        const dx = containerX - boxSelectStartPos.current.x
        const dy = containerY - boxSelectStartPos.current.y
        const distSq = dx * dx + dy * dy

        if (distSq > threshold * threshold) {
            const initial: BoxSelectState = {
                startX: boxSelectStartPos.current.x,
                startY: boxSelectStartPos.current.y,
                currentX: containerX,
                currentY: containerY,
            }
            boxSelectRectRef.current = initial
            setBoxSelect(initial)
            return true
        }
        return false
    }, [threshold])

    const endBoxSelect = useCallback((): { minX: number; maxX: number; minY: number; maxY: number } | null => {
        // From the live ref: the state object stops updating once moving.
        const current = boxSelectRectRef.current
        if (!current) return null

        const bounds = {
            minX: Math.min(current.startX, current.currentX),
            maxX: Math.max(current.startX, current.currentX),
            minY: Math.min(current.startY, current.currentY),
            maxY: Math.max(current.startY, current.currentY),
        }

        boxSelectRectRef.current = null
        setBoxSelect(null)
        return bounds
    }, [])

    const clearBoxSelect = useCallback(() => {
        boxSelectRectRef.current = null
        setBoxSelect(null)
    }, [])

    return {
        boxSelect,
        boxSelectRectRef,
        boxSelectStartPos,
        updateBoxSelect,
        tryStartBoxSelect,
        endBoxSelect,
        clearBoxSelect,
    }
}
