// Named signal channels on a Video Timeline (docs/signal-design.md).
//
// A channel is a NAME plus the merged contributions under it. Two things
// contribute, and the consumer never learns which:
//
//   1. A clip carrying a signal SUBGRAPH. The subgraph runs over that clip's
//      own media and its result is placed at the clip's `timelineStart`, so
//      trim, split, move, delete and speed all follow with nothing to correct
//      by hand.
//   2. A wired `in-signal-*` port, named after the port. That is how an outside
//      signal gets in - a Curve, an LFO, an Audio Level reading a board file.
//
// Several clips whose subgraphs publish the SAME name are one channel: at each
// time the timeline takes the MAX of the contributors. Max rather than sum
// because these are levels in 0..1 and two voices at once should not read as
// twice as loud; max rather than first-wins because a gap in one contributor
// must not silence the channel.
//
// Pure. The side that actually runs a subgraph lives in the timeline executor,
// which is where the child-graph seam is.

import type { SignalChannel } from "../signal"
import { isUsableChannel, sampleChannelInSpan } from "../signal"
import { findClip } from "./timelineOps"
import type { TimelineTrack, TimelineClip, SignalBindableParam } from "../node-types"
import type { ChannelContribution } from "./types"

/** Instance-state key the app writes and the timeline executor reads. */
export const SIGNAL_GRAPHS_STATE_KEY = "signalGraphs"

/** Instance-state key the timeline executor writes and the UI reads: the merged
 *  channels, so the Inspector can show what a driven field is actually doing.
 *  The other direction from SIGNAL_GRAPHS_STATE_KEY. */
export const SIGNAL_CHANNELS_STATE_KEY = "signalChannels"

/** Rate the channels are published back at. A readout that updates with the
 *  transport does not need per-frame resolution, and the full rate would put a
 *  few thousand floats through instance state on every execute. */
export const SIGNAL_READOUT_HZ = 10

/** Shift a channel produced in clip-local time (it starts at 0, because the
 *  subgraph saw a single-clip composition) onto the timeline's clock. */
export function placeChannelAt(channel: SignalChannel, timelineStart: number): SignalChannel {
    if (!isUsableChannel(channel)) return channel
    return { ...channel, start: timelineStart }
}

/**
 * Merge contributions into one channel per name.
 *
 * Each output channel spans from the earliest contributor's start to the latest
 * contributor's end, sampled at the finest contributing rate, and takes the max
 * at each time. **Gaps between contributors read as ZERO, not as a held value** -
 * the narrator is not speaking there, and holding would leave a graphic up
 * through the silence the feature exists to detect.
 */
export function mergeChannels(contributions: ReadonlyArray<ChannelContribution>): Map<string, SignalChannel> {
    const byName = new Map<string, ChannelContribution[]>()
    for (const c of contributions) {
        if (!c.name || !isUsableChannel(c.channel)) continue
        const list = byName.get(c.name)
        if (list) list.push(c)
        else byName.set(c.name, [c])
    }

    const out = new Map<string, SignalChannel>()
    for (const [name, list] of byName) {
        if (list.length === 1) { out.set(name, list[0].channel); continue }
        const start = Math.min(...list.map(c => c.channel.start))
        const end = Math.max(...list.map(c => c.channel.start + c.channel.duration))
        const hz = Math.max(...list.map(c => c.channel.hz))
        const n = Math.max(1, Math.round((end - start) * hz))
        const values = new Array<number>(n)
        for (let i = 0; i < n; i++) {
            const t = start + i / hz
            let best = 0
            for (const c of list) {
                // OUTSIDE a contributor's span it contributes 0, not its held
                // end value - the difference between "silence between the
                // words" and "the last syllable forever".
                const v = sampleChannelInSpan(c.channel, t)
                if (v > best) best = v
            }
            values[i] = best
        }
        out.set(name, { hz, start, duration: n / hz, values })
    }
    return out
}

/** The channel name a wired signal input port publishes. Port ids arrive in
 *  both the bare and the node-prefixed form, so match by suffix. */
