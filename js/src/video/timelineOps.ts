// Video Timeline: pure edit operations (#410)
//
// The data layer of the Video Timeline node: immutable, unit-testable edit ops
// over a track/clip model. This module is a LEAF - no imports from
// graph-model / nodes / pipeline - so it can be type-imported anywhere without
// DAG cycles (same rule as descriptor.ts).
//
// Time semantics match VideoClip (all seconds): a clip occupies
// [timelineStart, timelineStart + duration) on the timeline and consumes source
// range [sourceIn, sourceIn + duration * speed). The difference from VideoClip
// is that a TimelineClip references its source by GUID; the node executor
// resolves each guid against its video inputs at execute time (so upstream
// relink / proxy toggles propagate).
//
// Every function is pure: it returns brand-new track arrays and never mutates
// its inputs. Ops that would produce an invalid arrangement return null (rather
// than silently clamping) EXCEPT the drag-oriented trims, which clamp so the
// interaction feels continuous. All time comparisons use EPS.

import type { TrackKind, TimelineClip, TimelineTrack, SignalBinding, TransitionOut, VolumeRampPoint, TransformKey, ClipFitMode, ClipTransform } from "../node-types"
import { sampleEnvelope } from "../pipeline-core"
import { takeToken } from "../determinism"
import type { GetSourceDuration, SnapCandidateOptions } from "./types"

/** Time-comparison epsilon (seconds). Clips exactly touching are valid. */
export const EPS = 1e-6

/** Kind normalizer used by the UI AND the executor: ABSENT means "video"
 *  (tolerance over migration, #415). The one place kind defaulting happens. */
export function normalizeKind(kind: TrackKind | undefined): TrackKind {
    return kind === "audio" ? "audio" : "video"
}

// Local helpers

let _clipCounter = 0

/** Fresh, collision-resistant clip id: a take's next while one records or
 *  replays. */
