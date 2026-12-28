// usePipeline React Hook
// React integration for the processing pipeline

import { useEffect, useState, useCallback, useRef, useMemo } from "react"
import { NativePipelineEngine } from "../NativePipelineEngine"
import type { PipelineState, NodeExecutionResult, PipelineError, ExecutableNode, NodeResolver, SetGraphOptions, PlaybackSnapshot } from "../types"
import type { Connection } from "../../graph-model"
import type { NodeType, NodeParamsMap } from "../../node-types"
import { getNodeRegistry } from "../../nodes"
import { PlaybackStore } from "../PlaybackStore"
import { meshPictures, slotTextureIds } from "../../pipeline-core"
import { flushSync } from "../../reconciler"
import { notifyGraphNodes } from "./graphNodesListener"
import type { UsePipelineOptions, UsePipelineResult } from "./types"
import { boardNow } from "../../determinism"

// Re-export for backward compat (consumers import from here)
export type { PlaybackSnapshot }

/** Deep-equal for driven-param maps (#465 K0): node id → param key → number.
 *  Used to skip store updates when a flush recomputes identical values. */
function drivenMapsEqual(
    a: Map<string, Record<string, number>>,
    b: Map<string, Record<string, number>>,
): boolean {
    if (a.size !== b.size) return false
    for (const [nodeId, aRec] of a) {
        const bRec = b.get(nodeId)
        if (!bRec) return false
        const aKeys = Object.keys(aRec)
        if (aKeys.length !== Object.keys(bRec).length) return false
        for (const k of aKeys) {
            if (aRec[k] !== bRec[k]) return false
        }
    }
    return true
}

/**
 * Swap the display-layer retains a node holds on a SET of textures: retain the
 * new set, then release the old one. Pass no ids to just release.
 *
 * Retain-before-release matters - an id present in both sets must never drop to
 * zero in between, or the cache frees it and the "new" id is already dead.
 *
 * Ids are kept as an ARRAY rather than a Set on purpose: one handle wired to
 * two channel ports appears twice, and the retain count has to match the
 * release count.
 *
 * Extracted from the hook so the balance is testable without mounting the whole
 * pipeline - the leak this guards against only shows up under cache pressure,
 * which an e2e would have to manufacture.
 */
export function swapRetainedTextureSet(
    gpu: { retainTexture(id: string): void; releaseTexture(id: string): void },
    held: Map<string, string[]>,
    nodeId: string,
    ids?: readonly string[],
): void {
    const prev = held.get(nodeId)
    if (ids && ids.length > 0) {
        for (const id of ids) gpu.retainTexture(id)
        held.set(nodeId, [...ids])
    } else {
        held.delete(nodeId)
    }
    if (prev) for (const id of prev) gpu.releaseTexture(id)
}

/**
 * React hook for using the processing pipeline.
 * Provides reactive state updates and convenient methods.
 */
