// A hairline at each whole unit across its own box, from a minimum zoom,
// drawn by the native PixelGridElement: the pixel grid over a Frame. It reads
// the live world transform each frame, so place it in a world layer and it
// follows a pan or a pinch with no React render.

import React from "react"
import type { ViewStyle, StyleProp, ColorValue } from "../styles"

export interface PixelGridProps {
    color: ColorValue
    /** On-screen px per unit at and above which it shows. Default 4 (400%). */
    minScale?: number
    /** Device pixels at any zoom. Default 1. */
    strokeWidthPx?: number
    /** Its box: lines run at each unit from the top-left and stop at the edges. */
    style?: StyleProp<ViewStyle>
    testID?: string
}

export function PixelGrid({ color, minScale = 4, strokeWidthPx = 1, style, testID }: PixelGridProps) {
    return <magerie-pixel-grid color={color} minScale={minScale} strokeWidthPx={strokeWidthPx} style={style} testID={testID} />
}
