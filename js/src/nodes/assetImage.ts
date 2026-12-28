// An embedded asset's picture as a GPU texture: the Image node's load, shared
// with the Webpage node's render (#1089).

import type { ExecutionContext } from "../pipeline"

// An embedded asset's picture, read and decoded on a worker from where the
// open document lists it: the main thread reads nothing.
// Read here only when the document does not list it, or the worker's read
// fails (bytes that no longer hash to the listed name).
export async function loadAssetImage(
    gpu: NonNullable<ExecutionContext["gpu"]>,
    context: ExecutionContext,
    ref: string,
): Promise<{ textureId: string; width: number; height: number } | null> {
    if (context.blockingAssetLoads) {
        // A tool call's pass: decoded now, so the node answers in this pass.
        const now = context.readAsset(ref)
        const loaded = now ? gpu.loadImageFromBytes(now) : null
        if (loaded) return loaded
    }
    const location = context.locateAsset?.(ref)
    if (location && typeof gpu.loadImageFromDocumentAsync === "function") {
        const loaded = await gpu.loadImageFromDocumentAsync(location)
        if (loaded) return loaded
    }
    const bytes = context.readAsset(ref)
    return bytes ? decodeImageAsync(gpu, bytes, ref) : null
}

// Decode + GPU-upload an embedded asset OFF the main thread, deduped by
// `cacheKey`. Falls back to the synchronous binding when the async variant is
// missing (a partial `gpu` mock in unit tests).
async function decodeImageAsync(
    gpu: NonNullable<ExecutionContext["gpu"]>,
    bytes: ArrayBuffer,
    cacheKey: string,
): Promise<{ textureId: string; width: number; height: number } | null> {
    if (typeof gpu.loadImageFromBytesAsync === "function") {
        return gpu.loadImageFromBytesAsync(bytes, cacheKey)
    }
    return gpu.loadImageFromBytes(bytes) ?? null
}
