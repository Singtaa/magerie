// The board preview of a filter fed a video (#1060, docs/filters-on-video-design.md
// § "How it lowers"): the frame at its source's position (video/fedPosition.ts),
// decoded once and kept, with the video's region steps run on it. An edit
// re-runs the steps on the kept frame (the store's live revision): GPU passes
// only, no decode, no readback.
// A two-stream source's matte applies after the steps, as in playback. A
// render serves playback only: the preview runs the live steps from the
// sources, below a render too (useNodeFedLiveVideo). A Flipbook's video
// names its selected frame (still): that frame over the paper is the kept
// frame, live and with no render. A still kept before its frame had pixels (a
// reopened document's frames land after the board mounts) is kept again when
// they land. A node with an input readout (a histogram) names the input it
// reads: the last step's run hands back what entered it, and the store keeps
// it for the readout (store.getFedInput).

import { useEffect, useMemo, useState } from "react"
import { fedFrameSource, frameStartTime, runRegionSteps, runRegionStepsProbed, videoRegionSteps } from "../../video"
import type { NativeRegionProbe } from "../../magerie"
import type { FedPosition, VideoCompositionDesc, VideoRegionRef, VideoStill } from "../../video"
import { getFlipbookFrameSource } from "../../image-array"
import { useNodeFedLiveVideo } from "../PlaybackStore"
import type { PlaybackStore } from "../PlaybackStore"

interface KeptFrame {
    textureId: string
    width: number
    height: number
    matteId?: string
    clipTime: number
}

type Decoded = { textureId: string; width: number; height: number } | null

/** Undefined while there is none: not fed a video, decoding, or a step that
 *  could not run (an unfiltered frame would pass for the filter's). `fed`:
 *  the node is a filter fed a video, and `position` the moment it shows (the
 *  board's slot facts). `readoutPort`: the input the node's readout shows,
 *  probed into the store on each run. */
export function useFedFilterFrame(store: PlaybackStore | undefined, nodeId: string, maxDim: number, fed: boolean,
    position: FedPosition = "", readoutPort?: string): string | undefined {
    const descJson = useNodeFedLiveVideo(store, nodeId)
    const desc = useMemo(() => {
        if (!descJson) return undefined
        try { return JSON.parse(descJson) as VideoCompositionDesc } catch { return undefined }
    }, [descJson])
    const stepsJson = useMemo(() => JSON.stringify(desc ? videoRegionSteps(desc) : []), [desc])
    const time = useFedTime(store, fed, position, desc)
    const frameTime = desc ? frameStartTime(desc, time) : time
    const source = useMemo(() => fed && desc ? fedFrameSource(desc, frameTime) : undefined, [fed, desc, frameTime])
    const sourceRef = source?.clip.sourceRef
    const path = sourceRef ? (sourceRef.proxyPath || sourceRef.path) : undefined
    const mattePath = sourceRef?.mattePath
    const sourceTime = source?.sourceTime
    const clipTime = source?.clipTime ?? 0
    const stillJson = fed && desc?.still ? JSON.stringify(desc.still) : ""
    const stillNodeId = fed ? desc?.still?.nodeId : undefined
    const frameReady = useFrameReady(stillNodeId)

    // Each kept frame is released when the next replaces it or on unmount.
    const [kept, setKept] = useState<KeptFrame | undefined>(undefined)
    useEffect(() => () => {
        if (!kept) return
        release(kept.textureId)
        if (kept.matteId) release(kept.matteId)
    }, [kept])
    useEffect(() => {
        if (stillJson) { setKept(keepStill(JSON.parse(stillJson) as VideoStill, maxDim, frameTime)); return }
        if (!path || sourceTime === undefined) { setKept(undefined); return }
        let cancelled = false
        let color: Decoded | undefined
        let matte: Decoded | undefined = mattePath ? undefined : null
        const settle = () => {
            if (color === undefined || matte === undefined) return
            if (cancelled || !color) {
                if (color) release(color.textureId)
                if (matte) release(matte.textureId)
                if (!cancelled) setKept(undefined)
                return
            }
            setKept({ textureId: color.textureId, width: color.width, height: color.height, matteId: matte?.textureId, clipTime })
        }
        magerie.video.thumbnail(path, sourceTime, maxDim, (r) => { color = r; settle() })
        if (mattePath) magerie.video.thumbnail(mattePath, sourceTime, maxDim, (r) => { matte = r; settle() })
        return () => { cancelled = true }
    }, [path, mattePath, sourceTime, clipTime, maxDim, stillJson, frameTime, frameReady])

    // The shown frame is released after the next one commits, so the
    // preview's Image never points at a freed texture.
    const revision = useLiveRevision(store, fed)
    const [frame, setFrame] = useState<string | undefined>(undefined)
    useEffect(() => {
        const probe = readoutPort ? { nodeId, portId: readoutPort } : undefined
        const run = store && kept ? runSteps(store, JSON.parse(stepsJson) as VideoRegionRef[], kept, probe) : {}
        setFrame(run.frame)
        if (store && probe) store.setFedInput(nodeId, run.input)
    }, [store, kept, stepsJson, revision, nodeId, readoutPort])
    useEffect(() => () => { if (frame) release(frame) }, [frame])
    useEffect(() => {
        if (!store || !readoutPort) return
        return () => store.setFedInput(nodeId, undefined)
    }, [store, nodeId, readoutPort])
    return frame
}

