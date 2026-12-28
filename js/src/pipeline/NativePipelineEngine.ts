// NativePipelineEngine — magerie.pipeline.* backed pipeline engine.
// Wires through the native scheduler (#141 P0–P4) via a
// PipelineHandle. This is THE engine post-P5; the JS-side
// PipelineEngine was deleted in P5c.
//
// See #141 / #158 for the migration history.

import type { Connection, GraphNode, PortType } from "../graph-model"
import { getRootGraphHandle, syncGraphToNativeShadow, setShadowPhantomConnections } from "../graph-model"
import type { ProbedRegionRunner, VideoCompositionDesc } from "../video"
import type { DocumentAssetLocation, ExecutionContext, GPUContext, ImageHandle, NodeDirtyState, NodeOutput, PortOutput, PipelineState, NodeExecutionResult, ExecutionOptions, PipelineEventType, PipelineEventCallback, PipelineError, Renderable, Renderer2DMetadata, ExecutableNode, NodeResolver, PipelineNodeDefinition, SetGraphOptions, PipelineConfig } from "./types"
import type { NodeType, NodeParamsMap } from "../node-types"
import { PaintTextureRetains } from "./paintTextureRetains"
import type {
    NativeExecuteRequest,
    NativeExecutorResult,
    NativeNodePortOutput,
    NativePipelineEvent,
    NativeRegionBinding,
    PipelineHandle,
} from "../magerie"
import { getNodeRegistry, interiorTimeSeedIds } from "../nodes"
import { createGPUContext } from "./gpu"
// Pure config + predicates split out to keep this file under the size cap.
import {
    DEFAULT_CONFIG,
    DIRECTIVE_TYPE_TO_PORT_TYPE,
    directiveManifest,
    buildExecutorInputMap,
    inputName,
    resolveSourcePortType,
    lowerFedFilterRequest, fedLiveDescriptor, FedLiveTable,
    followerPorts,
    isPaintTextureKey,
    isFilterTextureKey,
    isEagerReleaseTextureKey,
    deletedNodeUndoDepth,
    isTimeDependentDef,
    filterOnlySubgraphIds,
    nativeStateToJs,
    collectDrivenParamValues,
    resolveExplicitSizeFromGraph,
    publishInputHistogram,
    createHistogramRequester,
    outputPortType, applyKeepsTiles,
    type HistogramRequester,
} from "./nativePipelineHelpers"

// PipelineConfig lives in nativePipelineHelpers; re-exported so existing
// `NativePipelineEngine` import paths (and pipeline/index.ts) stay stable.
import { trackEngine } from "./engineTracking"
import { TransientRetry } from "./transientRetry"
import { DraftRuns } from "./draftRuns"
import { translateSettledRecord, buildNodeExecutionResult, type ResultDeps } from "./nativeExecutionResult"

// Native ⇄ JS output translation lives in nativeOutputCodec.ts (#315
// extraction); re-exported here for existing importers.
import { translateNativeOutputToNodeOutput, encodeNodeOutputToNative } from "./nativeOutputCodec"
import { releaseEvictedOutput } from "./nativeHandles"
export { translateNativeOutputToNodeOutput, encodeNodeOutputToNative }
export type { PipelineConfig } from "./types"

export class NativePipelineEngine {
    private handle: PipelineHandle
    private config: PipelineConfig
    private nodeResolver: NodeResolver
    private readAsset: ((ref: string) => ArrayBuffer | null) | null = null
    private locateAsset: ((ref: string) => DocumentAssetLocation | null) | null = null
    private resolveAssetPath: ((ref: string) => string | null) | null = null
    private blockingAssetLoads = false
    private listeners = new Map<PipelineEventType, Set<PipelineEventCallback<unknown>>>()
    // The execution context's functions that read no request, one copy per
    // engine: built per call they were about 40 of each call's allocations,
    // on every node run (#1321). Executors pass some on bare
    // (`ensureAssetExtracted(context.readAsset, ...)`), so each stays a
    // self-contained function, not a method.
    private readonly sharedContext: Pick<ExecutionContext,
        "reportProgress" | "isCancelled" | "readAsset" | "locateAsset" | "resolveAssetPath"
        | "getNodeState" | "setNodeState" | "runChildImageGraph" | "runSignalChildGraph"> = {
        reportProgress: () => { /* TODO(#202): wire executor progress through to JS subscribers */ },
        // Live cancel flag (#303 / AGR P1.3): false during dispatch on
        // today's single thread; long executors poll it between dispatches.
        isCancelled: () => this.handle.isCancelRequested(),
        readAsset: (ref) => this.readAsset?.(ref) ?? null,
        locateAsset: (ref) => this.locateAsset?.(ref) ?? null,
        resolveAssetPath: (ref) => this.resolveAssetPath?.(ref) ?? null,
        getNodeState: <T>(otherId: string, key: string): T | undefined => this.readInstanceState<T>(otherId, key),
        setNodeState: <T>(otherId: string, key: string, value: T): void => this.writeInstanceState(otherId, key, value),
        // Native filter child-graph entry (AGR P5.1.x, #322): runs a
        // layer's filter graph (one image in/out) through this same
        // scheduler. Native retains the output once for the Image
        // executor to own; "" maps to undefined (raw input passes through).
        runChildImageGraph: (g, t, w, h) => this.handle.runFilterChildGraph(g, t, w, h) || undefined,
        // Signal child-graph entry (docs/signal-design.md): one value in,
        // one out. The Video Timeline runs each clip's signal subgraph
        // through it; "" maps to undefined (the clip contributes nothing).
        runSignalChildGraph: (g, i, v, o) => this.handle.runSignalChildGraph(g, i, v, o) || undefined,
    }
    private gestureListeners = new Set<(on: boolean) => void>()
    private gestureOn = false
    private nativeSubscribed = false
    private gpuContext: GPUContext | undefined
    private currentTime = 0
    private isPlayingLocal = false
    // Deterministic frame step (#422 P1). Set by a bake driving the engine at a
    // fixed rate (setTime(i/fps) per frame); JS-side only — executors read it as
    // context.fixedStepDt to bypass wall-clock dt heuristics (MAX_FRAME_DT).
    // Null during live playback (wall-clock ticks).
    private fixedStepDtLocal: number | null = null
    private disposed = false
    // How often each node id was removed (removeNode, setGraph's drop).
    private removals = new Map<string, number>()

    // JS-side mirrors of the bound graph — used only for size
    // resolution and tombstone detection. The authoritative copy lives
    // in magerie.graph (the bound native GraphCore); these mirror the
    // last setGraph / mutation so getOutputSize can recurse without
    // round-tripping to native per node.
    private nodes: ExecutableNode[] = []
    private connections: Connection[] = []
    private nodeMap = new Map<string, ExecutableNode>()
    private connectionsByTarget = new Map<string, Connection[]>()
    private resolvedSizes = new Map<string, { width: number; height: number }>()
    private graphBound = false

    // Paint-texture retains across delete→undo (paintTextureRetains.ts).
    private retains = new PaintTextureRetains(id => this.realRetainTexture(id), id => this.realReleaseTexture(id))
    // Nodes a level swap left (SetGraphOptions.levelSwap): their native
    // instance state and retains stay live, untombstoned, until they come
    // back or the document goes (purgeRemovedInstanceStates).
    private offLevel = new Set<string>()

    // Time-dependency tracking. timeNodeIds covers nodes whose
    // registry definition has capabilities.timeDependent (Time
    // generator, etc.); filterTimeDependentNodeIds covers Image nodes
    // whose filter subgraphs contain time-dependent nodes (managed by
    // setFilterTimeDependentNodes from the pipeline-graph wrapper).
    // invalidateTimeNodes marks both sets dirty at every playback tick.
    private timeNodeIds = new Set<string>()
    private filterTimeDependentNodeIds = new Set<string>()
    // Dynamically time-dependent script nodes (JavaScript nodes armed with an
    // active onFrame). Kept separate from the filter set so neither clobbers
    // the other; both seed invalidateTimeNodes. Refreshed each playback tick.
    private scriptTimeDependentNodeIds = new Set<string>()
    // Subgraph wrappers whose interior moves, at any depth, mapped to the
    // interior ids a tick evicts with them (interiorTimeSeedIds). Rebuilt
    // with timeNodeIds: an interior edit arrives as a setGraph on leaving it.
    private subgraphTimeSeeds = new Map<string, readonly string[]>()
    // Those that only feed layer filters sit out a tick (#1057,
    // filterOnlySubgraphIds). Null = stale: graph pushes and layer edits.
    private filterOnlySubgraphs: Set<string> | null = null

