import { useEffect, useRef } from "react"
import { createLiveCell } from "../live"
import type { LiveCell } from "../live"
import type { LayoutEvent, PointerEvent } from "../styles"
import { trackValueAt } from "./track"
import type { NumberDrag, NumberDragOptions, NumberDragSpec, Thumb } from "./types"

type Track = { x: number; width: number }

/** The unsnapped value at a screen point along the track. `scale` is the
 *  track's screen width over its layout width (the board's zoom), so the
 *  inset, given in layout space, scales with it and the value does not drift
 *  toward the ends at zoom != 1. */
function pointValue(spec: NumberDragSpec, screenX: number, track: Track, scale: number): number {
    const inset = (spec.inset ?? 0) * scale
    const frac = Math.max(0, Math.min(1, (screenX - track.x - inset) / (track.width - 2 * inset)))
    return trackValueAt(spec.min, spec.max, spec.curve, frac)
}

/** Snapped to the step (a tenth of it under a "finerGrid" Shift), in range. */
function snapped(spec: NumberDragSpec, v: number, shiftKey: boolean): number {
    const grid = shiftKey && spec.shift === "finerGrid" ? spec.step * 0.1 : spec.step
    return Math.max(spec.min, Math.min(spec.max, Math.round(v / grid) * grid))
}

/** One control's drag: the pointer handlers for the element it drags on, and
 *  the value the drag holds. Only the left button drags (a right press goes
 *  on to a menu: the rule of components' isPrimaryPress); the
 *  press, its moves and its release stop at the control, so the node under
 *  it neither drags nor selects. */
export function useNumberDrag(spec: NumberDragSpec, options: NumberDragOptions): NumberDrag {
    const liveRef = useRef<LiveCell<number | null> | null>(null)
    if (liveRef.current === null) liveRef.current = createLiveCell<number | null>(null)
    const live = liveRef.current
    // A control unmounted mid-drag ends the drag's live mode with it.
    useEffect(() => () => { live.set(null); live.setLive(false) }, [live])

    // Read at event time: the handlers outlive the render that made them.
    const specRef = useRef(spec)
    specRef.current = spec
    const optionsRef = useRef(options)
    optionsRef.current = options

    // The value a drag holds and the thumb it moves, null outside one.
    const drag = useRef<{ value: number; thumb: Thumb } | null>(null)
    // Screen space, read at each press; kept when the target can't say.
    const track = useRef({ x: 0, width: 0 })
    // Layout space; the screen width over it recovers the board zoom.
    const layoutWidth = useRef(0)

    const handlersRef = useRef<NumberDrag["handlers"] | null>(null)
    if (handlersRef.current === null) {
        // The pointer's value unsnapped; null on a track with no width.
        const pointAt = (e: PointerEvent): number | null => {
            const t = track.current
            if (t.width === 0) return null
            const scale = layoutWidth.current > 0 ? t.width / layoutWidth.current : 1
            return pointValue(specRef.current, e.x, t, scale)
        }
        const valueAt = (e: PointerEvent, thumb: Thumb): number => {
            const v = optionsRef.current.value
            const at = pointAt(e)
            if (at === null) return typeof v === "number" ? v : v[thumb]
            const raw = snapped(specRef.current, at, e.shiftKey)
            if (typeof v === "number") return raw
            return thumb === 0 ? Math.min(raw, v[1]) : Math.max(raw, v[0])
        }
        const send = (value: number) => {
            const d = drag.current!
            d.value = value
            live.set(value)
            optionsRef.current.onChange(value, "live", d.thumb)
        }
        const end = () => {
            const d = drag.current
            if (!d) return
            drag.current = null
            live.set(null)
            live.setLive(false)
            optionsRef.current.onChange(d.value, "commit", d.thumb)
        }
        handlersRef.current = {
            onPointerDown: (e: PointerEvent) => {
                if ((e.button ?? 0) !== 0) return
                e.stopPropagation()
                const o = optionsRef.current
                if (e.altKey && o.onAltPress) { o.onAltPress(); return }
                if (o.disabled) return
                const rect = e.currentTarget?.getScreenRect?.()
                if (rect) track.current = { x: rect.x, width: rect.width }
                let thumb: Thumb = 0
                if (typeof o.value !== "number") {
                    // The thumb nearer the press, before any snap.
                    const at = pointAt(e) ?? specRef.current.min
                    thumb = Math.abs(at - o.value[0]) <= Math.abs(at - o.value[1]) ? 0 : 1
                }
                drag.current = { value: typeof o.value === "number" ? o.value : o.value[thumb], thumb }
                live.setLive(true)
                send(valueAt(e, thumb))
                e.currentTarget?.setPointerCapture?.()
            },
            onPointerMove: (e: PointerEvent) => {
                if (!drag.current) return
                e.stopPropagation()
                send(valueAt(e, drag.current.thumb))
            },
            onPointerUp: (e: PointerEvent) => {
                if (!drag.current) return
                e.stopPropagation()
                end()
            },
            // No pointer-up comes after a lost capture (alt-tab, a modal): an
            // open "live" stream would leave a merge gesture dangling in the
            // board's history, so it commits.
            onLostPointerCapture: end,
            onLayout: (e: LayoutEvent) => { layoutWidth.current = e.width },
        }
    }
    return { handlers: handlersRef.current, live }
}