export function usePipeline(options: UsePipelineOptions = {}): UsePipelineResult {
    const { autoExecute = true, debounceMs = 100, sliceBudgetMs, readAsset, locateAsset, resolveAssetPath } = options

    // Create engine once.
    const engineRef = useRef<NativePipelineEngine | null>(null)
    if (!engineRef.current) {
        const resolver: NodeResolver = {
            getDefinition: (type) => getNodeRegistry().get(type),
        }
        engineRef.current = new NativePipelineEngine(
            { autoExecute, debounceMs, ...(sliceBudgetMs !== undefined ? { sliceBudgetMs } : {}) },
            resolver,
        )
    }
    const engine = engineRef.current

    // Live ref to the script-time-dependence query (read inside the playback
    // tick closure, which is memoized on [engine] and would otherwise capture
    // a stale callback).
    const scriptTimeDepRef = useRef(options.getScriptTimeDependentNodes)
    scriptTimeDepRef.current = options.getScriptTimeDependentNodes

    // State
    const [state] = useState<PipelineState>({
        nodeStates: new Map(),
        executingNodes: new Set(),
        errors: new Map(),
        status: "idle",
    })
    // Cache stats are read on-demand rather than tracked as state
    // to avoid extra re-renders on every pipeline state change
    const cacheStats = useMemo(() => ({
        get entries() { return engine.getCacheStats().entries },
        get size() { return engine.getCacheStats().size },
        get maxSize() { return engine.getCacheStats().maxSize },
        get hits() { return engine.getCacheStats().hits },
        get misses() { return engine.getCacheStats().misses },
    }), [engine])
    const [isPlaying, setIsPlaying] = useState(false)
    const isPlayingRef = useRef(false)
    const playStartRef = useRef<number>(0)
    const playOffsetRef = useRef<number>(0)
    const animTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)

    const [lastError, setLastError] = useState<PipelineError | null>(null)
    // The ref answers "has this node an error?" for every completed node
    // without a render; the state only changes when an entry does.
    const nodeErrorsRef = useRef<ReadonlyMap<string, string>>(new Map())
    const [nodeErrors, setNodeErrors] = useState(nodeErrorsRef.current)
    // Errors are kept only for the level on screen: a Subgraph's inside
    // reports a failure under the inner node's id but never its settle
    // (#874), so an entry kept for it would outlive the fix (#883). On the
    // root the Subgraph's own error stands for it.
    const levelIdsRef = useRef(new Set<string>())
    const publishNodeErrors = useCallback((next: ReadonlyMap<string, string>) => {
        nodeErrorsRef.current = next
        setNodeErrors(next)
    }, [])
    const clearNodeErrors = useCallback((keep: (nodeId: string) => boolean) => {
        const cur = nodeErrorsRef.current
        let next: Map<string, string> | null = null
        for (const id of cur.keys()) {
            if (keep(id)) continue
            next ??= new Map(cur)
            next.delete(id)
        }
        if (next) publishNodeErrors(next)
    }, [publishNodeErrors])
    const lastResultRef = useRef<NodeExecutionResult | null>(null)

    // Track texture map via ref to avoid unnecessary re-renders
    const textureMapRef = useRef<Map<string, string>>(new Map())
    // Track color output values per node per port
    const portColorMapRef = useRef<Map<string, Map<string, { r: number; g: number; b: number; a: number }>>>(new Map())
    // Track video composition outputs (serialized JSON) per node — pure data,
    // no retain/release: nothing GPU-side rides these.
    const videoOutputMapRef = useRef<Map<string, string>>(new Map())
    // Material channel sets (#587). Unlike the video descriptors above these
    // ARE texture ids, so they need a display-layer retain: each channel is its
    // own byte-budgeted cache entry, and an eviction between publish and the
    // user clicking Export left writeMaterialChannels calling exportTexture on
    // dead ids - a failed export reported as an I/O error on a material that is
    // visibly on screen.
    const materialChannelMapRef = useRef<Map<string, string>>(new Map())
    const materialChannelRetainsRef = useRef<Map<string, string[]>>(new Map())
    // A Mesh node's further slots' pictures and its slots' glows, retained the same way.
    const meshSlotMapRef = useRef<Map<string, string>>(new Map())
    const meshSlotRetainsRef = useRef<Map<string, string[]>>(new Map())
    const meshGlowMapRef = useRef<Map<string, string>>(new Map())
    const meshGlowRetainsRef = useRef<Map<string, string[]>>(new Map())
    // Mesh settle counts (PlaybackSnapshot.nodeOutputRevisions).
    const outputRevisionMapRef = useRef<Map<string, number>>(new Map())

    // Track playback display values via refs — flushed to subscribers on a throttled timer.
    // These do NOT live in React state to avoid re-rendering the entire App tree on every tick.
    const pendingTimeRef = useRef<number | null>(null)
    const pendingDrivenRef = useRef<Map<string, Record<string, number>> | null>(null)
    const currentTimeRef = useRef(0)

    // Throttle ALL playback flushes to a single ~30fps timer
    const playbackFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const playbackDirtyRef = useRef(false)
    const liveEditRef = useRef(false)

    // Track which textures are currently committed to subscribers,
    // so we can release the old ones when new textures are delivered
    const committedTexturesRef = useRef<Map<string, string>>(new Map())
    // Retains held on textures that have entered textureMapRef via nodeComplete
    // but haven't been committed to the store yet.  Taking the retain at
    // nodeComplete (instead of at flush) keeps the texture alive against
    // cache.invalidateNode() triggered by rapid param changes between executions
    // and the throttled 32ms flush — otherwise the cache releases the freshly
    // produced texture before the display layer has claimed it, and the native
    // ImageElement renders blank after re-validation.
    const pendingRetainsRef = useRef<Map<string, string>>(new Map())

    const retainChannelSet = useCallback((nodeId: string, ids?: readonly string[]) => {
        swapRetainedTextureSet(engine, materialChannelRetainsRef.current, nodeId, ids)
    }, [engine])
    /** Shows a Mesh node's textures by slot, its further slots' pictures and
     *  its slots' glows ([] for none); true when either changed. */
    const showMeshSlots = useCallback((nodeId: string, pictures: Array<string | undefined>, glows: Array<string | undefined>): boolean => {
        const show = (shown: Map<string, string>, held: Map<string, string[]>, ids: Array<string | undefined>): boolean => {
            const json = ids.length > 0 ? JSON.stringify(ids.map(id => id ?? null)) : undefined
            if (shown.get(nodeId) === json) return false
            if (json === undefined) shown.delete(nodeId)
            else shown.set(nodeId, json)
            swapRetainedTextureSet(engine, held, nodeId, ids.filter((id): id is string => !!id))
            return true
        }
        const picturesChanged = show(meshSlotMapRef.current, meshSlotRetainsRef.current, pictures)
        return show(meshGlowMapRef.current, meshGlowRetainsRef.current, glows) || picturesChanged
    }, [engine])

    // External playback store — components subscribe per-node to avoid cascade re-renders
    const playbackStoreRef = useRef<PlaybackStore | null>(null)
    if (!playbackStoreRef.current) {
        playbackStoreRef.current = new PlaybackStore()
        // Enable React batching so all per-node setState calls from store listeners
        // are processed in a single reconciler pass (LegacyRoot doesn't auto-batch
        // setState from setTimeout callbacks — each would be a separate ~0.75ms pass).
        playbackStoreRef.current.setBatchFn(flushSync)
        // During a drag, a subscriber with a native writer (a preview's
        // texture) skips its render; React hears once the drag ends (#1321).
        const liveStore = playbackStoreRef.current
        engine.onGestureChange((on) => liveStore.setGestureLive(on))
        // Imperative layer-filter runner for the live filter during a stroke:
        // lets usePainting refresh a filter mid-stroke via the store it already
        // holds (no engine prop threaded through NodeGraph).
        playbackStoreRef.current.setRunFilterGraph((g, t, w, h) => engine.runFilterGraph(g, t, w, h))
        playbackStoreRef.current.setRunRegion((...args) => engine.runRegion(...args))
        playbackStoreRef.current.setRunRegionProbed((...args) => engine.runRegionProbed(...args))
        playbackStoreRef.current.setFedLive((nodeId) => engine.fedFilterLiveVideo(nodeId))
        playbackStoreRef.current.setHistogramRequester(engine.histograms)
    }
    const playbackStore = playbackStoreRef.current

    const flushPlaybackState = useCallback(() => {
        // The timer has fired (or a caller cleared it): drop it first. A
        // flush schedules only while this is null, so a throw below that
        // left a fired timer's id here would stop every later flush, and
        // the board would never show another change (#901).
        playbackFlushTimerRef.current = null
        if (playbackDirtyRef.current) {
            playbackDirtyRef.current = false

            let snapshot = playbackStore.getSnapshot()
            if (pendingTimeRef.current !== null) {
                currentTimeRef.current = pendingTimeRef.current
                snapshot = { ...snapshot, currentTime: pendingTimeRef.current }
                pendingTimeRef.current = null
            }
            if (pendingDrivenRef.current !== null) {
                snapshot = { ...snapshot, drivenParamValues: pendingDrivenRef.current }
                pendingDrivenRef.current = null
            } else if (!isPlayingRef.current && engine.hasDrivenDisplaySources()) {
                // #465 K0: outside playback, refresh driven-param display
                // values from the settled cache so a wired param control
                // shows the value that actually drove the last execute
                // (playback ticks deliver these via pendingDrivenRef).
                // Gated on the graph actually having driven-display sources
                // (review M2) so plain graphs pay nothing per flush; skipped
                // when unchanged so steady-state flushes don't churn the
                // store.
                const driven = engine.getDrivenParamDisplayValues()
                if (!drivenMapsEqual(driven, snapshot.drivenParamValues)) {
                    snapshot = { ...snapshot, drivenParamValues: driven }
                }
            }

            // Retains are already held via pendingRetainsRef (taken at nodeComplete
            // to survive cache.invalidateNode between executions and flush).
            // We transfer ownership pending → committed here; no new retain needed.
            // Old committed entries get released after the store update so native
            // elements stop referencing them before the GPU texture is freed.
            const oldCommitted = committedTexturesRef.current
            const newTextures = new Map(textureMapRef.current)
            pendingRetainsRef.current.clear()
            // Share the same Map — safe because neither side mutates it after creation
            committedTexturesRef.current = newTextures
            const newPortColors = new Map(portColorMapRef.current)
            const newVideoOutputs = new Map(videoOutputMapRef.current)
            const newMaterialChannels = new Map(materialChannelMapRef.current)
            snapshot = {
                ...snapshot,
                nodeOutputTextures: newTextures,
                nodePortColors: newPortColors,
                nodeVideoOutputs: newVideoOutputs,
                nodeMaterialChannels: newMaterialChannels,
                nodeOutputRevisions: new Map(outputRevisionMapRef.current),
                nodeMeshSlotTextures: new Map(meshSlotMapRef.current),
                nodeMeshGlowTextures: new Map(meshGlowMapRef.current),
            }

            // Paused: the listeners, under flushSync. Playing: the native
            // bindings only, no React render (PlaybackStore).
            playbackStore.update(snapshot)

            // NOW release old textures — native elements no longer reference them
            for (const [nodeId, oldId] of oldCommitted) {
                const newId = newTextures.get(nodeId)
                if (newId !== oldId) {
                    engine.releaseTexture(oldId)
                }
            }
        }
        if (liveEditRef.current) {
            liveEditRef.current = false
            playbackStore.bumpLiveRevision()
            magerie.video.recomposeLive()
        }
    }, [engine, playbackStore])

    const schedulePlaybackFlush = useCallback(() => {
        playbackDirtyRef.current = true
        if (!playbackFlushTimerRef.current) {
            playbackFlushTimerRef.current = setTimeout(flushPlaybackState, 32)
        }
    }, [flushPlaybackState])

    // Non-playback texture flush (for param changes etc. when not playing)
    const scheduleTextureFlush = useCallback(() => {
        schedulePlaybackFlush()
    }, [schedulePlaybackFlush])

    // A filter fed a video (#1060) settled after an edit. Its descriptor names
    // the same video, so nothing above sees a change: the next flush redraws
    // the kept-frame previews and the paused players, once per settle burst.
    const noteLiveEdit = useCallback(() => {
        liveEditRef.current = true
        schedulePlaybackFlush()
    }, [schedulePlaybackFlush])

    // Subscribe to engine events
    useEffect(() => {
        const unsubState = engine.on<PipelineState>("stateChange", () => {
            // Pipeline state is available on-demand via engine.getState().
            // Skip React setState here to avoid expensive re-renders on every
            // execution cycle during rapid param changes.
            // Ensure pending playback updates get flushed.
            if (playbackDirtyRef.current && !playbackFlushTimerRef.current) {
                playbackFlushTimerRef.current = setTimeout(flushPlaybackState, 32)
            }
        })

        const unsubComplete = engine.on<NodeExecutionResult>(
            "nodeComplete",
            (result) => {
                lastResultRef.current = result
                if (nodeErrorsRef.current.has(result.nodeId)) clearNodeErrors(id => id !== result.nodeId)
                // Update texture ref and schedule throttled flush
                let foundTexture = false
                let foundVideo = false
                let foundMaterial = false
                let slotPictures: Array<string | undefined> = []
                let slotGlows: Array<string | undefined> = []
                let colorOutputs: Map<string, { r: number; g: number; b: number; a: number }> | null = null
                if (result.outputs) {
                    for (const portOutput of result.outputs) {
                        // Material outputs surface their default-lit preview
                        // texture (baked by Material / Material Blend at execute
                        // time using the same Lambert shader as Material Preview's
                        // default lighting) so the in-body NodePreview matches
                        // what Material Preview would show. Falls back to the raw
                        // albedo when the preview wasn't baked (CPU-only inputs,
                        // shader failure).
                        let previewTextureId: string | undefined
                        if (portOutput.output.type === "image") {
                            // A data field's own picture reads badly: its preview, when it carries one.
                            const preview = portOutput.output.preview
                            if (preview?.isGPU) previewTextureId = preview.textureId
                            else if (portOutput.output.handle.isGPU) previewTextureId = portOutput.output.handle.textureId
                        } else if (portOutput.output.type === "material") {
                            const preview = portOutput.output.preview
                            if (preview?.isGPU) previewTextureId = preview.textureId
                            else if (portOutput.output.albedo.isGPU) previewTextureId = portOutput.output.albedo.textureId
                        } else if (portOutput.output.type === "mesh") {
                            // A mesh that carries a material: its albedo, for
                            // the Mesh node's own preview to draw on the surface.
                            const albedo = portOutput.output.material?.albedo
                            if (albedo?.isGPU) previewTextureId = albedo.textureId
                            // Each further slot's picture, and each slot's glow.
                            slotPictures = slotTextureIds(portOutput.output.slotAlbedos)
                            slotGlows = slotTextureIds(meshPictures(portOutput.output).glows)
                            // A stroke repaints the albedo in place, same id:
                            // the count tells its drawings to draw again.
                            outputRevisionMapRef.current.set(result.nodeId, (outputRevisionMapRef.current.get(result.nodeId) ?? 0) + 1)
                            scheduleTextureFlush()
                        }
                        if (previewTextureId && !foundTexture) {
                            const textureId = previewTextureId
                            foundTexture = true
                            if (textureMapRef.current.get(result.nodeId) !== textureId) {
                                // Take display-layer retain immediately so cache.invalidateNode
                                // (fired on the next param change) cannot free this texture
                                // before the throttled flush commits it to the store.
                                engine.retainTexture(textureId)
                                const prevPending = pendingRetainsRef.current.get(result.nodeId)
                                if (prevPending !== undefined) {
                                    // Previous pending retain is being replaced before it was
                                    // committed — release it (never made it to native).
                                    engine.releaseTexture(prevPending)
                                }
                                pendingRetainsRef.current.set(result.nodeId, textureId)
                                textureMapRef.current.set(result.nodeId, textureId)
                                scheduleTextureFlush()
                            }
                        }
                        // Collect color outputs for port swatch rendering
                        if (portOutput.output.type === "color") {
                            if (!colorOutputs) colorOutputs = new Map()
                            const { r, g, b, a } = portOutput.output
                            colorOutputs.set(portOutput.portId, { r, g, b, a })
                        }
                        // Number outputs can feed param-driving wires
                        // (#465 K0): schedule a flush so the driven-value
                        // display refreshes even when no texture changed in
                        // this settle (e.g. a number node driving a param on
                        // a node whose output didn't re-execute yet). Gated
                        // on the graph actually having aligned wires (review
                        // M3) so number/math-heavy graphs that drive nothing
                        // keep their old flush cadence.
                        if (portOutput.output.type === "number" && engine.hasAlignedParamWires()) {
                            scheduleTextureFlush()
                        }
                        // Video composition descriptors (pure JSON) ride the
                        // same throttled flush; string-compared so consumers
                        // only react to real composition changes.
                        // Material channel sets (#587): the texture ids of every
                        // channel the bundle carries, so a consumer that needs
                        // the SET (multi-channel export) can reach past the
                        // single preview texture nodeOutputTextures holds.
                        if (portOutput.output.type === "material") {
                            foundMaterial = true
                            const m = portOutput.output
                            const ids: Record<string, string> = {}
                            for (const [k, h] of [
                                ["albedo", m.albedo], ["normal", m.normal],
                                ["roughness", m.roughness], ["metallic", m.metallic],
                                ["height", m.height], ["ao", m.ao],
                                ["emissive", m.emissive], ["opacity", m.opacity],
                            ] as const) {
                                if (h?.isGPU && h.textureId) ids[k] = h.textureId
                            }
                            const json = JSON.stringify(ids)
                            if (materialChannelMapRef.current.get(result.nodeId) !== json) {
                                materialChannelMapRef.current.set(result.nodeId, json)
                                retainChannelSet(result.nodeId, Object.values(ids))
                                scheduleTextureFlush()
                            }
                        }
                        if (portOutput.output.type === "video") {
                            foundVideo = true
                            // A filter fed a video (#1060) settled: same video,
                            // maybe a new picture. A cache hit too (#1070):
                            // only a node a pass dirtied settles, and one back
                            // at an earlier value draws that value's picture.
                            // Back at its rendered value it plays the render,
                            // no live step, but its preview still runs one.
                            if (portOutput.output.descriptor.filters?.length || engine.fedFilterLiveVideo(result.nodeId)) noteLiveEdit()
                            const json = JSON.stringify(portOutput.output.descriptor)
                            if (videoOutputMapRef.current.get(result.nodeId) !== json) {
                                videoOutputMapRef.current.set(result.nodeId, json)
                                scheduleTextureFlush()
                            }
                        }
                    }
                }
                if (!foundVideo && videoOutputMapRef.current.has(result.nodeId)) {
                    videoOutputMapRef.current.delete(result.nodeId)
                    scheduleTextureFlush()
                }
                if (showMeshSlots(result.nodeId, slotPictures, slotGlows)) scheduleTextureFlush()
                if (!foundMaterial && materialChannelMapRef.current.has(result.nodeId)) {
                    materialChannelMapRef.current.delete(result.nodeId)
                    retainChannelSet(result.nodeId)
                    scheduleTextureFlush()
                }
                // Update color outputs map
                if (colorOutputs) {
                    portColorMapRef.current.set(result.nodeId, colorOutputs)
                    scheduleTextureFlush()
                } else if (portColorMapRef.current.has(result.nodeId)) {
                    portColorMapRef.current.delete(result.nodeId)
                    scheduleTextureFlush()
                }
                // Clear texture when node no longer produces an image output
                // (e.g., upstream connection removed, node returns empty/error)
                if (!foundTexture && textureMapRef.current.has(result.nodeId)) {
                    const prevPending = pendingRetainsRef.current.get(result.nodeId)
                    if (prevPending !== undefined) {
                        engine.releaseTexture(prevPending)
                        pendingRetainsRef.current.delete(result.nodeId)
                    }
                    textureMapRef.current.delete(result.nodeId)
                    scheduleTextureFlush()
                }
            }
        )

        const unsubHistogram = engine.on<string>("inputHistogram", (nodeId) => playbackStore.noteInputHistogram(nodeId))

        const unsubError = engine.on<PipelineError>("error", (error) => {
            setLastError(error)
            const { nodeId, message } = error
            if (nodeId && levelIdsRef.current.has(nodeId) && nodeErrorsRef.current.get(nodeId) !== message) {
                publishNodeErrors(new Map(nodeErrorsRef.current).set(nodeId, message))
            }
        })

        return () => {
            unsubState()
            unsubComplete()
            unsubHistogram()
            unsubError()
            if (playbackFlushTimerRef.current) {
                clearTimeout(playbackFlushTimerRef.current)
                playbackFlushTimerRef.current = null
            }
            // Release all committed textures (display-layer retain refs)
            for (const [, texId] of committedTexturesRef.current) {
                engine.releaseTexture(texId)
            }
            committedTexturesRef.current = new Map()
            // Release any pending retains that never made it to a commit
            for (const [, texId] of pendingRetainsRef.current) {
                engine.releaseTexture(texId)
            }
            pendingRetainsRef.current.clear()
            // Release the material channel retains (#587).
            for (const [, ids] of materialChannelRetainsRef.current) {
                for (const id of ids) engine.releaseTexture(id)
            }
            materialChannelRetainsRef.current.clear()
            for (const held of [meshSlotRetainsRef.current, meshGlowRetainsRef.current]) {
                for (const [, ids] of held) for (const id of ids) engine.releaseTexture(id)
                held.clear()
            }
        }
    }, [engine, flushPlaybackState, scheduleTextureFlush, noteLiveEdit, retainChannelSet, showMeshSlots, clearNodeErrors, publishNodeErrors])

    // Update config when options change
    useEffect(() => {
        engine.setAutoExecute(autoExecute)
        engine.setDebounceMs(debounceMs)
    }, [engine, autoExecute, debounceMs])

    // Set asset reader
    useEffect(() => {
        if (readAsset) {
            engine.setAssetReader(readAsset)
        }
    }, [engine, readAsset])

    useEffect(() => {
        if (locateAsset) engine.setAssetLocator(locateAsset)
    }, [engine, locateAsset])

    // Set asset-path resolver
    useEffect(() => {
        if (resolveAssetPath) {
            engine.setAssetPathResolver(resolveAssetPath)
        }
    }, [engine, resolveAssetPath])

    // Methods
    const setGraph = useCallback(
        (nodes: ExecutableNode[], connections: Connection[], opts?: SetGraphOptions) => {
            engine.setGraph(nodes, connections, opts)
            notifyGraphNodes(nodes.map(n => n.id), engine)
            // Drop display-layer state for nodes that no longer exist; otherwise the
            // pending/committed retains for removed nodes leak until unmount (the
            // engine's cache-side retain is released by tombstoning, but the display
            // layer has its own refcount).
            const newNodeIds = new Set(nodes.map(n => n.id))
            levelIdsRef.current = newNodeIds
            let changed = false
            for (const nodeId of textureMapRef.current.keys()) {
                if (newNodeIds.has(nodeId)) continue
                const prevPending = pendingRetainsRef.current.get(nodeId)
                if (prevPending !== undefined) {
                    engine.releaseTexture(prevPending)
                    pendingRetainsRef.current.delete(nodeId)
                }
                textureMapRef.current.delete(nodeId)
                changed = true
            }
            for (const nodeId of outputRevisionMapRef.current.keys()) {
                if (!newNodeIds.has(nodeId)) outputRevisionMapRef.current.delete(nodeId)
            }
            for (const nodeId of portColorMapRef.current.keys()) {
                if (newNodeIds.has(nodeId)) continue
                portColorMapRef.current.delete(nodeId)
                changed = true
            }
            if (changed) scheduleTextureFlush()
            // A node that failed and is still here keeps its error until it
            // runs again; the engine's own record covers a level coming back,
            // whose errors arrived while another level was on screen.
            clearNodeErrors(id => newNodeIds.has(id))
            let seeded: Map<string, string> | null = null
            for (const [id, message] of engine.getState().errors) {
                if (!newNodeIds.has(id) || nodeErrorsRef.current.get(id) === message) continue
                seeded ??= new Map(nodeErrorsRef.current)
                seeded.set(id, message)
            }
            if (seeded) publishNodeErrors(seeded)
        },
        [engine, scheduleTextureFlush, clearNodeErrors, publishNodeErrors]
    )

    // Re-sync driven values to the settled cache while paused, so manual
    // edits aren't masked by stale playback values. This must SYNC, not
    // clear: a blind clear only gets repopulated by the next flush's paused
    // refresh, and a final gesture commit whose value matches the last
    // interim produces cache hits with no flush: the wired controls then
    // snapped back to the raw params (crop Size -> Number Vec2 report).
    // A wire change needs it too: a wire into a node that cannot run yet
    // (a Blur with no picture in, #1353) completes no number output, so no
    // flush would ever tell the slider what now drives it.
    const syncDrivenDisplay = useCallback(() => {
        if (isPlayingRef.current) return
        const snapshot = playbackStore.getSnapshot()
        const driven = engine.hasDrivenDisplaySources()
            ? engine.getDrivenParamDisplayValues()
            : new Map<string, Record<string, number>>()
        if (!drivenMapsEqual(driven, snapshot.drivenParamValues)) {
            playbackStore.update({
                ...snapshot,
                drivenParamValues: driven,
            })
        }
    }, [engine, playbackStore])

    const updateNodeParams = useCallback(
        <T extends NodeType>(nodeId: string, params: Partial<NodeParamsMap[T]>) => {
            engine.updateNodeParams(nodeId, params)
            syncDrivenDisplay()
        },
        [engine, syncDrivenDisplay]
    )

    const execute = useCallback(
        async (force?: boolean) => {
            setLastError(null)
            await engine.execute({ force })
        },
        [engine]
    )

    const cancel = useCallback(() => {
        engine.cancel()
    }, [engine])

    const getNodeOutput = useCallback(
        (nodeId: string, portId: string) => {
            return engine.getNodeOutput(nodeId, portId)
        },
        [engine]
    )

    const addNode = useCallback(
        (node: ExecutableNode) => {
            engine.addNode(node)
            levelIdsRef.current.add(node.id)
            notifyGraphNodes([node.id], engine)
        },
        [engine]
    )

    const removeNode = useCallback(
        (nodeId: string) => {
            engine.removeNode(nodeId)
            levelIdsRef.current.delete(nodeId)
            clearNodeErrors(id => id !== nodeId)
            // Release any pending retain for this node — flush drops pendingRetainsRef
            // without releasing, so a pending entry for a removed node would leak.
            const prevPending = pendingRetainsRef.current.get(nodeId)
            if (prevPending !== undefined) {
                engine.releaseTexture(prevPending)
                pendingRetainsRef.current.delete(nodeId)
            }
            retainChannelSet(nodeId)
            showMeshSlots(nodeId, [], [])
            outputRevisionMapRef.current.delete(nodeId)
            // Clean up display-layer refs for the deleted node
            if (textureMapRef.current.delete(nodeId) || portColorMapRef.current.delete(nodeId) ||
                materialChannelMapRef.current.delete(nodeId)) {
                scheduleTextureFlush()
            }
        },
        [engine, scheduleTextureFlush, retainChannelSet, showMeshSlots, clearNodeErrors]
    )

    // Wires come in batches: a paste or a drop adds its wires one by one in
    // one pass, and each re-sync walks every wire on the board. So a wire
    // change queues one re-sync for after the pass instead of running it per
    // wire. A param edit stays immediate: a slider drag needs it this frame.
    const wireSyncQueuedRef = useRef(false)
    const syncDrivenDisplayAfterWires = useCallback(() => {
        if (wireSyncQueuedRef.current) return
        wireSyncQueuedRef.current = true
        void Promise.resolve().then(() => {
            wireSyncQueuedRef.current = false
            syncDrivenDisplay()
        })
    }, [syncDrivenDisplay])

    const addConnection = useCallback(
        (connection: Connection) => {
            engine.addConnection(connection)
            syncDrivenDisplayAfterWires()
        },
        [engine, syncDrivenDisplayAfterWires]
    )

    const removeConnection = useCallback(
        (connectionId: string) => {
            engine.removeConnection(connectionId)
            syncDrivenDisplayAfterWires()
        },
        [engine, syncDrivenDisplayAfterWires]
    )

    const replaceConnection = useCallback(
        (removeConnectionId: string, newConnection: Connection) => {
            engine.replaceConnection(removeConnectionId, newConnection)
            syncDrivenDisplayAfterWires()
        },
        [engine, syncDrivenDisplayAfterWires]
    )

    const updateCacheConfig = useCallback((config: Partial<{ maxSize: number; maxEntries: number }>) => {
        engine.updateCacheConfig(config)
    }, [engine])

    const clearCache = useCallback(() => {
        engine.clearCache()
    }, [engine])

    const dispose = useCallback(() => {
        engine.dispose()
    }, [engine])

    const setNodeInstanceState = useCallback(
        (nodeId: string, key: string, value: unknown) => {
            engine.setNodeInstanceState(nodeId, key, value)
        },
        [engine]
    )

    const getNodeInstanceState = useCallback(
        <T,>(nodeId: string, key: string): T | undefined => {
            return engine.getNodeInstanceState<T>(nodeId, key)
        },
        [engine]
    )

    const getNodeInstanceStateKeys = useCallback(
        (nodeId: string): string[] => {
            return engine.getNodeInstanceStateKeys(nodeId)
        },
        [engine]
    )

    const purgeRemovedInstanceStates = useCallback(() => {
        engine.purgeRemovedInstanceStates()
    }, [engine])

    const play = useCallback(() => {
        if (animTimerRef.current) return
        playStartRef.current = boardNow()
        playOffsetRef.current = currentTimeRef.current
        isPlayingRef.current = true
        setIsPlaying(true)
        engine.setIsPlaying(true)
        playbackStore.setPlaying(true)

        const tick = async () => {
            const elapsed = (boardNow() - playStartRef.current) / 1000
            const t = playOffsetRef.current + elapsed
            pendingTimeRef.current = t
            currentTimeRef.current = t
            engine.setTime(t)
            engine.invalidateTimeNodes()
            await engine.execute()
            // Refresh the dynamically time-dependent script set: a JavaScript
            // node may have armed an onFrame during this execute, so the next
            // tick needs to know to re-run it. (Nodes that stopped having an
            // onFrame drop out and stop ticking.)
            engine.setScriptTimeDependentNodes(scriptTimeDepRef.current?.() ?? [])
            pendingDrivenRef.current = engine.getTimeDrivenValues()
            schedulePlaybackFlush()

            // Schedule next tick after current one completes.
            // Use 32ms interval (~30fps pipeline rate) to leave headroom
            // for the native render loop (layout, draw, Metal submit).
            if (animTimerRef.current !== null) {
                animTimerRef.current = setTimeout(tick, 32)
            }
        }
        animTimerRef.current = setTimeout(tick, 16)
    }, [engine])

    const pause = useCallback(() => {
        if (animTimerRef.current) {
            clearTimeout(animTimerRef.current)
            animTimerRef.current = null
        }
        // Flush any pending texture/time updates BEFORE cancelling the timer.
        // Without this, textures from connection changes during playback are
        // lost: the timer that would have committed textureMapRef to the store
        // is cancelled, and the stale store snapshot gets committed instead.
        if (playbackFlushTimerRef.current) {
            clearTimeout(playbackFlushTimerRef.current)
            playbackFlushTimerRef.current = null
        }
        flushPlaybackState()
        isPlayingRef.current = false
        setIsPlaying(false)
        engine.setIsPlaying(false)
        // Switch store to React mode BEFORE update so listeners fire and sync state
        playbackStore.setPlaying(false)
        // Flush final values to subscribers, preserving driven values so
        // the display freezes at the last playback position instead of reverting
        pendingTimeRef.current = null
        pendingDrivenRef.current = null
        playbackDirtyRef.current = false
        playbackStore.update({
            ...playbackStore.getSnapshot(),
            currentTime: currentTimeRef.current,
        })
        // Don't re-execute on pause: the cached outputs from the last playback
        // frame remain valid, so textures and driven values freeze at the paused
        // position. Re-executing with isPlaying=false would cause the time node
        // to output params.value (0), reverting ALL downstream textures.
        // The next user interaction (param change, play, reset) will trigger
        // re-execution naturally with the correct context.
    }, [engine, playbackStore, flushPlaybackState])

    const resetTime = useCallback(() => {
        // Stop the animation loop without triggering pause()'s execute
        if (animTimerRef.current) {
            clearTimeout(animTimerRef.current)
            animTimerRef.current = null
        }
        // Flush pending texture updates before cancelling the timer (same
        // reason as in pause — see comment there).
        if (playbackFlushTimerRef.current) {
            clearTimeout(playbackFlushTimerRef.current)
            playbackFlushTimerRef.current = null
        }
        flushPlaybackState()
        isPlayingRef.current = false
        setIsPlaying(false)
        engine.setIsPlaying(false)
        playbackStore.setPlaying(false)
        // Reset time and flush
        currentTimeRef.current = 0
        pendingTimeRef.current = null
        pendingDrivenRef.current = null
        playbackDirtyRef.current = false
        playbackStore.update({
            ...playbackStore.getSnapshot(),
            currentTime: 0,
            drivenParamValues: new Map(),
        })
        engine.setTime(0)
        engine.invalidateTimeNodes()
        engine.execute()
    }, [engine, playbackStore, flushPlaybackState])

    const setManualTime = useCallback((t: number) => {
        if (isPlayingRef.current) return  // Only allow scrubbing when paused
        currentTimeRef.current = t
        playbackStore.update({
            ...playbackStore.getSnapshot(),
            currentTime: t,
        })
        engine.setTime(t)
        engine.invalidateTimeNodes()
        engine.execute()
    }, [engine, playbackStore])

    const seekTime = useCallback(async (t: number): Promise<void> => {
        if (isPlayingRef.current) return  // transport seeks apply to a paused clock
        currentTimeRef.current = t
        engine.setTime(t)
        // Raise the playing SIGNAL for this one execute so Time nodes read
        // context.time instead of params.value (their paused behavior). The
        // timer stays off — this is a frozen-clock execute, exactly what the
        // video render does per frame (useVideoRender #422 P1).
        engine.setIsPlaying(true)
        engine.invalidateTimeNodes()
        try {
            await engine.execute()
        } finally {
            // Capture driven values while the signal is still up
            // (getTimeDrivenValues returns empty when not playing), then
            // restore the paused signal WITHOUT re-executing — pause()'s
            // freeze rationale: the cached outputs at t stay displayed.
            const driven = engine.getTimeDrivenValues()
            engine.setIsPlaying(false)
            playbackStore.update({
                ...playbackStore.getSnapshot(),
                currentTime: t,
                drivenParamValues: driven,
            })
        }
    }, [engine, playbackStore])

    // Soft pause/resume: stop/start the animation timer without changing isPlaying.
    // Used during painting to prevent flicker while keeping Time nodes aware
    // that playback is active (so they read context.time, not params.value).
    const suspendTick = useCallback(() => {
        if (animTimerRef.current !== null) {
            clearTimeout(animTimerRef.current)
            animTimerRef.current = null
        }
    }, [])

    const resumeTick = useCallback(() => {
        if (!isPlayingRef.current || animTimerRef.current !== null) return
        // Resume from current time position
        const resumeOffset = currentTimeRef.current
        playStartRef.current = boardNow()
        const tick = async () => {
            const t = (boardNow() - playStartRef.current) / 1000 + resumeOffset
            currentTimeRef.current = t
            pendingTimeRef.current = t
            engine.setTime(t)
            engine.invalidateTimeNodes()
            try { await engine.execute() } catch (e) { if (e) console.warn("[Playback] tick error:", e) }
            const driven = engine.getTimeDrivenValues()
            pendingDrivenRef.current = driven.size > 0 ? driven : null
            schedulePlaybackFlush()
            if (animTimerRef.current !== null) {
                animTimerRef.current = setTimeout(tick, 32)
            }
        }
        animTimerRef.current = setTimeout(tick, 16)
    }, [engine, schedulePlaybackFlush])

    // Cleanup animation timer on unmount
    useEffect(() => {
        return () => {
            if (animTimerRef.current) {
                clearTimeout(animTimerRef.current)
                animTimerRef.current = null
            }
        }
    }, [])

    // Stable subscription function for playback-hot values.
    // Delegates to the PlaybackStore — kept for backward compatibility.
    const subscribePlayback = useCallback((cb: (snapshot: PlaybackSnapshot) => void) => {
        // Deliver current snapshot immediately so the subscriber renders correctly
        cb(playbackStore.getSnapshot())
        return playbackStore.subscribe(() => {
            cb(playbackStore.getSnapshot())
        })
    }, [playbackStore])

    // The hook made the engine, so it ends it (#1098): its native handle,
    // cached outputs and retry waits go with the component. Declared last,
    // so the cleanups above (texture releases through the engine) run first.
    // A JS reload runs no unmount; the runtime teardown frees it there (#1092).
    useEffect(() => () => engine.dispose(), [engine])

    return {
        state,
        setGraph,
        updateNodeParams,
        addNode,
        removeNode,
        addConnection,
        removeConnection,
        replaceConnection,
        execute,
        cancel,
        getNodeOutput,
        cacheStats,
        lastError,
        nodeErrors,
        lastResult: lastResultRef.current,
        updateCacheConfig,
        clearCache,
        dispose,
        isPlaying,
        play,
        pause,
        resetTime,
        setManualTime,
        seekTime,
        subscribePlayback,
        playbackStore,
        setNodeInstanceState,
        getNodeInstanceState,
        getNodeInstanceStateKeys,
        purgeRemovedInstanceStates,
        engine,
        suspendTick,
        resumeTick,
    }
}

/**
 * Hook to subscribe to playback-hot values from a usePipeline instance.
 * This creates its own React state so only the subscribing component
 * re-renders on playback ticks — not the entire App tree.
 */
export function usePlaybackDisplay(
    subscribePlayback: (cb: (snapshot: PlaybackSnapshot) => void) => () => void
): PlaybackSnapshot {
    const [snapshot, setSnapshot] = useState<PlaybackSnapshot>({
        currentTime: 0,
        drivenParamValues: new Map(),
        nodeOutputTextures: new Map(),
        nodePortColors: new Map(),
        nodeVideoOutputs: new Map(),
        nodeMaterialChannels: new Map(),
        nodeOutputRevisions: new Map(),
        nodeMeshSlotTextures: new Map(),
        nodeMeshGlowTextures: new Map(),
    })

    useEffect(() => {
        return subscribePlayback(setSnapshot)
    }, [subscribePlayback])

    return snapshot
}
