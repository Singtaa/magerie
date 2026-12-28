// While playing, registered native bindings mutate native elements directly
// (setText, setTextureId), skipping ~5 ms of React re-rendering per tick. On
// stop, one listener pass syncs React state.

import { useState, useEffect, useMemo, useRef } from "react"
import type { ClipFitMode, ClipTransform, ProbedRegionRunner, RegionRunner, VideoCompositionDesc } from "../video"
import type { ChangePhase } from "../utils"
import type { PlaybackSnapshot, PortColor, VideoGizmoContext, VideoPickCallback, VideoPlayheadHandle, VideoSessionAction, VideoTransportHandle } from "./types"
import type { HistogramRequester } from "./nativePipelineHelpers"
import { createLiveListeners, useLiveValue, type LiveSubscribe, type LiveWriter } from "../live"

export type NativeBinding = (snapshot: PlaybackSnapshot) => void

/** The one place the snapshot's shape is spelled out: tests spread it, so a
 *  new field is a one-line edit. */
export function createEmptyPlaybackSnapshot(): PlaybackSnapshot {
    return {
        currentTime: 0,
        drivenParamValues: new Map(),
        nodeOutputTextures: new Map(),
        nodePortColors: new Map(),
        nodeVideoOutputs: new Map(),
        nodeMaterialChannels: new Map(),
        nodeOutputRevisions: new Map(),
        nodeMeshSlotTextures: new Map(),
        nodeMeshGlowTextures: new Map(),
    }
}

/** Playing: native bindings, zero React cost. Not playing: listeners
 *  (setState in per-node hooks), for initial render, scrubbing and pause. */
export class PlaybackStore {
    private snapshot: PlaybackSnapshot = createEmptyPlaybackSnapshot()
    // Live while a gesture is on (#1321): a subscriber with a native writer
    // skips its React render until the gesture ends.
    private listeners = createLiveListeners(() => this._batchFn)
    private nativeBindings = new Map<string, NativeBinding>()
    // A dedicated listener set: a monitor's 5 Hz status pings must not churn
    // the main listeners.
    private videoTransports = new Map<string, VideoTransportHandle>()
    // Every board video's live session by node (a Proxy's or a Video's
    // preview, a Monitor, a Render, a Timelapse), with its fps: Voice Notes
    // reads the frame shown. Apart from videoTransports, which MCP and the
    // Timeline take as Monitors.
    private videoSessions = new Map<string, { handle: VideoTransportHandle; fps: number; descriptor?: string }>()
    // Each play, pause and seek a session is told, as it is told (Voice Notes' track).
    private videoActionListeners = new Set<(e: VideoSessionAction) => void>()
    private videoTransportListeners = new Set<() => void>()
    private _batchFn: ((fn: () => void) => void) | null = null
    private _playing = false
    // Wired by usePipeline: lets the stroke loop refresh a layer's filter
    // mid-stroke without threading the engine through the tree (usePainting
    // already has the store).
    private _runFilterGraph: ((childGraphId: string, inputTextureId: string, width: number, height: number) => string | undefined) | null = null
    // #1060: a filter fed a video previews one kept frame through its region
    // (useFedFilterFrame). The revision counts that filter's settles: its
    // video's descriptor stays the same through an edit, the picture doesn't.
    // A fed filter's live video, which its preview shows whatever render
    // plays (#1060): read through when the node's output changes.
    private _fedLive: ((nodeId: string) => VideoCompositionDesc | undefined) | null = null
    private _runRegion: RegionRunner | null = null
    private _runRegionProbed: ProbedRegionRunner | null = null
    private _liveRevision = 0
    private liveRevisionListeners = new Set<() => void>()
    // What enters a fed filter's input readout (its histogram), probed from
    // its preview's run. The store owns each texture.
    private fedInputs = new Map<string, string>()
    private fedInputListeners = new Set<() => void>()
    // The input histograms the readouts show land a frame or so after their
    // texture (#1308): an engine node's in its instance state ("histogram"),
    // a fed filter's here, from its fed input. A version per node tells a
    // readout to re-read; the bins it shows stay until the next land.
    private _histograms: HistogramRequester | null = null
    private fedHistograms = new Map<string, number[]>()
    private histogramVersions = new Map<string, number>()
    private histogramListeners = new Set<() => void>()
    private histogramsChanged = false
    private unsubDelivered: (() => void) | null = null

    getSnapshot(): PlaybackSnapshot {
        return this.snapshot
    }

    get isPlaying(): boolean {
        return this._playing
    }

