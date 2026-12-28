// Still clips on a Video Timeline: any image output held for as long as the
// clip lasts, the way every NLE takes a still.
//
// Params side, a still is an ordinary TimelineClip with `speed: 0` - source
// time never advances, which is exactly what a still (or a freeze frame) is -
// whose sourceGuid names the Timeline IMAGE port it comes from
// (`still:in-image-3`). Speed 0 is what makes the edit ops right for free:
// every trim / ripple / roll clamp is already `speed > 0`-gated, so a still
// trims to any length at either edge and a split keeps both halves on the
// same picture.
//
// Descriptor side, the engines never see a still. The app encodes the image
// once into a tiny two-frame H.264 (+ luma matte, so transparency survives)
// and the timeline executor LOWERS each still clip onto it with a speed that
// stretches one frame over the clip (`descriptorClipTiming`) - the standard
// freeze-frame construction both engines already play and export (Apple:
// insertTimeRange + scaleTimeRange; Windows: DecodeAt holds the last frame).
// Same rule as Loop (#477): new descriptor fields cost a schema note + two
// native parsers, so the lowering happens here instead.
//
// The encoded file is a CACHE, never the stored truth: it lives in the temp
// dir, is regenerated from the upstream output after every open, and is
// deleted when no clip uses it (app/useTimelineStills.ts).

import type { TimelineStillSource, VideoSourceRef } from "./types"

/** Where a still clip lands and how long it is when dropped (seconds). */
export const STILL_DEFAULT_DURATION_SEC = 5

/** The cache encode: STILL_BAKE_FRAMES identical frames at STILL_BAKE_FPS.
 *  Two frames, not one, so the lowered window (one frame long) sits well
 *  inside the asset on both engines whatever a writer rounds its duration to. */
export const STILL_BAKE_FPS = 30
export const STILL_BAKE_FRAMES = 2

/** Source seconds a lowered still clip consumes: one frame of the cache. */
export const STILL_HOLD_SPAN_SEC = 1 / STILL_BAKE_FPS

/** Instance-state key the app writes the encoded stills under, per Timeline:
 *  `{ [imagePortId]: TimelineStillSource }` (definition port ids). */
export const TIMELINE_STILLS_STATE_KEY = "timelineStills"

const STILL_GUID_PREFIX = "still:"

/** The clip sourceGuid for a still fed through a Timeline image port. */
export function stillGuidForPort(imagePortId: string): string {
    return `${STILL_GUID_PREFIX}${imagePortId}`
}

/** True when a clip's sourceGuid names a still. */
export function isStillGuid(guid: string | undefined): boolean {
    return typeof guid === "string" && guid.startsWith(STILL_GUID_PREFIX)
}

/** The definition port id inside a connection's (possibly node-prefixed)
 *  Timeline image port id: `"<node>-in-image-3"` -> `"in-image-3"`, else null. */
export function timelineImagePortId(portId: string): string | null {
    const i = portId.indexOf("in-image-")
    return i >= 0 ? portId.slice(i) : null
}

/** The source ref a still clip plays: the encoded cache, its matte, and a
 *  guid that changes with every encode so a playback session never keeps a
 *  decoder open on the previous picture. */
export function stillSourceRef(guid: string, still: TimelineStillSource): VideoSourceRef {
    const ref: VideoSourceRef = { path: still.path, guid: `${guid}#${still.revision}`, hasAudio: false }
    if (still.mattePath) ref.mattePath = still.mattePath
    return ref
}

/** A timeline clip's descriptor timing. A still consumes one frame of its
 *  cache over the clip's whole length; every other clip maps 1:1. */
export function descriptorClipTiming(tc: { sourceGuid: string; duration: number; sourceIn: number; speed: number }): { sourceIn: number; speed: number } {
    return isStillGuid(tc.sourceGuid)
        ? { sourceIn: 0, speed: STILL_HOLD_SPAN_SEC / Math.max(tc.duration, 1e-6) }
        : { sourceIn: tc.sourceIn, speed: tc.speed }
}
