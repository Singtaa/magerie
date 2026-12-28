// Drawn natively by GridElement from the live world transform, so pan and zoom
// need no React render. Lives inside the SharedTransform world container.

import React from "react"
import { InfiniteGrid } from "../components"
import { useTheme } from "../theme"

interface BoardGridProps {
    /** World units, default 20. */
    gridSize?: number
    /** Minor lines per major, default 5. */
    majorEvery?: number
}

export const BoardGrid = React.memo(function BoardGrid({ gridSize, majorEvery }: BoardGridProps) {
    const { nodeGraph: ng } = useTheme()
    return (
        <InfiniteGrid
            baseSpacing={gridSize ?? 20}
            majorEvery={majorEvery ?? 5}
            minorColor={ng.gridColor}
            majorColor={ng.gridColorMajor}
            strokeWidthPx={1.5}
            minScreenSpacing={8}
            style={{ position: "absolute", left: 0, top: 0, pointerEvents: "none" }}
        />
    )
})
