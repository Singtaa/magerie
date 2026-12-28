// Graph -> pipeline sync for the App: the wrapped setPipelineGraph and the
// NodeGraph action switch that mirrors each graph mutation into the pipeline.

import { useCallback, useRef, useEffect } from "react"
import type { MutableRefObject } from "react"
import { createGestureFastLane } from "./gestureFastLane"
import type { GestureFastLane } from "./gestureFastLane"
import {
    toExecutableNode,
    toExecutableNodes,
    syncInstanceSharedState,
    syncSingleNodeSharedState,
} from "../pipeline"
import type { UsePipelineResult } from "../pipeline"
import { getInstancePhantomConnection, getFrameImagePhantomConnection, pipelineConnections, forEachInteriorLevel } from "../graph-model"
import type { DocumentHandle } from "../document"
import type { Graph, GraphNode, NodeGraphAction, VectorMemberAction } from "../node-graph"
import { computeFrameMembers, injectFrameMembers, setGraphLevel } from "../node-graph"
import { syncCodeSourceNode, isInImagePortId, getChildGraphId, installChildGraphSyncProvider, installFrameMembersShadowProvider } from "../node-graph"
import { SIGNAL_GRAPHS_STATE_KEY, RENDER_VIDEO_BUTTON } from "../video"
import { copyFlipbookFrames, timelapseDocumentEpoch } from "../canvas"
import { keepClipboardPaint, clipboardLayerPixels, pasteClipboardFrames } from "./clipboardPaint"
import { resolveSignalGraphs } from "./useTimelineSignalGraphs"
import { mirrorLayerFilterGraphs } from "./filterGraphMirror"
import type { ResolvedSignalGraphs } from "../video"
import { copyMeshToNode, onMeshChange, peekMeshForNode, materialSlotsChange } from "../mesh"
import { copySceneToNode } from "../scene"
import { copyEffectToNode, liveEffectForNode, onEffectChange } from "../effect"
import {
    clearJavaScriptArm,
    requestJavaScriptRun,
    pruneJavaScriptArms,
    getCodeSource,
    GENERATE_STATE_KEY,
    CANCEL_GENERATE_STATE_KEY,
    notifyGenerationStatus,
    getGenerationStatus,
    nodeRegistry,
    subgraphHasTimeDependentNodes,
    imageHasTimeDependentFilter,
} from "../nodes"
import type { UseGraphPipelineSyncOptions, UseGraphPipelineSyncResult } from "./types"

// How long the fast lane keeps debounce at 0 after the last interim with no
// commit: longer than a live drag's gap (~8 ms), short enough that a cancelled
// gesture restores promptly.
const FAST_LANE_WATCHDOG_MS = 250

/** The Frame member actions: each re-sends the Frame raster's `_members`. A
 *  Record over VectorMemberAction, so a member action added there fails to
 *  compile until it is listed (frame-member-actions-pipeline-sync.test.tsx). */
const FRAME_MEMBER_ACTIONS: Record<VectorMemberAction["type"] | "convertPathToMask" | "releaseMaskToPath" | "moveVectorItemsToFrames", true> = {
    reparentVectorItem: true, createVectorGroup: true, ungroupVectorGroup: true, removeVectorGroup: true,
    setVectorGroupProps: true, setVectorMasks: true, setVectorMemberBlend: true, setVectorMemberOpacity: true, setVectorMemberName: true, setVectorPathArc: true,
    reorderVectorItems: true, hideLockVectorItems: true, transformFrameMembers: true, convertPathToMask: true, releaseMaskToPath: true,
    moveVectorItemsToFrames: true, setVectorMemberSizes: true,
}
const isFrameMemberAction = (type: string): boolean => Object.prototype.hasOwnProperty.call(FRAME_MEMBER_ACTIONS, type)

