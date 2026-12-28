// Internal Drag Context
//
// In-app drag-and-drop substrate for dragging a typed payload (a paint color
// or a brush) from a source control onto a registered drop zone — primarily
// the Action Bar (#256). The payload is a typed union, and the live
// position + payload are
// exposed as refs so a cursor-following ghost and per-zone hit-testing can read
// them on the hot path (every pointer move) without re-rendering the tree.
//
// Lifecycle: a drag SOURCE owns the pointer capture; on pointer down it calls
// `startDrag(payload, x, y)`, feeds `updateDrag(x, y)` on every move, and ends
// with `notifyDrop(x, y)` (commit at a zone) or `endDrag()` (cancel). Only
// `isDragging` is React state (toggles on start/end); position + payload live
// in refs. Drop zones register bounds + a handler; `notifyDrop` hit-tests them.

import React, { createContext, useContext, useState, useCallback, useRef, useMemo } from "react"
import type { AssetRef } from "../assets"
import type { InternalDragContextValue, InternalDragPayload, InternalDragState, InternalDropHandler, InternalDropZoneBounds } from "./types"

export type GetBoundsFunction = () => InternalDropZoneBounds | null

interface DropZoneEntry {
    handler: InternalDropHandler
    getBounds?: GetBoundsFunction
}

const defaultState: InternalDragState = {
    isDragging: false,
    payload: null,
    position: { x: 0, y: 0 },
}

const InternalDragContext = createContext<InternalDragContextValue | null>(null)

export function InternalDragProvider({ children }: { children: React.ReactNode }) {
    // Only isDragging is state — it toggles on drag start/end (rare). Payload
    // and position are refs so a pointer-move never re-renders the tree.
    const [isDragging, setIsDragging] = useState(false)
    const payloadRef = useRef<InternalDragPayload | null>(null)
    const positionRef = useRef({ x: 0, y: 0 })
    const dropZonesRef = useRef<Map<string, DropZoneEntry>>(new Map())
    const moveListenersRef = useRef<Set<(x: number, y: number) => void>>(new Set())

    const startDrag = useCallback((payload: InternalDragPayload, x: number, y: number) => {
        payloadRef.current = payload
        positionRef.current = { x, y }
        setIsDragging(true)
    }, [])

    const updateDrag = useCallback((x: number, y: number) => {
        positionRef.current = { x, y }
        // No state update — ref only. This is the hot path (every pointer move).
        // Notify move subscribers (e.g. the bar's hovered-slot highlight); they
        // setState only when their derived value changes, so commits stay rare.
        moveListenersRef.current.forEach(fn => fn(x, y))
    }, [])

    const subscribeDragMove = useCallback((fn: (x: number, y: number) => void) => {
        moveListenersRef.current.add(fn)
        return () => { moveListenersRef.current.delete(fn) }
    }, [])

    const endDrag = useCallback(() => {
        payloadRef.current = null
        positionRef.current = { x: 0, y: 0 }
        setIsDragging(false)
    }, [])

    const registerDropZone = useCallback((id: string, handler: InternalDropHandler, getBounds?: GetBoundsFunction) => {
        dropZonesRef.current.set(id, { handler, getBounds })
    }, [])

    const unregisterDropZone = useCallback((id: string) => {
        dropZonesRef.current.delete(id)
    }, [])

    const hitTest = useCallback((x: number, y: number): boolean => {
        let inside = false
        dropZonesRef.current.forEach(entry => {
            if (inside || !entry.getBounds) return
            const b = entry.getBounds()
            if (b && x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height) inside = true
        })
        return inside
    }, [])

    const notifyDrop = useCallback((x: number, y: number): boolean => {
        const payload = payloadRef.current
        if (!payload) return false

        let handled = false
        const noBoundsEntries: DropZoneEntry[] = []

        // First pass: hit-test zones that declare bounds. A handler returning
        // `false` declined the payload (e.g. the Action Bar ignoring an `omni`
        // node) — leave `handled` false so the drop falls through to the
        // bounds-less fallback below.
        dropZonesRef.current.forEach(entry => {
            if (entry.getBounds) {
                const bounds = entry.getBounds()
                if (bounds && x >= bounds.x && x <= bounds.x + bounds.width
                    && y >= bounds.y && y <= bounds.y + bounds.height) {
                    if (entry.handler(payload, x, y) !== false) handled = true
                }
            } else {
                noBoundsEntries.push(entry)
            }
        })

        // Fallback: if no bounded zone caught it, notify bounds-less zones (the
        // Board). A bounds-less handler may also decline (`false`).
        if (!handled) {
            noBoundsEntries.forEach(entry => {
                if (entry.handler(payload, x, y) !== false) handled = true
            })
        }

        // Clear drag state after the drop.
        payloadRef.current = null
        positionRef.current = { x: 0, y: 0 }
        setIsDragging(false)

        return handled
    }, [])

    // State snapshot — identity changes only when isDragging toggles.
    const state = useMemo<InternalDragState>(() => ({
        isDragging,
        payload: payloadRef.current,
        position: positionRef.current,
    }), [isDragging])

    const value = useMemo<InternalDragContextValue>(() => ({
        state,
        payloadRef,
        positionRef,
        startDrag,
        updateDrag,
        endDrag,
        registerDropZone,
        unregisterDropZone,
        notifyDrop,
        hitTest,
        subscribeDragMove,
    }), [state, startDrag, updateDrag, endDrag, registerDropZone, unregisterDropZone, notifyDrop, hitTest, subscribeDragMove])

    return (
        <InternalDragContext.Provider value={value}>
            {children}
        </InternalDragContext.Provider>
    )
}

export function useInternalDrag(): InternalDragContextValue {
    const context = useContext(InternalDragContext)
    if (!context) {
        throw new Error("useInternalDrag must be used within an InternalDragProvider")
    }
    return context
}

/** Like useInternalDrag, but returns null outside a provider instead of throwing. */
export function useInternalDragOptional(): InternalDragContextValue | null {
    return useContext(InternalDragContext)
}

export { defaultState as internalDragDefaultState }
