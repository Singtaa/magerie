// The bar's up or down (reveal.ts has the rules and numbers). Timers and
// holds live in refs; the bar re-renders only when it rises or falls.

import { useEffect, useRef, useState } from "react"
import type { ActionBarPointer, ActionBarPointerFeed } from "./types"
import { REVEAL, barRect, inHoldZone, inRevealZone } from "./reveal"

export interface BarRevealOptions {
    /** The bar's testID root, where it measures itself ("action-bar"). */
    testID?: string
    /** The board's pointer. Without one (an example, a harness with no
     *  board) the bar is always up. */
    pointerFeed?: ActionBarPointerFeed
    /** Pointer moves during an internal drag (its source holds the capture,
     *  so the board feed sees none). */
    subscribeDragMove?: (listener: (x: number, y: number) => void) => () => void
    dragging: boolean
    /** A colour or brush drag: its drop targets must be seen from anywhere. */
    revealing: boolean
    /** The bar's own context menu is open. */
    menuOpen: boolean
    /** Bumps on a recall: the bar peeks. */
    peekToken: number | null
    /** Bumps on a bind: the bar holds up so the new slot is seen. */
    pulseToken: number | null
    /** How tall the reveal zone is (REVEAL.zone by default). */
    zone?: number
    /** While true it never rises (a scrub or key drag in a docked timeline). */
    heldDown?: boolean
}

type Hold = "peek" | "pulse" | "drag" | "menu"

export function useBarReveal(o: BarRevealOptions): boolean {
    const [up, setUp] = useState(false)
    const upRef = useRef(false)
    const pointer = useRef<ActionBarPointer>(null)
    const live = useRef({ zone: o.zone, heldDown: !!o.heldDown })
    live.current = { zone: o.zone, heldDown: !!o.heldDown }
    const inZone = (p: ActionBarPointer) => !live.current.heldDown && inRevealZone(p, barRect(o.testID), live.current.zone)
    const holds = useRef(new Set<Hold>())
    const timers = useRef<{ dwell?: ReturnType<typeof setTimeout>; fall?: ReturnType<typeof setTimeout>; peek?: ReturnType<typeof setTimeout>; pulse?: ReturnType<typeof setTimeout> }>({})

    // One set of closures for the bar's life: each reads the refs.
    const api = useRef<{ onPointer(p: ActionBarPointer): void; hold(h: Hold, on: boolean, fallMs?: number): void; holdFor(h: "peek" | "pulse", ms: number): void } | null>(null)
    if (!api.current) {
        const t = timers.current
        const clear = (k: keyof typeof t) => {
            const id = t[k]
            if (id !== undefined) clearTimeout(id)
            t[k] = undefined
        }
        const raise = () => {
            clear("fall")
            clear("dwell")
            if (upRef.current) return
            upRef.current = true
            setUp(true)
        }
        const held = () => holds.current.size > 0 || inHoldZone(pointer.current, barRect(o.testID))
        // A hold may have ended: fall after `delay` unless something holds.
        const settle = (delay: number) => {
            if (!upRef.current || held()) {
                clear("fall")
                return
            }
            if (t.fall !== undefined) return
            t.fall = setTimeout(() => {
                t.fall = undefined
                if (held()) return
                upRef.current = false
                setUp(false)
            }, delay)
        }
        api.current = {
            onPointer(p) {
                pointer.current = p
                if (upRef.current) {
                    settle(REVEAL.fallDelayMs)
                    return
                }
                // A drag that reaches the bottom does not raise it under
                // the pointer; a rest there after the release does.
                if (!inZone(p) || p?.pressed) {
                    clear("dwell")
                    return
                }
                // A sweep past the bottom does not flash it: the pointer
                // must still be in the zone when the dwell ends.
                if (t.dwell !== undefined) return
                t.dwell = setTimeout(() => {
                    t.dwell = undefined
                    if (inZone(pointer.current) && !pointer.current?.pressed) raise()
                }, REVEAL.dwellMs)
            },
            hold(h, on, fallMs = REVEAL.fallDelayMs) {
                if (on) {
                    holds.current.add(h)
                    raise()
                } else if (holds.current.delete(h)) {
                    settle(fallMs)
                }
            },
            holdFor(h, ms) {
                clear(h)
                api.current!.hold(h, true)
                t[h] = setTimeout(() => {
                    t[h] = undefined
                    // Then it falls, unless the pointer is near.
                    api.current!.hold(h, false, 0)
                }, ms)
            },
        }
    }
    const a = api.current

    useEffect(() => () => {
        const t = timers.current
        for (const k of ["dwell", "fall", "peek", "pulse"] as const) {
            if (t[k] !== undefined) clearTimeout(t[k])
        }
    }, [])

    useEffect(() => o.pointerFeed?.subscribe(p => a.onPointer(p)), [o.pointerFeed, a])
    useEffect(() => {
        if (!o.dragging || !o.subscribeDragMove) return
        return o.subscribeDragMove((x, y) => a.onPointer({ x, y }))
    }, [o.dragging, o.subscribeDragMove, a])
    useEffect(() => a.hold("drag", o.revealing), [o.revealing, a])
    useEffect(() => a.hold("menu", o.menuOpen), [o.menuOpen, a])
    useEffect(() => {
        if (o.peekToken !== null) a.holdFor("peek", REVEAL.peekMs)
    }, [o.peekToken, a])
    useEffect(() => {
        if (o.pulseToken !== null) a.holdFor("pulse", REVEAL.pulseMs)
    }, [o.pulseToken, a])

    return !o.pointerFeed || up
}