    /** Leaving playback fires the listeners to sync React. */
    setPlaying(playing: boolean): void {
        const wasPlaying = this._playing
        this._playing = playing
        if (wasPlaying && !playing) {
            this.notifyListeners()
        }
    }

    setBatchFn(fn: (work: () => void) => void): void {
        this._batchFn = fn
    }

    setRunFilterGraph(
        fn: ((childGraphId: string, inputTextureId: string, width: number, height: number) => string | undefined) | null,
    ): void {
        this._runFilterGraph = fn
    }

    /** The filtered texture is retained for the caller. */
    runFilterGraph(childGraphId: string, inputTextureId: string, width: number, height: number): string | undefined {
        return this._runFilterGraph?.(childGraphId, inputTextureId, width, height)
    }

    setFedLive(fn: ((nodeId: string) => VideoCompositionDesc | undefined) | null): void {
        this._fedLive = fn
    }

    /** A fed filter's live video as JSON; undefined for any other node. */
    fedLiveVideo(nodeId: string): string | undefined {
        const live = this._fedLive?.(nodeId)
        return live ? JSON.stringify(live) : undefined
    }

    setRunRegion(fn: RegionRunner | null): void {
        this._runRegion = fn
    }

    /** One frame of a board region; the output is retained for the caller. */
    runRegion(...args: Parameters<RegionRunner>): string | undefined {
        return this._runRegion?.(...args)
    }

    setRunRegionProbed(fn: ProbedRegionRunner | null): void {
        this._runRegionProbed = fn
    }

    /** runRegion, with what entered each probed input; every texture is
     *  retained for the caller. */
    runRegionProbed(...args: Parameters<ProbedRegionRunner>): ReturnType<ProbedRegionRunner> {
        return this._runRegionProbed?.(...args) ?? null
    }

    /** The input a fed filter's readout shows, or undefined. Borrowed: the
     *  store releases it when the next replaces it. */
    getFedInput(nodeId: string): string | undefined {
        return this.fedInputs.get(nodeId)
    }

    /** Takes ownership of `textureId`, releasing the one it replaces. */
    setFedInput(nodeId: string, textureId: string | undefined): void {
        const prev = this.fedInputs.get(nodeId)
        if (prev === textureId) {
            if (textureId) magerie.gpu?.releaseTexture(textureId)
            return
        }
        if (textureId) this.fedInputs.set(nodeId, textureId)
        else this.fedInputs.delete(nodeId)
        for (const l of this.fedInputListeners) l()
        this.requestFedHistogram(nodeId, textureId)
        if (prev) magerie.gpu?.releaseTexture(prev)
    }

    setHistogramRequester(requester: HistogramRequester | null): void {
        this.unsubDelivered?.()
        this.unsubDelivered = null
        this._histograms = requester
        // A frame's landings tell the readouts once, after the last of them.
        if (requester) this.unsubDelivered = requester.onDelivered(() => this.flushInputHistograms())
    }

    /** A fed filter's input bins, once they have landed. */
    getFedHistogram(nodeId: string): number[] | undefined {
        return this.fedHistograms.get(nodeId)
    }

    /** Bumped whenever the node's input bins land or clear. */
    getInputHistogramVersion(nodeId: string): number {
        return this.histogramVersions.get(nodeId) ?? 0
    }

    /** The engine's bins for the node changed (its "inputHistogram" event).
     *  During a frame's delivery the readouts hear once, at its end. */
    noteInputHistogram(nodeId: string): void {
        this.histogramVersions.set(nodeId, this.getInputHistogramVersion(nodeId) + 1)
        this.histogramsChanged = true
        if (!this._histograms?.delivering) this.flushInputHistograms()
    }

    private flushInputHistograms(): void {
        if (!this.histogramsChanged) return
        this.histogramsChanged = false
        const notify = () => { for (const l of this.histogramListeners) l() }
        if (this._batchFn) this._batchFn(notify)
        else notify()
    }

    subscribeInputHistograms(listener: () => void): () => void {
        this.histogramListeners.add(listener)
        return () => { this.histogramListeners.delete(listener) }
    }

    private requestFedHistogram(nodeId: string, textureId: string | undefined): void {
        const key = `fed:${nodeId}`
        if (!textureId) {
            this._histograms?.cancel(key)
            if (this.fedHistograms.delete(nodeId)) this.noteInputHistogram(nodeId)
            return
        }
        this._histograms?.request(key, textureId, (bins) => {
            // Latest wins natively; a replaced input is not shown either way.
            if (this.fedInputs.get(nodeId) !== textureId) return
            if (bins) this.fedHistograms.set(nodeId, bins)
            else this.fedHistograms.delete(nodeId)
            this.noteInputHistogram(nodeId)
        })
    }