    // JS-side stash for renderer2d Renderable closures, which cannot cross
    // native: the encoder writes a `<nodeId>|<portId>` sentinel valueJson and
    // the decode looks the closure up here. Cleared per-node on removeNode and
    // the setGraph drop loop, fully on dispose.
    private renderer2dStash = new Map<string, Renderable>()
    // What nativeExecutionResult.ts reads; set once the handle exists.
    private resultDeps!: ResultDeps
    // Each filter fed a video: the video it plays live (#1060 P2c), what its
    // Render records. Dropped with the node or once it is not fed.
    private fedLive = new FedLiveTable()
    private readonly transientRetry: TransientRetry
    /** Nodes that drafted while a dial was held (#1381). */
    private readonly draftRuns: DraftRuns

    constructor(config: Partial<PipelineConfig> = {}, nodeResolver?: NodeResolver) {
        if (!magerie.pipeline) {
            throw new Error("magerie.pipeline binding not available - NativePipelineEngine requires the native scheduler")
        }
        this.config = { ...DEFAULT_CONFIG, ...config }
        this.transientRetry = new TransientRetry((id) => { this.handle.markNodeDirty(id); this.scheduleExecution() }, this.config.retryTimers)
        this.draftRuns = new DraftRuns((id) => { this.handle.cacheEvictByNode(id); this.handle.markNodeDirty(id); this.scheduleExecution() })
        this.nodeResolver = nodeResolver ?? {
            getDefinition: (type) => getNodeRegistry().get(type) as PipelineNodeDefinition | undefined,
        }
        const handle = magerie.pipeline.create({
            autoExecute: this.config.autoExecute,
            debounceMs: this.config.debounceMs,
            defaultOutputWidth: this.config.defaultOutputSize.width,
            defaultOutputHeight: this.config.defaultOutputSize.height,
            maxCacheBytes: this.config.maxCacheSize,
            maxCacheEntries: this.config.maxCacheEntries,
            sliceBudgetMs: this.config.sliceBudgetMs,
            maxRemovedInstanceStates: deletedNodeUndoDepth(),
        })
        if (!handle) throw new Error("magerie.pipeline.create() failed: no native pipeline registry")
        this.handle = handle
        this.resultDeps = { handle, nodeResolver: this.nodeResolver, nodeMap: this.nodeMap, renderer2dStash: this.renderer2dStash }
        trackEngine(this)   // tests only (#661); a no-op in the app
        this.gpuContext = createGPUContext()
        // Install the executor callback up-front so the very first
        // execute pass can dispatch. The native binding's
        // PromiseStateEnum loop handles async-no-await executors
        // transparently (see PipelineBindings.cpp).
        this.handle.setExecutorCallback((req) => this.dispatchExecutor(req))
        // Suspend/resume (AGR P2.3a): a genuinely-pending executor parks
        // its node; the binding hands the live promise here. Settlement
        // delivers through completeAsyncNode (dispatch-key checked native
        // side — stale results are dropped, latest wins) and wakes the
        // scheduler so downstream picks up the fresh output.
        // Batched settle delivery (AGR P2.4, audit B8): one native->JS
        // crossing per slice/pass with outputs INLINE — replaces the
        // per-node nodeExecuted/nodeCacheHit SafeJSCall bursts and the
        // per-port getNodeOutput round-trips + paramsJson re-parse of
        // buildNodeExecutionResult. Per-node "nodeComplete" events are
        // re-emitted locally (pure JS) so existing listeners keep their
        // contract; "passDelivery" carries the whole batch.
        this.handle.setBatchCallback((batch) => {
            this.debugCounters.batchDeliveries++
            const results: NodeExecutionResult[] = []
            for (const rec of batch) {
                // Before the nodeComplete emit, so readers see them fresh:
                // the input histogram (#508) and, on a cache hit (an undo,
                // a revert: still a change), a fed filter's live video.
                this.maybePublishInputHistogram(rec.nodeId)
                if (rec.fromCache) this.fedLive.recall(rec.nodeId, rec.outputs)
                this.transientRetry.settled(rec.nodeId, rec.outputs)
                const result = translateSettledRecord(this.resultDeps, rec)
                if (!result) continue
                results.push(result)
                this.emit("nodeComplete", result)
            }
            if (results.length > 0) this.emit("passDelivery", results)
        })
        this.handle.setExecutorParkCallback((nodeId, dispatchSeq, pending) => {
            void pending.then(
                (res) => {
                    if (res && res.errorMessage) {
                        this.handle.failAsyncNode(nodeId, dispatchSeq, res.errorMessage)
                    } else {
                        this.handle.completeAsyncNode(nodeId, dispatchSeq, res?.outputs ?? [])
                    }
                    this.scheduleExecution()
                },
                (err) => {
                    this.handle.failAsyncNode(nodeId, dispatchSeq, `executor rejected: ${String(err)}`)
                    this.scheduleExecution()
                },
            )
        })
        // Install the native onChange subscription eagerly — not just
        // lazily on first on() call. The dispatchNativeEvent path is
        // responsible for releasing GPU textures on OutputEvicted
        // events, and that must work even when no JS-side listener
        // has been added yet (otherwise cache evictions leak
        // textures until first subscription).
        this.ensureNativeSubscribed()
    }

    // Graph mutation
    //
    // The native scheduler reads topology from the bound GraphCore
    // handle (P3 already shipped via getRootGraphHandle). Each mutation
    // method:
    //   (a) update JS-side mirrors (this.nodes / this.connections /
    //       indices) so getOutputSize can recurse locally;
    //   (b) push the new graph state to the root native shadow via
    //       syncGraphToNativeShadow — keeps native topology indices,
    //       connectionsByTarget, etc. in lockstep;
    //   (c) bind the pipeline to the root graph on first mutation
    //       (one-time);
    //   (d) push per-node output sizes via handle.setNodeOutputSize
    //       (or clear when no explicit size resolves);
    //   (e) call handle.markNodeDirty on affected nodes — native
    //       propagates transitively via DownstreamNodes.
    //
    // Auto-execute scheduling (setTimeout debounce → handle.execute)
    // lands in P5a-2 alongside the executor callback wiring.

    setGraph(nodes: ExecutableNode[], connections: Connection[], opts?: SetGraphOptions): void {
        // A label back from an undo: the label readers wired from it run
        // again below (a label is in no key, so the dirty mark alone would
        // cache-hit the old name).
        const relabelled = new Set<string>()
        for (const n of nodes) {
            const old = this.nodeMap.get(n.id)
            if (old && (old.label ?? "") !== (n.label ?? "")) relabelled.add(n.id)
        }
        // Detect removed nodes (in old mirror, missing from new) and
        // tombstone their instance state so delete→undo restores it. A
        // level swap's are not deleted: their state stays live.
        const newIds = new Set<string>()
        for (const n of nodes) newIds.add(n.id)
        for (const old of this.nodes) {
            if (!newIds.has(old.id)) {
                this.releaseNonPreservableTextures(old.id)
                this.clearRenderer2dStashForNode(old.id)
                this.fedLive.delete(old.id)
                this._histograms?.cancel(`in:${old.id}`)
                if (opts?.levelSwap) {
                    this.offLevel.add(old.id)
                } else {
                    this.removals.set(old.id, (this.removals.get(old.id) ?? 0) + 1)
                    this.retains.tombstone(old.id)
                    this.retains.dropTombstones(this.handle.tombstoneNode(old.id))
                }
                this.handle.clearNodeOutputSize(old.id)
            }
        }

        // Update JS-side mirrors. Defensive copies — the engine mutates
        // `this.nodes` / `this.connections` via push/filter in subsequent
        // add/remove calls, and we must not propagate those mutations
        // back into the caller's arrays. Concrete repro: useGraphHistory
        // commits a snapshot that references the graph state's connections
        // array; setPipelineGraph passes that array here; a later
        // pipelineAddConnection push would mutate the snapshot and corrupt
        // history (next Cmd+Z replays the corrupted snapshot with phantom
        // connections referencing nodes that no longer exist, native rejects).
        // Pinned by the aliasing regression test in
        // `bug-d-e2e-repro.test.tsx`.
        this.nodes = [...nodes]
        this.connections = [...connections]
        this.nodeMap.clear()
        for (const node of nodes) this.nodeMap.set(node.id, node)
        this.rebuildConnectionIndex()
        this.rebuildTimeIndex()
        // filterTimeDependentNodeIds is rebuilt by the pipeline-graph
        // wrapper after setGraph (it walks each Image node's filter
        // subgraph to detect Time/Renderer2D nodes). Clear here so
        // stale entries don't survive a full graph swap.
        this.filterTimeDependentNodeIds.clear()
        // Script (onFrame) time-deps are refreshed each tick by the app's
        // playback loop; clear stale entries on a full graph swap.
        this.scriptTimeDependentNodeIds.clear()

        // Restore tombstones for nodes that came back (delete→undo). One
        // back from another level never left: an older tombstone of its
        // id must not overwrite it.
        for (const node of nodes) {
            if (this.offLevel.delete(node.id)) continue
            this.handle.restoreTombstone(node.id)
            this.retains.restore(node.id)
        }

        // Push to native shadow (the board's nodes, view too) + bind pipeline.
        this.syncGraph(false)
        this.ensureGraphBound()

        // Push per-node sizes + mark every node dirty (full re-execute).
        this.pushAllSizes()
        this.handle.markAllDirty()
        this.rerunLabelReaders(relabelled)
        this.scheduleExecution()
    }