export function wiredPortChannelName(portId: string): string {
    const i = portId.indexOf("in-signal-")
    const n = i >= 0 ? portId.slice(i + "in-signal-".length) : portId
    return `Signal ${n}`
}

/** Channel names on a timeline, sorted for a stable picker. */
export function channelNames(channels: ReadonlyMap<string, SignalChannel>): string[] {
    return [...channels.keys()].sort((a, b) => a.localeCompare(b))
}

/** True when a subgraph's port slots make it usable as a CLIP subgraph: a
 *  `video` input for the clip's media and a `signal` output for the channel.
 *  The mirror of isValidFilterSubgraph / isValidTransitionSubgraph. */
export function isValidSignalSubgraph(
    slots: ReadonlyArray<{ type: string; direction: string }>,
): boolean {
    return slots.some(s => s.direction === "input" && s.type === "video")
        && slots.some(s => s.direction === "output" && s.type === "signal")
}

/** Apply a signal subgraph to a clip. A shared reference: editing the
 *  subgraph changes every clip that uses it. Returns null when
 *  the clip already carries exactly this ref (a re-drop is a no-op, not a
 *  second copy). */
export function setClipSignalGraph(
    tracks: ReadonlyArray<{ clips: ReadonlyArray<Record<string, unknown>> }>,
    clipId: string, ref: string,
): Array<{ clips: Array<Record<string, unknown>> }> | null {
    let changed = false
    const next = tracks.map(t => ({
        ...t,
        clips: t.clips.map(c => {
            if (c.id !== clipId) return c
            if ((c.signalGraph as { ref?: string } | undefined)?.ref === ref) return c
            changed = true
            return { ...c, signalGraph: { ref } }
        }),
    }))
    return changed ? next as Array<{ clips: Array<Record<string, unknown>> }> : null
}

/** Take a signal subgraph OFF a clip. Cmd+Z covers the mistake noticed at
 *  once; this covers the one noticed an hour later. Returns null when the clip
 *  carries none, so a no-op never lands an undo entry.
 *
 *  Drops the KEY rather than storing `{ ref: "" }` - a clip that never had a
 *  subgraph and one that had it removed must serialize identically, or a
 *  document round trip is not exact. */
export function clearClipSignalGraph(
    tracks: ReadonlyArray<{ clips: ReadonlyArray<Record<string, unknown>> }>,
    clipId: string,
): Array<{ clips: Array<Record<string, unknown>> }> | null {
    let changed = false
    const next = tracks.map(t => ({
        ...t,
        clips: t.clips.map(c => {
            if (c.id !== clipId || !c.signalGraph) return c
            changed = true
            const { signalGraph: _dropped, ...rest } = c
            return rest
        }),
    }))
    return changed ? next as Array<{ clips: Array<Record<string, unknown>> }> : null
}

/** Apply a signal subgraph to EVERY clip on one track.
 *
 *  `onlyUnset` is the Alt+Shift variant: leave clips that already carry a
 *  subgraph alone. Plain Alt REPLACES, because "apply this to the track"
 *  should leave the track consistent - and the escape hatch is one modifier
 *  away rather than a dialog. One call, so one undo entry for the whole track.
 */
export function setTrackSignalGraph(
    tracks: ReadonlyArray<{ clips: ReadonlyArray<Record<string, unknown>> }>,
    trackIndex: number, ref: string, onlyUnset: boolean,
): Array<{ clips: Array<Record<string, unknown>> }> | null {
    const track = tracks[trackIndex]
    if (!track) return null
    let changed = false
    const nextClips = track.clips.map(c => {
        const existing = (c.signalGraph as { ref?: string } | undefined)?.ref
        if (existing === ref) return c
        if (onlyUnset && existing) return c
        changed = true
        return { ...c, signalGraph: { ref } }
    })
    if (!changed) return null
    const next = tracks.map((t, i) => (i === trackIndex ? { ...t, clips: nextClips } : { ...t }))
    return next as Array<{ clips: Array<Record<string, unknown>> }>
}

