// Media files: the extensions a board drop accepts, probing one, time
// display and poster sizing. Moved from node-graph/videoNodeShared.ts
// (#926 A10 step 1a).

import type { VideoProxyParams } from "../node-types"

/** contain never upscales past a texture's size, so a small poster sits in
 *  grey. The smallest ladder step >= the node's longest edge, capped at the
 *  source's, never below the current bucket (grow-only). Tops out at 4096. */
export function posterBucketFor(nodeLongest: number, sourceLongest: number, current: number): number {
    let needed = [512, 1024, 2048, 4096].find(b => b >= nodeLongest) ?? 4096
    if (sourceLongest > 0) needed = Math.min(needed, sourceLongest)
    return Math.max(current, needed)
}

/** What AVFoundation reads reliably. */
export const VIDEO_FILE_EXTENSIONS = [".mp4", ".mov", ".m4v", ".mkv"]

/** Make the same Video Proxy node (probe returns a zero raster + hasAudio). */
export const AUDIO_FILE_EXTENSIONS = [".mp3", ".m4a", ".wav", ".aac"]

/** Typed time in seconds: "3.5", "3.5s", "1:30.5" (m:ss) or "1:02:03.5"
 *  (h:mm:ss). NaN for anything else. */
export function parseVideoTime(text: string): number {
    const t = text.trim().replace(/\s*s$/i, "")
    if (!/^\d+(\.\d*)?$|^\.\d+$|^\d+(:\d{1,2}){1,2}(\.\d*)?$/.test(t)) return NaN
    return t.split(":").reduce((acc, part) => acc * 60 + parseFloat(part), 0)
}

/** mm:ss, or h:mm:ss past an hour. */
export function formatVideoTime(seconds: number): string {
    const total = Math.max(0, Math.floor(seconds))
    const h = Math.floor(total / 3600)
    const m = Math.floor((total % 3600) / 60)
    const s = total % 60
    const ss = s < 10 ? `0${s}` : `${s}`
    if (h > 0) {
        const mm = m < 10 ? `0${m}` : `${m}`
        return `${h}:${mm}:${ss}`
    }
    return `${m}:${ss}`
}

/** Null when unreadable. Callback on the main thread. */
export function probeVideoParams(
    path: string,
    callback: (info: Omit<VideoProxyParams, "sourcePath" | "sourceGuid" | "proxyKey" | "proxyRef" | "proxyEnabled" | "proxyHeight"> | null) => void
): void {
    magerie.video.probe(path, (info) => {
        if (!info) {
            callback(null)
            return
        }
        callback({
            duration: info.duration,
            fps: info.fps,
            width: info.width,
            height: info.height,
            rotation: info.rotation,
            hasAudio: info.hasAudio,
            codec: info.codec,
        })
    })
}
