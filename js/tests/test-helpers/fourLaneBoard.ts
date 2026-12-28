// The Hero board's shape (#1052) from synthetic clips: a 1672x940 opaque 10 s
// lane under three matted looped lanes (1024 rain filling the frame, 392
// steam at 4 fps, 356 disk), on a 1920x1080 30 fps composition. Frames are
// scrolling GPU noise, so the decoder does real work (a still compresses to
// nothing).

import { writeTestVideoFrames } from "./testVideo"

export const FOUR_LANE_COMP = { width: 1920, height: 1080, fps: 30, duration: 10 }

interface LaneSpec {
    name: string
    width: number
    height: number
    fps: number
    seconds: number
    matted: boolean
    fit: string
    transform?: { x: number; y: number; scale: number }
}

// Bottom to top.
const LANES: LaneSpec[] = [
    { name: "pond", width: 1672, height: 940, fps: 30, seconds: 10, matted: false, fit: "fit" },
    { name: "rain", width: 1024, height: 1024, fps: 30, seconds: 2, matted: true, fit: "fill" },
    { name: "steam", width: 392, height: 392, fps: 4, seconds: 2, matted: true, fit: "fit", transform: { x: -500, y: 200, scale: 0.4 } },
    { name: "disk", width: 356, height: 356, fps: 30, seconds: 2, matted: true, fit: "fit", transform: { x: 600, y: -250, scale: 0.35 } },
]

export interface FourLaneBoard {
    dir: string
    paths: string[]
    /** One lane per track, looped lanes lowered into back-to-back segments
     *  the way the timeline lowers a loop. `extra` goes on the root. */
    descriptor(extra?: Record<string, unknown>): string
    remove(): void
}

function noiseFrame(w: number, h: number, seed: number, i: number): string {
    return magerie.gpu!.createNoiseTexture(w, h, 0, 6, seed, 3, 0.5, i * 0.04, i * 0.02)
}

/** `seconds`: a shorter composition, its long lane cut to it (the shape
 *  kept), for a test that plays less of it: fewer frames to encode. */
export async function buildFourLaneBoard(opts: { seconds?: number } = {}): Promise<FourLaneBoard> {
    const duration = opts.seconds ?? FOUR_LANE_COMP.duration
    const fs = magerie.fs
    const dir = fs.join(fs.tempDir, `magerie-four-lane-${Date.now()}`)
    fs.mkdir(dir, true)
    const paths: string[] = []
    const lanes: { spec: LaneSpec; path: string; mattePath?: string }[] = []
    try {
        for (const [k, full] of LANES.entries()) {
            const spec = { ...full, seconds: Math.min(full.seconds, duration) }
            const o = { width: spec.width, height: spec.height, fps: spec.fps, frames: Math.round(spec.seconds * spec.fps) }
            const path = await writeTestVideoFrames(fs.join(dir, `${spec.name}.mp4`), o, i => noiseFrame(spec.width, spec.height, 11 + k, i))
            paths.push(path)
            let mattePath: string | undefined
            if (spec.matted) {
                mattePath = await writeTestVideoFrames(fs.join(dir, `${spec.name}-matte.mp4`), o, i => noiseFrame(spec.width, spec.height, 101 + k, i))
                paths.push(mattePath)
            }
            lanes.push({ spec, path, mattePath })
        }
    } catch (e) {
        fs.deleteRecursive(dir)
        throw e
    }
    return {
        dir,
        paths,
        descriptor(extra = {}) {
            const tracks = lanes.map(({ spec, path, mattePath }) => {
                const clips = []
                for (let t = 0; t < duration - 1e-6; t += spec.seconds) {
                    clips.push({
                        sourceRef: { path, guid: spec.name, hasAudio: false, ...(mattePath ? { mattePath } : {}) },
                        timelineStart: t, duration: Math.min(spec.seconds, duration - t),
                        sourceIn: 0, speed: 1, audioEnabled: false, fit: spec.fit,
                        ...(spec.transform ? { transform: spec.transform } : {}),
                    })
                }
                return { clips }
            })
            return JSON.stringify({ ...FOUR_LANE_COMP, duration, tracks, ...extra })
        },
        remove() { fs.deleteRecursive(dir) },
    }
}
