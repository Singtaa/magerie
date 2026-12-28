// Mirrors src/core/pipeline/Pipeline.h + PipelineBindings.cpp; consumed by
// NativePipelineEngine (js/src/pipeline). Executors stay JS: the native
// scheduler calls one per dirty node through SafeJSCall unless the type has a
// native executor.

import type { OwnedTexture } from "./magerie-handles"

export interface NativePipelineConfig {
    autoExecute?: boolean;
    debounceMs?: number;
    defaultOutputWidth?: number;
    defaultOutputHeight?: number;
    maxCacheBytes?: number;
    maxCacheEntries?: number;
    /** ms per frame; 0 = one node per slice. */
    sliceBudgetMs?: number;
    maxRemovedInstanceStates?: number;
}

export type NativeNodeDirtyState = "clean" | "dirty" | "executing" | "errored";

export interface NativeNodePortOutput {
    portId: string;
    /** Empty when this port produces a non-texture output. */
    textureId: string;
    /** Empty when this port produces a texture. */
    valueJson: string;
    /** Estimated, for LRU accounting. */
    byteSize: number;
    /** Not an answer (#936): the cache holds it but never reuses it. Set
     *  only when true. */
    transient?: boolean;
    /** A native object the output holds a reference to (docs/design/3d-mesh.md,
     *  6): its kind names the registry ("mesh": a magerie.mesh snapshot). The
     *  owner releases it by kind when the entry is evicted. */
    handleKind?: string;
    handleId?: string;
}

export interface NativeExecuteRequest {
    nodeId: string;
    nodeType: string;
    paramsJson: string;
    inputs: NativeNodePortOutput[];
    outputWidth: number;
    outputHeight: number;
    /** The graph's Working Size (1 = Full); outputWidth/Height carry it. */
    workingScale?: number;
    time: number;
    isPlaying: boolean;
    /** Inside a filter or transition child graph: per-frame pure, no UI, so a
     *  JavaScript node there can never get the explicit Run it waits for. Its
     *  executor treats this as the arm. */
    isFilterInterior?: boolean;
    /** A filter fed a video (#1060): the type follows its input and an image
     *  input carries a video. JS lowers it in place of its executor (the
     *  native twin is skipped). Set only when true. */
    videoFed?: boolean;
    /** With videoFed: the graph the node lives in (a region ref names it). */
    graphId?: string;
    /** With videoFed: the wires carrying the videos, in port order. */
    videoInputs?: Array<{ toPortId: string; fromNodeId: string; fromPortId: string }>;
    /** A label reader's (setLabelReaderTypes): each wired input's source node,
     *  its label and type. Never in the cache key. Set only when any. */
    inputSources?: Array<{ toPortId: string; label: string; type: string }>;
}

/** One input of a region run: a frame texture, or a number. */
export interface NativeRegionBinding {
    nodeId: string;
    portId: string;
    textureId?: string;
    width?: number;
    height?: number;
    number?: number;
}

/** An input of a region node to hand back from a region run (#1060). */
export interface NativeRegionProbe {
    nodeId: string;
    portId: string;
}

export interface NativeExecutorResult {
    outputs: NativeNodePortOutput[];
    /** Non-empty errors the node and skips everything downstream. */
    errorMessage?: string;
}

export type NativePipelineEventKind =
    | "nodeAdded"
    | "nodeRemoved"
    | "nodeDirty"
    | "nodeExecuting"
    | "nodeExecuted"
    | "nodeErrored"
    | "nodeCacheHit"
    | "outputEvicted"
    | "executionStarted"
    | "executionCompleted"
    | "executionAborted"
    | "instanceStateChanged";

export interface NativePipelineEvent {
    kind: NativePipelineEventKind;
    nodeId: string;
    textureId?: string;
    /** outputEvicted: a native handle the entry held. */
    handleKind?: string;
    handleId?: string;
    errorMessage?: string;
    stateKey?: string;
}

export interface NativeCacheStats {
    entries: number;
    bytes: number;
    hits: number;
    misses: number;
}

export interface PipelineHandle {
    readonly id: string;

