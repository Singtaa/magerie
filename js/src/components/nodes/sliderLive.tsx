// The live half of NodeSliderRow: the value a drag holds, and the two pieces
// that show it (the value text, and the track's fill and handle). Out of a
// drag, a set renders only those pieces; the row, its label and its Tooltip
// do not (#1321: a whole row per move was about 12 host elements). During a
// drag the set is live (js/src/live/): each piece writes its own native
// elements and React renders nothing until the drag ends (React's walk to
// the two pieces was about 1,000 allocations a move).

import React, { memo, useCallback, useMemo, useRef } from "react"
import { View } from "../../primitives"
import { Text } from "../../primitives"
import { useLiveValue, type LiveCell } from "../../live"
import { trackFractionOf, type TrackCurve } from "../../number-drag"
import type { BoxElement, TextElement } from "../../magerie"

const SLIDER_TRACK_HEIGHT = 4
export const SLIDER_HANDLE_WIDTH = 18
const SLIDER_HANDLE_HEIGHT = 10
export const SLIDER_HIT_HEIGHT = 18

/** The value a drag holds, null when none does (number-drag's `live`). Live
 *  while the drag is: the pieces write their elements and React waits. */
type SliderLive = LiveCell<number | null>

/** What the row shows: a driven value first, then the drag's, then the param. */
function shownOf(held: number | null, value: number, displayValue: number | undefined): number {
    return displayValue ?? held ?? value
}

/** The latest props, for a writer that runs between renders. */
function useLatest<T>(value: T): { readonly current: T } {
    const ref = useRef(value)
    ref.current = value
    return ref
}

interface SliderValueTextProps {
    live: SliderLive
    value: number
    displayValue?: number
    format: (v: number) => string
    testID?: string
    color: string
    fontSize: number
}

export const SliderValueText = memo(function SliderValueText({ live, value, displayValue, format, testID, color, fontSize }: SliderValueTextProps) {
    const labelRef = useRef<TextElement | null>(null)
    const props = useLatest({ value, displayValue, format })
    const write = useCallback((held: number | null): boolean => {
        const el = labelRef.current
        if (!el) return false
        const p = props.current
        el.setText(p.format(shownOf(held, p.value, p.displayValue)))
        return true
    }, [props])
    const held = useLiveValue(live.subscribe, live.get, write)
    const style = useMemo(() => ({ color, fontSize }), [color, fontSize])
    return <Text nativeRef={labelRef} testID={testID} style={style}>{format(shownOf(held, value, displayValue))}</Text>
})

interface SliderTrackFillProps {
    live: SliderLive
    value: number
    displayValue?: number
    min: number
    max: number
    /** "log": the fill and handle sit where a log track puts the value. */
    curve?: TrackCurve
    /** Hides the handle (a wired row reads as a live value). */
    disabled?: boolean
    handleTestID?: string
    trackColor: string
    fillColor: string
    thumbColor: string
}

const INSET = SLIDER_HANDLE_WIDTH / 2
/** The handle's left margin at a fraction: the track's ends keep it inside. */
const handleMargin = (fraction: number): number => -SLIDER_HANDLE_WIDTH / 2 + INSET * (1 - fraction * 2)

export const SliderTrackFill = memo(function SliderTrackFill({
    live, value, displayValue, min, max, curve, disabled, handleTestID, trackColor, fillColor, thumbColor,
}: SliderTrackFillProps) {
    const fillRef = useRef<BoxElement | null>(null)
    const handleRef = useRef<BoxElement | null>(null)
    const props = useLatest({ value, displayValue, min, max, curve })
    const write = useCallback((held: number | null): boolean => {
        const fill = fillRef.current
        if (!fill) return false
        const p = props.current
        const f = trackFractionOf(p.min, p.max, p.curve, shownOf(held, p.value, p.displayValue))
        fill.setWidthPercent(f * 100)
        const handle = handleRef.current
        if (handle) {
            handle.setPositionPercent(magerie.Edge.Left, f * 100)
            handle.setMargin(magerie.Edge.Left, handleMargin(f))
        }
        return true
    }, [props])
    const held = useLiveValue(live.subscribe, live.get, write)
    const fraction = trackFractionOf(min, max, curve, shownOf(held, value, displayValue))
    const trackStyle = useMemo(() => ({
        height: SLIDER_TRACK_HEIGHT,
        borderRadius: SLIDER_TRACK_HEIGHT / 2,
        backgroundColor: trackColor,
    }), [trackColor])
    return (
        <>
            <View style={trackStyle}>
                {/* No testID: at the minimum the fill is 0 wide, which
                    auditLayout reads as a collapse on every board. */}
                <View nativeRef={fillRef} style={{
                    height: SLIDER_TRACK_HEIGHT,
                    width: `${fraction * 100}%`,
                    borderRadius: SLIDER_TRACK_HEIGHT / 2,
                    backgroundColor: fillColor,
                }} />
            </View>

            {/* Percent, like the fill, so both resolve in layout space at
                any zoom (a getScreenRect width carries the zoom). Equals
                fraction * (trackWidth - handle). Hidden while driven. */}
            {!disabled && <View nativeRef={handleRef} testID={handleTestID} style={{
                position: "absolute",
                left: `${fraction * 100}%`,
                marginLeft: handleMargin(fraction),
                top: (SLIDER_HIT_HEIGHT - SLIDER_HANDLE_HEIGHT) / 2,
                width: SLIDER_HANDLE_WIDTH,
                height: SLIDER_HANDLE_HEIGHT,
                borderRadius: SLIDER_HANDLE_HEIGHT / 2,
                backgroundColor: thumbColor,
                boxShadow: "0 1px 3px rgba(0,0,0,0.3)",
            }} />}
        </>
    )
})
