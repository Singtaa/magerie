// pipeline/hooks: the module's public types (#926 A8).

import type { DocumentAssetLocation, ExecutableNode, NodeExecutionResult, NodeOutput, PipelineError, PipelineState, SetGraphOptions, PlaybackSnapshot } from "../types"
import type { Connection } from "../../graph-model"
import type { NodeParamsMap, NodeType } from "../../node-types"
import type { PlaybackStore } from "../PlaybackStore"
import type { NativePipelineEngine } from "../NativePipelineEngine"

/**
 * Hook options
 */
export interface UsePipelineOptions {
    /** Enable automatic execution on changes (default: true) */
    autoExecute?: boolean
    /** Debounce delay in ms (default: 100) */
    debounceMs?: number
    /** Per-frame epoch slice budget in ms (default: 4). 0 = one node per
     *  slice — mid-pass e2e tests use this for determinism (AGR P3.0). */
    sliceBudgetMs?: number
    /** Asset reader function */
    readAsset?: (ref: string) => ArrayBuffer | null
    /** Where an embedded asset is in the open document, for a worker read
     *  (ExecutionContext.locateAsset). */
    locateAsset?: (ref: string) => DocumentAssetLocation | null
    /**
     * Asset-path resolver — converts a ref string (`mal:<id>`,
     * `assets/<id>`, or a raw path) to a path the GPU loader accepts.
     */
    resolveAssetPath?: (ref: string) => string | null
    /**
     * Returns the node ids that are dynamically time-dependent because they
     * registered an onFrame callback (JavaScript nodes). Called each playback
     * tick; the result is fed to the engine so those nodes re-execute per frame.
     */
    getScriptTimeDependentNodes?: () => string[]
}

/**
 * Hook return value
 */
export interface UsePipelineResult {
    /** Current pipeline state */
    state: PipelineState

    /** Set the graph (nodes and connections) */
    setGraph: (nodes: ExecutableNode[], connections: Connection[], opts?: SetGraphOptions) => void

    /** Update a single node's parameters */
    updateNodeParams: <T extends NodeType>(
        nodeId: string,
        params: Partial<NodeParamsMap[T]>
    ) => void

    /** Add a single node */
    addNode: (node: ExecutableNode) => void

    /** Remove a single node */
    removeNode: (nodeId: string) => void

    /** Add a single connection */
    addConnection: (connection: Connection) => void

    /** Remove a single connection */
    removeConnection: (connectionId: string) => void

    /** Atomically replace a connection (remove old + add new) */
    replaceConnection: (removeConnectionId: string, newConnection: Connection) => void

    /** Force pipeline execution */
    execute: (force?: boolean) => Promise<void>

    /** Cancel current execution */
    cancel: () => void

    /** Get cached output for a node */
    getNodeOutput: (nodeId: string, portId: string) => NodeOutput | null

    /** Cache statistics */
    cacheStats: {
        entries: number
        size: number
        maxSize: number
        hits: number
        misses: number
    }

    /** Last error (if any) */
    lastError: PipelineError | null

    /** Each node on this level whose last run failed, with the pipeline's
     *  message (#881). A failing node keeps its last good output, so what
     *  follows it keeps showing that; the board reads this to say so. The
     *  node's next completed run clears it. Only ids on the level set by
     *  setGraph: a failure inside a Subgraph shows as the Subgraph's (#883). */
    nodeErrors: ReadonlyMap<string, string>

    /** Last completed node result */
    lastResult: NodeExecutionResult | null

    /** Update cache configuration (triggers eviction if limits shrink) */
    updateCacheConfig: (config: Partial<{ maxSize: number; maxEntries: number }>) => void

    /** Clear the cache and mark all dirty */
    clearCache: () => void

    /** Whether the animation loop is playing */
    isPlaying: boolean

    /** Start the animation loop */
    play: () => void

    /** Stop the animation loop */
    pause: () => void

    /** Reset animation time to 0 */
    resetTime: () => void

    /** Manually set time (for scrubbing when paused) */
    setManualTime: (time: number) => void

    /** Deterministic transport seek (MCP #P5): freeze the paused clock at t and
     *  re-execute the time-driven set once with the PLAYING signal up, so Time
     *  nodes sample context.time (they output params.value while paused — the
     *  bake pattern from useVideoRender). Resolves when the pipeline has settled
     *  at t. No-op while the animation loop is running (pause first). */
    seekTime: (time: number) => Promise<void>

    /**
     * Subscribe to playback-hot values (currentTime, drivenParamValues, nodeOutputTextures).
     * The callback fires on every flush (~32ms during playback, or on param/scrub changes).
     * Returns an unsubscribe function.
     */
    subscribePlayback: (cb: (snapshot: PlaybackSnapshot) => void) => () => void

    /**
     * External store for playback-hot values.
     * Components subscribe via per-node hooks (useNodeDrivenParams, useNodeOutputTexture,
     * usePlaybackTime) to avoid cascading re-renders through the tree.
     */
    playbackStore: PlaybackStore

    /** Set a value in a node's instance state (for external systems like painting) */
    setNodeInstanceState: (nodeId: string, key: string, value: unknown) => void

    /** Get a value from a node's instance state */
    getNodeInstanceState: <T>(nodeId: string, key: string) => T | undefined

    /** Enumerate all instance-state keys for a node. Used by save flows
     *  that need to discover keys whose names aren't known statically
     *  (e.g., `paintCanvasTextureId:<layerId>` for arbitrary layer ids). */
    getNodeInstanceStateKeys: (nodeId: string) => string[]

    /**
     * Drop all tombstoned instance state (paint textures from deleted nodes).
     * Call on document switches to prevent cross-document ID collisions from
     * restoring paint state from the previous document.
     */
    purgeRemovedInstanceStates: () => void

    /** Dispose the engine, releasing all GPU resources */
    dispose: () => void

    /** The underlying engine (for advanced use). */
    engine: NativePipelineEngine

    /** Soft-pause: stop the animation timer without changing isPlaying.
     *  Used during painting to prevent flicker while keeping Time nodes time-aware. */
    suspendTick: () => void

    /** Resume the animation timer from the current time position. */
    resumeTick: () => void
}

/** What a listener may do to the pipeline that called it. */
export interface GraphNodesTarget {
    setNodeInstanceState(nodeId: string, key: string, value: unknown): void
    invalidateNodeOutput(nodeId: string): void
}

export type GraphNodesListener = (nodeIds: readonly string[], target: GraphNodesTarget) => void
