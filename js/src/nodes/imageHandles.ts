import type { ImageHandle, CPUImageHandle, GPUImageHandle, GPUContext } from "../pipeline"

let nextHandleId = 1

/** `prefix` names the node type in the handle id ("blur"). */
export function createCPUImageHandle(prefix: string, width: number, height: number): CPUImageHandle {
    return {
        id: `${prefix}-cpu-${nextHandleId++}`,
        width,
        height,
        refCount: 1,
        data: new Uint8Array(width * height * 4),
        isGPU: false,
    }
}

/** Does not retain: for a texture the caller already owns. */
export function createGPUImageHandle(prefix: string, textureId: string, width: number, height: number): GPUImageHandle {
    return {
        id: `${prefix}-gpu-${nextHandleId++}`,
        width,
        height,
        refCount: 1,
        textureId,
        isGPU: true,
    }
}

/** The CPU pass-through: a copy has no refcount concern. */
export function cloneHandle(prefix: string, source: CPUImageHandle): CPUImageHandle {
    const handle = createCPUImageHandle(prefix, source.width, source.height)
    handle.data.set(source.data)
    if (source.tiles === true) handle.tiles = true
    return handle
}

/**
 * The GPU pass-through: an independent refcount, so returning an upstream
 * handle from `execute()` survives the upstream entry's eviction. Prefer it to
 * a hand-written retain + wrap, whose half-written form only fails under
 * sustained playback when the LRU evicts.
 */
export function passThroughGPUHandle(
    prefix: string,
    source: GPUImageHandle,
    gpu: Pick<GPUContext, "retainTexture">,
): GPUImageHandle {
    gpu.retainTexture(source.textureId)
    const handle = createGPUImageHandle(prefix, source.textureId, source.width, source.height)
    // The same pixels: if they tile, the copy does (ImageHandle.tiles).
    if (source.tiles === true) handle.tiles = true
    return handle
}

/** Retain + wrap in one step, for a textureId held in instance state or
 *  another long-lived store, so the cache entry owns its own reference. */
export function retainAndWrapGPUTexture(
    prefix: string,
    textureId: string,
    width: number,
    height: number,
    gpu: Pick<GPUContext, "retainTexture">,
): GPUImageHandle {
    gpu.retainTexture(textureId)
    return createGPUImageHandle(prefix, textureId, width, height)
}

/**
 * For CPU-only executors, so preview registration sees the output and GPU
 * consumers need no readback. Returns the CPU handle unchanged without a GPU
 * context or when `createTextureFromRGBA` returns no id. The GPU handle
 * drops `.data`: the bytes have one owner, and a reader reads back.
 */
export function uploadCPUHandleToGPU(
    prefix: string,
    cpuHandle: CPUImageHandle,
    gpu: GPUContext | undefined,
): ImageHandle {
    if (!gpu || !gpu.createTextureFromRGBA) return cpuHandle
    const textureId = gpu.createTextureFromRGBA(cpuHandle.data, cpuHandle.width, cpuHandle.height)
    if (!textureId) return cpuHandle
    return createGPUImageHandle(prefix, textureId, cpuHandle.width, cpuHandle.height)
}
