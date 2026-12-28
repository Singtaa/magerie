// Video Timeline Node Definition (#410)
// Combines its video inputs into one multi-track composition. Clips live in
// params (undo + serialization for free) and reference their source by GUID;
// this executor resolves each guid against the connected inputs at execute time,
// so upstream relink / proxy toggles propagate without editing clips.
//
// Image inputs are STILLS (video/still.ts): a clip with speed 0 whose guid
// names the image port. The app encodes each connected image into a temp-dir
// cache and hands it over as instance state; this executor lowers the still
// clips onto it. Fixed ports throughout (dynamic port arrays are deferred);
// the body is node-graph/video/VideoTimelineNode.tsx.

import type { NodeDefinition } from "../../types"
import { keyTable } from "./keys"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type {
    VideoTimelineParams,
    TimelineTrack,
    VideoClip,
    VideoTrack,
    VideoCompositionDesc,
    VideoSourceRef,
} from "../../../video"
import {
    computeCompositionDuration, normalizeKind, expandLoopedTimelineClip, lowerSignalBindings,
    SIGNAL_GRAPHS_STATE_KEY, SIGNAL_CHANNELS_STATE_KEY, SIGNAL_READOUT_HZ, placeChannelAt, mergeChannels, wiredPortChannelName,
    TIMELINE_STILLS_STATE_KEY, stillGuidForPort, stillSourceRef, descriptorClipTiming,
    filteredSourceGuid, resolveClipGuid,
} from "../../../video"
import type { ChannelContribution, ResolvedSignalGraphs, TimelineStillSource } from "../../../video"
import type { SignalChannel } from "../../../signal"
import { resampleChannel } from "../../../signal"

// 6 fixed video input ports (dynamic port arrays deferred). 6 gives the
// alt-drag-onto-timeline flow headroom before it hits the ceiling.
const INPUT_PORT_COUNT = 6

// Signal input ports (docs/signal-design.md). Three, for the same reason the
// video ports are six and not dynamic: fixed ports are what the node's custom
// body and the bind menu can name, and three drivers on one timeline is past
// what the screencast case asks for.
const SIGNAL_PORT_COUNT = 3

// Image (still) input ports, one per still source - the same count and the
// same managed-wire lifecycle as the video ports.
const IMAGE_PORT_COUNT = 6