    subscribeFedInputs(listener: () => void): () => void {
        this.fedInputListeners.add(listener)
        return () => { this.fedInputListeners.delete(listener) }
    }

    get liveRevision(): number {
        return this._liveRevision
    }

    /** A filter fed a video settled: its region may draw differently. */
    bumpLiveRevision(): void {
        this._liveRevision++
        for (const l of this.liveRevisionListeners) l()
    }

    subscribeLiveRevision(listener: () => void): () => void {
        this.liveRevisionListeners.add(listener)
        return () => { this.liveRevisionListeners.delete(listener) }
    }

    registerNativeBinding(key: string, fn: NativeBinding): () => void {
        this.nativeBindings.set(key, fn)
        return () => { this.nativeBindings.delete(key) }
    }

    update(snapshot: PlaybackSnapshot): void {
        this.snapshot = snapshot

        if (this._playing) {
            for (const fn of this.nativeBindings.values()) {
                fn(snapshot)
            }
        } else {
            this.notifyListeners()
        }
    }

    /** `write`, when given, stands in for `listener` while a gesture is on
     *  (live/README.md): it writes the subscriber's own element and returns
     *  true, or false to take the React update now. */
    subscribe(listener: () => void, write?: LiveWriter): () => void {
        return this.listeners.subscribe(listener, write)
    }

    /** The pipeline's gesture flag (the fast lane holds it). Leaving it runs
     *  the React updates the writers stood in for, once. */
    setGestureLive(on: boolean): void {
        this.listeners.setLive(on)
    }

    private notifyListeners(): void {
        this.listeners.notify()
    }

    registerVideoTransport(nodeId: string, handle: VideoTransportHandle): () => void {
        this.videoTransports.set(nodeId, handle)
        return () => {
            if (this.videoTransports.get(nodeId) === handle) this.videoTransports.delete(nodeId)
        }
    }

    getVideoTransport(nodeId: string): VideoTransportHandle | undefined {
        return this.videoTransports.get(nodeId)
    }

    /** A node's live playback session, while it has one (useVideoPlaybackSession). */
    registerVideoSession(nodeId: string, handle: VideoTransportHandle, fps: number, descriptor?: string): () => void {
        const entry = { handle, fps, descriptor }
        this.videoSessions.set(nodeId, entry)
        return () => {
            if (this.videoSessions.get(nodeId) === entry) this.videoSessions.delete(nodeId)
        }
    }

    /** What a node's video shows now: its time (s), fps and frame number
     *  (from 0); null with no live session (a still poster). */
    videoPlaybackAt(nodeId: string): { time: number; duration: number; playing: boolean; fps: number; frame: number } | null {
        const entry = this.videoSessions.get(nodeId)
        const st = entry?.handle.getStatus()
        if (!entry || !st) return null
        return { time: st.time, duration: st.duration, playing: st.playing, fps: entry.fps, frame: entry.fps > 0 ? Math.floor(st.time * entry.fps + 1e-6) : 0 }
    }

    /** Every node with a live session now, and what it shows. */
    videoSessionsNow(): { node: string; time: number; duration: number; playing: boolean; fps: number }[] {
        const out: { node: string; time: number; duration: number; playing: boolean; fps: number }[] = []
        for (const node of this.videoSessions.keys()) {
            const at = this.videoPlaybackAt(node)
            if (at) out.push({ node, time: at.time, duration: at.duration, playing: at.playing, fps: at.fps })
        }
        return out
    }

    /** The clips a node's live session plays (its descriptor's tracks). */
    videoSessionClips(nodeId: string): { kind: "video" | "audio"; path: string; guid: string; start: number; duration: number; in: number; speed: number }[] {
        const json = this.videoSessions.get(nodeId)?.descriptor
        if (!json) return []
        try {
            const desc = JSON.parse(json) as { tracks?: { kind?: string; clips?: { kind?: string; sourceRef?: { path?: string; guid?: string }; timelineStart?: number; duration?: number; sourceIn?: number; speed?: number }[] }[] }
            return (desc.tracks ?? []).flatMap((t) => (t.clips ?? []).map((c) => ({
                kind: (c.kind ?? t.kind) === "audio" ? "audio" as const : "video" as const,
                path: c.sourceRef?.path ?? "", guid: c.sourceRef?.guid ?? "",
                start: c.timelineStart ?? 0, duration: c.duration ?? 0, in: c.sourceIn ?? 0, speed: c.speed ?? 1,
            })))
        } catch {
            return []
        }
    }

