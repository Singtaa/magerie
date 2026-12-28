// `d` is in LOGICAL POINTS: 1 unit is 1 point. width/height set the layout
// box without scaling the geometry, so data past them overflows.
//
// Deliberately no `viewBox`: one was once declared but dropped below this
// component, and the layout rect agreed with every test while the ink was
// another size. For viewBox scaling use `Svg` or `Icon`.

import React from "react"
import type { PathStyle, StyleProp, PointerEvent } from "../styles"
import type { PathElement } from "../magerie"

export interface PathProps {
    d: string
    style?: StyleProp<PathStyle>
    onPress?: () => void
    onPointerDown?: (e: PointerEvent) => void
    onPointerMove?: (e: PointerEvent) => void
    onPointerUp?: (e: PointerEvent) => void
    /** Capture lost mid-drag (alt-tab, a modal). */
    onLostPointerCapture?: (e: PointerEvent) => void
    onPointerEnter?: (e: PointerEvent) => void
    onPointerLeave?: (e: PointerEvent) => void
    /** Use `onPointerEnter` / `onPointerLeave`. `never`, not deleted: an
     *  unknown prop is reported only when nothing else on the element errs. */
    onHoverIn?: never
    onHoverOut?: never
    testID?: string
    /** The native element, for a writer that sets `d` directly during a
     *  gesture (js/src/live/, #1321). */
    nativeRef?: React.Ref<PathElement>
}

export function Path({
    d,
    style,
    onPress,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerEnter,
    onPointerLeave,
    onLostPointerCapture,
    testID,
    nativeRef,
}: PathProps) {
    return (
        <magerie-path
            ref={nativeRef}
            d={d}
            style={style}
            onPress={onPress}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerEnter={onPointerEnter}
            onPointerLeave={onPointerLeave}
            onLostPointerCapture={onLostPointerCapture}
            testID={testID}
        />
    )
}

export default Path
