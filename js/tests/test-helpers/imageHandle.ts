// Narrow an ImageHandle or throw naming the kind it is (audit M9). A union
// read of a CPU handle's textureId was undefined far from the cause.

import type { ImageHandle, GPUImageHandle, CPUImageHandle } from "../../src/pipeline"

export function asGPUHandle(handle: ImageHandle | null | undefined, what = "the image"): GPUImageHandle {
    if (!handle) throw new Error(`asGPUHandle: ${what} has no handle (${handle})`)
    if (!handle.isGPU) throw new Error(`asGPUHandle: ${what} is a CPU handle (${handle.width}x${handle.height}), not a GPU texture`)
    return handle
}

export function asCPUHandle(handle: ImageHandle | null | undefined, what = "the image"): CPUImageHandle {
    if (!handle) throw new Error(`asCPUHandle: ${what} has no handle (${handle})`)
    if (handle.isGPU) throw new Error(`asCPUHandle: ${what} is a GPU texture (${handle.textureId}), not CPU pixels`)
    return handle
}
