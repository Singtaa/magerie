// Timer-driven, so it keeps scrolling while the pointer rests at an edge.
// Reads the native offset each tick: tracked offsets desync with user
// scrolling.

import { useCallback, useRef, useEffect } from "react"
import type { UseAutoScrollOptions, UseAutoScrollResult } from "./types"

const TICK_INTERVAL = 16 // ms

export function useAutoScroll({
    scrollElementTestId,
    viewportHeight,
    contentHeight,
    edgeZone = 40,
    maxSpeed = 8,
    onTick,
}: UseAutoScrollOptions): UseAutoScrollResult {
    const cursorYRef = useRef(0)
    const isActiveRef = useRef(false)
    const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const viewportHeightRef = useRef(viewportHeight)
    const contentHeightRef = useRef(contentHeight)
    const onTickRef = useRef(onTick)

    viewportHeightRef.current = viewportHeight
    contentHeightRef.current = contentHeight
    onTickRef.current = onTick

    const getScrollElement = useCallback(() => {
        return magerie?.findElementByTestId?.(scrollElementTestId)
    }, [scrollElementTestId])

    const tick = useCallback(() => {
        if (!isActiveRef.current) return

        const el = getScrollElement()
        const currentOffset = el?.getScrollOffset?.()?.y ?? 0

        const cursorY = cursorYRef.current
        const vpHeight = viewportHeightRef.current
        const maxScrollVal = Math.max(0, contentHeightRef.current - vpHeight)
        let speed = 0

        if (cursorY < 0) {
            speed = -maxSpeed
        } else if (cursorY < edgeZone) {
            const proximity = 1 - cursorY / edgeZone
            speed = -maxSpeed * proximity
        } else if (cursorY > vpHeight) {
            speed = maxSpeed
        } else if (cursorY > vpHeight - edgeZone) {
            const proximity = 1 - (vpHeight - cursorY) / edgeZone
            speed = maxSpeed * proximity
        }

        if (speed !== 0) {
            const newOffset = Math.max(0, Math.min(maxScrollVal, currentOffset + speed))
            if (newOffset !== currentOffset) {
                el?.setScrollOffset?.(0, newOffset)
                onTickRef.current?.()
            }
        }

        timerRef.current = setTimeout(tick, TICK_INTERVAL)
    }, [edgeZone, maxSpeed, getScrollElement])

    const start = useCallback(() => {
        isActiveRef.current = true
        timerRef.current = setTimeout(tick, TICK_INTERVAL)
    }, [tick])

    const stop = useCallback(() => {
        isActiveRef.current = false
        if (timerRef.current) {
            clearTimeout(timerRef.current)
            timerRef.current = null
        }
    }, [])

    const updateCursorY = useCallback((containerY: number): void => {
        cursorYRef.current = containerY
    }, [])

    useEffect(() => {
        return () => {
            if (timerRef.current) {
                clearTimeout(timerRef.current)
            }
        }
    }, [])

    return { start, stop, updateCursorY }
}
