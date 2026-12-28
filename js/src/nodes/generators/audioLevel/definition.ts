// Audio Level (signal domain, docs/signal-design.md): turns a composition's
// audio into a sampled channel. Video in (Audio Source, a Video Proxy with
// sound, anything on `video`), signal out.
//
// Native gives a windowed envelope per audible clip (ONE decode per (path,
// window, hz, mode), cached there); each lands in its slot on the
// composition's timeline, max where lanes overlap. `offset` shifts the result
// onto the consumer's clock when the audio starts later downstream.
//
// No native executor twin: this is JSON assembly around one async binding.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { AudioLevelParams } from "../../../node-types"
import type { VideoTrack, VideoClip } from "../../../video"
import type { SignalChannel, AudioLevelMode } from "../../../signal"
import { EMPTY_CHANNEL, makeChannel, constantChannel, overlayChannel } from "../../../signal"
import { normalizeKind, getAudioEnvelope } from "../../../video"

interface AudibleWindow {
    path: string
    /** Source-time start of the window. */
    sourceIn: number
    /** Source seconds consumed (duration * speed). */
    sourceSpan: number
    /** Where the window lands on the composition timeline. */
    timelineStart: number
    timelineDuration: number
}

/** From any composition shape (an Audio Source's clip, a Video Proxy with
 *  sound, a whole timeline). Muted clips and video clips with
 *  `audioEnabled: false` contribute nothing, so timeline muting shows in the
 *  signal. */
export function collectAudibleWindows(
    tracks: ReadonlyArray<Pick<VideoTrack, "clips">>,
): AudibleWindow[] {
    const out: AudibleWindow[] = []
    for (const track of tracks) {
        for (const clip of track.clips as ReadonlyArray<VideoClip>) {
            const path = clip.sourceRef?.path
            if (!path) continue
            if (clip.muted) continue
            const isAudio = normalizeKind(clip.kind) === "audio"
            if (!isAudio && clip.audioEnabled === false) continue
            // Absent hasAudio means "unknown", treated as audible; an explicit false is
            // the probe saying there is no track.
            if (clip.sourceRef?.hasAudio === false) continue
            const duration = clip.duration ?? 0
            if (duration <= 0) continue
            const speed = clip.speed ?? 1
            out.push({
                path,
                sourceIn: clip.sourceIn ?? 0,
                sourceSpan: duration * (speed || 1),
                timelineStart: clip.timelineStart ?? 0,
                timelineDuration: duration,
            })
        }
    }
    return out
}

export const audioLevelNode: NodeDefinition<"audioLevel"> = {
    type: "audioLevel",
    displayName: "Audio Level",
    searchAliases: ["audio", "envelope", "level", "signal", "volume", "loudness", "speech"],
    description: "Turns an audio track into a signal that follows how loud it is over time",
    // Unwired it emits an empty channel, which looks like a working node doing
    // nothing, so say what it wants.
    bodyHint: "Drop an audio file on the board, then wire it into Audio.",
    category: "GENERATORS",
    family: "signals",
    width: 220,

    ports: {
        inputs: [{ id: "in-video", name: "Audio", type: "video" }],
        outputs: [{ id: "out-signal", name: "Signal", type: "signal" }],
    },

    parameters: {
        hz: {
            type: "number",
            label: "Rate",
            description: "How many samples per second the signal carries. 30 follows speech closely; raise it for percussive material, lower it for a smoother ride.",
            default: 30,
            min: 1,
            max: 240,
            step: 1,
        },
        mode: {
            type: "select",
            label: "Mode",
            description: "Peak follows the loudest moment in each slice and is what makes speech read as speech. RMS averages the slice instead, for a calmer curve.",
            default: "peak",
            options: [
                { value: "peak", label: "Peak" },
                { value: "rms", label: "RMS" },
            ],
        },
        gain: {
            type: "slider",
            label: "Gain",
            description: "Multiplies the level before it leaves the node. Raise it when a quiet recording never reaches the gate's threshold.",
            default: 1,
            min: 0,
            max: 8,
            step: 0.1,
            animatable: true,
        },
        offset: {
            type: "number",
            label: "Offset",
            description: "Shifts the signal later in seconds. For an Audio Level reading a file on the board: match it to where that audio sits on the timeline you are driving. Ignored inside a clip's own subgraph, where the channel is already placed at the clip.",
            default: 0,
            step: 0.1,
        },
    },

    getDefaultParams(): AudioLevelParams {
        return { hz: 30, mode: "peak", gain: 1, offset: 0 }
    },

    async execute(
        params: AudioLevelParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        const input = context.getInput("in-video")
        if (!input || input.type !== "video") {
            return [{ portId: "out-signal", output: { type: "signal", channel: EMPTY_CHANNEL } }]
        }
        const hz = Math.max(1, Math.min(240, params.hz ?? 30))
        const mode: AudioLevelMode = params.mode === "rms" ? "rms" : "peak"
        const gain = Math.max(0, params.gain ?? 1)
        const offset = params.offset ?? 0

        const windows = collectAudibleWindows(input.descriptor.tracks)
        if (windows.length === 0) {
            return [{ portId: "out-signal", output: { type: "signal", channel: EMPTY_CHANNEL } }]
        }

        // The composition's span is the channel's span, so a channel lines up with
        // its timeline with no bookkeeping.
        const compDuration = Math.max(
            input.descriptor.duration || 0,
            ...windows.map(w => w.timelineStart + w.timelineDuration),
        )
        if (compDuration <= 0) {
            return [{ portId: "out-signal", output: { type: "signal", channel: EMPTY_CHANNEL } }]
        }

        // NEVER awaits: a miss starts the decode and reads as "not yet"; the landing
        // re-dirties the consumer. A parked node is fatal inside a clip subgraph's
        // interior, which runs synchronously.
        const decoded = windows.map(w => getAudioEnvelope(w.path, w.sourceIn, w.sourceSpan, hz, mode))

        // Nothing decoded YET (null, not []): emit an unusable channel, not a flat
        // zero. A binding on an unusable channel is INERT (the field keeps its static
        // value); a zero would assert silence and hide the graphic.
        if (decoded.every(d => d === null)) {
            return [{ portId: "out-signal", output: { type: "signal", channel: EMPTY_CHANNEL } }]
        }

        let channel: SignalChannel = constantChannel(0, hz, offset, compDuration)
        for (let i = 0; i < windows.length; i++) {
            const samples = decoded[i]
            if (!samples || samples.length === 0) continue
            const w = windows[i]
            // The decode covers the SOURCE span; declare the rate the timeline sees
            // rather than resampling, to stretch it onto the clip's speed.
            const timelineHz = samples.length / Math.max(1e-6, w.timelineDuration)
            channel = overlayChannel(channel,
                makeChannel(samples, timelineHz, offset + w.timelineStart))
        }
        if (gain !== 1) {
            channel = { ...channel, values: channel.values.map(v => Math.min(1, v * gain)) }
        }

        return [{ portId: "out-signal", output: { type: "signal", channel } }]
    },
}