    addNode(node: ExecutableNode): void {
        if (!this.offLevel.delete(node.id)) {
            this.handle.restoreTombstone(node.id)
            this.retains.restore(node.id)
        }
        this.nodes.push(node)
        this.nodeMap.set(node.id, node)
        if (isTimeDependentDef(this.nodeResolver.getDefinition(node.type), node.params)) {
            this.timeNodeIds.add(node.id)
        }
        this.indexSubgraphTimeSeed(node)
        // Connection index unchanged — addNode doesn't add edges.
        this.syncGraph()
        this.ensureGraphBound()
        this.pushSizeForNode(node)
        this.handle.markNodeDirty(node.id)
        this.scheduleExecution()
    }

    removeNode(nodeId: string): void {
        if (!this.nodeMap.has(nodeId)) return

        // Collect downstream targets BEFORE we drop the connections,
        // so we can mark them dirty after the topology change.
        const downstreamTargets = new Set<string>()
        for (const c of this.connections) {
            if (c.fromNodeId === nodeId) downstreamTargets.add(c.toNodeId)
        }

        // Tombstone preserves instance state; clear the size override
        // so a freshly-added node with the same id starts clean. The
        // renderer2d stash is dropped (closures don't survive across
        // delete→undo — the executor re-runs and produces a fresh one).
        // Non-preservable textures (snapshot / lastGenerated / filter
        // cache) are released BEFORE the tombstone wipes their string
        // values — otherwise the GPU refcount leaks.
        this.releaseNonPreservableTextures(nodeId)
        this.removals.set(nodeId, (this.removals.get(nodeId) ?? 0) + 1)
        this.retains.tombstone(nodeId)
        this.clearRenderer2dStashForNode(nodeId)
        this.fedLive.delete(nodeId)
        this._histograms?.cancel(`in:${nodeId}`)
        this.retains.dropTombstones(this.handle.tombstoneNode(nodeId))
        this.handle.clearNodeOutputSize(nodeId)

        // Drop from JS mirror + cascade-remove incident connections
        // (matches GraphCore.removeNode's cascade).
        this.nodes = this.nodes.filter((n) => n.id !== nodeId)
        this.nodeMap.delete(nodeId)
        this.connections = this.connections.filter(
            (c) => c.fromNodeId !== nodeId && c.toNodeId !== nodeId,
        )
        this.rebuildConnectionIndex()
        this.timeNodeIds.delete(nodeId)
        this.subgraphTimeSeeds.delete(nodeId)
        this.filterTimeDependentNodeIds.delete(nodeId)
        this.scriptTimeDependentNodeIds.delete(nodeId)

        this.syncGraph()

        // Downstream sizes may have changed (lost their upstream)
        // and need re-resolution before the next execute.
        for (const id of downstreamTargets) {
            if (!this.nodeMap.has(id)) continue
            this.pushSizeForNode(this.nodeMap.get(id)!)
            this.handle.markNodeDirty(id)
        }
        this.scheduleExecution()
    }

    addConnection(connection: Connection): void {
        this.connections.push(connection)
        const list = this.connectionsByTarget.get(connection.toNodeId)
        if (list) list.push(connection)
        else this.connectionsByTarget.set(connection.toNodeId, [connection])
        this.recountAlignedWires()

        this.syncGraph()
        this.ensureGraphBound()

        // Target's input changed → its resolved size may inherit from
        // the new upstream.
        const target = this.nodeMap.get(connection.toNodeId)
        if (target) this.pushSizeForNode(target)
        // Target's input topology changed → its connection set (and so
        // its inputs hash) changes, re-keying it and — via entry
        // versions (#303) — its downstream. Dirty-marking is all that's
        // needed; native propagates downstream.
        this.handle.markNodeDirty(connection.toNodeId)
        this.rerunIfMovingWrapper(connection.fromNodeId)
        this.scheduleExecution()
    }

    removeConnection(connectionId: string): void {
        const conn = this.connections.find((c) => c.id === connectionId)
        if (!conn) return

        this.connections = this.connections.filter((c) => c.id !== connectionId)
        this.rebuildConnectionIndex()

        this.syncGraph()

        // Target lost an input → re-resolve its size (may revert to
        // config default if no other upstream supplies one).
        const target = this.nodeMap.get(conn.toNodeId)
        if (target) this.pushSizeForNode(target)
        // Topology change re-keys the target; versions re-key its
        // downstream. See addConnection.
        this.handle.markNodeDirty(conn.toNodeId)
        this.scheduleExecution()
    }

    replaceConnection(removeConnectionId: string, newConnection: Connection): void {
        // Atomic swap (matches GraphCore.replaceConnection): no
        // transient missing-input state.
        this.connections = this.connections.filter((c) => c.id !== removeConnectionId)
        this.connections.push(newConnection)
        this.rebuildConnectionIndex()

        this.syncGraph()
        this.ensureGraphBound()

        const target = this.nodeMap.get(newConnection.toNodeId)
        if (target) this.pushSizeForNode(target)
        // Topology change re-keys the target; versions re-key its
        // downstream. See addConnection.
        this.handle.markNodeDirty(newConnection.toNodeId)
        this.rerunIfMovingWrapper(newConnection.fromNodeId)
        this.scheduleExecution()
    }

    updateNodeParams<T extends NodeType>(
        nodeId: string,
        params: Partial<NodeParamsMap[T]>,
    ): void {
        const node = this.nodeMap.get(nodeId)
        if (!node) return
        node.params = { ...node.params, ...params } as NodeParamsMap[NodeType]

        // Targeted O(1) param push (#266): update just this node's
        // paramsJson in GraphCore — no whole-graph re-serialization, no
        // topology-map rebuild, no phantom-connection churn. Full
        // setGraph stays reserved for structural changes. Safe now that
        // the shadow funnel re-asserts phantom connections on every
        // writer's push (setShadowPhantomConnections in nativeShadow).
        // Defensive fallback: a node native doesn't know yet (caller
        // racing setGraph) self-heals via a full sync.
        const graphHandle = getRootGraphHandle()
        if (graphHandle && graphHandle.setNodeParams(nodeId, node.params)) {
            this.debugCounters.targetedParamPushes++
        } else {
            this.syncGraph()
        }
        if ("layers" in params) this.filterOnlySubgraphs = null

        // A node whose type decides time-dependence from params (Particles'
        // Motion) joins or leaves the per-tick seed set with the change.
        if (isTimeDependentDef(this.nodeResolver.getDefinition(node.type), node.params)) {
            this.timeNodeIds.add(nodeId)
        } else {
            this.timeNodeIds.delete(nodeId)
        }

        // Params may have changed width/height → re-resolve size.
        this.pushSizeForNode(node)
        // A paint commit changes the node's CONTENT, and paintVersion is the
        // only key change it brings - a transient one: it never reaches board
        // history, so a board undo/redo pushes the node back WITHOUT it and
        // its key is the pre-paint key again. Every entry this node cached
        // before the stroke is stale, so evict them (the evict-self rule for
        // output changes outside the persisted key);
        // otherwise that undo serves the pre-paint output to every consumer
        // while the canvas still shows the paint (an Exporter wrote the
        // dropped original to disk). Pinned by export-after-board-undo.test.
        if ("paintVersion" in params) this.handle.cacheEvictByNode(nodeId)
        // Mark dirty; native propagates to the transitive downstream.
        // No downstream cache eviction: native inputsHash includes each
        // upstream entry's content version (#303), so a fresh output
        // here re-keys the cone naturally, while reverting to cached
        // params lets the whole downstream cache-hit. Version keying also
        // covers phantom-instance staleness (pinned by the image-instance
        // e2e suites).
        this.handle.markNodeDirty(nodeId)
        this.scheduleExecution()
    }

