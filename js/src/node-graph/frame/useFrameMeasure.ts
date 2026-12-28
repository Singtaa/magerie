// Alt+hover measure (Figma): while Alt is held with no button down, the
// selection's distances to the member under the pointer, or to its Frame.
// Alt alone never becomes a key event on the Mac, so Alt comes from the
// shared modifier observer and the pointer from the board's capture-phase
// move, which no child's stopPropagation hides.

import { useCallback, useEffect, useMemo, useRef } from "react"
import { subscribeModifiers } from "../../keybindings"
import type { PointerEvent, ScrollEvent, MagnifyEvent } from "../../styles"
import type { FrameSnapApi } from "./types"

export interface UseFrameMeasureOptions {
    api: FrameSnapApi
    /** Board container point to world. */
    screenToWorld: (x: number, y: number) => { x: number; y: number }
    /** Measure applies now: the pointer tool, no paint or design tool (Alt
     *  means eyedropper or convert there). Read per update. */
    enabled: () => boolean
    /** The board's own handlers, which the returned ones call first. No
     *  `onScroll` (Windows, where the wheel zooms): none comes back either. */
    onPointerMoveCapture: (e: PointerEvent) => void
    onScroll?: (e: ScrollEvent) => boolean | void
    onMagnify: (e: MagnifyEvent) => void
}

/** The board root's handlers with measure folded in, to spread onto it: a
 *  move re-aims it, and a scroll or zoom under a still pointer re-measures. */
export interface FrameMeasureHandlers {
    onPointerMoveCapture: (e: PointerEvent) => void
    /** Returns the board handler's result (false declines the scroll). */
    onScroll: ((e: ScrollEvent) => boolean | void) | undefined
    onMagnify: (e: MagnifyEvent) => void
}

export function useFrameMeasure(options: UseFrameMeasureOptions): FrameMeasureHandlers {
    const alt = useRef(false)
    const down = useRef(false)
    const pos = useRef<{ x: number; y: number } | null>(null)
    const deps = useRef(options)
    deps.current = options

    const update = useCallback((viewMoved = false) => {
        const d = deps.current
        const p = pos.current
        if (!alt.current || down.current || !p || !d.enabled()) return d.api.endMeasure()
        const w = d.screenToWorld(p.x, p.y)
        d.api.measureAt(w.x, w.y, viewMoved)
    }, [])

    useEffect(() => {
        const off = subscribeModifiers(state => {
            if (state.altKey === alt.current) return
            alt.current = state.altKey
            update()
        })
        return () => {
            off()
            deps.current.api.endMeasure()
        }
    }, [update])

    const scrolls = options.onScroll !== undefined
    return useMemo((): FrameMeasureHandlers => ({
        onPointerMoveCapture(e) {
            deps.current.onPointerMoveCapture(e)
            pos.current = { x: e.containerX, y: e.containerY }
            down.current = e.buttons !== 0
            // The event carries the modifiers too: a press of Alt before the
            // observer subscribed still counts.
            alt.current = e.altKey
            update()
        },
        onScroll: scrolls
            ? (e: ScrollEvent) => {
                const r = deps.current.onScroll?.(e)
                update(true)
                return r
            }
            : undefined,
        onMagnify(e) {
            deps.current.onMagnify(e)
            update(true)
        },
    }), [update, scrolls])
}