    // A returned Promise is drained through the microtask loop first, so sync
    // and async results are handled alike.
    setExecutorCallback(callback: ((request: NativeExecuteRequest) => NativeExecutorResult | Promise<NativeExecutorResult>) | null): void;
    /** Once per slice, pass end or async settle, with every settled node's
     *  outputs inline: no per-port queries back. */
    setBatchCallback(callback: ((batch: Array<{ nodeId: string; fromCache: boolean; outputs: NativeNodePortOutput[] }>) => void) | null): void;
    /** A texture's 256-bin histogram (channel as gpu.computeHistogram) on a
     *  later frame, with no wait for the GPU (#1308). One request per key: a
     *  new one supersedes the last, which never lands. Each frame's landings
     *  reach the sink in one call; bins null means the pass could not run. A
     *  result for a texture released before it landed is never delivered.
     *  Released with the pipeline. */
    setHistogramSink(sink: ((landed: Array<{ key: string; bins: number[] | null }>) => void) | null): void;
    requestHistogram(key: string, textureId: string, channel: number): void;
    cancelHistogram(key: string): void;
    /** Test-only (--test): histogram passes encoded since start, all owners. */
    histogramPassesBegunForTests?(): number;
    /** For a promise still pending after the microtask drain: the handler
     *  delivers through completeAsyncNode / failAsyncNode. */
    setExecutorParkCallback(callback: ((nodeId: string, dispatchSeq: number, pending: Promise<NativeExecutorResult>) => void) | null): void;
    /** Dropped, node left dirty, when the seq was superseded or the
     *  dispatch-time cache key no longer matches: latest wins. */
    completeAsyncNode(nodeId: string, dispatchSeq: number, outputs: NativeNodePortOutput[]): void;
    /** Same staleness gates as completeAsyncNode. */
    failAsyncNode(nodeId: string, dispatchSeq: number, message: string): void;

    bindGraph(graphId: string): void;
    boundGraphId(): string;

