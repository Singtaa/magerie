// Color Drop: fill the connected region within `threshold` of the seed's
// colour; sliding after the drop adjusts the threshold live. Two passes so
// sliding stays interactive:
//
//   1. The bottleneck map, once per drop: per pixel, the least threshold that
//      reaches it from the seed through 4-connected pixels (R+G = the value *
//      65535). `startBottleneckMap` runs it off the main thread (the gesture),
//      `computeBottleneckMap` synchronously (the headless MCP fill).
//   2. `computeFillMask`, on every slide: a smoothstep-feathered mask from
//      the map, on the GPU.
//
// bottleneck[P] = min over paths seed->P of max colorDist(Pi, seed); P is in
// the fill at T iff bottleneck[P] <= T. colorDist = RGBA Euclidean / 2, in
// [0, 1]: cheaper than CIE-Lab, close enough to Procreate.
//
// The map is a CPU fill on purpose, exact at any size, a stated exception to
// GPU-first (#1392). A GPU relaxation needs a round for every few turns of
// the path from the seed: capped at min(w + h, 4096) passes it stops short of
// a maze's far corridors, and sweeps, tiles and both together all took
// seconds on a maze (#1310). The CPU fill: 0.1 s at 2048 on any image.

import { defineFilterKernel } from "./_kernel"

// Satisfied by both GPUContext and the raw `magerie.gpu` binding.
export interface FloodFillSeedGPU {
    compileAndRunShader?(
        source: string,
        inputTextureId: string,
        width: number,
        height: number,
        paramsX: number,
        paramsY: number,
        paramsZ: number,
        paramsW: number,
        additionalTextureIds?: string[],
        userUniforms?: number[],
    ): { textureId: string; error: string } | undefined
    /** Absent outside a GPU context; then the map helpers return undefined /
     *  null: there is no JS fallback. */
    computeBottleneckMap?(srcTextureId: string, seedX: number, seedY: number): string
    computeBottleneckMapAsync?(srcTextureId: string, seedX: number, seedY: number, done: (map: string | null) => void): number
    cancelBottleneckMap?(job: number): void
    releaseTexture(textureId: string): void
}

// inTex = the bottleneck map.
//   params.x = threshold
//   params.y = feather (smoothstep band on the threshold)
export const FILL_MASK_KERNEL = defineFilterKernel({
    name: "floodFillSeedMask",
    prelude: `
float decodeBottleneck(float4 px) {
    uint lo = uint(px.r * 255.0 + 0.5);
    uint hi = uint(px.g * 255.0 + 0.5);
    uint packed = lo | (hi << 8);
    return float(packed) / 65535.0;
}`,
    body: `
    float threshold = params.x;
    float feather = max(params.y, 1.0 / 512.0);

    float b = decodeBottleneck(READ_INPUT(gid));
    float mask = 1.0 - smoothstep(threshold - feather, threshold, b);
    WRITE_OUTPUT(float4(mask, mask, mask, mask));`,
})

/** The map, synchronous: about 20 ms at 1024, 0.1 s at 2048, 0.4 s at 4096
 *  on the main thread. undefined without the binding or on failure. The
 *  caller releases the texture. */
export function computeBottleneckMap(
    gpu: FloodFillSeedGPU,
    srcTextureId: string,
    seedX: number,
    seedY: number,
): string | undefined {
    if (typeof gpu.computeBottleneckMap !== "function") return undefined
    const map = gpu.computeBottleneckMap(srcTextureId, seedX, seedY)
    return map ? map : undefined
}

/** The map off the main thread: the source as it is now, read back
 *  asynchronously and filled on a worker. `done` gets the map (the caller
 *  releases it) or null, on a later frame. Returns the cancel (after it,
 *  `done` is never called), or null when the job could not start. */
export function startBottleneckMap(
    gpu: FloodFillSeedGPU,
    srcTextureId: string,
    seedX: number,
    seedY: number,
    done: (mapId: string | null) => void,
): (() => void) | null {
    if (typeof gpu.computeBottleneckMapAsync !== "function") return null
    const job = gpu.computeBottleneckMapAsync(srcTextureId, seedX, seedY, (map) => done(map ? map : null))
    if (!job) return null
    return () => gpu.cancelBottleneckMap?.(job)
}

/**
 * R=G=B=A=mask: 1 at `bottleneck <= threshold - feather`, 0 at
 * `>= threshold`, smoothstep between. One pass, cheap enough for every slide.
 *
 * @param feather Default 1/256.
 * @returns The caller releases it; undefined on failure.
 */
export function computeFillMask(
    gpu: FloodFillSeedGPU,
    bottleneckTextureId: string,
    w: number,
    h: number,
    threshold: number,
    feather: number = 1 / 256,
): string | undefined {
    if (!gpu.compileAndRunShader) return undefined
    const out = gpu.compileAndRunShader(
        FILL_MASK_KERNEL.forPlatform(), bottleneckTextureId, w, h,
        threshold, feather, 0, 0,
    )
    return out?.textureId
}