    // Size resolution: the node's explicit size, else an upstream one
    // (nativePipelineHelpers, memoized in resolvedSizes). Null clears the
    // override, so native's default applies (Pipeline.cpp ResolveOutputSize).
    private resolveExplicitSize(node: ExecutableNode): { width: number; height: number } | null {
        return resolveExplicitSizeFromGraph({
            resolvedSizes: this.resolvedSizes,
            getDefinition: (t) => this.nodeResolver.getDefinition(t),
            connectionsByTarget: this.connectionsByTarget,
            nodeMap: this.nodeMap,
        }, node)
    }

    private pushSizeForNode(node: ExecutableNode): void {
        // Reset memoization for this node and its downstream: params
        // / connection changes can invalidate prior resolutions.
        this.resolvedSizes.delete(node.id)
        this.pushSize(node)
    }

    private pushAllSizes(): void {
        this.resolvedSizes.clear()
        for (const node of this.nodes) this.pushSize(node)
    }

    private pushSize(node: ExecutableNode): void {
        const size = this.resolveExplicitSize(node)
        if (size) this.handle.setNodeOutputSize(node.id, size.width, size.height)
        else this.handle.clearNodeOutputSize(node.id)
    }

    private rebuildConnectionIndex(): void {
        this.connectionsByTarget.clear()
        for (const conn of this.connections) {
            const list = this.connectionsByTarget.get(conn.toNodeId)
            if (list) list.push(conn)
            else this.connectionsByTarget.set(conn.toNodeId, [conn])
        }
        this.recountAlignedWires()
    }

    // #465 review follow-up: driven-display work (the collectDrivenParamValues
    // walk at paused flushes, and the number-output flush trigger in
    // usePipeline) only matters when the graph actually HAS driven-display
    // sources. Recounted on every topology mutation (all removal paths route
    // through rebuildConnectionIndex; addConnection recounts too) — a full
    // recount per user edit is cheap and drift-proof, unlike incremental
    // bookkeeping.
    private alignedWireCount = 0
    private recountAlignedWires(): void {
        let n = 0
        for (const [nodeId, conns] of this.connectionsByTarget) {
            const node = this.nodeMap.get(nodeId)
            const def = node ? this.nodeResolver.getDefinition(node.type) : undefined
            if (!def?.ports?.inputs) continue
            for (const conn of conns) {
                const p = def.ports.inputs.find(p =>
                    conn.toPortId === p.id || conn.toPortId === `${nodeId}-${p.id}`)
                if (p?.alignWithParam || p?.alignWithParams?.length) n++
            }
        }
        this.alignedWireCount = n
    }
    /** True when any wire drives an alignWithParam port (K0 driven params). */
    hasAlignedParamWires(): boolean {
        return this.alignedWireCount > 0
    }
    /** True when the paused driven-display refresh has anything to show:
     *  aligned param wires or time nodes (whose currentOutput mirrors). */
    hasDrivenDisplaySources(): boolean {
        return this.alignedWireCount > 0 || this.timeNodeIds.size > 0
    }

    private rebuildTimeIndex(): void {
        this.timeNodeIds.clear()
        this.subgraphTimeSeeds.clear()
        for (const node of this.nodes) {
            if (isTimeDependentDef(this.nodeResolver.getDefinition(node.type), node.params)) {
                this.timeNodeIds.add(node.id)
            }
            this.indexSubgraphTimeSeed(node)
        }
    }

    private indexSubgraphTimeSeed(node: ExecutableNode): void {
        const inner = interiorTimeSeedIds(node)
        if (inner.length > 0) this.subgraphTimeSeeds.set(node.id, inner)
        else this.subgraphTimeSeeds.delete(node.id)
    }

    private ensureGraphBound(): void {
        if (this.graphBound) return
        const root = getRootGraphHandle()
        if (!root) return
        if (this.handle.boundGraphId() !== root.id) {
            this.handle.bindGraph(root.id)
        }
        this.graphBound = true
    }

    // Test-visible counters (debug-state pattern): pin that param changes
    // take the targeted push and never a full graph re-push (#266).
    readonly debugCounters = { fullGraphPushes: 0, targetedParamPushes: 0, batchDeliveries: 0 }

    // Push the mirror to the native shadow. It owns topology and params, not the
    // board's view (no move or rename reaches it): an incremental push keeps
    // native's view fields (#1126). The cast: same objects, `params` typed apart.
    private syncGraph(keepView = true): void {
        this.filterOnlySubgraphs = null
        // Refresh the funnel's phantom registry first, so non-pipeline
        // writers (useGraphHistory commit/restore) re-assert the same
        // phantom set on their own pushes instead of wiping it (#266).
        // Both pipeline-owned phantom families: `_phantom:<id>` (image-instance
        // feeds) and `_phantomImg:<elementId>` (Frame node-source members,
        // #628). Matching only the first let every history push wipe the
        // Frame feeds from the native shadow while the JS mirror kept them.
        setShadowPhantomConnections(this.connections.filter((c) => c.id.startsWith("_phantom")))
        this.debugCounters.fullGraphPushes++
        syncGraphToNativeShadow({
            nodes: this.nodes as unknown as GraphNode[],
            connections: this.connections,
        }, { keepView })
    }

    // Executor dispatch
    //
    // Installed on the PipelineHandle in the constructor. Called by
    // the native scheduler (one SafeJSCall per dirty node per execute
    // pass). Builds the JS-side ExecutionContext + input map, invokes
    // the node-type's executor closure, and encodes the result back
    // to native NodePortOutput[]. The native binding handles
    // Promise-returning executors via microtask drain.