    execute(): void;
    executeNowForTests(): void;
    /** Latest wins: the per-frame tick applies the leading/trailing/max-wait
     *  policy and runs budgeted slices. A request mid-epoch restarts it. */
    requestExecution(): void;
    getSchedulerStats(): { epochsStarted: number; slicesRun: number };
    /** The tick App::Update runs per frame, by hand: tests measure a wait in
     *  ticks, not in real time that may hold no frames. Returns once the
     *  slice it submitted is delivered; throws when that slice is still out
     *  after 10 s (#303). */
    tickForTests(): void;
    /** Half a tick: the slice runs on the worker, its completion left
     *  waiting. True when one is waiting. */
    _submitSliceForTests(): boolean;
    /** #1115: submits this tick's slice with its next executor call held
     *  `holdMs` and returns once the worker sits in that hold. True when it
     *  was caught there. */
    _holdSliceAtExecutorForTests(holdMs: number): boolean;
    /** True when the epoch finished: completed, aborted by a topology change,
     *  or cancelled. */
    executeSlice(budgetMs: number): boolean;
    abortEpoch(): void;
    cancel(): void;
    /** True between cancel() and the start of the next execute pass. */
    isCancelRequested(): boolean;
    setAutoExecute(enabled: boolean): void;
    setDebounceMs(ms: number): void;
    /** A drag is on (#1314). While it is, an async settle leaves the nodes
     *  below for the next slice; once it is off they run at once. The gesture
     *  fast lane sets it with its debounce drop and clears it however the
     *  drag ends. */
    setGestureActive(on: boolean): void;
    isGestureActive(): boolean;
    /** Default on. Tests stubbing a covered type's JS executor turn it off. */
    setNativeExecutorsEnabled(enabled: boolean): void;
    /** Default on: a node linked to a child GraphCore runs its interior in
     *  this scheduler (shared cache, instance state keyed by bare interior
     *  id). Pipeline-only contexts mirror no child GraphCore, so the node
     *  outputs nothing. Tests stubbing the subgraph executor turn it off. */
    setNativeSubgraphEnabled(enabled: boolean): void;
    /** One image in, one out, for an Image node's layer filters.
     *  `inputTextureId` goes to the single exported-input interior ("" for a
     *  generator). Returns the output RETAINED once: the caller owns +1 and
     *  releases it via gpu.releaseTexture. "" on failure, which callers treat
     *  as pass-through. Interiors share the root's cache and instance state.
     *  @owns releaseTexture */
    runFilterChildGraph(childGraphId: string, inputTextureId: string, width: number, height: number,
        /** Executors see this instead of the global clock. */
        timeOverride?: number): OwnedTexture;
    /** Two images and a progress number in, one image out. The node ids name
     *  the exported-input interiors (from the portSlots manifest;
     *  progressNodeId may be ""). progress arrives as a plain-number
     *  valueJson, as a numeric connection delivers it. Output contract as
     *  runFilterChildGraph.
     *  @owns releaseTexture */
    runTransitionChildGraph(childGraphId: string,
        outTextureId: string, inTextureId: string,
        outNodeId: string, inNodeId: string, progressNodeId: string,
        progress: number, width: number, height: number,
        timeOverride?: number): OwnedTexture;
    /** One value in, one out (docs/signal-design.md); "" on failure, read as
     *  no channel. Referenced, not wired: wiring would make the timeline feed
     *  itself. SYNCHRONOUS like its siblings, so an interior that parks
     *  produces nothing (why Audio Level caches its decode JS-side). */
    runSignalChildGraph(childGraphId: string, inNodeId: string,
        inValueJson: string, outNodeId: string, timeOverride?: number): string;
    /** One frame of a board region (#1060): the nodes of `graphId` between
     *  the bound ports and the exit, run on the bindings at `time`, on a
     *  private copy so the board's own entries stay. A wire into the region
     *  from outside it reads the board's current value. Output contract as
     *  runFilterChildGraph.
     *  @owns releaseTexture */
    runRegion(graphId: string, bindings: NativeRegionBinding[],
        exitNodeId: string, exitPortId: string,
        width: number, height: number, time: number): OwnedTexture;
    /** runRegion, also handing back what entered each probed input in that
     *  run (a binding's frame, a wire from a region node, a board side
     *  input), retained for the caller; "" for a probe nothing entered.
     *  @owns releaseTexture */
    runRegionProbed(graphId: string, bindings: NativeRegionBinding[],
        exitNodeId: string, exitPortId: string,
        width: number, height: number, time: number,
        probes: NativeRegionProbe[]): { textureId: OwnedTexture; probes: OwnedTexture[] } | null;
    /** Slices skip the node mid-stroke; the paint commit re-queues it. */
    setNodePaintSessionActive(nodeId: string, active: boolean): void;

    markNodeDirty(nodeId: string): void;
    markAllDirty(): void;
    getNodeState(nodeId: string): NativeNodeDirtyState;
    /** The native scheduler's own work: a request waiting out its debounce or
     *  an epoch with slices left (`scheduled`, Pipeline::WantsTick), a slice
     *  out on the eval lane (`running`). An executor parked on async work is a
     *  node still `executing` in getNodeState. */
    getActivity(): { scheduled: boolean; running: boolean };
    getNodeError(nodeId: string): string;
    /** The input ports a clean node's answer waits for (#1402): it had
     *  nothing on them and answered empty. [] when it waits for none, or is
     *  not clean. */
    getNodeWaiting(nodeId: string): string[];

    getNodeOutput(nodeId: string, portId: string): NativeNodePortOutput | null;
    /** A Subgraph interior node's output as the board's own pass made it
     *  (#874). `path` is the chain of Subgraph wrapper ids from the root
     *  board down to the one whose inside holds `nodeId`; an instance has its
     *  own rows. Null until that wrapper's inside has run on a board pass. */
    getInteriorOutput(path: string[], nodeId: string, portId: string): NativeNodePortOutput | null;
    /** The interior table's size: board paths with rows, and the textures
     *  its rows retain. For tests that pin its releases. */
    getInteriorTableStats(): { paths: number; retainedTextures: number };

