// A middle drag over a time ruler pans its time: the Video Timeline's lanes
// and ruler and the Frame's keyframe sheet, so the two pan alike. The board
// takes every other middle press first (middlePanOwners.ts).

import { useMemo, useRef } from "react"
import type { MutableRefObject } from "react"
import type { PointerEvent } from "../../styles"
import { useMiddlePanOwner } from "../middlePanOwners"

/** The ruler's and the lanes' middle presses pan; the rest of the body's go
 *  to the board. Each handler says whether the pan took the event, and stops
 *  it there. The time under the pointer follows it, at any board zoom. */
export function useTimelineMiddlePan(o: {
    rulerTestId: string
    /** Only its rect is read: it can be a pointerEvents "none" overlay. */
    lanesTestId: string
    getScale: () => number
    pxPerSecRef: MutableRefObject<number>
    offsetSecRef: MutableRefObject<number>
    setOffsetSec: (v: number) => void
}): {
    startMmbPan: (e: PointerEvent) => void
    moveMmbPan: (e: PointerEvent) => boolean
    endMmbPan: (e?: PointerEvent) => boolean
} {
    useMiddlePanOwner(o.lanesTestId)
    useMiddlePanOwner(o.rulerTestId)
    const oRef = useRef(o); oRef.current = o
    const panRef = useRef<{ startX: number; startOffset: number } | null>(null)
    return useMemo(() => ({
        startMmbPan: (e: PointerEvent) => {
            e.stopPropagation()
            ;(e.currentTarget as { setPointerCapture?: () => void } | undefined)?.setPointerCapture?.()
            panRef.current = { startX: e.x, startOffset: oRef.current.offsetSecRef.current }
        },
        moveMmbPan: (e: PointerEvent): boolean => {
            const p = panRef.current
            if (!p) return false
            e.stopPropagation()
            // Same direction and clamp as the two-finger scroll.
            const dxSec = (e.x - p.startX) / oRef.current.getScale() / oRef.current.pxPerSecRef.current
            oRef.current.setOffsetSec(Math.max(0, p.startOffset - dxSec))
            return true
        },
        endMmbPan: (e?: PointerEvent): boolean => {
            if (!panRef.current) return false
            e?.stopPropagation()
            panRef.current = null
            return true
        },
    }), [])
}