export const videoTimelineNode: NodeDefinition<"videoTimeline"> = {
    type: "videoTimeline",
    displayName: "Video Timeline",
    description: "Arranges clips from several videos on tracks into one edit",
    // Merges several inputs into one output - closest fit among the fixed
    // categories (INPUT is for sources, OUTPUT for sinks).
    category: "BLEND",
    keyTable,
    capabilities: {
        sizing: { kind: "body" },
        sideFloatingPorts: true,
        autoHidePorts: true,
        userSized: true,
        heightFromParams: true,
    },
    width: 480,
    // No `height`: the node's height is a pure function of its track count
    // (videoTimelineHeight), and calculateNodeMinSize returns exactly that,
    // so a new Timeline spawns at the height it renders at. A stored default
    // makes every new Timeline correct its height from a mount effect, inside
    // the add's undo recording, where the ledger refuses it (#751).
    // heightFromParams keeps it exact on load and on every track edit.
    minWidth: 320,
    minHeight: 160,
    paramsVersion: 1,

    ports: {
        inputs: [
            { id: "in-video-1", name: "Video 1", type: "video" },
            { id: "in-video-2", name: "Video 2", type: "video" },
            { id: "in-video-3", name: "Video 3", type: "video" },
            { id: "in-video-4", name: "Video 4", type: "video" },
            { id: "in-video-5", name: "Video 5", type: "video" },
            { id: "in-video-6", name: "Video 6", type: "video" },
            { id: "in-image-1", name: "Image 1", type: "image" },
            { id: "in-image-2", name: "Image 2", type: "image" },
            { id: "in-image-3", name: "Image 3", type: "image" },
            { id: "in-image-4", name: "Image 4", type: "image" },
            { id: "in-image-5", name: "Image 5", type: "image" },
            { id: "in-image-6", name: "Image 6", type: "image" },
            { id: "in-signal-1", name: "Signal 1", type: "signal" },
            { id: "in-signal-2", name: "Signal 2", type: "signal" },
            { id: "in-signal-3", name: "Signal 3", type: "signal" },
        ],
        outputs: [
            { id: "out-video", name: "Video", type: "video" },
        ],
    },

    // Fully custom body: node-graph/video/VideoTimelineNode.tsx (lanes / ruler / clips).
    parameters: {},

    getDefaultParams(): VideoTimelineParams {
        return {
            // 3 universal lanes (#415 rev): any clip kind on any lane. Highest
            // index = topmost video composite layer; audio clips mix.
            tracks: [{ clips: [] }, { clips: [] }, { clips: [] }],
            width: 1280,
            height: 720,
            fps: 30,
        }
    },

    async execute(
        params: VideoTimelineParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        // Resolve GUID -> source from every connected input. A Video Proxy input
        // contributes its single source; a nested timeline contributes several.
        // Later ports win guid collisions.
        const guidToSource = new Map<string, VideoSourceRef>()
        // Source span per guid (#477): the upstream clip's duration — for the
        // single-clip descriptors every source node emits, that IS the
        // source's full length. Loop lowering wraps at this span.
        const guidToSpan = new Map<string, number>()
        // A filtered video (#1060) is its own source, under its own guid, and
        // its filter steps go on every clip that plays it: they are part of
        // the footage, so trim and speed act on the filtered picture.
        const guidToFilters = new Map<string, NonNullable<VideoClip["filters"]>>()
        for (let p = 1; p <= INPUT_PORT_COUNT; p++) {
            const input = context.getInput(`in-video-${p}`)
            if (input && input.type === "video") {
                for (const track of input.descriptor.tracks) {
                    for (const clip of track.clips) {
                        const guid = filteredSourceGuid(clip.sourceRef.guid, input.descriptor)
                        guidToSource.set(guid, { ...clip.sourceRef, guid })
                        guidToSpan.set(guid, clip.duration)
                        const steps = [...(clip.filters ?? []), ...(input.descriptor.filters ?? [])]
                        if (steps.length > 0) guidToFilters.set(guid, steps)
                        else guidToFilters.delete(guid)
                    }
                }
            }
        }

        // Stills (video/still.ts): resolve each connected image port the app
        // has encoded (app/useTimelineStills.ts). A still with no cache yet is
        // left out until the encode lands and re-runs this node.
        const stills = context.getState<Record<string, TimelineStillSource>>(TIMELINE_STILLS_STATE_KEY) ?? {}
        for (let p = 1; p <= IMAGE_PORT_COUNT; p++) {
            const portId = `in-image-${p}`
            const still = stills[portId]
            if (still && context.getInput(portId)?.type === "image") {
                guidToSource.set(stillGuidForPort(portId), stillSourceRef(stillGuidForPort(portId), still))
            }
        }

        // Named channels (docs/signal-design.md)
        // Two contributors, and a binding never learns which it got:
        //   1. wired in-signal ports, named "Signal N" - an outside signal;
        //   2. clips carrying a signal SUBGRAPH, named by the subgraph's
        //      output port label, run over the clip's OWN media and placed at
        //      the clip's timelineStart, so trim, split, move, delete and speed
        //      need no correction: the channel is built where the clip sits.
        const contributions: ChannelContribution[] = []
        for (let p = 1; p <= SIGNAL_PORT_COUNT; p++) {
            const portId = `in-signal-${p}`
            const input = context.getInput(portId)
            if (input && input.type === "signal") {
                contributions.push({ name: wiredPortChannelName(portId), channel: input.channel })
            }
        }
        // The app resolves each ref to its mirrored child graph + interface and
        // pushes it here; the executor cannot reach the child-graph registry
        // itself (the same route the Image executor's filterGraphId takes).
        const resolvedGraphs = context.getState<ResolvedSignalGraphs>(SIGNAL_GRAPHS_STATE_KEY) ?? {}
        for (const track of params.tracks) {
            for (const tc of track.clips) {
                const ref = tc.signalGraph?.ref
                if (!ref || tc.duration <= 0) continue
                const info = resolvedGraphs[ref]
                if (!info || !context.runSignalChildGraph) continue
                const playGuid = resolveClipGuid(guidToSource, tc.sourceGuid)
                const src = playGuid !== undefined ? guidToSource.get(playGuid) : undefined
                if (!src) continue
                // The subgraph sees ONE clip starting at 0, so what comes back
                // is in clip-local time and placeChannelAt puts it on the
                // timeline.
                const clipComposition: VideoCompositionDesc = {
                    schemaVersion: 2, width: 2, height: 2, fps: 0, duration: tc.duration,
                    tracks: [{ clips: [{
                        sourceRef: src, timelineStart: 0, duration: tc.duration,
                        ...descriptorClipTiming(tc),
                        kind: normalizeKind(tc.kind),
                    }] }],
                }
                const outJson = context.runSignalChildGraph(
                    info.childGraphId, info.inNodeId, JSON.stringify(clipComposition), info.outNodeId)
                if (!outJson) continue
                try {
                    const channel = JSON.parse(outJson) as SignalChannel
                    contributions.push({ name: info.name, channel: placeChannelAt(channel, tc.timelineStart) })
                } catch { /* a malformed payload contributes nothing */ }
            }
        }
        const channels = mergeChannels(contributions)
        // Publish the channels back for the UI: a field that says "driven by
        // Narration" should be able to show what Narration is doing right now,
        // rather than the static number underneath it (docs/signal-design.md).
        // Downsampled - a readout does not need per-frame resolution.
        context.setState(SIGNAL_CHANNELS_STATE_KEY, Object.fromEntries(
            [...channels].map(([n, ch]) => [n, resampleChannel(ch, Math.min(ch.hz, SIGNAL_READOUT_HZ))])))

        // Keep only clips whose source is currently connected (a disconnected
        // source must not break playback of the rest). Looped clips (#477)
        // lower HERE into plain contiguous segments — the descriptor and the
        // native engines never see the loop flag; fades/transitions ride the
        // boundary segments and envelopes are window-sliced, so everything
        // downstream (mapping, engines, export) is unchanged.
        // A clip whose guid has gone plays the one source sharing its base
        // guid, so adding a filter above placed clips keeps them.
        const resolvableTracks: TimelineTrack[] = params.tracks.map(track => ({
            ...track,
            clips: track.clips
                .flatMap(tc => {
                    const sourceGuid = resolveClipGuid(guidToSource, tc.sourceGuid)
                    return sourceGuid === undefined ? [] : [sourceGuid === tc.sourceGuid ? tc : { ...tc, sourceGuid }]
                })
                .flatMap(tc => expandLoopedTimelineClip(tc, guidToSpan.get(tc.sourceGuid))),
        }))
        const duration = computeCompositionDuration(resolvableTracks)

        // Bake per-lane audio silencing so the descriptor stays declarative-but-
        // resolved (preview == export). Universal tracks (#415 rev): a lane's
        // muted/solo are "audio controls of this lane" - they drop the lane's
        // AUDIO clips only; video clips composite regardless. Solo is a union:
        // when ANY lane solos, non-solo lanes' audio clips are dropped.
        const anySolo = resolvableTracks.some(t => t.solo)

        // Strip the id field and swap sourceGuid for the resolved sourceRef.
        // Audio fields (kind/volume/muted/audioEnabled) pass through ONLY when
        // set, so a pre-audio timeline emits a byte-identical descriptor except
        // schemaVersion. Native consumes clip.volume/muted; audioEnabled gates
        // a video clip's implicit embedded audio (absent = true).
        const tracks: VideoTrack[] = resolvableTracks.map(track => {
            const silenceAudio = !!track.muted || (anySolo && !track.solo)
            // Disabled lane (#419 V1e): drop ALL its clips (video + audio) from the
            // bake - layer visibility. The empty lane keeps its compositing slot.
            const laneDisabled = track.enabled === false
            const clips: VideoClip[] = (laneDisabled ? [] : track.clips)
                .filter(tc => !(silenceAudio && normalizeKind(tc.kind) === "audio"))
                .map((tc): VideoClip => {
                    const clip: VideoClip = {
                        sourceRef: guidToSource.get(tc.sourceGuid) as VideoSourceRef,
                        timelineStart: tc.timelineStart,
                        duration: tc.duration,
                        // A still holds one frame of its cache for the whole clip.
                        ...descriptorClipTiming(tc),
                    }
                    if (tc.kind !== undefined) clip.kind = tc.kind
                    if (tc.volume !== undefined) clip.volume = tc.volume
                    if (tc.volumeRamps !== undefined && tc.volumeRamps.length > 0) clip.volumeRamps = tc.volumeRamps
                    if (tc.muted !== undefined) clip.muted = tc.muted
                    if (tc.audioEnabled !== undefined) clip.audioEnabled = tc.audioEnabled
                    // Transforms / fit / fades (#419 V1): only-when-set, so a
                    // pre-V1 timeline emits a byte-identical descriptor.
                    if (tc.fit !== undefined) clip.fit = tc.fit
                    if (tc.transform !== undefined) clip.transform = tc.transform
                    // Signal bindings lower to plain transform keys HERE
                    // (docs/signal-design.md). Bound fields override; unbound
                    // ones come from the clip's own transform/keys at each key
                    // time, so a hand-keyed slide and a driven opacity compose.
                    // The descriptor never learns what a signal is.
                    const driven = lowerSignalBindings(tc, channels, params.fps)
                    if (driven !== null && driven.length > 0) clip.transformKeys = driven
                    else if (tc.transformKeys !== undefined && tc.transformKeys.length > 0) clip.transformKeys = tc.transformKeys
                    const steps = guidToFilters.get(tc.sourceGuid)
                    if (steps !== undefined) clip.filters = steps
                    if (tc.fadeInSec !== undefined) clip.fadeInSec = tc.fadeInSec
                    if (tc.fadeOutSec !== undefined) clip.fadeOutSec = tc.fadeOutSec
                    // Junction dissolve (#446): pass through as-is; engines
                    // ignore entries whose next-adjacency does not hold.
                    if (tc.transitionOut !== undefined) clip.transitionOut = tc.transitionOut
                    // LEGACY linkId (#415 A2), never written now: in an OLD doc a
                    // linked VIDEO clip's sound comes from its paired audio clip,
                    // so its embedded audio stays silenced.
                    if (tc.linkId && normalizeKind(tc.kind) !== "audio") clip.audioEnabled = false
                    return clip
                })
            return { clips }
        })

        const hasClips = tracks.some(t => t.clips.length > 0)
        if (!hasClips) {
            return [{ portId: "out-video", output: { type: "empty" } }]
        }

        const descriptor: VideoCompositionDesc = {
            schemaVersion: 2,
            width: params.width,
            height: params.height,
            fps: params.fps,
            duration,
            tracks,
            composite: true,
        }
        return [{ portId: "out-video", output: { type: "video", descriptor } }]
    },
}