export function useGraphPipelineSync(options: UseGraphPipelineSyncOptions): UseGraphPipelineSyncResult {
    const {
        graphRef,
        documentKey,
        rawSetPipelineGraph,
        updateNodeParams,
        pipelineAddNode,
        pipelineRemoveNode,
        pipelineAddConnection,
        pipelineRemoveConnection,
        pipelineReplaceConnection,
        execute,
        getNodeInstanceState,
        setNodeInstanceState,
        pipelineEngine,
        setIsDirty,
        handleExportFromNode,
        handlePublishFromNode,
        handlePublishParamChange,
        handlePublishSignIn,
        handlePublishManage,
        handleVideoExportFromNode,
        handleVideoRenderFromNode,
        handleTimelapseBakeFromNode,
        handleFlipbookBakeFromNode,
        handleFrameBakeFromNode,
        handleFlipbookImportFromNode,
        autoImportFlipbookIfPristine,
        handleFramesToVideoFromNode,
        handleFedFilterRenderFromNode,
        handleFrameStatesBakeFromNode,
        handleLottieExportFromNode,
        dispatchGraphActionRef,
        instanceSyncOptions,
        docHandleRef,
        getDocumentGraph,
    } = options

    // The document epoch at the last push: a push into another document (an
    // open, a New) keeps nothing of the last one.
    const pushEpochRef = useRef(timelapseDocumentEpoch())
    // The model nodes' Run button: a counter, so repeated Runs always advance. updateNodeParams writes only the
    // engine, never graphRef, so reading the nonce back would always give 1
    // and every click after the first would be a silent cache hit.
    const generateNonceRef = useRef<Map<string, number>>(new Map())

    // Debounce 0 during an interim gesture, so the preview tracks the pointer
    // instead of refreshing at ~10 fps. The engine is stable, so a lazy ref is
    // safe.
    const fastLaneRef = useRef<GestureFastLane | null>(null)
    if (fastLaneRef.current === null) {
        fastLaneRef.current = createGestureFastLane(pipelineEngine, FAST_LANE_WATCHDOG_MS)
    }
    const applyGestureFastLane = useCallback((interim: boolean) => {
        fastLaneRef.current?.onParamChange(interim)
    }, [])
    useEffect(() => () => fastLaneRef.current?.dispose(), [])

    // A mesh edit changes no param, so the Mesh node's output (a snapshot of
    // its mesh) is refreshed by hand.
    // And its Material inputs follow its slot count (3d-material-slots.md):
    // a slot made or deleted in the editor shows or hides one, with no
    // history entry of its own (the mesh step is the edit).
    // A change from the node's own run (its Mesh input fed it) is already in
    // its output: nothing re-runs.
    useEffect(() => onMeshChange((nodeId, how) => {
        if (nodeId === "*" || how.gone) return
        if (!how.ran) pipelineEngine?.invalidateNodeOutput(nodeId)
        const node = graphRef.current.nodes.find(n => n.id === nodeId)
        if (node?.type !== "mesh") return
        const change = materialSlotsChange(node.params as { materialSlots?: number } | undefined, peekMeshForNode(nodeId))
        if (change) dispatchGraphActionRef.current?.({ type: "paramChange", nodeId, paramKey: "materialSlots", value: change.value, interim: false, transient: true })
    }), [pipelineEngine, graphRef, dispatchGraphActionRef])

    // An effect edit changes no param either: the Effect node's output (the
    // effect and its revision) is refreshed by hand, so a Scene wired from
    // it takes the new one. Only a new revision: the preview's time moving
    // is no edit, and must not re-run the Scene every frame. A change from
    // the node's own run (its Texture inputs) is already in its output: the
    // revision is noted, nothing re-runs.
    const effectRevisions = useRef(new Map<string, number>())
    useEffect(() => onEffectChange((nodeId, change) => {
        if (nodeId === "*") {
            effectRevisions.current.clear()
            return
        }
        const id = liveEffectForNode(nodeId)
        const revision = id !== undefined ? magerie.effect?.info(id)?.revision : undefined
        if (revision === undefined || effectRevisions.current.get(nodeId) === revision) return
        effectRevisions.current.set(nodeId, revision)
        if (!change.ran) pipelineEngine?.invalidateNodeOutput(nodeId)
    }), [pipelineEngine])

    const handleJavaScriptRun = useCallback((nodeId: string) => {
        // The request arms; the param only makes the engine run the node again
        // (#1383).
        updateNodeParams(nodeId, { _runNonce: requestJavaScriptRun(nodeId) } as any)
        execute()
    }, [updateNodeParams, execute])

    // Re-parses a code node's `//@input` directives, rebuilds its inputs and
    // prunes connections to removed ports.
    const handleCodeNodeSync = useCallback((nodeId: string) => {
        const currentGraph = graphRef.current
        const result = syncCodeSourceNode(currentGraph.nodes, currentGraph.connections, nodeId)
        if (!result.changed) return

        dispatchGraphActionRef.current?.({
            type: "setGraph",
            graph: { nodes: result.nodes, connections: result.connections },
            label: "Sync code directives",
            nonUndoable: true,
        })
        execute()
    }, [execute, graphRef, dispatchGraphActionRef])

    // Resolves one timeline's clip subgraphs onto its instance state, and
    // INVALIDATES on change: instance state is not in the cache key.
    // Called from the graph push AND from a
    // `tracks` param change: applying a Speech Gate or binding a field is a
    // param change that pushes no graph, and without this the map only
    // updated on the next topology change.
    /** `level`: the nodes beside the Timeline, where its refs live: the board
     *  graph (a ref names a BOARD node, maybe unwired), or a Subgraph's inside. */
    const syncSignalGraphsForTimeline = (nodeId: string, tracks: unknown, level: ReadonlyArray<{ id: string }> = graphRef.current.nodes) => {
        const shaped = { id: nodeId, type: "videoTimeline", params: { tracks } }
        const resolved = resolveSignalGraphs(shaped,
            id => level.find(n => n.id === id) as unknown as { id: string; type: string; params?: unknown } | undefined,
            getChildGraphId)
        const prev = getNodeInstanceState<ResolvedSignalGraphs>(nodeId, SIGNAL_GRAPHS_STATE_KEY)
        setNodeInstanceState(nodeId, SIGNAL_GRAPHS_STATE_KEY, resolved)
        if (JSON.stringify(prev ?? {}) !== JSON.stringify(resolved)) {
            pipelineEngine?.invalidateNodeOutput(nodeId)
        }
    }

    /** One level's mirrors: each Timeline's signal graphs, each Image's layer
     *  filters, resolved against the nodes beside them. `pick` narrows it. */
    const mirrorLevel = (level: ReadonlyArray<GraphNode>, pick?: (node: GraphNode) => boolean) => {
        const filterState = { get: getNodeInstanceState, set: setNodeInstanceState }
        for (const node of level) {
            if (pick && !pick(node)) continue
            if (node.type === "videoTimeline") {
                syncSignalGraphsForTimeline(node.id, (node.params as { tracks?: unknown } | undefined)?.tracks, level)
            } else if (node.type === "image") {
                const layers = (node.params as Record<string, unknown> | undefined)?.layers as
                    Array<{ id: string; filterNodeId?: string }> | undefined
                if (!layers) continue
                mirrorLayerFilterGraphs(node.id, layers, id => level.find(n => n.id === id),
                    filterState, id => pipelineEngine?.invalidateNodeOutput(id))
            }
        }
    }

    /** An inside, at any depth, as the root push does the root: its image
     *  instances copy their source's paint keys, then the mirrors run. */
    const mirrorInside = (level: ReadonlyArray<GraphNode>) => {
        syncInstanceSharedState(level as unknown as ReturnType<typeof toExecutableNodes>, getNodeInstanceState, setNodeInstanceState, instanceSyncOptions)
        mirrorLevel(level)
    }

    const setPipelineGraph = useCallback((nodes: ReturnType<typeof toExecutableNodes>, connections: Parameters<UsePipelineResult["setGraph"]>[1], opts?: Parameters<UsePipelineResult["setGraph"]>[2]) => {
        // Before the push: syncGraphToNativeShadow links subgraph nodes to their
        // child graphs only while this provider is installed, and a document
        // load could push before useGraphHistory mounted it, leaving interiors
        // unexecuted. Idempotent.
        installChildGraphSyncProvider()
        installFrameMembersShadowProvider()
        // Frame members (engine-only), so a full swap rasters right on its
        // first execute. injectFrameMembers reassigns params: it must never
        // mutate the graph-model params toExecutableNode aliases.
        const framePaths = graphRef.current.annotations?.paths
        const frameGroups = graphRef.current.annotations?.groups
        const frameImages = graphRef.current.annotations?.images
        const frameTexts = graphRef.current.annotations?.texts?.filter(t => t.frameId)
        if ((framePaths?.length ?? 0) > 0 || (frameImages?.length ?? 0) > 0 || (frameTexts?.length ?? 0) > 0) {
            injectFrameMembers(nodes, framePaths ?? [], frameGroups, frameImages, frameTexts)
        }
        // Pipeline-only connections: each local image instance's `in-image`
        // fed by its source's `out-image`, and node-source frame image members,
        // so dirty propagation mirrors them for free. A fresh array, never the
        // caller's: later pipelineAddConnection pushes would corrupt history
        // snapshots. The engine copies too, deliberately.
        rawSetPipelineGraph(nodes, pipelineConnections(nodes as unknown as GraphNode[], connections, frameImages), opts)
        syncInstanceSharedState(nodes, getNodeInstanceState, setNodeInstanceState, instanceSyncOptions)

        // Drop arm state and nonces of departed nodes: stale closures would
        // accumulate, and a reused id would inherit a prior node's arm.
        // Departed from the DOCUMENT, not the level (#894): a script inside a
        // Subgraph, or on the level you just left, keeps its arm. Not across
        // documents: an open and a New move the document epoch before they push.
        const liveNodeIds = new Set<string>()
        const addLevel = (level: ReadonlyArray<{ id: string }>) => { for (const n of level) liveNodeIds.add(n.id) }
        addLevel(nodes)
        forEachInteriorLevel(nodes as unknown as GraphNode[], addLevel)
        const epoch = timelapseDocumentEpoch()
        const sameDocument = epoch === pushEpochRef.current
        pushEpochRef.current = epoch
        const documentGraph = sameDocument ? getDocumentGraph?.() : undefined
        if (documentGraph && documentGraph.nodes !== graphRef.current.nodes) {
            addLevel(documentGraph.nodes)
            forEachInteriorLevel(documentGraph.nodes, addLevel)
        }
        // Arms and Run requests both.
        pruneJavaScriptArms(liveNodeIds)
        for (const id of generateNonceRef.current.keys()) {
            if (!liveNodeIds.has(id)) generateNonceRef.current.delete(id)
        }

        // docs/signal-design.md. The executor cannot reach the child-graph
        // registry, so instance state is its only route.
        for (const node of nodes) {
            if (node.type !== "videoTimeline") continue
            syncSignalGraphsForTimeline(node.id, (node as unknown as { params?: { tracks?: unknown } }).params?.tracks)
        }

        // Read by executeWithLayers as `filterGraph:${layerId}`; an Image node
        // whose filter changed re-runs.
        const filterState = { get: getNodeInstanceState, set: setNodeInstanceState }
        for (const node of nodes) {
            if (node.type !== "image") continue
            const layers = (node.params as Record<string, unknown>)?.layers as
                Array<{ id: string; filterNodeId?: string }> | undefined
            if (!layers) continue
            mirrorLayerFilterGraphs(node.id, layers, id => nodes.find(n => n.id === id),
                filterState, id => pipelineEngine?.invalidateNodeOutput(id))
        }

        // The same for every Subgraph inside, at any depth (#894): the board's
        // pass runs them, entered since the open or not. Interior nodes run
        // under their own ids, and each resolves against its own level.
        forEachInteriorLevel(nodes as unknown as GraphNode[], level => mirrorInside(level))

        // Image nodes with time-dependent filters invalidate per playback tick.
        const nodeById = new Map(nodes.map(n => [n.id, n]))
        pipelineEngine.setFilterTimeDependentNodes(nodes
            .filter(n => imageHasTimeDependentFilter(n, id => nodeById.get(id)))
            .map(n => n.id))
    }, [rawSetPipelineGraph, setNodeInstanceState, getNodeInstanceState, pipelineEngine, instanceSyncOptions, graphRef, getDocumentGraph])

    // Member coords are frame-local, so a frame MOVE needs no re-raster.
    const syncFrameMembers = useCallback(() => {
        const g = graphRef.current
        const paths = g.annotations?.paths ?? []
        const groups = g.annotations?.groups ?? []
        const images = g.annotations?.images ?? []
        const texts = (g.annotations?.texts ?? []).filter(t => t.frameId)
        let any = false
        for (const node of g.nodes) {
            if (node.type !== "vectorFrame") continue
            // A member edit can carry the Frame's keys and states with it
            // (#993 / #997 re-expression): the raster reads them from here.
            const p = (node.params ?? {}) as { keyframes?: unknown; states?: unknown }
            updateNodeParams(node.id, {
                _members: computeFrameMembers(node, paths, groups, images, texts),
                ...(p.keyframes !== undefined ? { keyframes: p.keyframes } : {}),
                ...(p.states !== undefined ? { states: p.states } : {}),
            } as Record<string, unknown>)
            any = true
        }
        if (any) execute()
    }, [graphRef, updateNodeParams, execute])

    const handleAction = useCallback((action: NodeGraphAction) => {
        // Stale-action gate: see `handleActionApplied`.
        const stamp = (action as { _documentKey?: number })._documentKey
        if (stamp !== undefined && stamp !== documentKey) return
        // Fills the flipbook only when pristine (the gate is in the import
        // hook): a painted one keeps import as an explicit button.
        const maybeAutoImportFrames = (conn: { toNodeId: string; toPortId: string }) => {
            if (!conn.toPortId.includes("in-frames")) return
            autoImportFlipbookIfPristine?.(conn.toNodeId)
        }

        // What setPipelineGraph mirrors, for nodes added since (#894): a
        // paste, Duplicate or package import adds node by node. Only a Subgraph
        // can be a filter or signal graph, so a Subgraph added re-mirrors the
        // Images that name it (one pasted after its Image) and the Timelines.
        const mirrorAdded = (added: ReadonlyArray<GraphNode>) => {
            const ids = new Set(added.map(n => n.id))
            const level = graphRef.current.nodes.some(n => ids.has(n.id))
                ? graphRef.current.nodes
                : [...graphRef.current.nodes, ...added]
            const subgraphAdded = added.some(n => n.type === "subgraph")
            const namesAdded = (n: GraphNode) => n.type === "videoTimeline"
                || (n.type === "image" && (((n.params as { layers?: Array<{ filterNodeId?: string }> } | undefined)?.layers) ?? [])
                    .some(l => !!l.filterNodeId && ids.has(l.filterNodeId)))
            mirrorLevel(level, n => ids.has(n.id) || (subgraphAdded && namesAdded(n)))
            forEachInteriorLevel(added as GraphNode[], inner => mirrorInside(inner))
            for (const n of level) {
                if (n.type !== "image" || !(ids.has(n.id) || (subgraphAdded && namesAdded(n)))) continue
                pipelineEngine.setNodeFilterTimeDependency(n.id, imageHasTimeDependentFilter(n, id => level.find(x => x.id === id)))
            }
        }

        // A wire into an Image node's in-image port resets its layers (postApply
        // did it on the graph); push that to the pipeline.
        const syncImageLayerReset = (conn: { toNodeId: string; toPortId: string }) => {
            if (!isInImagePortId(conn.toPortId)) return
            const node = graphRef.current.nodes.find(n => n.id === conn.toNodeId)
            if (node?.type === "image" && node.params) {
                updateNodeParams(conn.toNodeId, {
                    layers: node.params.layers,
                    activeLayerId: node.params.activeLayerId,
                } as any)
            }
        }

        // Every layer mutation (layerOp, and mergeDown's paramChange("layers"))
        // refreshes the per-layer filter graphs and the time-dependency hint.
        const syncFilterGraphForImageNode = (
            nodeId: string,
            layers: Array<{ id: string; filterNodeId?: string }> | undefined,
        ) => {
            const node = graphRef.current.nodes.find(n => n.id === nodeId)
            if (node?.type !== "image") return
            mirrorLayerFilterGraphs(nodeId, layers, id => graphRef.current.nodes.find(n => n.id === id),
                { get: getNodeInstanceState, set: setNodeInstanceState },
                id => pipelineEngine?.invalidateNodeOutput(id))
            let hasTimeDep = false
            for (const layer of (layers ?? [])) {
                if (!layer.filterNodeId) continue
                const fg = getNodeInstanceState<{ nodes: Array<{ type: string }> }>(
                    nodeId, `filterGraph:${layer.id}`)
                if (subgraphHasTimeDependentNodes(fg?.nodes)) {
                    hasTimeDep = true
                    break
                }
            }
            pipelineEngine.setNodeFilterTimeDependency(nodeId, hasTimeDep)
        }

        switch (action.type) {
            case "paramChange":
                applyGestureFastLane(action.interim)
                updateNodeParams(action.nodeId, { [action.paramKey]: action.value })
                // Publish node: Title follows the chosen asset.
                handlePublishParamChange(action.nodeId, action.paramKey, action.value)
                // Strokes have their own native history and never reach
                // handleActionApplied, so dirty them here.
                if (action.paramKey === "paintVersion" && !action.interim) {
                    setIsDirty(true)
                }
                // A clip's signal subgraph or a bound field is a `tracks` write.
                if (action.paramKey === "tracks") {
                    syncSignalGraphsForTimeline(action.nodeId, action.value)
                }
                if (action.paramKey === "layers") {
                    syncFilterGraphForImageNode(
                        action.nodeId,
                        action.value as Array<{ id: string; filterNodeId?: string }> | undefined,
                    )
                }
                break

            case "layerOp":
                updateNodeParams(action.nodeId, {
                    layers: action.layers,
                    activeLayerId: action.activeLayerId,
                })
                syncFilterGraphForImageNode(action.nodeId, action.layers)
                break

            case "flipbookOp":
                // Frame pixels never flow through the pipeline (video out is
                // empty until baked): params only.
                updateNodeParams(action.nodeId, {
                    frames: action.frames,
                    activeFrame: action.activeFrame,
                })
                break

            case "importFlipbookFrames":
                // Dims and frames land together.
                updateNodeParams(action.nodeId, {
                    frames: action.frames,
                    activeFrame: 0,
                    width: action.width,
                    height: action.height,
                    importedSourceRevision: action.importedSourceRevision,
                } as never)
                break

            case "extractFlipbookFrame":
                // A new Image node plus the flipbook's remaining frames. MUST
                // mirror addNode: a wire to an unknown node is a dangling
                // endpoint, and native then rejects EVERY later full push.
                pipelineAddNode(toExecutableNode(action.node))
                syncSingleNodeSharedState(
                    action.node,
                    graphRef.current.nodes,
                    getNodeInstanceState,
                    setNodeInstanceState,
                    instanceSyncOptions,
                )
                if (action.frames) {
                    updateNodeParams(action.flipbookNodeId, {
                        frames: action.frames,
                        activeFrame: action.activeFrame ?? 0,
                    })
                }
                break

            case "addNode":
                pipelineAddNode(toExecutableNode(action.node))
                syncSingleNodeSharedState(
                    action.node,
                    graphRef.current.nodes,
                    getNodeInstanceState,
                    setNodeInstanceState,
                    instanceSyncOptions,
                )
                // Incremental adds bypass setPipelineGraph's phantoms.
                {
                    const nodesById = new Map(graphRef.current.nodes.map(n => [n.id, n]))
                    const phantom = getInstancePhantomConnection(action.node, nodesById)
                    if (phantom) pipelineAddConnection(phantom)
                }
                mirrorAdded([action.node])
                break

            case "addNodes": {
                // Phantoms after the loop, so instances can target sources
                // added earlier in the batch.
                for (const node of action.nodes) {
                    pipelineAddNode(toExecutableNode(node))
                    syncSingleNodeSharedState(
                        node,
                        graphRef.current.nodes,
                        getNodeInstanceState,
                        setNodeInstanceState,
                        instanceSyncOptions,
                    )
                }
                const nodesById = new Map(graphRef.current.nodes.map(n => [n.id, n]))
                for (const node of action.nodes) {
                    const phantom = getInstancePhantomConnection(node, nodesById)
                    if (phantom) pipelineAddConnection(phantom)
                }
                mirrorAdded(action.nodes)
                // Connections grouped with the drop (MAL brush wiring).
                if (action.connections?.length) {
                    for (const c of action.connections) {
                        pipelineAddConnection(c)
                        syncImageLayerReset(c)
                    }
                    execute()
                }
                // Frame members grouped with the drop (SVG import): without
                // this the frame has no `_members` until an unrelated action.
                if (action.paths?.length || action.groups?.length) {
                    syncFrameMembers()
                }
                break
            }

            case "removeNodes": {
                for (const id of action.nodeIds) {
                    pipelineRemoveNode(id)
                    clearJavaScriptArm(id)
                }
                // postApply cleaned the removed filters out of the graph's
                // layers; the pipeline still has the old ones.
                for (const node of graphRef.current.nodes) {
                    if (node.type !== "image") continue
                    const layers = (node.params as Record<string, unknown>)?.layers
                    if (layers) {
                        updateNodeParams(node.id, { layers })
                    }
                }
                execute()
                break
            }

            case "addConnection":
                pipelineAddConnection(action.connection)
                syncImageLayerReset(action.connection)
                maybeAutoImportFrames(action.connection)
                execute()
                break

            case "removeConnections":
                for (const id of action.connectionIds) pipelineRemoveConnection(id)
                // postApply gives an image that lost its in-image wire fresh
                // layers; without the push the executor composes the OLD ids
                // while the brush paints the NEW ones. Pinned by
                // `assertGraphPipelineSync` in `bug-d-e2e-repro.test.tsx`.
                for (const node of graphRef.current.nodes) {
                    if (node.type !== "image" || !node.params) continue
                    const params = node.params as Record<string, unknown>
                    if (!params.layers) continue
                    updateNodeParams(node.id, {
                        layers: params.layers,
                        activeLayerId: params.activeLayerId,
                    } as any)
                }
                execute()
                break

            case "replaceConnection":
                // Atomic: no transient missing input, no playback tick race.
                pipelineReplaceConnection(action.removeConnectionId, action.connection)
                syncImageLayerReset(action.connection)
                maybeAutoImportFrames(action.connection)
                execute()
                break

            case "addNodeWithConnection":
                // Drag a port into empty space. From a held input, the new
                // wire replaces that input's, here as in the graph.
                pipelineAddNode(toExecutableNode(action.node))
                syncSingleNodeSharedState(
                    action.node,
                    graphRef.current.nodes,
                    getNodeInstanceState,
                    setNodeInstanceState,
                    instanceSyncOptions,
                )
                if (action.removeConnectionId) pipelineReplaceConnection(action.removeConnectionId, action.connection)
                else pipelineAddConnection(action.connection)
                {
                    const nodesById = new Map(graphRef.current.nodes.map(n => [n.id, n]))
                    const phantom = getInstancePhantomConnection(action.node, nodesById)
                    if (phantom) pipelineAddConnection(phantom)
                }
                syncImageLayerReset(action.connection)
                maybeAutoImportFrames(action.connection)
                execute()
                break

            case "nodeButtonPress":
                if (action.nodeType === "export" && action.buttonKey === "exportButton") {
                    handleExportFromNode(action.nodeId, action.report)
                }
                if (action.nodeType === "publish" && action.buttonKey === "publishButton") {
                    handlePublishFromNode(action.nodeId)
                }
                if (action.nodeType === "publish" && action.buttonKey === "signInButton") {
                    handlePublishSignIn()
                }
                if (action.nodeType === "publish" && action.buttonKey === "manageButton") {
                    handlePublishManage(action.nodeId)
                }
                if (action.nodeType === "videoExporter" && action.buttonKey === "exportButton") {
                    handleVideoExportFromNode(action.nodeId, action.args)
                }
                if (action.nodeType === "videoRender" && action.buttonKey === "renderButton") {
                    handleVideoRenderFromNode(action.nodeId, action.graphPath)
                }
                if (action.nodeType === "flipbook" && action.buttonKey === "renderButton") {
                    handleFlipbookBakeFromNode(action.nodeId, action.graphPath)
                }
                if (action.nodeType === "vectorFrame" && action.buttonKey === "renderButton") {
                    handleFrameStatesBakeFromNode?.(action.nodeId)
                }
                if (action.nodeType === "vectorFrame" && action.buttonKey === "exportLottieButton") {
                    handleLottieExportFromNode?.(action.nodeId, action.args)
                }
                if (action.nodeType === "videoTimelapse" && action.buttonKey === "renderButton") {
                    handleTimelapseBakeFromNode(action.nodeId, action.graphPath)
                }
                if (action.nodeType === "frameBaker" && action.buttonKey === "bakeButton") {
                    handleFrameBakeFromNode(action.nodeId)
                }
                if (action.nodeType === "flipbook" && action.buttonKey === "importFramesButton") {
                    handleFlipbookImportFromNode(action.nodeId)
                }
                if (action.nodeType === "framesToVideo" && action.buttonKey === "renderButton") {
                    handleFramesToVideoFromNode(action.nodeId, action.graphPath)
                }
                // Any filter fed a video (#1060 P2c), whatever its type.
                if (action.buttonKey === RENDER_VIDEO_BUTTON) {
                    handleFedFilterRenderFromNode?.(action.nodeId, action.graphPath)
                }
                if (action.nodeType === "javascript" && action.buttonKey === "run") {
                    handleJavaScriptRun(action.nodeId)
                }
                // Any button whose statusParam is "genStatus" (the addon model
                // nodes).
                const pressedParam = nodeRegistry.get(action.nodeType)?.parameters?.[action.buttonKey]
                const isGenerateButton = pressedParam?.type === "button" && pressedParam.statusParam === "genStatus"
                if (isGenerateButton) {
                    // A press while generating CANCELS: the parked run discards
                    // its result when it settles. No nonce bump, no execute.
                    if (getGenerationStatus(action.nodeId) === "generating") {
                        setNodeInstanceState(action.nodeId, CANCEL_GENERATE_STATE_KEY, true)
                        notifyGenerationStatus(action.nodeId, "idle")
                        break
                    }
                    // A stale cancel flag must not discard this run.
                    setNodeInstanceState(action.nodeId, CANCEL_GENERATE_STATE_KEY, false)
                    // The executor runs only with this runtime-only flag set, so
                    // a reopened doc never auto-runs. The nonce re-keys the
                    // cache: instance state alone doesn't.
                    setNodeInstanceState(action.nodeId, GENERATE_STATE_KEY, true)
                    // The executor emits the terminal status itself.
                    notifyGenerationStatus(action.nodeId, "generating")
                    const nonce = (generateNonceRef.current.get(action.nodeId) ?? 0) + 1
                    generateNonceRef.current.set(action.nodeId, nonce)
                    updateNodeParams(action.nodeId, { _generateNonce: nonce } as any)
                    execute()
                }
                if (action.buttonKey === "resetButton") {
                    const node = graphRef.current.nodes.find(n => n.id === action.nodeId)
                    if (node?.managedBy && node.params?._sourceParams) {
                        const sourceParams = node.params._sourceParams as Record<string, unknown>
                        const resetParams = { ...node.params, ...sourceParams }
                        updateNodeParams(action.nodeId, resetParams as any)
                        setIsDirty(true)
                        execute()
                    }
                }
                if (action.nodeType === "materialPreview" && action.buttonKey === "resetLight") {
                    // paramChange, not updateNodeParams, so the sliders snap and
                    // it's undoable; interim on all but the last makes one step.
                    const defaults = nodeRegistry.get("materialPreview")?.getDefaultParams() as Record<string, unknown> | undefined
                    if (defaults) {
                        const keys = ["lightAngle", "lightElevation", "lightStrength", "ambient"]
                        keys.forEach((k, idx) => {
                            dispatchGraphActionRef.current?.({
                                type: "paramChange",
                                nodeId: action.nodeId,
                                paramKey: k,
                                value: defaults[k],
                                interim: idx < keys.length - 1,
                            })
                        })
                    }
                }
                if (getCodeSource(action.nodeType) && action.buttonKey === "syncManifest") {
                    handleCodeNodeSync(action.nodeId)
                }
                break

            case "setGraph":
                graphRef.current = setGraphLevel(graphRef.current, action.graph)
                setPipelineGraph(toExecutableNodes(action.graph.nodes), action.graph.connections)
                break

            case "addVectorPath":
            case "setVectorPathFrame":
            case "updateVectorPath":
            case "setVectorPathStyle":
            case "setVectorPathStyles":
            case "removeVectorPath":
            case "removeVectorPaths":
            // A text MOVE changes its local origin, so it re-rasters too.
            case "addTextObject":
            case "updateTextObject":
            case "setTextObjectStyle":
            case "removeTextObject":
            case "removeTextObjects":
                syncFrameMembers()
                break

            // Node-source members also add/remove their phantom feed.
            case "addFrameImage": {
                if (action.element.source.kind === "node") {
                    const byId = new Map(graphRef.current.nodes.map(n => [n.id, n]))
                    const phantom = getFrameImagePhantomConnection(action.element, byId)
                    if (phantom) pipelineAddConnection(phantom)
                }
                syncFrameMembers()
                break
            }
            // A node-source image's copy gets its own phantom feed.
            case "duplicateFrameMembers":
            case "pasteFrameMembers": {
                const byId = new Map(graphRef.current.nodes.map(n => [n.id, n]))
                const copies = new Set(Object.values(action.newIds))
                for (const el of graphRef.current.annotations?.images ?? []) {
                    if (!copies.has(el.id) || el.source.kind !== "node") continue
                    const phantom = getFrameImagePhantomConnection(el, byId)
                    if (phantom) pipelineAddConnection(phantom)
                }
                syncFrameMembers()
                break
            }
            case "removeFrameImage":
                // Unconditional: removing an absent phantom is a no-op.
                pipelineRemoveConnection(`_phantomImg:${action.elementId}`)
                syncFrameMembers()
                break
            case "removeFrameMembers":
                for (const id of action.ids) pipelineRemoveConnection(`_phantomImg:${id}`)
                syncFrameMembers()
                break
            case "updateFrameImage":
                syncFrameMembers()
                break

            case "setVectorFrameSize":
            case "scaleVectorFrame":
            case "setVectorFrameOutputSize": {
                // Read back from the reduced graph, so the raster sees the
                // reducer's rounding.
                const frame = graphRef.current.nodes.find(n => n.id === action.nodeId)
                const p = (frame?.params ?? {}) as Record<string, unknown>
                updateNodeParams(action.nodeId, {
                    width: p.width, height: p.height,
                    outputWidth: p.outputWidth, outputHeight: p.outputHeight,
                } as Record<string, unknown>)
                syncFrameMembers()
                break
            }

            case "renameNode":
                // A label is in no cache key: the engine re-runs the nodes
                // that read their inputs' names (a Scene names a wired
                // object for its node), and nothing else.
                pipelineEngine?.relabelNode(action.nodeId, action.label)
                break

            case "resizeNode":
            case "resizeNodes": {
                // MCP resizes and Shift+Alt+F scales reach the raster too.
                const ids = action.type === "resizeNode"
                    ? [action.nodeId]
                    : [...action.resizes.map(r => r.nodeId), ...(action.scales ?? []).map(s => s.nodeId)]
                let frames = 0
                for (const id of ids) {
                    const frame = graphRef.current.nodes.find(n => n.id === id)
                    if (frame?.type !== "vectorFrame") continue
                    const p = (frame.params ?? {}) as Record<string, unknown>
                    updateNodeParams(id, {
                        width: p.width, height: p.height,
                        outputWidth: p.outputWidth, outputHeight: p.outputHeight,
                    } as Record<string, unknown>)
                    frames++
                }
                if (frames > 0) syncFrameMembers()
                break
            }

            case "clipboardCopy": {
                const docHandle = docHandleRef.current
                keepClipboardPaint(action.package, {
                    getNodeInstanceState,
                    readAsset: (ref) => docHandle?.readAsset(ref) ?? null,
                })
                break
            }

            case "clonePaintedTextures": {
                const gpu = magerie.gpu
                if (!gpu) break
                for (const [sourceNodeId, destNodeId] of action.idMap) {
                    const layerMap = action.layerIdMaps.get(sourceNodeId)
                    const keys: Array<[string, string]> = layerMap && layerMap.size > 0
                        ? [...layerMap].map(([from, to]) => [`paintCanvasTextureId:${from}`, `paintCanvasTextureId:${to}`])
                        : [["paintCanvasTextureId", "paintCanvasTextureId"]]
                    // The state retains the texture; the one made here goes.
                    const hand = (destKey: string, texture: string) => {
                        setNodeInstanceState(destNodeId, destKey, texture)
                        gpu.releaseTexture(texture)
                    }
                    for (const [srcKey, destKey] of keys) {
                        // A paste of the clipboard: what its copy kept.
                        const copied = clipboardLayerPixels(action.source, sourceNodeId, srcKey)
                        if (copied !== "live") {
                            if (copied) hand(destKey, copied)
                            continue
                        }
                        const srcTex = getNodeInstanceState<string>(sourceNodeId, srcKey)
                        if (srcTex && gpu.hasTexture?.(srcTex)) {
                            const size = gpu.getTextureSize(srcTex)
                            if (!size) continue
                            const transparent = gpu.createBlankTexture(size.width, size.height, 0, 0, 0, 0)
                            const cloned = gpu.blendTextures(srcTex, transparent, 0, 1.0)
                            gpu.releaseTexture(transparent)
                            hand(destKey, cloned)
                        } else if (action.emptyLayerSize
                            && !getNodeInstanceState<string>(sourceNodeId, srcKey.replace("paintCanvasTextureId", "canvasDataAssetId"))) {
                            // Never painted (no texture, no saved pixels): clear, not white (#972).
                            const { width, height } = action.emptyLayerSize
                            hand(destKey, gpu.createBlankTexture(width, height, 0, 0, 0, 0))
                        }
                    }
                }
                for (const [sourceNodeId, frameIds] of action.frameIds ?? []) {
                    const destNodeId = action.idMap.get(sourceNodeId)
                    if (!destNodeId) continue
                    const live = pasteClipboardFrames(action.source, sourceNodeId, destNodeId, frameIds)
                    if (live.length > 0) copyFlipbookFrames(sourceNodeId, destNodeId, live)
                }
                // A copied Mesh node shares its source's mesh until either is
                // edited (copy-on-write natively). A source in no open
                // document builds from its origin.
                for (const [sourceNodeId, destNodeId] of action.idMap) copyMeshToNode(destNodeId, sourceNodeId)
                // A copied Scene node holds the same meshes (shared natively).
                for (const [sourceNodeId, destNodeId] of action.idMap) copySceneToNode(destNodeId, sourceNodeId)
                // A copied Effect node gets its own copy of the effect.
                for (const [sourceNodeId, destNodeId] of action.idMap) copyEffectToNode(destNodeId, sourceNodeId)
                execute()
                break
            }

            default:
                if (isFrameMemberAction(action.type)) syncFrameMembers()
                break
        }
    }, [updateNodeParams, pipelineAddNode, pipelineRemoveNode, pipelineAddConnection, pipelineRemoveConnection, pipelineReplaceConnection, execute, handleExportFromNode, handleVideoExportFromNode, handleVideoRenderFromNode, handleTimelapseBakeFromNode, handleFlipbookBakeFromNode, handleFrameBakeFromNode, handleFlipbookImportFromNode, autoImportFlipbookIfPristine, handleFramesToVideoFromNode, handleFedFilterRenderFromNode, handleFrameStatesBakeFromNode, handleLottieExportFromNode, setPipelineGraph, getNodeInstanceState, setNodeInstanceState, documentKey,
        graphRef, pipelineEngine, setIsDirty, instanceSyncOptions, handleJavaScriptRun, handleCodeNodeSync, syncFrameMembers])

    return { setPipelineGraph, handleAction }
}