    /** A session was told to play, pause or seek (useVideoPlaybackSession). */
    noteVideoAction(e: VideoSessionAction): void {
        for (const l of [...this.videoActionListeners]) l(e)
    }

    subscribeVideoActions(listener: (e: VideoSessionAction) => void): () => void {
        this.videoActionListeners.add(listener)
        return () => { this.videoActionListeners.delete(listener) }
    }

    /** For the MCP transport fan-out. */
    getVideoTransportIds(): string[] {
        return [...this.videoTransports.keys()]
    }

    /** For leak assertions. */
    videoTransportCount(): number {
        return this.videoTransports.size
    }

    subscribeVideoTransport(cb: () => void): () => void {
        this.videoTransportListeners.add(cb)
        return () => { this.videoTransportListeners.delete(cb) }
    }

    publishVideoTransport(): void {
        for (const l of this.videoTransportListeners) l()
    }

    // Keyed by timeline node id: its playhead, as a filter it plays reads it.
    private videoPlayheads = new Map<string, VideoPlayheadHandle>()
    private videoPlayheadListeners = new Set<() => void>()

    registerVideoPlayhead(nodeId: string, handle: VideoPlayheadHandle): () => void {
        this.videoPlayheads.set(nodeId, handle)
        return () => {
            if (this.videoPlayheads.get(nodeId) === handle) this.videoPlayheads.delete(nodeId)
        }
    }

    getVideoPlayhead(nodeId: string): VideoPlayheadHandle | undefined {
        return this.videoPlayheads.get(nodeId)
    }

    subscribeVideoPlayheads(cb: () => void): () => void {
        this.videoPlayheadListeners.add(cb)
        return () => { this.videoPlayheadListeners.delete(cb) }
    }

    publishVideoPlayheads(): void {
        for (const l of this.videoPlayheadListeners) l()
    }

    // Keyed by monitor node id. Dedicated listeners, like the transports.
    private videoGizmoContexts = new Map<string, VideoGizmoContext>()
    private videoGizmoListeners = new Set<() => void>()

    /** null clears. */
    publishVideoGizmoContext(monitorNodeId: string, ctx: VideoGizmoContext | null): void {
        const prev = this.videoGizmoContexts.get(monitorNodeId)
        if (ctx) this.videoGizmoContexts.set(monitorNodeId, ctx)
        else this.videoGizmoContexts.delete(monitorNodeId)
        if (prev !== ctx) for (const l of this.videoGizmoListeners) l()
    }

    getVideoGizmoContext(monitorNodeId: string): VideoGizmoContext | undefined {
        return this.videoGizmoContexts.get(monitorNodeId)
    }

    /** For leak assertions. */
    videoGizmoContextCount(): number {
        return this.videoGizmoContexts.size
    }

    subscribeVideoGizmo(cb: () => void): () => void {
        this.videoGizmoListeners.add(cb)
        return () => { this.videoGizmoListeners.delete(cb) }
    }

    // One per downstream monitor, registered by the upstream timeline.
    private videoPickCallbacks = new Map<string, VideoPickCallback>()

    /** Last writer wins; the unregister clears only its own callback. */
    registerVideoPick(monitorNodeId: string, cb: VideoPickCallback): () => void {
        this.videoPickCallbacks.set(monitorNodeId, cb)
        return () => {
            if (this.videoPickCallbacks.get(monitorNodeId) === cb) this.videoPickCallbacks.delete(monitorNodeId)
        }
    }

    getVideoPick(monitorNodeId: string): VideoPickCallback | undefined {
        return this.videoPickCallbacks.get(monitorNodeId)
    }

    /** For leak assertions. */
    videoPickCount(): number {
        return this.videoPickCallbacks.size
    }
}

// The hooks below update only off playback (the listener path).

export function useNodeDrivenParams(
    store: PlaybackStore | undefined,
    nodeId: string
): Record<string, number> | undefined {
    const [value, setValue] = useState<Record<string, number> | undefined>(() =>
        store?.getSnapshot().drivenParamValues.get(nodeId)
    )
    const valueRef = useRef(value)

    useEffect(() => {
        if (!store) return
        const initial = store.getSnapshot().drivenParamValues.get(nodeId)
        if (initial !== valueRef.current) {
            valueRef.current = initial
            setValue(initial)
        }
        return store.subscribe(() => {
            const next = store.getSnapshot().drivenParamValues.get(nodeId)
            const prev = valueRef.current
            if (prev === next) return
            if (prev && next && shallowEqualRecord(prev, next)) return
            valueRef.current = next
            setValue(next)
        })
    }, [store, nodeId])

    return value
}

