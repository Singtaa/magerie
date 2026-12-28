// A reopened document's Flipbook frames land after the board first ran
// (#1327): each frame's pixels are read on a worker while the board mounts,
// and a pass that runs meanwhile reads the frame's saved asset
// (image-array/materialize.ts), or nothing when it cannot. The landing changes
// no param and no texture id, so nothing re-keys the Flipbook's consumers on
// its own: a Frame Grid kept the sheet it made before, and so did any new grid
// with the same params (the cache key has no node id). When a frame lands,
// the Flipbook's own output is invalidated (evict + dirty: its
// output changed, its key did not), so its new entry re-keys every
// consumer of out-frames and out-video, on every level. The same shape as a Video Proxy's ready
// (useProxyCache.ts).

import { useEffect, useRef } from "react"
import { forEachLevel } from "../graph-model"
import type { Graph } from "../graph-model"
import { getFlipbookFrameSource } from "../image-array"

interface FramesLandedEngine {
    invalidateNodeOutput(nodeId: string): void
    invalidateInteriorNode?(path: readonly string[], nodeId: string): void
}

/** Invalidates a Flipbook's output each time one of its frames lands.
 *  `getGraph`: the graph the engine runs. Returns the unsubscribe. */
export function invalidateFlipbookWhenFramesLand(engine: FramesLandedEngine, getGraph: () => Graph): () => void {
    const unsubscribe = getFlipbookFrameSource()?.subscribeFrameReady?.((nodeId) => {
        forEachLevel(getGraph(), (level, path) => {
            for (const node of level.nodes) {
                if (node.type !== "flipbook" || node.id !== nodeId) continue
                if (path.length === 0) engine.invalidateNodeOutput(nodeId)
                else engine.invalidateInteriorNode?.(path, nodeId)
            }
        })
    })
    return unsubscribe ?? (() => {})
}

/** App wiring for `invalidateFlipbookWhenFramesLand`. */
export function useFlipbookFramesLanded(deps: {
    pipelineEngine: FramesLandedEngine | null | undefined
    /** The level on screen: what the engine runs. */
    graphRef: { current: Graph }
}): void {
    const { pipelineEngine, graphRef } = deps
    const graphRefRef = useRef(graphRef)
    graphRefRef.current = graphRef
    useEffect(() => {
        if (!pipelineEngine) return
        return invalidateFlipbookWhenFramesLand(pipelineEngine, () => graphRefRef.current.current)
    }, [pipelineEngine])
}
