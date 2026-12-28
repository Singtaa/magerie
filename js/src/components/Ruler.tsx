// A ruler along one edge of a pan-and-zoom view, drawn by the native
// RulerElement. It reads the view's SharedValues in Render() each frame, so
// its ticks and labels follow a pan or a pinch with no React render. Ticks
// fall on 1, 2 or 5 times a power of ten, labelled from `origin`.

import React from "react"
import type { ViewStyle, StyleProp, ColorValue } from "../styles"
import type { SharedValue } from "../animation"

export interface RulerProps {
    /** Down the left edge, ticks across y. Default: along the top. */
    vertical?: boolean
    /** The view: screen = world * scale + translate, in the container's px. */
    translateX: SharedValue<number>
    translateY: SharedValue<number>
    scale: SharedValue<number>
    /** This ruler's top-left in that container, logical px. Default 0, 0. */
    offsetX?: number
    offsetY?: number
    /** The world position on this axis that reads 0. Default 0. */
    origin?: number
    /** World units on this axis, marked by a band. */
    highlight?: { from: number; to: number } | null
    tickColor: ColorValue
    labelColor: ColorValue
    highlightColor: ColorValue
    /** Logical px. Default 9. */
    fontSize?: number
    fontFamily?: string
    style?: StyleProp<ViewStyle>
    testID?: string
}

export function Ruler({
    vertical = false, translateX, translateY, scale, offsetX = 0, offsetY = 0, origin = 0, highlight,
    tickColor, labelColor, highlightColor, fontSize = 9, fontFamily = "", style, testID,
}: RulerProps) {
    return (
        <magerie-ruler
            vertical={vertical}
            viewportIds={[translateX.id, translateY.id, scale.id]}
            boardOffset={[offsetX, offsetY]}
            origin={origin}
            highlight={highlight ? [highlight.from, highlight.to] : [1, 0]}
            colors={[tickColor, labelColor, highlightColor]}
            font={[fontSize, fontFamily]}
            style={style}
            testID={testID}
        />
    )
}