/** A node's video as a preview shows it: a fed filter's live video from its
 *  sources (#1060: a render serves playback only), else its output. Read
 *  again whenever the output changes, which a live change always moves. */
export function useNodeFedLiveVideo(store: PlaybackStore | undefined, nodeId: string): string | undefined {
    const output = useNodeVideoOutput(store, nodeId)
    return useMemo(() => (output === undefined ? undefined : store?.fedLiveVideo(nodeId) ?? output), [store, nodeId, output])
}

/** `write` (#1321): during a gesture it puts the new texture on the caller's
 *  own element instead of a React render, returning false when it cannot
 *  (live/README.md). The hook's value catches up when the gesture ends. */
export function useNodeOutputTexture(
    store: PlaybackStore | undefined,
    nodeId: string,
    write?: (textureId: string | undefined) => boolean,
): string | undefined {
    const subscribe = useMemo<LiveSubscribe | undefined>(() => store ? (listener, w) => store.subscribe(listener, w) : undefined, [store])
    return useLiveValue(subscribe, () => store?.getSnapshot().nodeOutputTextures.get(nodeId), write, nodeId)
}

/** A Mesh node's settle count (PlaybackSnapshot.nodeOutputRevisions): a
 *  drawing made from its output's textures redraws when it moves. */
/** A Mesh node's further slots' pictures (PlaybackSnapshot.nodeMeshSlotTextures),
 *  by slot: index 0 and a slot with none are undefined. */
export function useNodeMeshSlotTextures(store: PlaybackStore | undefined, nodeId: string): Array<string | undefined> {
    return useSlotTextures(store, nodeId, "nodeMeshSlotTextures")
}

/** The light a Mesh node's slots give off (PlaybackSnapshot.nodeMeshGlowTextures),
 *  by slot, slot 0's first. */
export function useNodeMeshGlowTextures(store: PlaybackStore | undefined, nodeId: string): Array<string | undefined> {
    return useSlotTextures(store, nodeId, "nodeMeshGlowTextures")
}

function useSlotTextures(store: PlaybackStore | undefined, nodeId: string, map: "nodeMeshSlotTextures" | "nodeMeshGlowTextures"): Array<string | undefined> {
    const read = () => store?.getSnapshot()[map].get(nodeId) ?? ""
    const [json, setJson] = useState(read)
    useEffect(() => {
        if (!store) return
        setJson(read())
        return store.subscribe(() => setJson(read()))
    // read stands for store and nodeId.
    }, [store, nodeId])
    return useMemo(() => meshSlotTextureList(json), [json])
}

/** nodeMeshSlotTextures' (or nodeMeshGlowTextures') JSON as a list by slot. */
export function meshSlotTextureList(json: string | undefined): Array<string | undefined> {
    if (!json) return []
    try {
        return (JSON.parse(json) as Array<string | null>).map(id => id ?? undefined)
    } catch {
        return []
    }
}

export function useNodeOutputRevision(store: PlaybackStore | undefined, nodeId: string): number {
    const read = () => store?.getSnapshot().nodeOutputRevisions.get(nodeId) ?? 0
    const [value, setValue] = useState(read)
    useEffect(() => {
        if (!store) return
        setValue(read())
        return store.subscribe(() => setValue(read()))
    // read stands for store and nodeId.
    }, [store, nodeId])
    return value
}

export function useNodeVideoOutput(
    store: PlaybackStore | undefined,
    nodeId: string
): string | undefined {
    const [value, setValue] = useState<string | undefined>(() =>
        store?.getSnapshot().nodeVideoOutputs.get(nodeId)
    )
    const valueRef = useRef(value)

    useEffect(() => {
        if (!store) return
        const initial = store.getSnapshot().nodeVideoOutputs.get(nodeId)
        if (initial !== valueRef.current) {
            valueRef.current = initial
            setValue(initial)
        }
        return store.subscribe(() => {
            const next = store.getSnapshot().nodeVideoOutputs.get(nodeId)
            if (next === valueRef.current) return
            valueRef.current = next
            setValue(next)
        })
    }, [store, nodeId])

    return value
}

