// The per-node bake / render / import hooks, whose only consumer is
// useGraphPipelineSync. A finished Frame Bake hands its descriptor to the
// flipbook auto-fill (the baker's cached output is still pre-bake).

import type { MutableRefObject } from "react"
import type { NativePipelineEngine, PlaybackStore } from "../pipeline"
import type { Graph, NodeGraphAction } from "../node-graph"
import type { DocumentHandle } from "../document"
import { useVideoRender } from "./useVideoRender"
import { useFedFilterRender } from "./useFedFilterRender"
import { useTimelapseBake } from "./useTimelapseBake"
import { useFlipbookBake } from "./useFlipbookBake"
import { useFrameBake } from "./useFrameBake"
import { useFlipbookImport } from "./useFlipbookImport"
import { useFramesToVideo } from "./useFramesToVideo"
import { useFrameStatesBake } from "./useFrameStatesBake"
import { useLottieExport } from "./useLottieExport"

export interface UseNodeBakeHandlersOptions {
    pipelineEngine: NativePipelineEngine
    playbackStore: PlaybackStore
    graphRef: MutableRefObject<Graph>
    dispatchGraphActionRef: MutableRefObject<((action: NodeGraphAction) => void) | null>
    docHandleRef: MutableRefObject<DocumentHandle | null>
    isPlayingRef: MutableRefObject<boolean>
    pauseRef: MutableRefObject<() => void>
    playRef: MutableRefObject<() => void>
    /** The person's level, so a Render stops when they leave it (#874). */
    subgraphPathRef?: MutableRefObject<ReadonlyArray<{ nodeId: string }>>
}

export function useNodeBakeHandlers(o: UseNodeBakeHandlersOptions) {
    const { pipelineEngine, playbackStore, graphRef, dispatchGraphActionRef, docHandleRef, isPlayingRef, pauseRef, playRef, subgraphPathRef } = o
    const { handleVideoRenderFromNode } = useVideoRender({ pipelineEngine, playbackStore, graphRef, dispatchGraphActionRef, docHandleRef, isPlayingRef, pauseRef, playRef, subgraphPathRef })
    const { handleFedFilterRenderFromNode } = useFedFilterRender({ pipelineEngine, graphRef, dispatchGraphActionRef, docHandleRef, subgraphPathRef })
    const { handleTimelapseBakeFromNode } = useTimelapseBake({ graphRef, dispatchGraphActionRef, docHandleRef, subgraphPathRef })
    const { handleFlipbookBakeFromNode } = useFlipbookBake({ graphRef, dispatchGraphActionRef, docHandleRef, subgraphPathRef })
    const { handleFlipbookImportFromNode, autoImportFlipbookIfPristine, autoImportDownstreamFlipbooks } = useFlipbookImport({ graphRef, dispatchGraphActionRef, docHandleRef, pipelineEngine })
    const { handleFrameBakeFromNode } = useFrameBake({ playbackStore, graphRef, dispatchGraphActionRef, docHandleRef, pipelineEngine, onBakeComplete: autoImportDownstreamFlipbooks })
    const { handleFramesToVideoFromNode } = useFramesToVideo({ graphRef, dispatchGraphActionRef, docHandleRef, pipelineEngine, subgraphPathRef })
    const { handleFrameStatesBakeFromNode } = useFrameStatesBake({ pipelineEngine, playbackStore, graphRef, dispatchGraphActionRef, docHandleRef, isPlayingRef, pauseRef, playRef })
    const { handleLottieExportFromNode } = useLottieExport({ graphRef, dispatchGraphActionRef })
    return {
        handleLottieExportFromNode,
        handleVideoRenderFromNode,
        handleFedFilterRenderFromNode,
        handleTimelapseBakeFromNode,
        handleFlipbookBakeFromNode,
        handleFrameBakeFromNode,
        handleFlipbookImportFromNode,
        autoImportFlipbookIfPristine,
        handleFramesToVideoFromNode,
        handleFrameStatesBakeFromNode,
    }
}