    // JS resolves each node's size and pushes it; it keys the cache, so it
    // must not depend on play state. Without one, defaultOutputWidth/Height.
    // A zero dimension clears it.
    setNodeOutputSize(nodeId: string, width: number, height: number): void;
    clearNodeOutputSize(nodeId: string): void;
    // The graph's Working Size, a scale in (0, 1] (1 = Full): every resolved
    // size is multiplied by it, it keys every entry, and a change marks every
    // node dirty. Values outside (0, 1] clamp.
    setWorkingScale(scale: number): void;
    getWorkingScale(): number;

    setNodeInstanceState(nodeId: string, key: string, valueJson: string): void;
    getNodeInstanceState(nodeId: string, key: string): string;
    getNodeInstanceStateKeys(nodeId: string): string[];
    purgeRemovedInstanceStates(): void;
    /** On removeNode, so undoing a delete revives paint state. Native sees
     *  opaque JSON: JS keeps texture refcounts on paint-canvas keys.
     *  Returns the nodes the LRU dropped, oldest first: the one depth
     *  every holder of a deleted node's undo follows (#820 P4). */
    tombstoneNode(nodeId: string): string[];
    /** On addNode with a recently removed id. True if one existed. */
    restoreTombstone(nodeId: string): boolean;
    /** ≤ maxRemovedInstanceStates. */
    tombstoneCount(): number;

    cacheSet(cacheKey: string, nodeId: string, outputs: NativeNodePortOutput[], byteSize: number): void;
    cacheHas(cacheKey: string): boolean;
    cacheGetByKey(cacheKey: string): NativeNodePortOutput[];
    cacheEvict(cacheKey: string): boolean;
    cacheEvictByNode(nodeId: string): void;
    clearCache(): void;
    updateCacheConfig(maxBytes: number, maxEntries: number): void;
    getCacheStats(): NativeCacheStats;
    retainTexture(textureId: string): void;
    releaseTexture(textureId: string): void;

    setTime(t: number): void;
    setIsPlaying(playing: boolean): void;
    getTime(): number;
    isPlaying(): boolean;

    onChange(callback: ((event: NativePipelineEvent) => void) | null): void;

    release(): void;
}

declare module "./magerie" {
  interface MagerieGlobal {
    /** Absent in some test hosts: null-check. */
    pipeline?: {
      /** @owns release(); dropping the handle frees nothing */
      create(config?: NativePipelineConfig): PipelineHandle | null;
      /** @borrowed the pipeline the id names; release() here destroys it for every holder */
      get(pipelineId: string): PipelineHandle | null;
      list(): string[];
      release(pipelineId: string): void;
      /** The node types whose output depends on state outside their params
       *  and inputs (`ownState` on the definition): a node of one has its id
       *  in its cache key, so it shares an entry with no other node. One
       *  list for every pipeline; each call replaces it. */
      setOwnStateTypes(types: string[]): void;
      /** The node types whose work is an effect on state kept by their id
       *  (`sideEffect` on the definition: the Scene's wired objects): a
       *  cache entry answers such a node only on its own last run's key, so
       *  a wire from A to B and back to A runs it again (#1431). One list
       *  for every pipeline; each call replaces it. */
      setSideEffectTypes(types: string[]): void;
      /** The node types whose requests carry `inputSources` (each wired
       *  input's source label and type; `readsInputLabels` on the
       *  definition). Others pay nothing. One list; each call replaces it. */
      setLabelReaderTypes(types: string[]): void;
      /** `nodeType|paramsHash|inputsHash|WxH`. */
      buildCacheKey(nodeType: string, paramsHash: string, inputsHash: string, outWidth: number, outHeight: number): string;
      hasNativeExecutor(nodeType: string): boolean;
      /** false routes the type to its JS executor (A/B parity tests). */
      setNativeExecutorEnabled(nodeType: string, enabled: boolean): void;
      /** As a frame does. `error` is a completion's C++ exception, or "". */
      _drainEvalLaneForTests(): { ran: boolean; error: string };
    };
  }
}
