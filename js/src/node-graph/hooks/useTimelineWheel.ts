// The wheel and pinch of a time ruler: the Video Timeline's lanes and the
// Frame's keyframe sheet, so the two zoom and pan alike.

import type { MutableRefObject } from "react"
import { isWindowsPlatform } from "../../utils"
import type { MagnifyEvent, ScrollEvent } from "../../styles"
import { screenRectOf } from "../screenRect"
import { usePanelWheelPass } from "../NodePanelLayer"

/**
 * On Windows the wheel ZOOMS (mice can't pinch): vertical wheel is DECLINED
 * (`return false`) so WindowsPointer falls through to OnMagnify -> onBodyMagnify;
 * horizontal deltas (tilt wheel, Shift+wheel) still pan. Mac pans on both
 * axes and pinch-zooms. Zoom keeps the time under the pointer in place.
 * Inside a capped node panel the decline passes the panel's own scroll too,
 * or the panel would scroll instead of zooming. Pinned in
 * video-timeline-ui.test.tsx and frame-keyframes-wheel.test.tsx.
 */
export function useTimelineWheel({ lanesTestId, lanePad = 0, getScale, pxPerSecRef, offsetSecRef, setPxPerSec, setOffsetSec, minPxPerSec, maxPxPerSec }: {
    /** The element whose left edge, plus lanePad, is offsetSec. */
    lanesTestId: string
    /** Layout px. */
    lanePad?: number
    getScale: () => number
    pxPerSecRef: MutableRefObject<number>
    offsetSecRef: MutableRefObject<number>
    setPxPerSec: (v: number) => void
    setOffsetSec: (v: number | ((prev: number) => number)) => void
    minPxPerSec: number
    maxPxPerSec: number
}): { onBodyMagnify: (e: MagnifyEvent) => void; onBodyScroll: (e: ScrollEvent) => boolean | void } {
    const passPanelScroll = usePanelWheelPass()
    const onBodyMagnify = (e: MagnifyEvent) => {
        const rect = screenRectOf(lanesTestId)
        const scale = getScale()
        const localX = (e.x - rect.x) / scale - lanePad
        const cursorTime = offsetSecRef.current + localX / pxPerSecRef.current
        const next = Math.max(minPxPerSec, Math.min(maxPxPerSec, pxPerSecRef.current * (1 + e.magnification)))
        setPxPerSec(next)
        setOffsetSec(Math.max(0, cursorTime - localX / next))
    }
    const onBodyScroll = (e: ScrollEvent): boolean | void => {
        if (isWindowsPlatform() && Math.abs(e.deltaY) >= Math.abs(e.deltaX)) {
            passPanelScroll?.()
            return false
        }
        // Content moves WITH the fingers, opposite to increasing offsetSec.
        const delta = (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) / pxPerSecRef.current
        setOffsetSec(prev => Math.max(0, prev - delta))
    }
    return { onBodyMagnify, onBodyScroll }
}
