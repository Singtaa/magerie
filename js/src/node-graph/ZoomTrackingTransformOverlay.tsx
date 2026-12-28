// The lasso's TransformOverlay on the board: the lasso's floating box and a
// Frame member's box (DesignToolOverlays and frame/FrameOverlayLayers). The
// lasso module cannot import node-graph, so the zoom tracking lives here.

import * as React from "react"
import { TransformOverlay, type TransformOverlayProps } from "../lasso"
import { useWorldScale } from "./hooks"

/** Re-renders just the transform box on each zoom tick (#838): its handles
 *  are screen-constant, and a pinch renders nothing else. */
export function ZoomTrackingTransformOverlay({ subscribeScale, ...props }: Omit<TransformOverlayProps, "worldScale"> & {
    subscribeScale: (listener: () => void) => () => void
}) {
    const worldScale = useWorldScale(props.viewportScale, subscribeScale)
    return <TransformOverlay {...props} worldScale={worldScale} />
}
