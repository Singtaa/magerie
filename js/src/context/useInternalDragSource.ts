// useInternalDragSource — press-vs-drag gesture for an InternalDrag source.
//
// Encapsulates the drag-source half of the InternalDrag substrate: a small
// pixel threshold separates a click from a drag, a drag feeds
// startDrag/updateDrag/notifyDrop, and a release is routed to the right place.
// Built for the Omni Menu items (#259), but generic — any element that should
// be "click to do X, drag to drop a payload on a zone" can use it.
//
// The element MUST be a plain View, not a Pressable: a Pressable's press-state
// re-render on pointer-down blips the native pointer capture and kills the drag
// (the color swatch and brush-picker items are Views for the same reason, #256).
//
// Wiring on the element:
//   onPointerDown={(e) => src.onPointerDown(e, payload, onClick)}
//   onPointerMove={(e) => { if (!src.onPointerMove(e)) setHovered(...) }}
//   onPointerUp={src.onPointerUp}
//   onLostPointerCapture={src.onLostPointerCapture}
//
// `onPointerMove` returns true while it is driving a drag (pending or active),
// so the caller can skip its hover/highlight bookkeeping during the gesture.

import { useCallback, useRef } from "react"
import { useInternalDragOptional } from "./InternalDragContext"
import type { DragPointerEvent, InternalDragSource, UseInternalDragSourceOptions, InternalDragPayload } from "./types"

interface DragState {
    startX: number
    startY: number
    payload: InternalDragPayload
    onClick?: () => void
    crossed: boolean
}

export function useInternalDragSource(options: UseInternalDragSourceOptions = {}): InternalDragSource {
    const drag = useInternalDragOptional()
    const dragRef = useRef(drag)
    dragRef.current = drag
    // Options can change identity each render — read them through a ref so the
    // returned callbacks stay stable (empty deps) and never recreate the
    // element mid-gesture.
    const optionsRef = useRef(options)
    optionsRef.current = options
    const stateRef = useRef<DragState | null>(null)

    const onPointerDown = useCallback((e: DragPointerEvent, payload: InternalDragPayload, onClick?: () => void) => {
        e.stopPropagation?.()
        stateRef.current = { startX: e.x, startY: e.y, payload, onClick, crossed: false }
        e.currentTarget?.setPointerCapture?.()
    }, [])

    const onPointerMove = useCallback((e: DragPointerEvent): boolean => {
        const s = stateRef.current
        if (!s) return false
        if (!s.crossed) {
            const dx = e.x - s.startX
            const dy = e.y - s.startY
            const threshold = optionsRef.current.threshold ?? 4
            if (dx * dx + dy * dy < threshold * threshold) return true
            s.crossed = true
            dragRef.current?.startDrag(s.payload, e.x, e.y)
            return true
        }
        dragRef.current?.updateDrag(e.x, e.y)
        return true
    }, [])

    const onPointerUp = useCallback((e: DragPointerEvent) => {
        const s = stateRef.current
        stateRef.current = null
        e.currentTarget?.releasePointerCapture?.()
        if (!s) return
        if (!s.crossed) {
            s.onClick?.()   // never moved past the threshold → it's a click
            return
        }
        // Crossed the threshold → commit. The drop routes through the substrate
        // to a bounded zone (Action Bar) or the bounds-less fallback (Board), so
        // releasing anywhere — including over a transparent overlay like the
        // hidden Omni menu — places the item; it does NOT cancel.
        dragRef.current?.notifyDrop(e.x, e.y)
        optionsRef.current.onCommit?.()
    }, [])

    const onLostPointerCapture = useCallback(() => {
        const s = stateRef.current
        stateRef.current = null
        if (s?.crossed) dragRef.current?.endDrag()   // app blur / modal grab mid-drag
    }, [])

    return { onPointerDown, onPointerMove, onPointerUp, onLostPointerCapture }
}