    private dispatchExecutor(req: NativeExecuteRequest): NativeExecutorResult | Promise<NativeExecutorResult> {
        const def = this.nodeResolver.getDefinition(req.nodeType)
        if (!def) {
            return { outputs: [], errorMessage: `no definition for nodeType "${req.nodeType}"` }
        }
        if (req.videoFed) {
            return lowerFedFilterRequest(req, followerPorts(def, this.nodeMap.get(req.nodeId)), (ref) => this.readAsset?.(ref) ?? null, this.fedLive)
        }
        this.fedLive.delete(req.nodeId)

        let params: NodeParamsMap[NodeType]
        try {
            params = (req.paramsJson ? JSON.parse(req.paramsJson) : {}) as NodeParamsMap[NodeType]
        } catch (err) {
            return { outputs: [], errorMessage: `failed to parse paramsJson: ${String(err)}` }
        }

        // Input decode + coercion (static ports, then //@input directive
        // ports): buildExecutorInputMap documents why (#287 item 10).
        const targetConns = this.connectionsByTarget.get(req.nodeId)
        const inputMap = buildExecutorInputMap(
            req, def, params,
            (shortId, prefixed) => resolveSourcePortType(targetConns, shortId, prefixed, this.nodeMap,
                (type) => this.nodeResolver.getDefinition(type as NodeType)),
            this.renderer2dStash,
        )

        let readDraft = false
        const draftNow = (): boolean => {
            const on = this.draftRuns.read(req.nodeId, this.isGestureActive(), this.blockingAssetLoads)
            readDraft = readDraft || on
            return on
        }
        const removals = this.removals.get(req.nodeId)
        const context: ExecutionContext = {
            nodeId: req.nodeId,
            getInput: (portId) => inputMap.get(portId) ?? null,
            getInputName: (portId) => inputName(req, portId, (type) => this.nodeResolver.getDefinition(type)?.displayName),
            reportProgress: this.sharedContext.reportProgress,
            isCancelled: this.sharedContext.isCancelled,
            readAsset: this.sharedContext.readAsset,
            locateAsset: this.sharedContext.locateAsset,
            resolveAssetPath: this.sharedContext.resolveAssetPath,
            blockingAssetLoads: this.blockingAssetLoads,
            get draft() { return draftNow() },
            outputSize: { width: req.outputWidth, height: req.outputHeight },
            workingScale: req.workingScale ?? 1,
            time: req.time,
            isPlaying: req.isPlaying,
            isFilterInterior: req.isFilterInterior === true,
            fixedStepDt: this.fixedStepDtLocal ?? undefined,
            gpu: this.gpuContext,
            getState: <T>(key: string): T | undefined => this.readInstanceState<T>(req.nodeId, key),
            setState: <T>(key: string, value: T): void => this.writeExecutorState(req.nodeId, removals, key, value),
            getNodeState: this.sharedContext.getNodeState,
            setNodeState: this.sharedContext.setNodeState,
            // Its current entry, which a run replaces only once it settles.
            getShownOutput: (portId) => this.getNodeOutput(req.nodeId, portId),
            runChildImageGraph: this.sharedContext.runChildImageGraph,
            runSignalChildGraph: this.sharedContext.runSignalChildGraph,
        }

        // Call the JS executor. Most node defs are `async` but resolve
        // synchronously (no awaits on real I/O) — the native binding's
        // promise-drain loop unwraps them before returning to the
        // scheduler.
        let outputs: PortOutput[] | Promise<PortOutput[]>
        try {
            outputs = def.execute(params, context)
        } catch (err) {
            this.transientRetry.threw(req.nodeId, err)
            return { outputs: [], errorMessage: `executor threw: ${String(err)}` }
        }

        // `def.execute` is typed `Promise<PortOutput[]>` but we accept a
        // sync return too (executors that ignore the async signature).
        const finalize = (settledOutputs: PortOutput[]): NativeExecutorResult => {
            const resolved = this.draftRuns.finished(req.nodeId, readDraft, this.isGestureActive(), settledOutputs)
            // Populate the renderer2d stash BEFORE encoding: the encoder
            // emits a `<nodeId>|<portId>` sentinel the inverse decode reads,
            // so the closure must be stashed before downstream lookups.
            for (const p of resolved) {
                if (p.output.type === "renderer2d") {
                    this.renderer2dStash.set(`${req.nodeId}|${p.portId}`, p.output.renderable)
                }
            }
            applyKeepsTiles(def, inputMap, resolved)
            return { outputs: resolved.flatMap((p) => encodeNodeOutputToNative(p, req.nodeId)) }
        }

        if (Array.isArray(outputs)) {
            return finalize(outputs)
        }
        const promise = outputs as Promise<PortOutput[]>
        return promise.then(
            finalize,
            (err) => {
                this.transientRetry.threw(req.nodeId, err)
                return { outputs: [], errorMessage: `executor rejected: ${String(err)}` }
            },
        )
    }

    // Auto-execute scheduling
    //
    // Native owns the policy (AGR P2.5): mutations record a request via
    // handle.requestExecution(); App::Update ticks the pipeline once per
    // frame, applying the leading/trailing/max-wait policy and running
    // at most one budget-bounded epoch slice. The former AGR-INTERIM JS
    // scheduler (debounce timers + slice loop) is deleted — this method
    // is now a pure forward.

    private scheduleExecution(): void {
        if (!this.config.autoExecute) return
        this.handle.requestExecution()
    }

    // Instance state JSON helpers
    //
    // Native stores instance-state values as opaque JSON strings. These
    // helpers handle the encode/decode for the ExecutionContext's
    // getState/setState methods. The public setNodeInstanceState /
    // getNodeInstanceState surface (with the paint-texture retain
    // dance) wires through these in P5a-3.

    private readInstanceState<T>(nodeId: string, key: string): T | undefined {
        const v = this.handle.getNodeInstanceState(nodeId, key)
        if (!v) return undefined
        try { return JSON.parse(v) as T } catch { return undefined }
    }

    private writeInstanceState<T>(nodeId: string, key: string, value: T): void {
        // Setting empty string clears the key (per native semantics).
        if (value === undefined || value === null) {
            this.handle.setNodeInstanceState(nodeId, key, "")
            return
        }
        this.handle.setNodeInstanceState(nodeId, key, JSON.stringify(value))
    }

    // An executor's setState: an owned texture comes with the executor's
    // reference. A run whose node was removed while it was out writes nothing
    // (the state is the undo's now) and that reference goes back.
    private writeExecutorState<T>(nodeId: string, removals: number | undefined, key: string, value: T): void {
        const texId = typeof value === "string" ? value : ""
        if (this.disposed || this.removals.get(nodeId) !== removals) {
            if (texId && (isPaintTextureKey(key) || isEagerReleaseTextureKey(key))) this.realReleaseTexture(texId)
            return
        }
        if (isPaintTextureKey(key)) this.retains.adopt(nodeId, key, texId)
        this.writeInstanceState(nodeId, key, value)
    }

    // Eagerly release textures that aren't preserved across delete→undo
    // (snapshot, lastGenerated, filter cache) and clear their string
    // values from native state so the tombstone doesn't preserve the
    // (now-dangling) ids. The GPU refcount + native string value are
    // released in lockstep.
    // Called from removeNode + setGraph's drop loop + dispose.
    private releaseNonPreservableTextures(nodeId: string): void {
        const keys = this.handle.getNodeInstanceStateKeys(nodeId)
        for (const key of keys) {
            if (!isEagerReleaseTextureKey(key)) continue
            const texId = this.readInstanceState<string>(nodeId, key)
            if (typeof texId === "string" && texId) {
                this.realReleaseTexture(texId)
            }
            // Clear the native value too so the tombstone (taken next by
            // handle.tombstoneNode) doesn't carry the dangling id back
            // on restore.
            this.handle.setNodeInstanceState(nodeId, key, "")
        }
    }

    // Drop every renderer2d stash entry whose stash key starts with
    // `${nodeId}|`. Called from removeNode + setGraph's drop loop so
    // the stash doesn't outlive the producing node.
    private clearRenderer2dStashForNode(nodeId: string): void {
        const prefix = `${nodeId}|`
        for (const key of this.renderer2dStash.keys()) {
            if (key.startsWith(prefix)) {
                this.renderer2dStash.delete(key)
            }
        }
    }

    // Execution
    //
    // execute() needs to: install executor callback if not yet wired,
    // handle the `force` flag via markAllDirty, then call
    // handle.execute(). Auto-debounce lives JS-side here (native
    // exposes only synchronous Execute per Pipeline.cpp:56-58).

    async execute(options: ExecutionOptions = {}): Promise<void> {
        if (options.force) this.handle.markAllDirty()
        // Manual synchronous execute supersedes any in-flight sliced epoch
        // ("give me everything now"); also resets pending/idle bookkeeping (P2.5).
        this.handle.abortEpoch()
        // Native execute is synchronous (Pipeline.cpp:Execute); the Promise
        // just matches the signature so consumers can `await`.
        this.handle.execute()
    }
    cancel(): void {
        this.handle.cancel()
    }
    setAutoExecute(enabled: boolean): void {
        this.config.autoExecute = enabled
        this.handle.setAutoExecute(enabled)
    }
    setDebounceMs(ms: number): void {
        this.config.debounceMs = ms
        this.handle.setDebounceMs(ms)
    }
    /** Live configured debounce (config is private). Used by the #428 gesture
     *  fast-lane to capture the value to restore after a drag. */
    getDebounceMs(): number {
        return this.config.debounceMs
    }
    /** A drag is on (#1314): while it is, an async settle leaves the nodes
     *  below it for the next slice. The gesture fast lane holds it. */
    setGestureActive(on: boolean): void {
        this.handle.setGestureActive(on)
        if (!on) this.draftRuns.settleAll()
        if (on === this.gestureOn) return
        this.gestureOn = on
        for (const l of [...this.gestureListeners]) l(on)
    }
    /** Hears the flag turn on and off (the playback store's live mode, #1321). */
    onGestureChange(listener: (on: boolean) => void): () => void {
        this.gestureListeners.add(listener)
        return () => { this.gestureListeners.delete(listener) }
    }
    isGestureActive(): boolean {
        return this.handle.isGestureActive()
    }

    // State queries
    // getState rebuilds a JS PipelineState from native per-node queries;
    // getNodeOutput translates a NativeNodePortOutput back into the tagged
    // NodeOutput union (port-type lookup picks the variant).
    /** The native scheduler's own work, beside getState's executing nodes:
     *  a pass waiting out its debounce or with slices left, a slice running. */
    getActivity(): { scheduled: boolean; running: boolean } {
        return this.handle.getActivity()
    }

    /** Nodes whose read failed for now and will be asked again soon (#936). */
    getRetryingNodes(): string[] {
        return this.transientRetry.retrying()
    }

