// GPU-first executor: kernel, then the CPU fallback only when the kernel yields
// nothing. The fallback (readback + QuickJS loop, 50-200 ms at 1024^2) matches
// the kernel's pixels, so a missing kernel (no HLSL twin) would show only as
// slowness: with a GPU present it warns and counts. No GPU (unit tests): CPU is
// expected, silent, uncounted.

import type { ExecutionContext, GPUContext, ImageHandle } from "../pipeline"

let kernelFallbacks = 0

/** Warn + count one GPU-present fallback. Called directly only where kernel
 *  and fallback interleave (floodFillTo* lookups). */
export function reportKernelFallback(context: Pick<ExecutionContext, "nodeId">, node: string): void {
    kernelFallbacks++
    console.warn(`${node}: GPU kernel produced nothing; falling back to readback + CPU loop (node ${context.nodeId})`)
}

/** `kernel` null: nothing to dispatch on (CPU handle). `kernel` returning
 *  undefined: dispatch failed. Both run `fallback`; only the failed dispatch
 *  is reported. */
export function runKernelOrFallback<T>(
    context: ExecutionContext,
    node: string,
    kernel: ((gpu: GPUContext) => T | undefined) | null,
    fallback: () => T,
): T {
    const gpu = context.gpu
    if (gpu && kernel) {
        const out = kernel(gpu)
        if (out !== undefined) return out
        reportKernelFallback(context, node)
    }
    return fallback()
}

/** "" for a CPU handle: `gpuTextureId(h) ? kernel : null`. */
export function gpuTextureId(handle: ImageHandle): string {
    return handle.isGPU ? handle.textureId : ""
}

/** GPU-present fallbacks since the last reset. */
export function _kernelFallbackCountForTests(): number {
    return kernelFallbacks
}

export function _resetKernelFallbackCountForTests(): void {
    kernelFallbacks = 0
}
