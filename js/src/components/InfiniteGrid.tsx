// The native GridElement reads the live world transform in Render() and
// rebuilds lines each frame, so thickness, LOD and fade stay right through a
// pinch with no React render. Inside a SharedTransform world container it is
// infinite; absolute-fill a clipped parent for a finite grid. Why CPU, not a
// shader: #238.

import React from "react"
import type { ViewStyle, StyleProp, ColorValue } from "../styles"

export interface InfiniteGridProps {
    /** Minor spacing in parent-local units (world units in a SharedTransform
     *  world container). */
    baseSpacing?: number
    /** Default 5. */
    majorEvery?: number
    minorColor?: ColorValue
    majorColor?: ColorValue
    /** Device pixels, held constant through zoom. Default 1.5. */
    strokeWidthPx?: number
    /** Below this on-screen spacing the grid coarsens 5x and minor lines fade.
     *  Default 8. */
    minScreenSpacing?: number
    /** The grid fills the viewport whatever the element size; give a size only
     *  to clip it. */
    style?: StyleProp<ViewStyle>
    testID?: string
}

export function InfiniteGrid({
    baseSpacing = 20,
    majorEvery = 5,
    minorColor,
    majorColor,
    strokeWidthPx = 1.5,
    minScreenSpacing = 8,
    style,
    testID,
}: InfiniteGridProps) {
    return (
        <magerie-grid
            baseSpacing={baseSpacing}
            majorEvery={majorEvery}
            minorColor={minorColor}
            majorColor={majorColor}
            strokeWidthPx={strokeWidthPx}
            minScreenSpacing={minScreenSpacing}
            style={style}
            testID={testID}
        />
    )
}

export default InfiniteGrid