    /** Clean nodes that answered empty for want of an input: the input ports each waits for (#1402). */
    getWaiting(): Map<string, string[]> {
        return new Map(this.nodes.map(n => [n.id, this.handle.getNodeWaiting(n.id)] as const).filter(([, ports]) => ports.length > 0))
    }

    getState(): PipelineState {
        const nodeStates = new Map<string, NodeDirtyState>()
        const executingNodes = new Set<string>()
        const errors = new Map<string, string>()
        for (const node of this.nodes) {
            const raw = this.handle.getNodeState(node.id)
            const js = nativeStateToJs(raw)
            nodeStates.set(node.id, js)
            if (raw === "executing") executingNodes.add(node.id)
            if (raw === "errored") {
                const msg = this.handle.getNodeError(node.id)
                if (msg) errors.set(node.id, msg)
            }
        }
        const status: PipelineState["status"] =
            executingNodes.size > 0 ? "executing" : (errors.size > 0 ? "error" : "idle")
        return { nodeStates, executingNodes, errors, status }
    }

    /** A filter fed a video: the video an image output plays live from its
     *  sources, whatever render plays (#1060 P2c). Short port id; absent, its first. */
    fedFilterLiveVideo(nodeId: string, portId?: string): VideoCompositionDesc | undefined {
        return fedLiveDescriptor(this.fedLive, nodeId, portId)
    }

    getNodeOutput(nodeId: string, portId: string): NodeOutput | null {
        const native = this.handle.getNodeOutput(nodeId, portId)
        if (!native) return null
        const node = this.nodeMap.get(nodeId)
        if (!node) return null
        const def = this.nodeResolver.getDefinition(node.type)
        if (!def) return null
        // Static ports live on the definition; directive-driven nodes
        // (JavaScript) have empty definition ports and stamp their live
        // ports on the node itself with node-id-PREFIXED ids. Fall back to
        // those so dynamic outputs resolve — without this, reading a script
        // node's output (e.g. a bake fed directly by a JS image output)
        // silently returns null (#422 P1).
        const portType = outputPortType(def, node, nodeId, portId)
        if (!portType) return null
        return translateNativeOutputToNodeOutput(native, portType, this.renderer2dStash)
    }

    /** invalidateNodeOutput by getInteriorOutput's `path` (#894; empty: the board). An inside
     *  runs on its wrapper's pass: evict it and the wrappers between, invalidate the outer one. */
    invalidateInteriorNode(path: readonly string[], nodeId: string): void {
        if (path.length > 0) for (const id of [...path.slice(1), nodeId]) this.handle.cacheEvictByNode(id)
        this.invalidateNodeOutput(path.length > 0 ? path[0] : nodeId)
    }

    /** A Subgraph interior node's output as the board's own pass made it
     *  (#874). `path` is the chain of Subgraph wrapper ids from the root
     *  board down to the one whose inside holds `nodeId`; an instance has its
     *  own rows. This, not getNodeOutput, is how to read an interior output
     *  from the root: interior entries cache under bare ids that every run of
     *  a child graph shares (a filter run, an instance). Null until that
     *  wrapper's inside has run on a board pass. */
    getInteriorOutput(path: readonly string[], nodeId: string, portId: string): NodeOutput | null {
        const native = this.handle.getInteriorOutput([...path], nodeId, portId)
        if (!native) return null
        const inner = this.interiorNode(path, nodeId)
        if (!inner) return null
        const def = this.nodeResolver.getDefinition(inner.type)
        if (!def) return null
        const portType = outputPortType(def, inner, nodeId, portId)
        if (!portType) return null
        return translateNativeOutputToNodeOutput(native, portType, this.renderer2dStash)
    }

    /** The interior table's size, for tests that pin its releases. */
    getInteriorTableStats(): { paths: number; retainedTextures: number } {
        return this.handle.getInteriorTableStats()
    }

    /** The interior node `nodeId` at `path`, through each wrapper's stored
     *  sidecar; an instance's inside is its source's, beside it. */
    private interiorNode(path: readonly string[], nodeId: string): { type: string; outputs?: ReadonlyArray<{ id: string; type: PortType }>; params?: unknown } | null {
        type Stored = { id: string; type: string; instanceOf?: string; subgraph?: { nodes?: Stored[] }; outputs?: ReadonlyArray<{ id: string; type: PortType }>; params?: unknown }
        let level = this.nodes as unknown as ReadonlyArray<Stored>
        for (const wrapperId of path) {
            let wrapper = level.find((n) => n.id === wrapperId)
            if (wrapper && !wrapper.subgraph && wrapper.instanceOf) {
                const sourceId = wrapper.instanceOf
                wrapper = level.find((n) => n.id === sourceId)
            }
            const inside = wrapper?.subgraph?.nodes
            if (!inside) return null
            level = inside
        }
        return level.find((n) => n.id === nodeId) ?? null
    }

    /** Run a layer-filter child graph on an input texture → filtered texture id
     *  (retained for the caller). Imperative twin of the executor's
     *  `runChildImageGraph`, for the live filter during a brush stroke. */
    runFilterGraph(childGraphId: string, inputTextureId: string, width: number, height: number, timeOverride?: number): string | undefined {
        return this.handle.runFilterChildGraph(childGraphId, inputTextureId, width, height, timeOverride) || undefined
    }

    /** Run a transition child graph (#456): outgoing + incoming frame
     *  textures + progress in [0,1] → blended texture id (retained for
     *  the caller). Interior ids come from the subgraph's portSlots
     *  manifest (see getChildGraphPortSlots); progressNodeId "" = none. */
    runTransitionGraph(childGraphId: string,
        outTextureId: string, inTextureId: string,
        outNodeId: string, inNodeId: string, progressNodeId: string,
        progress: number, width: number, height: number,
        timeOverride?: number): string | undefined {
        return this.handle.runTransitionChildGraph(
            childGraphId, outTextureId, inTextureId,
            outNodeId, inNodeId, progressNodeId,
            progress, width, height, timeOverride) || undefined
    }

    /** One frame of a board region (#1060), retained for the caller; probed, also each probe's input. */
    runRegion(graphId: string, bindings: NativeRegionBinding[], exitNodeId: string, exitPortId: string,
        width: number, height: number, time: number): string | undefined {
        return this.handle.runRegion(graphId, bindings, exitNodeId, exitPortId, width, height, time) || undefined
    }
    runRegionProbed: ProbedRegionRunner = (...args) => this.handle.runRegionProbed(...args)

    // Topo order from the bound native GraphCore — read on demand, not hot.
    getExecutionOrder(): string[] {
        const graphId = this.handle.boundGraphId()
        const g = graphId ? magerie.graph.get(graphId) : null
        return g ? g.topologicalOrder() : []
    }

    // Cache
    //
    // Translates native CacheStats shape ({entries, bytes, hits,
    // misses}) into the JS shape ({entries, size, maxSize, hits,
    // misses}). maxSize is JS-side bookkeeping — native splits caps
    // into bytes and entries.

    getCacheStats(): { entries: number; size: number; maxSize: number; hits: number; misses: number } {
        if (this.disposed) {
            return { entries: 0, size: 0, maxSize: 0, hits: 0, misses: 0 }
        }
        const s = this.handle.getCacheStats()
        return {
            entries: s.entries,
            size: s.bytes,
            maxSize: this.config.maxCacheSize,
            hits: s.hits,
            misses: s.misses,
        }
    }
    updateCacheConfig(config: Partial<{ maxSize: number; maxEntries: number }>): void {
        if (config.maxSize !== undefined) this.config.maxCacheSize = config.maxSize
        if (config.maxEntries !== undefined) this.config.maxCacheEntries = config.maxEntries
        this.handle.updateCacheConfig(this.config.maxCacheSize, this.config.maxCacheEntries)
    }
    clearCache(): void {
        this.handle.clearCache()
        // Clearing the cache without marking nodes dirty leaves them
        // in the Clean state — a follow-up execute() would no-op. Mark
        // all dirty so callers don't need a separate force-execute.
        this.handle.markAllDirty()
    }
    retainTexture(textureId: string): void { this.realRetainTexture(textureId) }
    releaseTexture(textureId: string): void { this.realReleaseTexture(textureId) }

