// Demo footage specs - what ../video-footage.test.tsx renders and what the
// "video" shot loads. Pure data plus a path helper; see that test for why the
// footage is procedural and made in Magerie.

import { repoPath } from "../framework"
import type { runNoiseGPU } from "../../src/nodes"

type NoiseGPUOpts = Parameters<typeof runNoiseGPU>[1]

export interface FootageSpec {
    /** File stem: build/video-footage/<name>.mp4. */
    name: string
    width: number
    height: number
    fps: number
    seconds: number
    /** The Noise node's params, minus the offset the drift animates. */
    noise: NoiseGPUOpts
    /** Noise-space offset per second: the motion. */
    drift: { x: number; y: number }
    /** Gradient Map stops, [pos, r, g, b] x N, 0..1. */
    stops: number[]
}

/** Two looks far apart in colour, so a dissolve between them reads as one. */
export const FOOTAGE: FootageSpec[] = [
    {
        // Embers: billow noise rising, black through red and orange to a
        // hot yellow core.
        name: "embers",
        width: 1280, height: 720, fps: 30, seconds: 5,
        noise: { type: "turbulence", scale: 3, seed: 7, octaves: 6, persistence: 0.55, warp: 0.6 },
        drift: { x: 0.04, y: -0.35 },
        stops: [
            0.00, 0.03, 0.01, 0.01,
            0.35, 0.45, 0.05, 0.02,
            0.60, 0.90, 0.32, 0.05,
            0.82, 1.00, 0.70, 0.20,
            1.00, 1.00, 0.95, 0.65,
        ],
    },
    {
        // Tide: ridged noise rolling sideways, deep teal to aqua with pale
        // foam on the crests.
        name: "tide",
        width: 1280, height: 720, fps: 30, seconds: 5,
        noise: { type: "ridged", scale: 2.5, seed: 21, octaves: 5, persistence: 0.5, warp: 0.4 },
        drift: { x: 0.3, y: 0.06 },
        stops: [
            0.00, 0.01, 0.10, 0.16,
            0.45, 0.02, 0.36, 0.45,
            0.75, 0.25, 0.70, 0.75,
            1.00, 0.92, 0.98, 0.97,
        ],
    },
]

/** Where footage `name` is written and read from. build/ is gitignored: the
 *  footage is regenerated, not checked in. */
export function footagePath(name: string): string {
    return repoPath(`build/video-footage/${name}.mp4`)
}
