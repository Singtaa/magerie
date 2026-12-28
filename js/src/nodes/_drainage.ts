// Drainage for Fill Hollows and Flow: where water on a height goes.
//
// The flood itself is exact and on the CPU on purpose, a stated exception to
// GPU-first like Color Drop's bottleneck map (#1392): filling a hollow and
// adding up the water through a spot depend on paths that can wind across
// the whole picture, so a GPU relaxation needs a pass for every few turns of
// the longest one (#1310 measured that kind of pass at 0.5 to 29 s), and a
// pass cap would cut rivers short. Native ImagingDrainage
// (src/core/imaging/ImagingDrainage.cpp) is a priority flood on a bucket
// queue: O(n) on any terrain. Do not move it to a GPU pass.
//
// Around it everything is on the GPU: a pack pass puts the height in 16 bits
// (R high byte, G low) and the rain in B of an RGBA8 texture, the flood runs
// off the main thread (gpu.computeDrainageAsync: an async read, a worker, an
// upload a frame or two later; in place under blockingAssetLoads), and each
// node decodes the result with its own kernel. The result: R and G the
// filled height, B the water through each spot as log(1 + water) /
// log(1 + w*h), A 255.

import type { ExecutionContext, GPUContext, ImageHandle } from "../pipeline"
import { defineFilterKernel, LUMA_HELPER } from "./_kernel"
import { ShaderOutputFormat } from "./shaderOutputFormat"
import { uploadCPUHandleToGPU } from "./imageHandles"

/** The settings both nodes share: where the water leaves. */
export interface DrainageOptions {
    /** Every spot at or below this height (0..1) is sea: water ends there. */
    seaLevel: number
    /** Water runs off the picture's border. */
    edgesDrain: boolean
}

/** A height in 16 bits, the same in every kernel that reads one, so a spot
 *  the flood left alone decodes to exactly its own height. */
export const HEIGHT16_HELPER = `${LUMA_HELPER}
float height16(float3 rgb) {
    return floor(saturate(luma(rgb)) * 65535.0 + 0.5);
}
float filled16(float4 packed) {
    return floor(packed.r * 255.0 + 0.5) * 256.0 + floor(packed.g * 255.0 + 0.5);
}
`

/** t0 the height, t3 the rain (its luma; params.x 1 when there is one, 0 for
 *  rain 1 everywhere). Out: R the height's high byte, G its low byte, B the
 *  rain, A 1. Written to RGBA8, so every byte lands exact. */
const DRAINAGE_PACK_KERNEL = defineFilterKernel({
    name: "drainagePack",
    extraInputs: 1,
    prelude: HEIGHT16_HELPER,
    body: `
    float v = height16(READ_INPUT(gid).rgb);
    float hi = floor(v / 256.0);
    float lo = v - hi * 256.0;
    float2 uv = (float2(gid) + 0.5) / float2(float(OUT_W), float(OUT_H));
    float rain = params.x > 0.5 ? saturate(luma(SAMPLE_INPUT_N(3, uv).rgb)) : 1.0;
    WRITE_OUTPUT(float4(hi / 255.0, lo / 255.0, rain, 1.0));`,
})

/** Inputs on the GPU: a CPU handle goes up, and `release` drops what went
 *  up once the caller is done with it. */
export function inputsOnGPU(gpu: GPUContext, prefix: string): {
    onGPU: (handle: ImageHandle) => ImageHandle
    release: () => void
} {
    const uploaded: string[] = []
    return {
        onGPU(handle) {
            if (handle.isGPU) return handle
            const up = uploadCPUHandleToGPU(prefix, handle, gpu)
            if (up.isGPU) uploaded.push(up.textureId)
            return up
        },
        release() { for (const id of uploaded.splice(0)) gpu.releaseTexture(id) },
    }
}

/** The drainage of `height` (rain optional), both GPU textures of the same
 *  size or rain's stretched over it: the packed result texture, the caller's
 *  to release, or an error. */
export async function runDrainage(
    context: ExecutionContext,
    gpu: GPUContext,
    height: { textureId: string; width: number; height: number },
    rainId: string,
    options: DrainageOptions,
): Promise<{ textureId: string } | { error: string }> {
    if (!gpu.computeDrainage) return { error: "this build has no drainage" }
    const packed = gpu.compileAndRunShader(
        DRAINAGE_PACK_KERNEL.forPlatform(), height.textureId, height.width, height.height,
        rainId ? 1 : 0, 0, 0, 0,
        [rainId], undefined,
        ShaderOutputFormat.RGBA8,
    )
    if (!packed?.textureId) return { error: packed?.error || "the pack pass failed" }
    const sea = Math.min(1, Math.max(0, options.seaLevel))
    const result = context.blockingAssetLoads || !gpu.computeDrainageAsync
        ? gpu.computeDrainage(packed.textureId, sea, options.edgesDrain) || null
        : await gpu.computeDrainageAsync(packed.textureId, sea, options.edgesDrain)
    gpu.releaseTexture(packed.textureId)
    if (!result) return { error: "the drainage failed" }
    return { textureId: result }
}

/** A length dial stored as a share of the picture's longer side, in pixels
 *  (the share convention every length dial follows). */
export function sharePx(share: number, width: number, height: number): number {
    return share * Math.max(width, height)
}

/** An area dial stored as a share of the picture's area, in pixels. */
export function shareAreaPx(share: number, width: number, height: number): number {
    return share * width * height
}
