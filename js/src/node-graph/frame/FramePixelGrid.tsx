// The pixel grid (Cmd+'): a hairline at each Frame unit across each Frame,
// from 400% zoom, drawn by the native PixelGridElement in the world layer, so
// a pan or a pinch needs no React render. A unit is what Snap to pixels
// rounds to. The grid is the Frame's own, not chrome, so its colour is the
// same in every theme.

import React, { useMemo } from "react"
import { PixelGrid, View } from "../../components"
import type { SharedValue } from "../../animation"
import { NODE_WIDTH, NODE_HEIGHT, type GraphNode } from "../../graph-model"
import { WORLD_LAYER_STYLE } from "./FrameGuidesLayer"

const GRID_COLOR = "rgba(128, 128, 128, 0.25)"

interface FramePixelGridLayerProps {
    frames: readonly GraphNode[]
    viewportX: SharedValue<number>
    viewportY: SharedValue<number>
    viewportScale: SharedValue<number>
    /** A Frame on the move takes its grid with it. */
    frameDragOffsets?: Map<string, { dx: number; dy: number; scale?: number }> | null
}

export const FramePixelGridLayer = React.memo(function FramePixelGridLayer({ frames, viewportX, viewportY, viewportScale, frameDragOffsets }: FramePixelGridLayerProps) {
    const sharedTransform = useMemo(
        () => ({ translateX: viewportX.id, translateY: viewportY.id, scale: viewportScale.id }),
        [viewportX.id, viewportY.id, viewportScale.id],
    )
    return (
        <View testID="frame-pixel-grid-layer" style={WORLD_LAYER_STYLE} sharedTransform={sharedTransform}>
            {frames.filter(f => !f.hidden).map(f => {
                const off = frameDragOffsets?.get(f.id)
                return (
                    <PixelGrid
                        key={f.id}
                        testID={`frame-pixel-grid-${f.id}`}
                        color={GRID_COLOR}
                        style={{
                            position: "absolute",
                            left: f.x + (off?.dx ?? 0),
                            top: f.y + (off?.dy ?? 0),
                            width: f.width ?? NODE_WIDTH,
                            height: f.height ?? NODE_HEIGHT,
                            pointerEvents: "none",
                            // The corner Scale preview scales about the Frame's origin.
                            ...(off?.scale !== undefined ? { transform: [{ scale: off.scale }], transformOrigin: [0, 0] as [number, number] } : {}),
                        }}
                    />
                )
            })}
        </View>
    )
})
