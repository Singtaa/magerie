// The recorder Stage's graph -> pipeline bridge.
//
// The production app mirrors every graph action into the pipeline's param
// copy (`useGraphPipelineSync`). The recorder Stage runs its own, much
// smaller mirror - and what it leaves out is invisible: the node's on-screen
// preview reads the native paint session, so a clip looks right while the
// pipeline's cached output is stale. `verifyOutputs` catches the uniform
// case; a merely INCOMPLETE output (a layer missing) sails past it.
//
// That is exactly what `layerOp` did. Layer adds, reorders, opacity and
// visibility changes all travel as one `layerOp` action carrying the whole
// stack (NodeGraph.tsx), never as a `paramChange("layers")`. Dropping it left
// the pipeline compositing a one-layer stack while the canvas showed two, so
// an ink measurement off the cached out-image read far below what was on
// screen. Extracted here so it is testable without MAGERIE_RECORD.

import { syncSingleNodeSharedState, toExecutableNode, toExecutableNodes } from "../../src/pipeline"
import { computeFrameMembers } from "../../src/node-graph"
import type { Graph, NodeGraphAction } from "../../src/node-graph"

/** The slice of `usePipeline` the bridge needs. */
export interface RecorderPipelineSink {
    addNode: (node: never) => void
    addConnection: (connection: never) => void
    /** Whole-graph replace, for the actions that carry one (`setGraph`). */
    setGraph: (nodes: never, connections: never) => void
    updateNodeParams: (nodeId: string, params: Record<string, unknown>) => void
    getNodeInstanceState: <T>(nodeId: string, key: string) => T | undefined
    setNodeInstanceState: (nodeId: string, key: string, value: unknown) => void
}

/**
 * Mirror one applied graph action into the pipeline.
 *
 * Returns false for an action the bridge does not carry, so a caller can
 * make the omission loud instead of letting it show up as a wrong pixel
 * three hours later in a recorded take.
 */
export function applyActionToPipeline(
    action: NodeGraphAction,
    finalGraph: Graph,
    pipe: RecorderPipelineSink,
): boolean {
    switch (action.type) {
        // Every add goes through `toExecutableNode`, as useGraphPipelineSync's
        // does: a node whose definition has no default params (Renderer 2D)
        // comes out of createGraphNode with `params` undefined, and the
        // pipeline's size resolution reads `params.width` straight off it.
        // The first `code-nodes` take threw in setup on exactly that.
        case "addNode":
            pipe.addNode(toExecutableNode(action.node) as never)
            syncSingleNodeSharedState(
                action.node, finalGraph.nodes,
                pipe.getNodeInstanceState, pipe.setNodeInstanceState,
            )
            return true
        case "addConnection":
            pipe.addConnection(action.connection as never)
            return true
        case "addNodes":
            // A batch drop: a Library brush lands as its Brush node plus the
            // shape / grain images wired into it (#294), in one action.
            for (const node of action.nodes) {
                pipe.addNode(toExecutableNode(node) as never)
                syncSingleNodeSharedState(
                    node, finalGraph.nodes,
                    pipe.getNodeInstanceState, pipe.setNodeInstanceState,
                )
            }
            for (const c of action.connections ?? []) pipe.addConnection(c as never)
            return true
        case "addNodeWithConnection":
            // One gesture, one node plus the wire into (or out of) it: the
            // Alt-click curve sugar (useParamCurveSugar) and a drag-out spawn.
            // Dropping it left an Alt-clicked Curve on screen, wired, and
            // driving nothing - the pipeline never heard of the node, so the
            // param it "animates" stayed put. Mirrors useGraphPipelineSync.
            pipe.addNode(toExecutableNode(action.node) as never)
            syncSingleNodeSharedState(
                action.node, finalGraph.nodes,
                pipe.getNodeInstanceState, pipe.setNodeInstanceState,
            )
            pipe.addConnection(action.connection as never)
            return true
        case "flipbookOp":
            // The flipbook twin of `layerOp`: the whole frame list plus the
            // active frame, as useGraphPipelineSync mirrors it. Dropped, a
            // take's `.` added a frame on the board that the pipeline never
            // saw (animation-flipbook: MIRROR-DROPPED(flipbookOpx2)).
            pipe.updateNodeParams(action.nodeId, {
                frames: action.frames,
                activeFrame: action.activeFrame,
            })
            return true
        case "setGraph":
            // Atomic whole-graph replacement. Cmd+G emits one: the selection
            // becomes a Subgraph node and the wires re-route through it, and
            // there is no incremental form of that.
            pipe.setGraph(toExecutableNodes(action.graph.nodes) as never, action.graph.connections as never)
            return true
        case "paramChange":
            pipe.updateNodeParams(action.nodeId, {
                [action.paramKey]: action.value,
            })
            return true
        case "layerOp":
            // Mirrors useGraphPipelineSync's `layerOp` case: the whole stack
            // plus the active id, so `executeWithLayers` composites what the
            // canvas actually shows.
            pipe.updateNodeParams(action.nodeId, {
                layers: action.layers,
                activeLayerId: action.activeLayerId,
            })
            return true
        // Frame members (#688). Mirrors useGraphPipelineSync's vector / group
        // / text cases, which all run `syncFrameMembers`: members are
        // world-space annotations, and a frame's raster reads only the
        // engine-side `_members` param. Declined, a take drew its shapes on
        // the board while the frame's cached raster stayed the bare artboard
        // (MIRROR-DROPPED(addVectorPathx2) on `frames`). Frame-image ops stay
        // declined: a node-source image also needs its phantom feed wire,
        // which this bridge does not build.
        case "addVectorPath":
        case "setVectorPathFrame":
        case "updateVectorPath":
        case "setVectorPathStyle":
        case "setVectorPathStyles":
        case "removeVectorPath":
        case "removeVectorPaths":
        case "reparentVectorItem":
        case "createVectorGroup":
        case "ungroupVectorGroup":
        case "setVectorGroupProps":
        case "addTextObject":
        case "updateTextObject":
        case "setTextObjectStyle":
        case "removeTextObject":
        case "removeTextObjects":
            syncFrameMembers(finalGraph, pipe)
            return true
        default:
            return false
    }
}

/** Push every Frame's recomputed `_members`, as the app's `syncFrameMembers`
 *  does. The pipeline auto-executes on the param write, so no explicit
 *  execute. A no-op on a board without frames. */
function syncFrameMembers(graph: Graph, pipe: RecorderPipelineSink): void {
    const paths = graph.annotations?.paths ?? []
    const groups = graph.annotations?.groups ?? []
    const images = graph.annotations?.images ?? []
    const texts = (graph.annotations?.texts ?? []).filter(t => t.frameId)
    for (const node of graph.nodes) {
        if (node.type !== "vectorFrame") continue
        pipe.updateNodeParams(node.id, { _members: computeFrameMembers(node, paths, groups, images, texts) })
    }
}
