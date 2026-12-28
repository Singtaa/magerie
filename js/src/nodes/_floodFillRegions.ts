// Flood Fill to Position, BBox Size and Gradient on the GPU (#1306).
//
// gpu.applyKeyRegions gathers every region's stats in a GPU hash table and
// writes each pixel from its region's: no readback, no per-region JS, and up
// to 49,152 regions (KR_MAX_REGIONS, three quarters of the native table's
// 65,536 slots). Before this, the stats came back
// to JS (a wait on all the GPU work ahead), at most 256 regions went to a
// lookup shader, and past that the whole image was read back and looped in
// QuickJS. The board's passes take the answer a frame later
// (applyKeyRegionsAsync: the node parks meanwhile), since the GPU says only
// then whether the regions fit; a pass answering a read that leaves the board
// (blockingAssetLoads: an export, a picture) waits for it in place.

import type { ExecutionContext, ImageHandle, PortOutput } from "../pipeline"
import { createGPUImageHandle } from "./imageHandles"
import { reportKernelFallback } from "./_kernelFallback"

export const KEY_REGIONS_POSITION = 0
export const KEY_REGIONS_BBOX_SIZE = 1
export const KEY_REGIONS_GRADIENT = 2

/** The gradient hash's seed term, as the JS formed it: mulberry32((seed *
 *  0xF3A1) ^ (key * 0x9E3779B1)) reads the left side's low 32 bits. */
export function gradientSeedTerm(seed: number): number {
    return (seed * 0xF3A1) >>> 0
}

/**
 * The node's output from the GPU op, or null when there is none to run
 * (no op: a test mock; a CPU handle) or it failed: the caller runs its CPU
 * path then.
 */
export async function runKeyRegions(
    context: ExecutionContext,
    handle: ImageHandle,
    mode: number,
    gradientSeed: number,
    node: string,
    prefix: string,
): Promise<PortOutput[] | null> {
    const gpu = context.gpu
    if (!gpu?.applyKeyRegions || !handle.isGPU || !handle.textureId) return null
    const result = context.blockingAssetLoads || !gpu.applyKeyRegionsAsync
        ? gpu.applyKeyRegions(handle.textureId, mode, gradientSeed)
        : await gpu.applyKeyRegionsAsync(handle.textureId, mode, gradientSeed)
    if (!result) {
        reportKernelFallback(context, node)
        return null
    }
    if ("overflow" in result) {
        return [{
            portId: "out-image",
            output: { type: "error", message: `Too many shapes: ${node} tells apart up to 49,152` },
        }]
    }
    if (context.isCancelled()) {
        gpu.releaseTexture(result.textureId)
        return [{ portId: "out-image", output: { type: "empty" } }]
    }
    return [{
        portId: "out-image",
        output: { type: "image", handle: createGPUImageHandle(prefix, result.textureId, handle.width, handle.height) },
    }]
}

/** The CPU path's pixels: a GPU handle read back, or a CPU handle's own. */
export function cpuPixels(context: ExecutionContext, handle: ImageHandle): Uint8Array | undefined {
    if (context.gpu && handle.isGPU && handle.textureId) return context.gpu.readbackTexture(handle.textureId)?.data
    return handle.isGPU ? undefined : handle.data
}