/** The video outputs of `nodeIds` as one key that changes when any of them
 *  does, for a consumer that derives from several (a Timeline's sources). */
export function useNodeVideoOutputsKey(
    store: PlaybackStore | undefined,
    nodeIds: readonly string[]
): string {
    const idsKey = nodeIds.join("\u0000")
    const read = (): string => {
        if (!store) return ""
        const outputs = store.getSnapshot().nodeVideoOutputs
        return nodeIds.map(id => outputs.get(id) ?? "").join("\u0000")
    }
    const [value, setValue] = useState<string>(read)
    const valueRef = useRef(value)

    useEffect(() => {
        if (!store) return
        const sync = () => {
            const next = read()
            if (next === valueRef.current) return
            valueRef.current = next
            setValue(next)
        }
        sync()
        return store.subscribe(sync)
        // idsKey stands for nodeIds.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [store, idsKey])

    return value
}

/** The input a fed filter's readout shows (store.getFedInput), as a
 *  refresh key: read the texture through the store when it is used. */
export function useFedInput(store: PlaybackStore | undefined, nodeId: string): string | undefined {
    const [value, setValue] = useState<string | undefined>(() => store?.getFedInput(nodeId))
    useEffect(() => {
        if (!store) return
        const read = () => setValue(store.getFedInput(nodeId))
        read()
        return store.subscribeFedInputs(read)
    }, [store, nodeId])
    return value
}

/** The node's input-histogram version (store.getInputHistogramVersion): a
 *  refresh key for a readout of its bins. */
export function useInputHistogramVersion(store: PlaybackStore | undefined, nodeId: string): number {
    const [value, setValue] = useState(() => store?.getInputHistogramVersion(nodeId) ?? 0)
    useEffect(() => {
        if (!store) return
        const read = () => setValue(store.getInputHistogramVersion(nodeId))
        read()
        return store.subscribeInputHistograms(read)
    }, [store, nodeId])
    return value
}

/** Keyed by port id. Playback calls no listeners (PlaybackStore.update), so
 *  `write` puts a colour that changes while the board plays onto the caller's
 *  own swatch (#1502). The value catches up when playback stops. */
export function useNodePortColors(
    store: PlaybackStore | undefined,
    nodeId: string,
    write: (colors: Map<string, PortColor>) => void,
): Map<string, PortColor> | undefined {
    const [value, setValue] = useState<Map<string, PortColor> | undefined>(() =>
        store?.getSnapshot().nodePortColors.get(nodeId)
    )
    const valueRef = useRef(value)

    useEffect(() => {
        if (!store) return
        const initial = store.getSnapshot().nodePortColors.get(nodeId)
        if (initial !== valueRef.current) {
            valueRef.current = initial
            setValue(initial)
        }
        return store.subscribe(() => {
            const next = store.getSnapshot().nodePortColors.get(nodeId)
            if (next === valueRef.current) return
            valueRef.current = next
            setValue(next)
        })
    }, [store, nodeId])

    const writeRef = useRef(write)
    writeRef.current = write
    useEffect(() => {
        if (!store) return
        let written = store.getSnapshot().nodePortColors.get(nodeId)
        return store.registerNativeBinding(`port-colors-${nodeId}`, (snapshot) => {
            const next = snapshot.nodePortColors.get(nodeId)
            if (!next || next === written) return
            written = next
            if (valueRef.current) {
                writeRef.current(next)
            } else {
                // The first colour: no swatch exists yet to write.
                valueRef.current = next
                setValue(next)
            }
        })
    }, [store, nodeId])

    return value
}

export function usePlaybackTime(
    store: PlaybackStore | undefined
): number {
    const [value, setValue] = useState<number>(() =>
        store?.getSnapshot().currentTime ?? 0
    )
    const valueRef = useRef(value)

    useEffect(() => {
        if (!store) return
        const initial = store.getSnapshot().currentTime
        if (initial !== valueRef.current) {
            valueRef.current = initial
            setValue(initial)
        }
        return store.subscribe(() => {
            const next = store.getSnapshot().currentTime
            if (next === valueRef.current) return
            valueRef.current = next
            setValue(next)
        })
    }, [store])

    return value
}

function shallowEqualRecord(a: Record<string, number>, b: Record<string, number>): boolean {
    const keysA = Object.keys(a)
    const keysB = Object.keys(b)
    if (keysA.length !== keysB.length) return false
    for (const key of keysA) {
        if (a[key] !== b[key]) return false
    }
    return true
}