/** The output and the probed input, owned by the caller; every intermediate
 *  is released. */
function runSteps(store: PlaybackStore, steps: VideoRegionRef[], kept: KeptFrame, probe: NativeRegionProbe | undefined): { frame?: string; input?: string } {
    let input: string | undefined
    try {
        let filtered: string | undefined
        if (probe) {
            const run = runRegionStepsProbed((...r) => store.runRegionProbed(...r), steps, kept.textureId, kept.width, kept.height, kept.clipTime, [probe])
            filtered = run.textureId
            input = run.probes[0]
        } else {
            filtered = runRegionSteps((...r) => store.runRegion(...r), steps, kept.textureId, kept.width, kept.height, kept.clipTime)
        }
        if (!filtered || !kept.matteId) return { frame: filtered, input }
        const matted = magerie.gpu?.applyMask(filtered, kept.matteId, 0)
        release(filtered)
        return { frame: matted || undefined, input }
    } catch {
        if (input) release(input)
        return {}
    }
}

const release = (id: string) => magerie.gpu?.releaseTexture(id)

/** A Flipbook's selected frame over its paper, at most `maxDim` a side, as
 *  its Render draws it. Owned by the caller; undefined while the frame has no
 *  live canvas. */
function keepStill(still: VideoStill, maxDim: number, time: number): KeptFrame | undefined {
    const gpu = magerie.gpu
    const frame = getFlipbookFrameSource()?.frameTextureId(still.nodeId, still.frameId)
    const size = frame && gpu?.hasTexture(frame) ? gpu.getTextureSize(frame) : undefined
    if (!gpu || !frame || !size) return undefined
    const c = paperColor(still.paper)
    const paper = gpu.createBlankTexture(size.width, size.height, c.r, c.g, c.b, still.paperOpacity)
    if (!paper) return undefined
    const drawn = gpu.blendTextures(paper, frame, 0, 1)
    release(paper)
    if (!drawn) return undefined
    const scale = Math.min(1, maxDim / Math.max(size.width, size.height))
    if (scale >= 1) return { textureId: drawn, width: size.width, height: size.height, clipTime: time }
    const w = Math.max(1, Math.round(size.width * scale))
    const h = Math.max(1, Math.round(size.height * scale))
    const small = gpu.resizeTexture(drawn, w, h)
    release(drawn)
    return small ? { textureId: small, width: w, height: h, clipTime: time } : undefined
}

