import type { VideoClip, VideoCompositionDesc, VideoSourceInfo, VideoSourceRef, VideoStill } from "./types"

/** Build the composition a Video Proxy node outputs: the whole source file,
 *  full range, realtime speed, on a single track. Rotation is applied by the
 *  native session, so 90/270-rotated sources swap raster dimensions here. */
export function makeSingleClipDescriptor(source: VideoSourceRef, info: VideoSourceInfo): VideoCompositionDesc {
    // Carry hasAudio into the descriptor so the Video Timeline's Inspector can
    // gate its Audio section without re-probing (#415).
    const sourceRef: VideoSourceRef = { ...source, hasAudio: info.hasAudio }

    // Audio-only source (probe returns a zero raster): one audio-kind clip on an
    // audio track over a tiny raster (keeps session/texture math harmless). The
    // native engine plays audio with no videoComposition. (#415)
    if (info.width <= 0 || info.height <= 0) {
        const audioClip: VideoClip = {
            sourceRef, timelineStart: 0, duration: info.duration, sourceIn: 0, speed: 1, kind: "audio",
        }
        return {
            schemaVersion: 2, width: 2, height: 2, fps: 0, duration: info.duration,
            tracks: [{ kind: "audio", clips: [audioClip] }],
        }
    }

    const swapped = info.rotation === 90 || info.rotation === 270
    const clip: VideoClip = {
        sourceRef,
        timelineStart: 0,
        duration: info.duration,
        sourceIn: 0,
        speed: 1,
    }
    return {
        schemaVersion: 2,
        width: swapped ? info.height : info.width,
        height: swapped ? info.width : info.height,
        // Clip timing is in seconds, so fps only sets the display/export
        // sampling rate (#418). The Windows MF probe reports an unreliable fps
        // for Matroska, which carries no fixed rate; a non-positive fps becomes
        // 0, which native frameDuration defaults to 30.
        fps: info.fps > 0 ? info.fps : 0,
        duration: info.duration,
        tracks: [{ clips: [clip] }],
    }
}

/** Source time (seconds into the clip's source file) for a given timeline time.
 *  Callers must ensure t lies within the clip's timeline range. */
export function clipSourceTimeAt(clip: VideoClip, timelineTime: number): number {
    return clip.sourceIn + (timelineTime - clip.timelineStart) * clip.speed
}

/** A video with nothing to play yet (#1060): `nodeId` makes it by its Render
 *  and has not rendered. No tracks; a Monitor it feeds offers that Render. */
export function pendingVideo(nodeId: string, nodeType: string, fps: number, raster?: { width: number; height: number }, still?: VideoStill): VideoCompositionDesc {
    return {
        width: raster?.width ?? 0, height: raster?.height ?? 0, fps: fps > 0 ? fps : 30, duration: 0, tracks: [],
        pending: { nodeId, nodeType }, ...(still ? { still } : {}),
    }
}