    // Real retain/release: bumps the actual GPU texture refcount via
    // gpuContext, AND tracks in the native pipeline's keepalive map
    // (for test probes and any native-side decisions). Without the
    // gpuContext call the "retain" is a no-op — the cache's eviction
    // path frees the texture even though display holds a "retain".
    private realRetainTexture(textureId: string): void {
        if (!textureId) return
        this.gpuContext?.retainTexture(textureId)
        this.handle.retainTexture(textureId)
    }
    private realReleaseTexture(textureId: string): void {
        if (!textureId) return
        this.gpuContext?.releaseTexture(textureId)
        this.handle.releaseTexture(textureId)
    }

    // Time / playback
    //
    // setTime / setIsPlaying pass straight through. invalidateTimeNodes
    // and getTimeDrivenValues stay JS-side — native doesn't know which
    // nodes are time-typed (that's node-registry metadata). The shim
    // tracks timeNodeIds + filterTimeDependentNodeIds JS-side, marks
    // them dirty via handle.markNodeDirty.

    setTime(t: number): void {
        this.currentTime = t
        this.handle.setTime(t)
    }
    /** Set (or clear, with null) the deterministic frame step a bake drives the
     *  engine at. While set, executors receive it as context.fixedStepDt and
     *  must prefer it over wall-clock dt derivations (#422 P1). */
    setFixedStepDt(dt: number | null): void {
        this.fixedStepDtLocal = dt !== null && Number.isFinite(dt) && dt > 0 ? dt : null
    }

    setIsPlaying(playing: boolean): void {
        // Play state is purely a signal time nodes read (req.isPlaying);
        // it never changes resolved output sizes, so toggling play/pause
        // can't re-key the cache (AGR P5.2). Time nodes still re-execute
        // each tick via invalidateTimeNodes (time isn't in the key).
        this.isPlayingLocal = playing
        this.handle.setIsPlaying(playing)
    }
    /** Re-run one node whose OUT-OF-BAND state changed - an audio envelope
     *  landing after the pass that asked for it (docs/signal-design.md). Its
     *  cache key is the same as before, so it is evicted as well as marked: a
     *  mark alone hits the stale output. */
    invalidateNodeOutput(nodeId: string): void {
        this.handle.cacheEvictByNode(nodeId)
        this.handle.markNodeDirty(nodeId)
        this.scheduleExecution()
    }

    /** Drops all outputs cached for a node no undo can bring back, and the
     *  textures and meshes they hold. A board node showing one runs again. */
    dropNodeOutputs(nodeId: string): void {
        this.handle.cacheEvictByNode(nodeId)
        this.scheduleExecution()
    }

    /** A node renamed (the board's renameNode; its local instances take
     *  the label too): the mirror and the native graph take it, and the
     *  nodes wired from it that read their inputs' labels run again
     *  (rerunLabelReaders), nothing else. */
    relabelNode(nodeId: string, label: string): void {
        const renamed = this.nodes.filter(n => n.id === nodeId || n.instanceOf === nodeId)
        const graphHandle = getRootGraphHandle()
        for (const n of renamed) {
            n.label = label
            graphHandle?.setNodeLabel(n.id, label)
        }
        this.rerunLabelReaders(new Set(renamed.map(n => n.id)))
    }

    /** The nodes wired from `renamed` that read their inputs' labels
     *  (`readsInputLabels`: the Scene) run again. A label is in no cache
     *  key, so each is evicted as well as marked (the evict-self rule); its
     *  upstream cache-hits, and it has no downstream to re-key. */
    private rerunLabelReaders(renamed: ReadonlySet<string>): void {
        if (renamed.size === 0) return
        const readers = new Set<string>()
        for (const c of this.connections) {
            if (!renamed.has(c.fromNodeId) || readers.has(c.toNodeId)) continue
            const reader = this.nodeMap.get(c.toNodeId)
            if (reader && this.nodeResolver.getDefinition(reader.type)?.readsInputLabels) readers.add(c.toNodeId)
        }
        for (const id of readers) this.handle.cacheEvictByNode(id)
        for (const id of readers) this.handle.markNodeDirty(id)
        if (readers.size > 0) this.scheduleExecution()
    }

    /** A moving wrapper may have sat out ticks as filter-only (#1057): its
     *  output can be an old time's, so a new wire re-runs it, paused too. */
    private rerunIfMovingWrapper(id: string): void {
        const inner = this.subgraphTimeSeeds.get(id)
        if (!inner) return
        for (const innerId of [...inner, id]) this.handle.cacheEvictByNode(innerId)
        this.handle.markNodeDirty(id)
    }

    /** `inside`: a bake reading by Subgraph path keeps the wrappers on it seeded. */
    invalidateTimeNodes(inside?: readonly string[] | null): void {
        // Evict + dirty each time-driven node. Eviction is required
        // for the SEEDS only: the cache key (nodeType | paramsHash |
        // inputsHash | WxH) doesn't include time, so without evicting
        // its own entry an identical-params time node would cache-hit
        // every playback tick and never re-execute. (Reproduced via
        // a script → Renderer2D going blank on Play, #141 P5a.)
        //
        // Downstream needs nothing explicit: the seed's re-execution
        // writes a new cache entry whose content version re-keys the
        // transitive downstream (#303), and markNodeDirty propagates
        // dirtiness natively.
        const seeds = new Set<string>()
        for (const id of this.timeNodeIds) seeds.add(id)
        for (const id of this.filterTimeDependentNodeIds) seeds.add(id)
        for (const id of this.scriptTimeDependentNodeIds) seeds.add(id)
        // A moving interior: its own entries too, or the wrapper's re-run
        // cache-hits them back (they key on params and inputs, not time).
        // One that only feeds layer filters sits out: the layers run it. So
        // does one fed a video (#1060): its region runs it on each frame.
        this.filterOnlySubgraphs ??= filterOnlySubgraphIds(this.nodes, this.connections, this.subgraphTimeSeeds)
        for (const [id, inner] of this.subgraphTimeSeeds) {
            if ((this.filterOnlySubgraphs.has(id) && !inside?.includes(id)) || this.fedLive.has(id)) continue
            seeds.add(id)
            for (const innerId of inner) this.handle.cacheEvictByNode(innerId)
        }

        for (const id of seeds) {
            this.handle.cacheEvictByNode(id)
            this.handle.markNodeDirty(id)
        }
    }

    setFilterTimeDependentNodes(nodeIds: string[]): void {
        this.filterTimeDependentNodeIds.clear()
        for (const id of nodeIds) this.filterTimeDependentNodeIds.add(id)
    }

    setNodeFilterTimeDependency(nodeId: string, isTimeDep: boolean): void {
        if (isTimeDep) {
            this.filterTimeDependentNodeIds.add(nodeId)
        } else {
            this.filterTimeDependentNodeIds.delete(nodeId)
        }
    }

    /** Replace the set of dynamically time-dependent script nodes (JavaScript
     *  nodes armed with an active onFrame). The app refreshes this each
     *  playback tick from getActiveOnFrameNodeIds(). */
    setScriptTimeDependentNodes(nodeIds: string[]): void {
        this.scriptTimeDependentNodeIds.clear()
        for (const id of nodeIds) this.scriptTimeDependentNodeIds.add(id)
    }

    getTimeDrivenValues(): Map<string, Record<string, number>> {
        return this.isPlayingLocal ? this.collectDrivenValues() : new Map()
    }

    /** Play-state-independent variant (#465 K0): a wire into an
     *  alignWithParam port drives its param at EVERY execute, so the
     *  read-only control shows the flowing value at non-playback flushes
     *  too (usePipeline reads this from flushPlaybackState when paused). */
    getDrivenParamDisplayValues(): Map<string, Record<string, number>> {
        return this.collectDrivenValues()
    }

    private collectDrivenValues(): Map<string, Record<string, number>> {
        return collectDrivenParamValues(
            this.timeNodeIds,
            this.connectionsByTarget,
            this.nodeMap,
            (t) => this.nodeResolver.getDefinition(t),
            (n, k) => this.handle.getNodeInstanceState(n, k),
            (n, p) => this.handle.getNodeOutput(n, p),
            this.renderer2dStash,
        )
    }

    // Instance state
    //
    // setNodeInstanceState wraps the native call with paint-texture
    // detection + retain/release calls so delete→undo preserves
    // strokes. JSON encoding/decoding sits in the shim — native
    // takes opaque valueJson strings.

