// Shared by the Noise executor and magerie.generators.noise, so they cannot
// drift.

import type { GPUContext } from "../../../pipeline"
import type { NoiseGPUOpts } from "./types"

/** Matches IRenderer.h. `turbulence` and `ridged` are simplex with a forced
 *  fold (resolveNoisePreset); mapped to simplex here for any path that reads
 *  the map before the preset resolves. */
export const NOISE_TYPE_MAP: Record<string, number> = {
    perlin: 0,
    simplex: 1,
    voronoi: 2,
    white: 3,
    turbulence: 1,
    ridged: 1,
}

/** Simplex + the matching fold IS the OneJS math: with n = s * 0.5 + 0.5,
 *  billow's |2n - 1| is |s| (onejsTurbulence) and ridged's (1 - |2n - 1|)^2
 *  is (1 - |s|)^2 (onejsRidged), and the normalisations differ only by a
 *  constant that cancels. So every backend runs the path the ridged / billow
 *  parity baselines already pin. */
const NOISE_KIND_PRESETS: Record<string, { type: "simplex"; fractal: "billow" | "ridged" }> = {
    turbulence: { type: "simplex", fractal: "billow" },
    ridged: { type: "simplex", fractal: "ridged" },
}

/** The vertical scale Noise draws at. A DIALED scaleY (differing from
 *  scale) is anisotropic intent and wins; scaleY EQUAL to scale is the old
 *  default-stamped baseline, which must not defeat an explicit Aspect
 *  choice. An explicit `scaleLock` decides outright: locked follows scale
 *  (then Aspect), unlocked honours scaleY. Absent aspect / lock keep the
 *  legacy rule, so saved docs render the same. Twin of ExecuteNoise in
 *  ExecutorRegistry.cpp (what production runs); keep both in step. */
export function noiseScaleY(
    params: { scaleY?: number; scaleLock?: boolean; aspect?: string },
    scale: number, width: number, height: number,
): number {
    const locked = typeof params.scaleLock === "boolean"
        ? params.scaleLock
        : !(params.scaleY !== undefined && params.scaleY !== scale)
    if (!locked) return params.scaleY ?? scale
    return (params.aspect === "square" && width > 0) ? scale * (height / width) : scale
}

/** Idempotent for other types. The GPU path, CPU fallback and native
 *  ExecuteNoise must all resolve it the same way. */
export function resolveNoisePreset<T extends { type?: string; fractal?: string }>(opts: T): T {
    const preset = opts.type !== undefined ? NOISE_KIND_PRESETS[opts.type] : undefined
    if (!preset) return opts
    return { ...opts, type: preset.type, fractal: preset.fractal }
}

/** Matches MetalRenderer.mm voronoiNoise. */
export const VORONOI_MODE_MAP: Record<string, number> = {
    "f1": 0,
    "f2": 1,
    "f2-f1": 2,
    "cell": 3,
}

/** Matches the shaders' `shapeOctave`. */
export const FRACTAL_MAP: Record<string, number> = {
    standard: 0,
    ridged: 1,
    billow: 2,
}

export const DEFAULT_LACUNARITY = 2

/** "" on failure. */
export function runNoiseGPU(gpu: GPUContext, rawOpts: NoiseGPUOpts, width: number, height: number): string {
    const opts = resolveNoisePreset(rawOpts)
    const scale = opts.scale ?? 1
    const noiseTypeNum = NOISE_TYPE_MAP[opts.type ?? "perlin"] ?? 0
    const voronoiMode = VORONOI_MODE_MAP[opts.voronoiMode ?? "f1"] ?? 0
    return gpu.createNoiseTexture(
        width, height, noiseTypeNum, scale,
        opts.seed ?? 0, opts.octaves ?? 1, opts.persistence ?? 0.5,
        opts.offsetX ?? 0, opts.offsetY ?? 0,
        opts.scaleY ?? scale, voronoiMode,
        {
            lacunarity: opts.lacunarity ?? DEFAULT_LACUNARITY,
            warp: opts.warp ?? 0,
            fractal: FRACTAL_MAP[opts.fractal ?? "standard"] ?? 0,
            tile: opts.tile ?? false,
            float32: opts.float32 ?? false,
        },
    )
}