/** "#rrggbb" as 0..1 channels; white otherwise, the paper's default. */
function paperColor(hex: string): { r: number; g: number; b: number } {
    if (!/^#[0-9a-fA-F]{6}$/.test(hex)) return { r: 1, g: 1, b: 1 }
    const at = (i: number) => parseInt(hex.slice(i, i + 2), 16) / 255
    return { r: at(1), g: at(3), b: at(5) }
}

/** The time `position` names now, and whether its playhead plays: a
 *  Flipbook's frame, a Monitor's playhead, a Timeline's (as the time in the
 *  source `guid`), else the board clock. Undefined while there is no
 *  playhead to read. The board preview and the step into a Subgraph read the
 *  moment through this, so both show the same frame. */
export function readFedPosition(store: PlaybackStore, position: FedPosition, guid: string | undefined): { time: number; playing: boolean } | undefined {
    if (position.startsWith("at:")) return { time: Number(position.slice("at:".length)) || 0, playing: false }
    if (position.startsWith("monitor:")) {
        const status = store.getVideoTransport(position.slice("monitor:".length))?.getStatus()
        return status ? { time: status.time, playing: status.playing } : undefined
    }
    if (position.startsWith("timeline:")) {
        const playhead = store.getVideoPlayhead(position.slice("timeline:".length))
        const time = playhead && guid ? playhead.sourceTime(guid) : undefined
        return time !== undefined ? { time, playing: playhead!.playing() } : undefined
    }
    return { time: store.getSnapshot().currentTime, playing: store.isPlaying }
}

/** The time in the fed video `position` names. A Monitor's or Timeline's
 *  playhead is read paused: while it plays the still holds, and it lands on
 *  pause (a decode per poll would cost more than the still is worth). */
function useFedTime(store: PlaybackStore | undefined, fed: boolean, position: FedPosition, desc: VideoCompositionDesc | undefined): number {
    const board = useFedPlayhead(store, fed && position === "")
    const guid = useMemo(() => desc ? fedFrameSource(desc, 0)?.clip.sourceRef.guid : undefined, [desc])
    const [held, setHeld] = useState<number | undefined>(undefined)
    useEffect(() => {
        setHeld(undefined)
        if (!store || !fed) return
        const read = () => {
            const at = readFedPosition(store, position, guid)
            if (at && !at.playing) setHeld(at.time)
        }
        if (position.startsWith("monitor:")) {
            read()
            return store.subscribeVideoTransport(read)
        }
        if (position.startsWith("timeline:") && guid) {
            read()
            return store.subscribeVideoPlayheads(read)
        }
    }, [store, fed, position, guid])
    if (position.startsWith("at:")) return Number(position.slice("at:".length)) || 0
    if (position === "") return board
    // A playhead not read yet (a Monitor's session starting): the start.
    return held ?? 0
}

/** The paused playhead, subscribed only while the node is fed: a board of
 *  plain previews does not re-render on a scrub. */
function useFedPlayhead(store: PlaybackStore | undefined, fed: boolean): number {
    const [time, setTime] = useState(() => store?.getSnapshot().currentTime ?? 0)
    useEffect(() => {
        if (!store || !fed) return
        const read = () => setTime(store.getSnapshot().currentTime)
        read()
        return store.subscribe(read)
    }, [store, fed])
    return time
}

/** Counts the frames of Flipbook `nodeId` that got their pixels while
 *  mounted: a still kept before they landed is kept again. */
function useFrameReady(nodeId: string | undefined): number {
    const [ready, setReady] = useState(0)
    useEffect(() => {
        if (!nodeId) return
        return getFlipbookFrameSource()?.subscribeFrameReady?.((landed) => {
            if (landed === nodeId) setReady(n => n + 1)
        })
    }, [nodeId])
    return ready
}

function useLiveRevision(store: PlaybackStore | undefined, fed: boolean): number {
    const [revision, setRevision] = useState(0)
    useEffect(() => {
        if (!store || !fed) return
        return store.subscribeLiveRevision(() => setRevision(store.liveRevision))
    }, [store, fed])
    return revision
}