    setNodeInstanceState(nodeId: string, key: string, value: unknown): void {
        // A child's unmount runs after its owner's: no retain after dispose (#1098).
        if (this.disposed) return
        // Paint-texture retain dance — wrap the native write with
        // retain(new) / release(old) so the GPU texture stays alive
        // across LRU evictions of upstream nodes during sustained
        // playback. Non-paint keys take the fast path and skip the
        // bookkeeping.
        if (isPaintTextureKey(key) && (typeof value === "string" || value === "" || value == null)) {
            this.retains.set(nodeId, key, typeof value === "string" ? value : "")
        }
        this.writeInstanceState(nodeId, key, value)
    }

    getNodeInstanceState<T>(nodeId: string, key: string): T | undefined {
        return this.readInstanceState<T>(nodeId, key)
    }

    /** Input-histogram maintenance (#508) — see publishInputHistogram in
     *  nativePipelineHelpers for the why (native executors bypass JS
     *  executor side effects). */
    private maybePublishInputHistogram(nodeId: string): void {
        publishInputHistogram(
            nodeId,
            this.nodeMap,
            (t) => this.nodeResolver.getDefinition(t),
            this.connectionsByTarget,
            this.gpuContext ? this.histograms : undefined,
            (n, p) => this.handle.getNodeOutput(n, p),
            (n, bins) => {
                this.writeInstanceState(n, "histogram", bins)
                this.emit("inputHistogram", n)
            },
        )
    }

    /** A texture's 256-bin luma histogram on a later frame (#1308), for the
     *  engine's input readouts and the store's fed ones. Not gpu.*: a
     *  JavaScript node's code reaches that. */
    private _histograms: HistogramRequester | null = null
    get histograms(): HistogramRequester {
        if (!this._histograms) this._histograms = createHistogramRequester(this.handle)
        return this._histograms
    }

    getNodeInstanceStateKeys(nodeId: string): string[] {
        return this.handle.getNodeInstanceStateKeys(nodeId)
    }

    purgeRemovedInstanceStates(): void {
        // Release every tombstoned paint-texture retain. Native side
        // wipes its tombstone map; the JS side has to drop its
        // refcounts in lockstep — otherwise the cleared docs leak
        // textures into the next document's session.
        this.retains.purgeTombstones()
        this.handle.purgeRemovedInstanceStates()
        // The other levels' nodes went with the document too.
        for (const nodeId of this.offLevel) {
            this.retains.releaseNode(nodeId)
            for (const key of this.handle.getNodeInstanceStateKeys(nodeId)) {
                this.handle.setNodeInstanceState(nodeId, key, "")
            }
        }
        this.offLevel.clear()
    }

    // Event subscription
    //
    // Public surface emits three event types (stateChange / nodeComplete
    // / error). Native emits 12 PipelineEventKind values via a single
    // onChange; install ONE native callback on first subscription, then
    // demux:
    //
    //   nodeExecuted      → "nodeComplete" (with NodeExecutionResult
    //                       built lazily from getNodeOutput per port)
    //   nodeCacheHit      → "nodeComplete" (fromCache=true)
    //   nodeErrored       → "error" (PipelineError)
    //   executionCompleted → "stateChange"
    //
    // Other kinds (nodeAdded / nodeRemoved / nodeDirty /
    // executionStarted / executionAborted / outputEvicted /
    // instanceStateChanged) have no public-surface equivalent;
    // consumers needing them go direct to handle.onChange.

    on<T = unknown>(eventType: PipelineEventType, callback: PipelineEventCallback<T>): () => void {
        this.ensureNativeSubscribed()
        let set = this.listeners.get(eventType)
        if (!set) {
            set = new Set()
            this.listeners.set(eventType, set)
        }
        const cb = callback as PipelineEventCallback<unknown>
        set.add(cb)
        return () => {
            const s = this.listeners.get(eventType)
            if (s) s.delete(cb)
        }
    }

    private ensureNativeSubscribed(): void {
        if (this.nativeSubscribed) return
        this.handle.onChange((event) => this.dispatchNativeEvent(event))
        this.nativeSubscribed = true
    }

    private dispatchNativeEvent(event: NativePipelineEvent): void {
        switch (event.kind) {
            case "nodeExecuted":
            case "nodeCacheHit": {
                const result = buildNodeExecutionResult(this.resultDeps, event.nodeId, event.kind === "nodeCacheHit")
                if (result) this.emit("nodeComplete", result)
                break
            }
            case "nodeErrored": {
                const err: PipelineError = {
                    type: "execution",
                    message: event.errorMessage ?? "",
                    nodeId: event.nodeId,
                }
                this.emit("error", err)
                break
            }
            case "executionCompleted":
                this.emit("stateChange", this.getStateLazy())
                break
            case "outputEvicted":
                // Native cache evicted an entry — release the texture
                // refcount the executor gave us when it produced the
                // output. Without the symmetric release here, every
                // cache eviction leaks a texture. After enough churn
                // (e.g., entering a subgraph + executing internal
                // nodes + exiting + executing main-board), GPU memory
                // fills up and gpu.createNoiseTexture returns empty →
                // executor produces empty output → in-node preview
                // reads "No output". Confirmed by user's repro:
                // standalone Noise works pre-subgraph, then breaks
                // after subgraph round-trip.
                releaseEvictedOutput(event, this.gpuContext)
                break
            default:
                break
        }
    }

    private emit<T>(eventType: PipelineEventType, data: T): void {
        const set = this.listeners.get(eventType)
        if (!set) return
        // Snapshot before iterating — a listener could unsubscribe
        // mid-dispatch.
        const snapshot = Array.from(set)
        for (const cb of snapshot) cb(data)
    }

    // Placeholder until getState() lands. Consumers of stateChange in
    // usePipeline today don't read the payload — they call
    // engine.getState() on demand. A minimal stub keeps the demux
    // wiring functional in the meantime.
    private getStateLazy(): PipelineState {
        return { nodeStates: new Map(), executingNodes: new Set(), errors: new Map(), status: "idle" }
    }

    // Asset routing: into each executor's context

    setAssetReader(reader: (ref: string) => ArrayBuffer | null): void {
        this.readAsset = reader
    }
    setAssetLocator(locator: (ref: string) => DocumentAssetLocation | null): void {
        this.locateAsset = locator
    }
    /** The graph's Working Size (pipeline/workingSize.ts), 1 = Full: a
     *  change reruns the board, and a scale it had before is still cached. */
    setWorkingScale(scale: number): void {
        if (scale === this.handle.getWorkingScale()) return
        this.handle.setWorkingScale(scale)
        this.scheduleExecution()
    }
    getWorkingScale(): number { return this.handle.getWorkingScale() }

    /** On for the length of a pass a tool call answers from
     *  (ExecutionContext.blockingAssetLoads). */
    setBlockingAssetLoads(on: boolean): void {
        this.blockingAssetLoads = on
        // A tool call's pass reads no draft: what drafted runs again in it.
        if (on) this.draftRuns.settleAll()
    }
    setAssetPathResolver(resolver: (ref: string) => string | null): void {
        this.resolveAssetPath = resolver
    }

    // Lifecycle
    //
    // Releases the native handle. After dispose() any further call is
    // undefined — the native PipelineHandle bindings no-op safely
    // (see native-pipeline.test.tsx "release makes the handle
    // invalid").

    dispose(): void {
        if (this.disposed) return   // the runner may dispose it first (#661)
        this.gestureListeners.clear()
        // Its paint textures are this.retains', below.
        for (const node of this.nodes) this.releaseNonPreservableTextures(node.id)
        // Release every active + tombstoned paint-texture retain so
        // disposing the shim doesn't leak textures into the renderer.
        this.retains.releaseAll()
        // Drop every renderer2d closure so the shim doesn't pin
        // captured graph state past dispose.
        this.renderer2dStash.clear()
        this.transientRetry.dispose()
        // Empty the cache while onChange still listens, so each eviction's
        // texture is released (a released pipeline emits none, #1098).
        this.handle.clearCache()
        // Drop the executor callback before release so the native side
        // doesn't try to SafeJSCall into a freed shim.
        this.handle.setExecutorCallback(null)
        this.handle.release()
        // Drop JS-side graph mirrors so any captured GraphNode /
        // Connection objects (param payloads, executor closures held
        // elsewhere) become GC-eligible. The engine is disposed; no
        // further reads from these collections are valid.
        this.nodes = []
        this.connections = []
        this.nodeMap.clear()
        this.connectionsByTarget.clear()
        this.timeNodeIds.clear()
        this.subgraphTimeSeeds.clear()
        this.filterTimeDependentNodeIds.clear()
        this.scriptTimeDependentNodeIds.clear()
        this.disposed = true
    }
}