/** Clip ids a track-level drop WOULD touch, for the hover preview. */
export function trackSignalGraphTargets(
    tracks: ReadonlyArray<{ clips: ReadonlyArray<Record<string, unknown>> }>,
    trackIndex: number, ref: string, onlyUnset: boolean,
): string[] {
    const track = tracks[trackIndex]
    if (!track) return []
    return track.clips
        .filter(c => {
            const existing = (c.signalGraph as { ref?: string } | undefined)?.ref
            if (existing === ref) return false
            return !(onlyUnset && existing)
        })
        .map(c => String(c.id))
}

// Binding EDITS
//
// What a clip says about signals, the other half of setClipSignalGraph above:
// a clip PUBLISHES through a subgraph and CONSUMES through a binding, and both
// are edits to the same clip. The lowering of a binding to transformKeys lives
// in signalBinding.ts; nothing here knows what a key is.

/** Swap one clip in one track, keeping the track's own lane flags. */
function replaceClip(tracks: TimelineTrack[], ti: number, clipId: string, updated: TimelineClip): TimelineTrack[] {
    return tracks.map((t, i) =>
        (i === ti ? { ...t, clips: t.clips.map(c => (c.id === clipId ? updated : c)) } : t))
}

/** Bind one of the timeline's signal input ports to a clip field. Replaces any
 *  existing binding for that field (one driver per field). Returns null when
 *  the clip is gone or the binding is already exactly this. */
export function setClipSignalBinding(
    tracks: TimelineTrack[], clipId: string, param: SignalBindableParam, channel: string,
): TimelineTrack[] | null {
    const found = findClip(tracks, clipId)
    if (!found) return null
    const existing = found.clip.signalBindings ?? []
    if (existing.some(b => b.param === param && b.channel === channel)) return null
    const next = existing.filter(b => b.param !== param)
    next.push({ param, channel })
    next.sort((a, b) => a.param.localeCompare(b.param))
    const updated: TimelineClip = { ...found.clip, signalBindings: next }
    return replaceClip(tracks, found.trackIndex, clipId, updated)
}

/** Drop one field's binding, or every binding when `param` is omitted. Returns
 *  null when there was nothing to drop. */
export function clearClipSignalBinding(
    tracks: TimelineTrack[], clipId: string, param?: SignalBindableParam,
): TimelineTrack[] | null {
    const found = findClip(tracks, clipId)
    if (!found || !found.clip.signalBindings || found.clip.signalBindings.length === 0) return null
    const next = param === undefined
        ? []
        : found.clip.signalBindings.filter(b => b.param !== param)
    if (next.length === found.clip.signalBindings.length) return null
    const updated: TimelineClip = { ...found.clip }
    if (next.length > 0) updated.signalBindings = next
    else delete updated.signalBindings
    return replaceClip(tracks, found.trackIndex, clipId, updated)
}

/**
 * Carry a channel rename across a timeline: every binding that named `from`
 * now names `to`. Null when nothing on these tracks named it.
 *
 * A binding keys on the NAME, not on a port or a node id, and that is the
 * feature: three split pieces of one narration, or two subgraphs publishing
 * "Narration", merge because they share a string. The cost is that a rename
 * would otherwise strand every binding on a channel nobody publishes - so the
 * rename rewrites them, in the same step (docs/signal-design.md).
 */
export function renameClipSignalChannel(
    tracks: TimelineTrack[], from: string, to: string,
): TimelineTrack[] | null {
    if (!from || !to || from === to) return null
    let touched = false
    const next = tracks.map(t => {
        let trackTouched = false
        const clips = t.clips.map(c => {
            if (!c.signalBindings?.some(b => b.channel === from)) return c
            trackTouched = true
            return {
                ...c,
                signalBindings: c.signalBindings.map(b => (b.channel === from ? { ...b, channel: to } : b)),
            }
        })
        if (!trackTouched) return t
        touched = true
        return { ...t, clips }
    })
    return touched ? next : null
}