export function generateClipId(): string {
    _clipCounter += 1
    const take = takeToken("clip", 6)
    if (take) return `clip-take-${take}`
    return `clip-${_clipCounter.toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

function clipEnd(clip: TimelineClip): number {
    return clip.timelineStart + clip.duration
}

/** True when `candidate` overlaps any clip in `clips` by more than EPS.
 *  Exactly-touching edges (end == start) are NOT an overlap. */
function overlapsAny(clips: TimelineClip[], candidate: TimelineClip, ignoreId?: string): boolean {
    const cs = candidate.timelineStart
    const ce = clipEnd(candidate)
    for (const c of clips) {
        if (ignoreId !== undefined && c.id === ignoreId) continue
        if (cs < clipEnd(c) - EPS && c.timelineStart < ce - EPS) return true
    }
    return false
}

/** Return new tracks with track `ti`'s clips replaced (kept sorted by caller).
 *  Spreads the track so lane flags (muted/solo/enabled) survive clip edits.
 *  Pinned by the lane-flags test in video-timeline-transitions.test.tsx. */
function withTrackClips(tracks: TimelineTrack[], ti: number, clips: TimelineClip[]): TimelineTrack[] {
    return tracks.map((t, i) => (i === ti ? { ...t, clips } : t))
}

function sortedByStart(clips: TimelineClip[]): TimelineClip[] {
    return [...clips].sort((a, b) => a.timelineStart - b.timelineStart)
}

/** Re-clamp a clip's fades to its (possibly just-changed) duration with the
 *  fade-in-priority rule, preserving the "combined <= duration" invariant
 *  that trim / speed edits would otherwise break. Fields prune back to absent
 *  at zero (mirrors applyFades). Returns the clip unchanged when in bounds. */
function withClampedFades(clip: TimelineClip): TimelineClip {
    const fi0 = clip.fadeInSec ?? 0
    const fo0 = clip.fadeOutSec ?? 0
    if (fi0 <= 0 && fo0 <= 0) return clip
    const fi = Math.min(fi0, clip.duration)
    const fo = Math.min(fo0, Math.max(0, clip.duration - fi))
    if (fi === fi0 && fo === fo0) return clip
    const updated: TimelineClip = { ...clip }
    if (fi > EPS) updated.fadeInSec = fi; else delete updated.fadeInSec
    if (fo > EPS) updated.fadeOutSec = fo; else delete updated.fadeOutSec
    return updated
}

// Queries

/** Locate a clip by id. Returns its position + the clip, or null. */
export function findClip(
    tracks: TimelineTrack[],
    clipId: string,
): { trackIndex: number; clipIndex: number; clip: TimelineClip } | null {
    for (let ti = 0; ti < tracks.length; ti++) {
        const ci = tracks[ti].clips.findIndex(c => c.id === clipId)
        if (ci >= 0) return { trackIndex: ti, clipIndex: ci, clip: tracks[ti].clips[ci] }
    }
    return null
}

/** Timeline length = the latest clip end across all tracks (0 when empty). */
export function computeCompositionDuration(tracks: TimelineTrack[]): number {
    let max = 0
    for (const track of tracks) {
        for (const c of track.clips) {
            const end = clipEnd(c)
            if (end > max) max = end
        }
    }
    return max
}

// Edit operations

/** Insert `clip` into `trackIndex`, keeping the track sorted. Null when the
 *  track index is out of range, the clip has non-positive duration, or it would
 *  overlap an existing clip in that track. */
export function placeClip(
    tracks: TimelineTrack[],
    trackIndex: number,
    clip: TimelineClip,
): TimelineTrack[] | null {
    if (trackIndex < 0 || trackIndex >= tracks.length) return null
    if (clip.duration <= 0) return null
    // Universal tracks (#415 rev): any clip kind on any lane. Video clips
    // composite by track order; audio clips always mix. No kind gate on placement.
    if (overlapsAny(tracks[trackIndex].clips, clip)) return null
    return withTrackClips(tracks, trackIndex, sortedByStart([...tracks[trackIndex].clips, clip]))
}

/** Move a clip to a new start (and optionally a new track). timelineStart is
 *  clamped to >= 0. Null when the clip is unknown, the target track is out of
 *  range, or the destination overlaps another clip. */
export function moveClip(
    tracks: TimelineTrack[],
    clipId: string,
    newTimelineStart: number,
    newTrackIndex?: number,
): TimelineTrack[] | null {
    const found = findClip(tracks, clipId)
    if (!found) return null
    const targetTrack = newTrackIndex ?? found.trackIndex
    if (targetTrack < 0 || targetTrack >= tracks.length) return null

    const moved: TimelineClip = { ...found.clip, timelineStart: Math.max(0, newTimelineStart) }
    // Remove from its current track first so a same-track move doesn't self-overlap.
    const removed = withTrackClips(tracks, found.trackIndex,
        tracks[found.trackIndex].clips.filter(c => c.id !== clipId))
    if (overlapsAny(removed[targetTrack].clips, moved)) return null
    return withTrackClips(removed, targetTrack, sortedByStart([...removed[targetTrack].clips, moved]))
}

/** Delete a clip. Null when the clip is unknown. */
export function deleteClip(tracks: TimelineTrack[], clipId: string): TimelineTrack[] | null {
    const found = findClip(tracks, clipId)
    if (!found) return null
    return withTrackClips(tracks, found.trackIndex,
        tracks[found.trackIndex].clips.filter(c => c.id !== clipId))
}

/** Drag the left edge to `newTimelineStart`. sourceIn shifts by the delta so the
 *  source END stays put; clamped to [prevClipEnd, clipEnd - EPS] and sourceIn
 *  >= 0. Returns the clamped result (only null when the clip is unknown) so
 *  drag-trims feel continuous. `maxSourceDuration` is accepted for signature
 *  symmetry but does not bind here (the source end is invariant under a start
 *  trim). */
export function trimClipStart(
    tracks: TimelineTrack[],
    clipId: string,
    newTimelineStart: number,
    maxSourceDuration?: number,
): TimelineTrack[] | null {
    const found = findClip(tracks, clipId)
    if (!found) return null
    const { trackIndex, clipIndex, clip } = found
    const clips = tracks[trackIndex].clips
    const prevEnd = clipIndex > 0 ? clipEnd(clips[clipIndex - 1]) : 0
    const oldEnd = clipEnd(clip)

    // Lower bound from the previous clip AND from sourceIn hitting 0.
    const minStartForSource = clip.speed > 0 ? clip.timelineStart - clip.sourceIn / clip.speed : prevEnd
    const lowerBound = Math.max(prevEnd, minStartForSource)
    const start = Math.max(lowerBound, Math.min(newTimelineStart, oldEnd - EPS))

    const newSourceIn = Math.max(0, clip.sourceIn + (start - clip.timelineStart) * clip.speed)
    const trimmedRaw: TimelineClip = { ...clip, timelineStart: start, sourceIn: newSourceIn, duration: oldEnd - start }
    // Volume envelope (#448): the window [start-oldStart, oldDuration] keeps
    // the curve at its absolute timeline position through the trim.
    const startRamps = rampsForWindow(clip, start - clip.timelineStart, clip.duration)
    if (startRamps) trimmedRaw.volumeRamps = startRamps; else delete trimmedRaw.volumeRamps
    const startKeys = keysForWindow(clip, start - clip.timelineStart, clip.duration)
    if (startKeys) trimmedRaw.transformKeys = startKeys; else delete trimmedRaw.transformKeys
    const updated = withClampedFades(trimmedRaw)
    return withTrackClips(tracks, trackIndex, clips.map((c, i) => (i === clipIndex ? updated : c)))
}

/** Drag the right edge to `newEnd`. Clamped to [start + EPS, nextClipStart] and,
 *  when `maxSourceDuration` is given, so sourceIn + duration*speed <=
 *  maxSourceDuration. Returns the clamped result (only null when the clip is
 *  unknown). */
export function trimClipEnd(
    tracks: TimelineTrack[],
    clipId: string,
    newEnd: number,
    maxSourceDuration?: number,
): TimelineTrack[] | null {
    const found = findClip(tracks, clipId)
    if (!found) return null
    const { trackIndex, clipIndex, clip } = found
    const clips = tracks[trackIndex].clips
    const nextStart = clipIndex < clips.length - 1 ? clips[clipIndex + 1].timelineStart : Infinity

    const end = Math.max(clip.timelineStart + EPS, Math.min(newEnd, nextStart))
    let newDuration = end - clip.timelineStart
    // Looped clips (#477) trim to ANY length — the source wraps.
    if (!clip.loop && maxSourceDuration !== undefined && clip.speed > 0) {
        const maxDuration = (maxSourceDuration - clip.sourceIn) / clip.speed
        if (newDuration > maxDuration) newDuration = maxDuration
    }
    newDuration = Math.max(EPS, newDuration)

    const endTrimRaw: TimelineClip = { ...clip, duration: newDuration }
    const endRamps = rampsForWindow(clip, 0, newDuration)
    if (endRamps) endTrimRaw.volumeRamps = endRamps; else delete endTrimRaw.volumeRamps
    const endKeys = keysForWindow(clip, 0, newDuration)
    if (endKeys) endTrimRaw.transformKeys = endKeys; else delete endTrimRaw.transformKeys
    const updated = withClampedFades(endTrimRaw)
    return withTrackClips(tracks, trackIndex, clips.map((c, i) => (i === clipIndex ? updated : c)))
}

/** Nudge a clip by deltaSec on its own lane, CLAMPING into the gap between
 *  its neighbors (unlike the all-or-nothing moveClip) so an arrow-key nudge
 *  lands flush against an obstruction instead of no-oping. Null when the
 *  clip is unknown; returns the tracks unchanged when there is no room. */
export function nudgeClip(tracks: TimelineTrack[], clipId: string, deltaSec: number): TimelineTrack[] | null {
    const found = findClip(tracks, clipId)
    if (!found) return null
    const { trackIndex, clipIndex, clip } = found
    const clips = tracks[trackIndex].clips
    const prevEnd = clipIndex > 0 ? clipEnd(clips[clipIndex - 1]) : 0
    const nextStart = clipIndex < clips.length - 1 ? clips[clipIndex + 1].timelineStart : Infinity
    const target = Math.max(Math.max(0, prevEnd), Math.min(clip.timelineStart + deltaSec, nextStart - clip.duration))
    if (Math.abs(target - clip.timelineStart) <= EPS) return tracks
    return moveClip(tracks, clipId, target)
}

/** Ripple-trim a clip's right edge: retrim to `newEnd` AND shift every LATER
 *  clip on the lane by the same delta, so downstream content follows the cut
 *  with its gaps preserved. Unlike trimClipEnd there is no next-clip clamp -
 *  the followers move (both directions). Clamps to start+EPS and the source
 *  tail when known; fades re-clamp. Null when the clip is unknown; unchanged
 *  when the clamped end lands where it already was. */
export function rippleTrimClipEnd(
    tracks: TimelineTrack[],
    clipId: string,
    newEnd: number,
    maxSourceDuration?: number,
): TimelineTrack[] | null {
    const found = findClip(tracks, clipId)
    if (!found) return null
    const { trackIndex, clipIndex, clip } = found
    let newDuration = Math.max(EPS, newEnd - clip.timelineStart)
    // Looped clips (#477) trim to ANY length — the source wraps.
    if (!clip.loop && maxSourceDuration !== undefined && clip.speed > 0) {
        newDuration = Math.min(newDuration, Math.max(EPS, (maxSourceDuration - clip.sourceIn) / clip.speed))
    }
    const delta = newDuration - clip.duration
    if (Math.abs(delta) <= EPS) return tracks
    const clips = tracks[trackIndex].clips
    const updated = clips.map((c, i) =>
        i === clipIndex ? withClampedFades({ ...c, duration: newDuration })
        : i > clipIndex ? { ...c, timelineStart: c.timelineStart + delta }
        : c)
    return withTrackClips(tracks, trackIndex, updated)
}

/** Roll the shared boundary of two ABUTTING same-lane clips: the boundary
 *  moves, the left clip's out-point and the right clip's in-point retrim in
 *  lockstep, and NOTHING else changes (total span fixed - followers never
 *  move). Clamped inside both clips, by the right clip's sourceIn floor (its
 *  in-point cannot rewind past source 0), and by the left clip's source tail
 *  when its source duration is known. Fades re-clamp. Null when the clips
 *  are unknown or not adjacent-and-abutting on one lane; unchanged when the
 *  clamps leave no room to roll. */
export function rollEdit(
    tracks: TimelineTrack[],
    leftClipId: string,
    rightClipId: string,
    newBoundary: number,
    leftMaxSourceDuration?: number,
): TimelineTrack[] | null {
    const a = findClip(tracks, leftClipId)
    const b = findClip(tracks, rightClipId)
    if (!a || !b) return null
    if (a.trackIndex !== b.trackIndex || b.clipIndex !== a.clipIndex + 1) return null
    const left = a.clip
    const right = b.clip
    const rightEnd = clipEnd(right)
    if (Math.abs(clipEnd(left) - right.timelineStart) > EPS) return null   // not abutting

    let lo = left.timelineStart + EPS
    if (right.speed > 0) lo = Math.max(lo, right.timelineStart - right.sourceIn / right.speed)
    let hi = rightEnd - EPS
    if (leftMaxSourceDuration !== undefined && left.speed > 0) {
        hi = Math.min(hi, left.timelineStart + (leftMaxSourceDuration - left.sourceIn) / left.speed)
    }
    if (hi < lo) return tracks   // no room: no-op
    const bnd = Math.max(lo, Math.min(newBoundary, hi))

    const newLeft = withClampedFades({ ...left, duration: bnd - left.timelineStart })
    const newRight = withClampedFades({
        ...right,
        timelineStart: bnd,
        sourceIn: Math.max(0, right.sourceIn + (bnd - right.timelineStart) * right.speed),
        duration: rightEnd - bnd,
    })
    const clips = tracks[a.trackIndex].clips.map((c, i) =>
        i === a.clipIndex ? newLeft : i === b.clipIndex ? newRight : c)
    return withTrackClips(tracks, a.trackIndex, clips)
}

/** Expand a clip to its FULL source: sourceIn -> 0 and duration ->
 *  sourceDurationSec / speed, with timelineStart UNCHANGED - so clips earlier
 *  on the lane never move - and every LATER clip on the same lane shifted
 *  right by the overlap the expansion creates (one uniform delta, so their
 *  relative gaps survive). Other lanes are untouched (cross-lane overlap is
 *  legal - lanes composite). Returns the tracks unchanged when the clip
 *  already spans its full source; null when the clip is unknown or
 *  speed/sourceDuration are degenerate. */
export function expandClipToFullSource(
    tracks: TimelineTrack[],
    clipId: string,
    sourceDurationSec: number,
): TimelineTrack[] | null {
    const found = findClip(tracks, clipId)
    if (!found) return null
    if (!(sourceDurationSec > 0)) return null
    const { trackIndex, clipIndex, clip } = found
    if (!(clip.speed > 0)) return null
    const newDuration = sourceDurationSec / clip.speed
    if (clip.sourceIn <= EPS && Math.abs(newDuration - clip.duration) <= EPS) return tracks
    const clips = tracks[trackIndex].clips
    const newEnd = clip.timelineStart + newDuration
    const nextClip = clips[clipIndex + 1]
    const delta = nextClip ? Math.max(0, newEnd - nextClip.timelineStart) : 0
    const updated = clips.map((c, i) => {
        if (i === clipIndex) return { ...c, sourceIn: 0, duration: newDuration }
        if (i > clipIndex && delta > 0) return { ...c, timelineStart: c.timelineStart + delta }
        return c
    })
    return withTrackClips(tracks, trackIndex, updated)
}

/** Split a clip at `timelineTime` into two abutting clips (the second gets a
 *  fresh id and its sourceIn advanced). Null when the split point is not
 *  strictly inside the clip. */
export function splitClipAt(
    tracks: TimelineTrack[],
    clipId: string,
    timelineTime: number,
): TimelineTrack[] | null {
    const found = findClip(tracks, clipId)
    if (!found) return null
    const { trackIndex, clipIndex, clip } = found
    const start = clip.timelineStart
    const end = clipEnd(clip)
    if (timelineTime <= start + EPS || timelineTime >= end - EPS) return null

    const firstDuration = timelineTime - start
    // Fades stay on the OUTER edges: the first half keeps the fade-in, the
    // second half the fade-out - a naive {...clip} copy would fade both halves
    // at the cut, inventing a mid-clip dip that was never there. Drop the
    // opposite edge BEFORE clamping so the surviving fade may use the full
    // half duration.
    const firstRaw: TimelineClip = { ...clip, duration: firstDuration }
    delete firstRaw.fadeOutSec
    // The junction dissolve (#446) lives at the ORIGINAL out edge, which the
    // SECOND half now owns; a naive copy would leave a stale dissolve at the
    // fresh cut too.
    delete firstRaw.transitionOut
    // Volume envelope (#448): each half gets the EXACT sub-window (interior
    // points + synthetic boundary points), so the audible curve is unchanged.
    const firstRamps = rampsForWindow(clip, 0, firstDuration)
    if (firstRamps) firstRaw.volumeRamps = firstRamps; else delete firstRaw.volumeRamps
    const firstKeys = keysForWindow(clip, 0, firstDuration)
    if (firstKeys) firstRaw.transformKeys = firstKeys; else delete firstRaw.transformKeys
    const first = withClampedFades(firstRaw)
    const secondRaw: TimelineClip = {
        ...clip,
        id: generateClipId(),
        timelineStart: timelineTime,
        duration: end - timelineTime,
        sourceIn: clip.sourceIn + firstDuration * clip.speed,
    }
    delete secondRaw.fadeInSec
    const secondRamps = rampsForWindow(clip, firstDuration, end - start)
    if (secondRamps) secondRaw.volumeRamps = secondRamps; else delete secondRaw.volumeRamps
    const secondKeys = keysForWindow(clip, firstDuration, end - start)
    if (secondKeys) secondRaw.transformKeys = secondKeys; else delete secondRaw.transformKeys
    const second = withClampedFades(secondRaw)
    const clips = tracks[trackIndex].clips
    const newClips = [...clips.slice(0, clipIndex), first, second, ...clips.slice(clipIndex + 1)]
    return withTrackClips(tracks, trackIndex, newClips)
}

/** Re-join two clips into one (keeping A's id). Only valid when they are on the
 *  same track, adjacent with A immediately before B, share sourceGuid + speed,
 *  and are BOTH timeline-contiguous and source-contiguous. Null otherwise. */
export function mergeClips(
    tracks: TimelineTrack[],
    clipIdA: string,
    clipIdB: string,
): TimelineTrack[] | null {
    const a = findClip(tracks, clipIdA)
    const b = findClip(tracks, clipIdB)
    if (!a || !b) return null
    if (a.trackIndex !== b.trackIndex) return null
    if (b.clipIndex !== a.clipIndex + 1) return null  // A immediately before B

    const ca = a.clip
    const cb = b.clip
    if (ca.sourceGuid !== cb.sourceGuid) return null
    if (Math.abs(ca.speed - cb.speed) > EPS) return null
    if (Math.abs(clipEnd(ca) - cb.timelineStart) > EPS) return null                       // timeline-contiguous
    if (Math.abs(cb.sourceIn - (ca.sourceIn + ca.duration * ca.speed)) > EPS) return null // source-contiguous

    // The merged clip's edges are A's left + B's right, so it keeps A's
    // fade-in and takes B's fade-out (A's fade-out belonged to the seam).
    // Same rule for the junction dissolve (#446): A's belonged to the seam
    // being erased; B's out-edge dissolve survives as the merged out edge.
    const merged: TimelineClip = { ...ca, duration: ca.duration + cb.duration }
    if (cb.fadeOutSec !== undefined) merged.fadeOutSec = cb.fadeOutSec
    else delete merged.fadeOutSec
    if (cb.transitionOut !== undefined) merged.transitionOut = cb.transitionOut
    else delete merged.transitionOut
    // Volume envelope (#448): when EITHER side has one, the merged clip gets
    // A's exact window followed by B's shifted by A's duration - a side
    // without ramps contributes its flat volume as held boundary points.
    if (ca.volumeRamps?.length || cb.volumeRamps?.length) {
        const aPts = rampsForWindow(ca, 0, ca.duration) ?? [{ t: 0, v: ca.volume ?? 1 }, { t: ca.duration, v: ca.volume ?? 1 }]
        const bPts = (rampsForWindow(cb, 0, cb.duration) ?? [{ t: 0, v: cb.volume ?? 1 }, { t: cb.duration, v: cb.volume ?? 1 }])
            .map(pnt => ({ t: pnt.t + ca.duration, v: pnt.v }))
        merged.volumeRamps = [...aPts, ...bPts]
    } else {
        delete merged.volumeRamps
    }
    // Transform keys (#448 L1b): same window discipline; a keyless side holds
    // its static transform via the boundary snapshots.
    if (ca.transformKeys?.length || cb.transformKeys?.length) {
        const aK = keysForWindow(ca, 0, ca.duration) ?? [{ t: 0, ...transformAtTime(ca, 0) }, { t: ca.duration, ...transformAtTime(ca, 0) }]
        const bK = (keysForWindow(cb, 0, cb.duration) ?? [{ t: 0, ...transformAtTime(cb, 0) }, { t: cb.duration, ...transformAtTime(cb, 0) }])
            .map(k => ({ ...k, t: k.t + ca.duration }))
        merged.transformKeys = [...aK, ...bK]
    } else {
        delete merged.transformKeys
    }
    const clips = tracks[a.trackIndex].clips
    const newClips = [...clips.slice(0, a.clipIndex), merged, ...clips.slice(b.clipIndex + 1)]
    return withTrackClips(tracks, a.trackIndex, newClips)
}

/** Change a clip's speed, keeping timelineStart + sourceIn + source span fixed
 *  (so newDuration = sourceSpan / speed). If the new duration would overlap the
 *  next clip, it's clamped to the gap (cutting the source tail). Null when
 *  speed <= 0 or the clamp leaves no room. */
export function setClipSpeed(
    tracks: TimelineTrack[],
    clipId: string,
    speed: number,
    maxSourceDuration?: number,
): TimelineTrack[] | null {
    if (speed <= 0) return null
    const found = findClip(tracks, clipId)
    // A held clip (speed 0: a still, video/still.ts) has no rate to change.
    if (!found || found.clip.speed <= 0) return null
    const { trackIndex, clipIndex, clip } = found
    const clips = tracks[trackIndex].clips

    const sourceSpan = clip.duration * clip.speed  // held constant
    let newDuration = sourceSpan / speed

    const nextStart = clipIndex < clips.length - 1 ? clips[clipIndex + 1].timelineStart : Infinity
    const maxByGap = nextStart - clip.timelineStart
    if (newDuration > maxByGap) newDuration = maxByGap
    if (maxSourceDuration !== undefined) {
        const maxDuration = (maxSourceDuration - clip.sourceIn) / speed
        if (newDuration > maxDuration) newDuration = maxDuration
    }
    if (newDuration <= EPS) return null

    const speedRaw: TimelineClip = { ...clip, speed, duration: newDuration }
    // Volume envelope (#448): a speed change rescales the clip's content
    // timing, so point times scale proportionally to keep the curve aligned
    // with the same media moments.
    if (clip.volumeRamps && clip.volumeRamps.length > 0 && clip.duration > EPS) {
        const k = newDuration / clip.duration
        speedRaw.volumeRamps = clip.volumeRamps.map(pnt => ({ t: pnt.t * k, v: pnt.v }))
    }
    if (clip.transformKeys && clip.transformKeys.length > 0 && clip.duration > EPS) {
        const k = newDuration / clip.duration
        speedRaw.transformKeys = clip.transformKeys.map(key => ({ ...key, t: key.t * k }))
    }
    const updated = withClampedFades(speedRaw)
    return withTrackClips(tracks, trackIndex, clips.map((c, i) => (i === clipIndex ? updated : c)))
}

// Ripple delete / audio detach (#419 V1e)

/** Remove `deleted` from a lane and shift every clip that starts at/after it
 *  left by its duration (closes the gap). Clips before it are untouched. */
function rippleLaneClips(clips: TimelineClip[], deleted: TimelineClip): TimelineClip[] {
    return clips
        .filter(c => c.id !== deleted.id)
        .map(c => c.timelineStart >= deleted.timelineStart - EPS
            ? { ...c, timelineStart: Math.max(0, c.timelineStart - deleted.duration) }
            : c)
}

/** True when any two clips in a sorted lane overlap by more than EPS. */
function laneHasOverlap(sortedClips: TimelineClip[]): boolean {
    for (let i = 1; i < sortedClips.length; i++) {
        if (sortedClips[i].timelineStart < clipEnd(sortedClips[i - 1]) - EPS) return true
    }
    return false
}

/** Ripple-delete a clip: remove it and close the gap by shifting every LATER
 *  clip on the SAME lane left by the deleted duration. `trackIdx` is accepted for
 *  call-site symmetry but the clip's actual lane is authoritative. Pure/immutable;
 *  null when unknown or (guard) a shifted clip would overlap. */
export function rippleDeleteClip(tracks: TimelineTrack[], trackIdx: number, clipId: string): TimelineTrack[] | null {
    const found = findClip(tracks, clipId)
    if (!found) return null
    const rippled = sortedByStart(rippleLaneClips(tracks[found.trackIndex].clips, found.clip))
    if (laneHasOverlap(rippled)) return null
    return withTrackClips(tracks, found.trackIndex, rippled)
}

/** Detach a VIDEO clip's embedded audio into an INDEPENDENT audio clip
 *  (#419 V1e). Inserts a NEW track directly below the
 *  video's track (visually LOWER on screen - a lower lane index; #419 V1f) and
 *  places the audio clip there (same source + geometry, audio kind, NO linkId),
 *  and persists audioEnabled=false on the video so its embedded audio goes silent
 *  - the new clip carries the sound. No-op (returns the same tracks) on an
 *  audio-kind clip or at the track cap (the UI shows a toast). Null when the clip
 *  is unknown. */
export function detachAudio(tracks: TimelineTrack[], clipId: string, maxTracks = 6): TimelineTrack[] | null {
    const found = findClip(tracks, clipId)
    if (!found) return null
    if (normalizeKind(found.clip.kind) === "audio") return tracks
    if (tracks.length >= maxTracks) return tracks   // cap: no-op (UI toast)
    const silenced = setClipAudioEnabled(tracks, clipId, false) ?? tracks
    const video = findClip(silenced, clipId)!.clip
    // Insert the new lane AT the video's index (lower index = lower on screen, per
    // computeTimelineLaneLayout's highest-index-at-top convention): the video
    // shifts up to trackIndex+1 and the audio lands directly BELOW it.
    const withLane = insertTrackAt(silenced, found.trackIndex)
    const audio: TimelineClip = {
        id: generateClipId(),
        sourceGuid: video.sourceGuid,
        timelineStart: video.timelineStart,
        duration: video.duration,
        sourceIn: video.sourceIn,
        speed: video.speed,
        kind: "audio",
    }
    return placeClip(withLane, found.trackIndex, audio) ?? withLane
}

// Audio ops (#415)

/** Set a clip's LINEAR volume, clamped to [0, 2]. Null when the clip is unknown. */
export function setClipVolume(tracks: TimelineTrack[], clipId: string, volume: number): TimelineTrack[] | null {
    const found = findClip(tracks, clipId)
    if (!found) return null
    const v = Math.max(0, Math.min(2, volume))
    const updated: TimelineClip = { ...found.clip, volume: v }
    return withTrackClips(tracks, found.trackIndex,
        tracks[found.trackIndex].clips.map(c => (c.id === clipId ? updated : c)))
}

/** VIDEO clip: enable/disable the implicit embedded audio (absent = enabled).
 *  Setting enabled clears the field back to the default. Null when unknown. */
export function setClipAudioEnabled(tracks: TimelineTrack[], clipId: string, enabled: boolean): TimelineTrack[] | null {
    const found = findClip(tracks, clipId)
    if (!found) return null
    const updated: TimelineClip = { ...found.clip }
    if (enabled) delete updated.audioEnabled
    else updated.audioEnabled = false
    return withTrackClips(tracks, found.trackIndex,
        tracks[found.trackIndex].clips.map(c => (c.id === clipId ? updated : c)))
}

/** Set a clip's mute flag. Null when the clip is unknown. */
export function setClipMuted(tracks: TimelineTrack[], clipId: string, muted: boolean): TimelineTrack[] | null {
    const found = findClip(tracks, clipId)
    if (!found) return null
    const updated: TimelineClip = { ...found.clip, muted }
    return withTrackClips(tracks, found.trackIndex,
        tracks[found.trackIndex].clips.map(c => (c.id === clipId ? updated : c)))
}

// Transforms / fit / fades (#419 V1)

/** Prune identity/default values so a transform stays minimal. Returns
 *  undefined when nothing meaningful remains (the field should be dropped). */
function pruneTransform(t: ClipTransform): ClipTransform | undefined {
    const out: ClipTransform = {}
    if (t.x !== undefined && Math.abs(t.x) > EPS) out.x = t.x
    if (t.y !== undefined && Math.abs(t.y) > EPS) out.y = t.y
    if (t.scale !== undefined && Math.abs(t.scale - 1) > EPS) out.scale = t.scale
    if (t.rotation !== undefined && Math.abs(t.rotation) > EPS) out.rotation = t.rotation
    if (t.opacity !== undefined && t.opacity < 1 - EPS) out.opacity = Math.max(0, Math.min(1, t.opacity))
    return Object.keys(out).length > 0 ? out : undefined
}

/** Set a VIDEO clip's fit mode ("fit" is pruned as the default). No-op with a
 *  warning on an audio-kind clip (fit is a video concept). Null when unknown. */
export function setClipFit(tracks: TimelineTrack[], clipId: string, fit: ClipFitMode): TimelineTrack[] | null {
    const found = findClip(tracks, clipId)
    if (!found) return null
    if (normalizeKind(found.clip.kind) === "audio") {
        console.warn("[timelineOps] setClipFit: fit is a video-clip concept; no-op on audio clip", clipId)
        return tracks
    }
    const updated: TimelineClip = { ...found.clip }
    if (fit === "fit") delete updated.fit
    else updated.fit = fit
    return withTrackClips(tracks, found.trackIndex,
        tracks[found.trackIndex].clips.map(c => (c.id === clipId ? updated : c)))
}

/** Partial-merge a VIDEO clip's transform + prune identity values (drops the
 *  field entirely when empty). No-op+warn on audio-kind. Null when unknown. */
export function setClipTransform(tracks: TimelineTrack[], clipId: string, partial: Partial<ClipTransform>): TimelineTrack[] | null {
    const found = findClip(tracks, clipId)
    if (!found) return null
    if (normalizeKind(found.clip.kind) === "audio") {
        console.warn("[timelineOps] setClipTransform: transform is a video-clip concept; no-op on audio clip", clipId)
        return tracks
    }
    const merged: ClipTransform = { ...(found.clip.transform ?? {}), ...partial }
    const pruned = pruneTransform(merged)
    const updated: TimelineClip = { ...found.clip }
    if (pruned) updated.transform = pruned
    else delete updated.transform
    return withTrackClips(tracks, found.trackIndex,
        tracks[found.trackIndex].clips.map(c => (c.id === clipId ? updated : c)))
}

/** Set fade seconds on a clip. The same seconds drive a video clip's opacity
 *  ramp and an audio clip's gain ramp. Each fade
 *  clamps to >= 0; combined <= duration with fade-in taking priority. An
 *  undefined argument leaves that side unchanged. Null when unknown. */
export function setClipFades(tracks: TimelineTrack[], clipId: string, fadeInSec?: number, fadeOutSec?: number): TimelineTrack[] | null {
    const found = findClip(tracks, clipId)
    if (!found) return null
    return applyFades(tracks, clipId, fadeInSec, fadeOutSec)
}

function applyFades(tracks: TimelineTrack[], clipId: string, fadeIn?: number, fadeOut?: number): TimelineTrack[] | null {
    const found = findClip(tracks, clipId)
    if (!found) return null
    const dur = found.clip.duration
    let fi = fadeIn !== undefined ? Math.max(0, fadeIn) : (found.clip.fadeInSec ?? 0)
    let fo = fadeOut !== undefined ? Math.max(0, fadeOut) : (found.clip.fadeOutSec ?? 0)
    fi = Math.min(fi, dur)
    fo = Math.min(fo, Math.max(0, dur - fi))   // combined <= duration, fade-in priority
    const updated: TimelineClip = { ...found.clip }
    if (fi > EPS) updated.fadeInSec = fi; else delete updated.fadeInSec
    if (fo > EPS) updated.fadeOutSec = fo; else delete updated.fadeOutSec
    return withTrackClips(tracks, found.trackIndex,
        tracks[found.trackIndex].clips.map(c => (c.id === clipId ? updated : c)))
}

/** Set an audio track's mute flag. Null when the index is out of range. */
export function setTrackMuted(tracks: TimelineTrack[], trackIndex: number, muted: boolean): TimelineTrack[] | null {
    if (trackIndex < 0 || trackIndex >= tracks.length) return null
    return tracks.map((t, i) => (i === trackIndex ? { ...t, muted } : t))
}

/** Set an audio track's solo flag. Null when the index is out of range. */
export function setTrackSolo(tracks: TimelineTrack[], trackIndex: number, solo: boolean): TimelineTrack[] | null {
    if (trackIndex < 0 || trackIndex >= tracks.length) return null
    return tracks.map((t, i) => (i === trackIndex ? { ...t, solo } : t))
}

// Tracks
// Tracks are UNIVERSAL (#415 rev): any clip kind on any lane. Video clips
// composite by track order (highest index = topmost layer); audio clips mix.
// A track.kind on old params is ignored.

/** Append an empty track (the new top lane / highest index). */
export function addTrack(tracks: TimelineTrack[]): TimelineTrack[] {
    return [...tracks, { clips: [] }]
}

/** Insert an empty track at `index` (clamped to [0, length]), shifting later
 *  tracks up. Used by detachAudio + Add Track Above/Below (#419 V1e). */
export function insertTrackAt(tracks: TimelineTrack[], index: number): TimelineTrack[] {
    const i = Math.max(0, Math.min(tracks.length, index))
    const next = tracks.slice()
    next.splice(i, 0, { clips: [] })
    return next
}

/** Remove the track at `index` (and all its clips) as one commit. Returns the
 *  tracks unchanged when the index is out of range or it is the LAST track (a
 *  timeline always keeps at least one lane). (#419 V1e) */
export function removeTrackAt(tracks: TimelineTrack[], index: number): TimelineTrack[] {
    if (index < 0 || index >= tracks.length || tracks.length <= 1) return tracks
    return tracks.filter((_t, i) => i !== index)
}

/** Toggle a track's `enabled` flag (absent = enabled). A DISABLED lane's clips
 *  are dropped from the baked descriptor (layer visibility). Setting enabled
 *  clears the field back to the default. Null when the index is out of range. (#419 V1e) */
export function setTrackEnabled(tracks: TimelineTrack[], index: number, enabled: boolean): TimelineTrack[] | null {
    if (index < 0 || index >= tracks.length) return null
    const updated: TimelineTrack = { ...tracks[index] }
    if (enabled) delete updated.enabled
    else updated.enabled = false
    return tracks.map((t, i) => (i === index ? updated : t))
}

// Snapping

/** Sorted, EPS-deduped times of every clip edge plus 0 (and any opts.extra).
 *  Used to snap drags to clip boundaries and the timeline origin. */
export function collectSnapCandidates(tracks: TimelineTrack[], opts?: SnapCandidateOptions): number[] {
    const times: number[] = [0]
    for (const track of tracks) {
        for (const c of track.clips) {
            if (opts?.excludeClipIds?.includes(c.id)) continue
            times.push(c.timelineStart)
            times.push(clipEnd(c))
        }
    }
    if (opts?.extra) times.push(...opts.extra)
    times.sort((a, b) => a - b)
    const out: number[] = []
    for (const t of times) {
        if (out.length === 0 || t - out[out.length - 1] > EPS) out.push(t)
    }
    return out
}

/** Snap `t` to the nearest candidate within `threshold`, else return `t`. */
export function snapTime(t: number, candidates: number[], threshold: number): number {
    let best = t
    let bestDist = threshold
    for (const c of candidates) {
        const d = Math.abs(c - t)
        if (d <= bestDist) {
            bestDist = d
            best = c
        }
    }
    return best
}

// Transitions (#446): same-lane dissolve at a clip's OUT junction

/** The next clip sitting FLUSH against `clip`'s end on the same lane
 *  (|end - next.timelineStart| <= EPS), or null. */
export function adjacentNextClip(track: TimelineTrack, clip: TimelineClip): TimelineClip | null {
    const end = clip.timelineStart + clip.duration
    let best: TimelineClip | null = null
    for (const c of track.clips) {
        if (c.id === clip.id) continue
        if (Math.abs(c.timelineStart - end) <= EPS) {
            if (!best || c.timelineStart < best.timelineStart) best = c
        }
    }
    return best
}

// Loop (#477)

/** Toggle a clip's loop. Turning loop OFF re-clamps the duration to the
 *  source tail (the invariant every non-looped clip holds); turning it ON
 *  never changes the window — the user extends via the right-edge trim.
 *  Null when the clip is unknown or the toggle is a no-op. */
export function setClipLoop(
    tracks: TimelineTrack[],
    clipId: string,
    loop: boolean,
    getSourceDuration?: GetSourceDuration,
): TimelineTrack[] | null {
    const found = findClip(tracks, clipId)
    if (!found) return null
    const { trackIndex, clip } = found
    if (loop === (clip.loop === true)) return null
    let updated: TimelineClip
    if (loop) {
        updated = { ...clip, loop: true }
    } else {
        updated = { ...clip }
        delete updated.loop
        const srcDur = getSourceDuration?.(clip.sourceGuid)
        if (srcDur !== undefined && clip.speed > 0) {
            const maxDuration = Math.max(EPS, (srcDur - clip.sourceIn) / clip.speed)
            if (updated.duration > maxDuration) {
                const shrunk: TimelineClip = { ...updated, duration: maxDuration }
                const ramps = rampsForWindow(clip, 0, maxDuration)
                if (ramps) shrunk.volumeRamps = ramps; else delete shrunk.volumeRamps
                const keys = keysForWindow(clip, 0, maxDuration)
                if (keys) shrunk.transformKeys = keys; else delete shrunk.transformKeys
                updated = withClampedFades(shrunk)
            }
        }
    }
    return withTrackClips(tracks, trackIndex,
        tracks[trackIndex].clips.map(c => (c.id === clipId ? updated : c)))
}

/** Extend to End (#991): run the clip to the composition's end, the latest
 *  end of every OTHER clip, stopping at the next clip on its own lane. A clip
 *  whose source would run out first turns Loop on, so the one gesture reaches
 *  the end. Null when the clip is unknown or already reaches that end. */
export function extendClipToEnd(
    tracks: TimelineTrack[],
    clipId: string,
    getSourceDuration?: GetSourceDuration,
): TimelineTrack[] | null {
    const found = findClip(tracks, clipId)
    if (!found) return null
    const { trackIndex, clipIndex, clip } = found
    let end = 0
    for (const t of tracks) for (const c of t.clips) if (c.id !== clipId) end = Math.max(end, clipEnd(c))
    const next = tracks[trackIndex].clips[clipIndex + 1]
    if (next) end = Math.min(end, next.timelineStart)
    if (end <= clipEnd(clip) + EPS) return null
    const srcDur = getSourceDuration?.(clip.sourceGuid)
    const runsOut = srcDur !== undefined && clip.speed > 0
        && clip.sourceIn + (end - clip.timelineStart) * clip.speed > srcDur + EPS
    const base = runsOut && clip.loop !== true ? setClipLoop(tracks, clipId, true) ?? tracks : tracks
    const extended = trimClipEnd(base, clipId, end, srcDur)
    const after = extended ? findClip(extended, clipId)?.clip : undefined
    return after && clipEnd(after) > clipEnd(clip) + EPS ? extended : null
}

/** Timeline times (clip-relative seconds) where a looped clip's source wraps
 *  back to 0 — the tick-mark positions the clip body renders. Empty when the
 *  clip doesn't loop, the span is unknown/degenerate, or nothing wraps
 *  inside the window. */
export function loopWrapTimes(clip: TimelineClip, sourceSpan: number | undefined): number[] {
    if (clip.loop !== true || sourceSpan === undefined) return []
    if (sourceSpan <= EPS || clip.speed <= 0) return []
    const out: number[] = []
    let t = (sourceSpan - clip.sourceIn) / clip.speed
    const pass = sourceSpan / clip.speed
    while (t < clip.duration - EPS) {
        if (t > EPS) out.push(t)
        t += pass
    }
    return out
}

/** Lower ONE looped clip into plain contiguous segments — the #477 core.
 *  Segment 0 plays [sourceIn .. span); every later segment plays from 0,
 *  the last truncated to the clip's end. Per segment: fadeIn rides the
 *  FIRST, fadeOut + transitionOut ride the LAST, and clip-relative
 *  envelopes (volume ramps, transform keys) are window-sliced so a curve
 *  authored across the whole looped span plays back exactly (the trim/split
 *  machinery, reused). Returns [clip] untouched when the clip doesn't loop,
 *  fits its source, or the span is unknown/degenerate, so callers can
 *  flatMap unconditionally. */
export function expandLoopedTimelineClip(clip: TimelineClip, sourceSpan: number | undefined): TimelineClip[] {
    if (clip.loop !== true) return [clip]
    if (sourceSpan === undefined || sourceSpan <= EPS || clip.speed <= 0) return [clip]
    const sourceIn = Math.max(0, Math.min(clip.sourceIn, sourceSpan - EPS))
    const firstLen = (sourceSpan - sourceIn) / clip.speed
    if (clip.duration <= firstLen + EPS) {
        // Fits inside one pass: emit a plain (loop-stripped) copy so the
        // descriptor never carries the flag.
        const plain: TimelineClip = { ...clip }
        delete plain.loop
        return [plain]
    }
    const passLen = sourceSpan / clip.speed
    const out: TimelineClip[] = []
    let cursor = 0   // clip-relative seconds
    let k = 0
    while (cursor < clip.duration - EPS) {
        const segLen = Math.min(k === 0 ? firstLen : passLen, clip.duration - cursor)
        const seg: TimelineClip = {
            ...clip,
            id: `${clip.id}~loop${k}`,
            timelineStart: clip.timelineStart + cursor,
            duration: segLen,
            sourceIn: k === 0 ? sourceIn : 0,
        }
        delete seg.loop
        // Entrance/exit chrome: first and last segments only.
        if (k > 0) delete seg.fadeInSec
        const last = cursor + segLen >= clip.duration - EPS
        if (!last) { delete seg.fadeOutSec; delete seg.transitionOut }
        // Clip-relative envelopes: slice the authored full-span curve to
        // this segment's window (synthetic boundary points pin the values).
        const ramps = rampsForWindow(clip, cursor, cursor + segLen)
        if (ramps) seg.volumeRamps = ramps; else delete seg.volumeRamps
        const keys = keysForWindow(clip, cursor, cursor + segLen)
        if (keys) seg.transformKeys = keys; else delete seg.transformKeys
        out.push(seg)
        cursor += segLen
        k++
    }
    return out
}

/** Max dissolve duration at the junction. The transition STARTS at the cut,
 *  so only the OUTGOING side needs extra material (it keeps playing under
 *  the incoming for durationSec); the incoming plays its placed content
 *  unchanged. Bounded by the outgoing tail handle (in timeline seconds at
 *  the clip's speed) and both clip durations (the wedge must fit inside
 *  each side of the junction). */
export function maxTransitionDuration(
    outgoing: TimelineClip,
    incoming: TimelineClip,
    getSourceDuration?: GetSourceDuration,
): number {
    const srcDur = getSourceDuration?.(outgoing.sourceGuid)
    const tailHandle = srcDur !== undefined && outgoing.speed > 0
        ? Math.max(0, (srcDur - (outgoing.sourceIn + outgoing.duration * outgoing.speed)) / outgoing.speed)
        : Number.POSITIVE_INFINITY
    return Math.max(0, Math.min(tailHandle, outgoing.duration, incoming.duration))
}

/** Set or clear the transition at a clip's OUT junction. The third arg is
 *  discriminated (#456):
 *  - `null` clears;
 *  - a NUMBER sets the duration, preserving the existing transition's kind
 *    (graphRef included), or creates a default dissolve when none exists;
 *  - a full TransitionOut replaces the entry (how a custom graph installs,
 *    and how the wedge presets force the kind back to dissolve).
 *  VIDEO clips only; requires a flush next clip; the duration clamps to
 *  maxTransitionDuration. Null when unknown clip, wrong kind, no junction,
 *  or a set that clamps to nothing. */
export function setClipTransitionOut(
    tracks: TimelineTrack[],
    clipId: string,
    transition: number | TransitionOut | null,
    getSourceDuration?: GetSourceDuration,
): TimelineTrack[] | null {
    const found = findClip(tracks, clipId)
    if (!found) return null
    if (transition === null) {
        if (found.clip.transitionOut === undefined) return null
        const cleared: TimelineClip = { ...found.clip }
        delete cleared.transitionOut
        return withTrackClips(tracks, found.trackIndex,
            tracks[found.trackIndex].clips.map(c => (c.id === clipId ? cleared : c)))
    }
    if (normalizeKind(found.clip.kind) !== "video") return null
    const next = adjacentNextClip(tracks[found.trackIndex], found.clip)
    if (!next || normalizeKind(next.kind) !== "video") return null
    const max = maxTransitionDuration(found.clip, next, getSourceDuration)
    if (max <= EPS) return null
    const entry: TransitionOut = typeof transition === "number"
        ? { ...(found.clip.transitionOut ?? { type: "dissolve" }), durationSec: transition }
        : transition
    const d = Math.min(Math.max(entry.durationSec, EPS), max)
    const updated: TimelineClip = { ...found.clip, transitionOut: { ...entry, durationSec: d } }
    return withTrackClips(tracks, found.trackIndex,
        tracks[found.trackIndex].clips.map(c => (c.id === clipId ? updated : c)))
}

/** Prune/re-clamp every transitionOut after an arbitrary edit: drop it when
 *  the junction no longer holds (moved/deleted/split/merged neighbor, or a
 *  non-video participant), re-clamp when the handle math tightened (speed or
 *  trim changes). Runs at the timeline's COMMIT funnel so every mutation path
 *  stays covered without threading transition rules through each op; engines
 *  additionally ignore invalid entries (defense in depth). Returns the SAME
 *  reference when nothing changed. */
export function normalizeTransitions(
    tracks: TimelineTrack[],
    getSourceDuration?: GetSourceDuration,
): TimelineTrack[] {
    let changed = false
    const next = tracks.map(track => {
        let trackChanged = false
        const clips = track.clips.map(clip => {
            if (clip.transitionOut === undefined) return clip
            const drop = () => {
                trackChanged = true
                const c: TimelineClip = { ...clip }
                delete c.transitionOut
                return c
            }
            if (normalizeKind(clip.kind) !== "video") return drop()
            const adj = adjacentNextClip(track, clip)
            if (!adj || normalizeKind(adj.kind) !== "video") return drop()
            const max = maxTransitionDuration(clip, adj, getSourceDuration)
            if (max <= EPS) return drop()
            if (clip.transitionOut.durationSec > max + EPS) {
                trackChanged = true
                // Spread, don't rebuild: a custom entry's graphRef (#456)
                // must survive the re-clamp.
                return { ...clip, transitionOut: { ...clip.transitionOut, durationSec: max } }
            }
            return clip
        })
        if (!trackChanged) return track
        changed = true
        return { ...track, clips }
    })
    return changed ? next : tracks
}

// Volume envelope (#448 L1a)

/** Evaluate a clip's gain envelope at clip-relative t: lerp between points,
 *  HOLD before the first / after the last. No ramps -> the flat volume.
 *  Delegates to the shared L1 evaluator (pipeline-core/envelope, also the
 *  Curve node's sampler, #466 K1) so the semantics can never drift. */
export function volumeAtTime(clip: TimelineClip, t: number): number {
    return sampleEnvelope(clip.volumeRamps, t, clip.volume ?? 1)
}

const clampGain = (v: number) => Math.max(0, Math.min(2, v))

/** Sorted + t-deduped + clamped-to-[0,duration] copy of `pts`. */
function sanitizeRamps(pts: VolumeRampPoint[], duration: number): VolumeRampPoint[] {
    const sorted = [...pts]
        .map(p => ({ t: Math.max(0, Math.min(duration, p.t)), v: clampGain(p.v) }))
        .sort((a, b) => a.t - b.t)
    const out: VolumeRampPoint[] = []
    for (const p of sorted) {
        if (out.length > 0 && Math.abs(out[out.length - 1].t - p.t) <= EPS) out[out.length - 1] = p
        else out.push(p)
    }
    return out
}

/** The exact envelope of `pts` over the window [from, to], re-based to 0:
 *  interior points shift, and synthetic endpoints pin the boundary values so
 *  every window edit (trim / split / merge) preserves the audible curve. */
function sliceRamps(clip: TimelineClip, from: number, to: number): VolumeRampPoint[] {
    const pts = clip.volumeRamps ?? []
    if (pts.length === 0) return []
    const env = (t: number) => volumeAtTime(clip, t)
    const out: VolumeRampPoint[] = [{ t: 0, v: env(from) }]
    for (const p of pts) {
        if (p.t > from + EPS && p.t < to - EPS) out.push({ t: p.t - from, v: p.v })
    }
    out.push({ t: to - from, v: env(to) })
    return sanitizeRamps(out, to - from)
}

/** Add a point at clip-relative t (or UPDATE the one within 5 ms of it - the
 *  slider-writes-at-playhead path re-targets the same point across a drag).
 *  Null when the clip is unknown. */
export function setVolumePointAt(tracks: TimelineTrack[], clipId: string, t: number, v: number): TimelineTrack[] | null {
    const found = findClip(tracks, clipId)
    if (!found) return null
    const dur = found.clip.duration
    const tc = Math.max(0, Math.min(dur, t))
    const pts = (found.clip.volumeRamps ?? []).filter(p => Math.abs(p.t - tc) > 0.005)
    const updated: TimelineClip = { ...found.clip, volumeRamps: sanitizeRamps([...pts, { t: tc, v: clampGain(v) }], dur) }
    return withTrackClips(tracks, found.trackIndex,
        tracks[found.trackIndex].clips.map(c => (c.id === clipId ? updated : c)))
}

/** Move point `index` to (t, v), clamped between its neighbors (drag stability:
 *  indices never reshuffle mid-gesture). Null when unknown/out of range. */
export function moveVolumePoint(tracks: TimelineTrack[], clipId: string, index: number, t: number, v: number): TimelineTrack[] | null {
    const found = findClip(tracks, clipId)
    if (!found) return null
    const pts = found.clip.volumeRamps ?? []
    if (index < 0 || index >= pts.length) return null
    const lo = index > 0 ? pts[index - 1].t + EPS : 0
    const hi = index + 1 < pts.length ? pts[index + 1].t - EPS : found.clip.duration
    const next = pts.map((p, i) => (i === index ? { t: Math.max(lo, Math.min(hi, t)), v: clampGain(v) } : p))
    const updated: TimelineClip = { ...found.clip, volumeRamps: next }
    return withTrackClips(tracks, found.trackIndex,
        tracks[found.trackIndex].clips.map(c => (c.id === clipId ? updated : c)))
}

/** Remove point `index`; removing the last point clears the envelope (back to
 *  the flat volume). Null when unknown/out of range. */
export function removeVolumePoint(tracks: TimelineTrack[], clipId: string, index: number): TimelineTrack[] | null {
    const found = findClip(tracks, clipId)
    if (!found) return null
    const pts = found.clip.volumeRamps ?? []
    if (index < 0 || index >= pts.length) return null
    const next = pts.filter((_, i) => i !== index)
    const updated: TimelineClip = { ...found.clip }
    if (next.length > 0) updated.volumeRamps = next
    else delete updated.volumeRamps
    return withTrackClips(tracks, found.trackIndex,
        tracks[found.trackIndex].clips.map(c => (c.id === clipId ? updated : c)))
}

/** Clear the whole envelope (back to the flat volume). Null when unknown or
 *  already clear. */
export function clearVolumeRamps(tracks: TimelineTrack[], clipId: string): TimelineTrack[] | null {
    const found = findClip(tracks, clipId)
    if (!found || found.clip.volumeRamps === undefined) return null
    const updated: TimelineClip = { ...found.clip }
    delete updated.volumeRamps
    return withTrackClips(tracks, found.trackIndex,
        tracks[found.trackIndex].clips.map(c => (c.id === clipId ? updated : c)))
}

/** The commit-funnel guard (#448): every clip's envelope re-sanitized after
 *  ANY edit (sorted, deduped, clamped into the possibly-new duration), then
 *  the #446 transition rules. Same-reference no-op. */
export function normalizeTimelineClips(
    tracks: TimelineTrack[],
    getSourceDuration?: GetSourceDuration,
): TimelineTrack[] {
    let changed = false
    const next = tracks.map(track => {
        let trackChanged = false
        const clips = track.clips.map(clip => {
            let next = clip
            if (clip.volumeRamps && clip.volumeRamps.length > 0) {
                const sane = sanitizeRamps(clip.volumeRamps, clip.duration)
                const same = sane.length === clip.volumeRamps.length
                    && sane.every((p, i) => Math.abs(p.t - clip.volumeRamps![i].t) <= EPS && Math.abs(p.v - clip.volumeRamps![i].v) <= EPS)
                if (!same) { trackChanged = true; next = { ...next, volumeRamps: sane } }
            }
            if (clip.transformKeys && clip.transformKeys.length > 0) {
                const sane = sanitizeKeys(clip.transformKeys, clip.duration)
                const same = sane.length === clip.transformKeys.length
                    && sane.every((k, i) => Math.abs(k.t - clip.transformKeys![i].t) <= EPS)
                if (!same) { trackChanged = true; next = { ...next, transformKeys: sane } }
            }
            return next
        })
        if (!trackChanged) return track
        changed = true
        return { ...track, clips }
    })
    return normalizeTransitions(changed ? next : tracks, getSourceDuration)
}

/** Window-edit ramp maintenance, shared by split/merge/trims (exported for
 *  the ops below + tests). */
function rampsForWindow(clip: TimelineClip, from: number, to: number): VolumeRampPoint[] | undefined {
    if (!clip.volumeRamps || clip.volumeRamps.length === 0) return undefined
    return sliceRamps(clip, from, to)
}

// Transform keyframes (#448 L1b)

const IDENTITY_KEY = { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 }

/** The clip's effective transform at clip-relative t: interpolated between
 *  keys (hold outside); without keys, the static transform (fit defaults). */
export function transformAtTime(clip: TimelineClip, t: number): { x: number; y: number; scale: number; rotation: number; opacity: number } {
    // Strip the key's own `t` on passthrough branches: callers spread this
    // into new keys ({ t: tc, ...snap }) and a leaked `t` relocates the key.
    const val = (k: TransformKey) => ({ x: k.x, y: k.y, scale: k.scale, rotation: k.rotation, opacity: k.opacity })
    const keys = clip.transformKeys
    if (!keys || keys.length === 0) {
        const tr = clip.transform ?? {}
        return { ...IDENTITY_KEY, ...tr }
    }
    if (t <= keys[0].t) return val(keys[0])
    const last = keys[keys.length - 1]
    if (t >= last.t) return val(last)
    for (let i = 0; i + 1 < keys.length; i++) {
        const a = keys[i], b = keys[i + 1]
        if (t >= a.t && t <= b.t) {
            const span = b.t - a.t
            if (span <= EPS) return val(b)
            const f = (t - a.t) / span
            const lerp = (p: number, q: number) => p + (q - p) * f
            return { x: lerp(a.x, b.x), y: lerp(a.y, b.y), scale: lerp(a.scale, b.scale), rotation: lerp(a.rotation, b.rotation), opacity: lerp(a.opacity, b.opacity) }
        }
    }
    return val(last)
}

function sanitizeKeys(keys: TransformKey[], duration: number): TransformKey[] {
    const sorted = [...keys]
        .map(k => ({ ...k, t: Math.max(0, Math.min(duration, k.t)) }))
        .sort((a, b) => a.t - b.t)
    const out: TransformKey[] = []
    for (const k of sorted) {
        if (out.length > 0 && Math.abs(out[out.length - 1].t - k.t) <= EPS) out[out.length - 1] = k
        else out.push(k)
    }
    return out
}

/** The exact keyed motion over [from, to], re-based to 0 (synthetic boundary
 *  keys pin the values) - same discipline as the volume envelope. */
function keysForWindow(clip: TimelineClip, from: number, to: number): TransformKey[] | undefined {
    const keys = clip.transformKeys
    if (!keys || keys.length === 0) return undefined
    const out: TransformKey[] = [{ t: 0, ...transformAtTime(clip, from) }]
    for (const k of keys) {
        if (k.t > from + EPS && k.t < to - EPS) out.push({ ...k, t: k.t - from })
    }
    out.push({ t: to - from, ...transformAtTime(clip, to) })
    return sanitizeKeys(out, to - from)
}

/** Snapshot the clip's effective transform at clip-relative t as a key (or
 *  UPDATE the key within 5 ms). `override` merges changed fields onto the
 *  snapshot (the slider-writes-at-playhead path). Null when unknown. */
export function setTransformKeyAt(tracks: TimelineTrack[], clipId: string, t: number, override?: Partial<ClipTransform>): TimelineTrack[] | null {
    const found = findClip(tracks, clipId)
    if (!found) return null
    const dur = found.clip.duration
    const tc = Math.max(0, Math.min(dur, t))
    const snap = { ...transformAtTime(found.clip, tc), ...override }
    const keys = (found.clip.transformKeys ?? []).filter(k => Math.abs(k.t - tc) > 0.005)
    const updated: TimelineClip = { ...found.clip, transformKeys: sanitizeKeys([...keys, { t: tc, ...snap }], dur) }
    return withTrackClips(tracks, found.trackIndex,
        tracks[found.trackIndex].clips.map(c => (c.id === clipId ? updated : c)))
}

/** Remove key `index`; removing the last clears (back to the static transform). */
export function removeTransformKey(tracks: TimelineTrack[], clipId: string, index: number): TimelineTrack[] | null {
    const found = findClip(tracks, clipId)
    if (!found) return null
    const keys = found.clip.transformKeys ?? []
    if (index < 0 || index >= keys.length) return null
    const next = keys.filter((_, i) => i !== index)
    const updated: TimelineClip = { ...found.clip }
    if (next.length > 0) updated.transformKeys = next
    else delete updated.transformKeys
    return withTrackClips(tracks, found.trackIndex,
        tracks[found.trackIndex].clips.map(c => (c.id === clipId ? updated : c)))
}

/** Clear all keys. Null when unknown or already clear. */
export function clearTransformKeys(tracks: TimelineTrack[], clipId: string): TimelineTrack[] | null {
    const found = findClip(tracks, clipId)
    if (!found || found.clip.transformKeys === undefined) return null
    const updated: TimelineClip = { ...found.clip }
    delete updated.transformKeys
    return withTrackClips(tracks, found.trackIndex,
        tracks[found.trackIndex].clips.map(c => (c.id === clipId ? updated : c)))
}
