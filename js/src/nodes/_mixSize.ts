// The size rule for a node that mixes image inputs (#875): the output takes
// the size of the first image input that has a size of its own, unless the
// node has its own W/H. A 1x1 is a constant, not a size: an unwired Material
// slider is one, and it stretches to any size without loss. Every other input
// is stretched to the output, corner to corner, with bilinear filtering, before
// it is mixed. Same-size inputs pass untouched.
//
// The native Blend executor follows it through FitInputTo
// (src/core/pipeline/ExecutorRegistry.cpp). The kernels themselves read both
// textures at the same pixel, so they only ever see matched sizes.

import type { ImageHandle, CPUImageHandle, GPUContext } from "../pipeline"
import { createCPUImageHandle, createGPUImageHandle } from "./imageHandles"

/** The output size for `inputs` in port order; missing inputs are skipped. */
export function mixOutputSize(inputs: ReadonlyArray<ImageHandle | null | undefined>): { width: number; height: number } | null {
    const present = inputs.filter((h): h is ImageHandle => !!h)
    const sized = present.find(h => h.width * h.height > 1) ?? present[0]
    return sized ? { width: sized.width, height: sized.height } : null
}

export interface FittedImage {
    handle: ImageHandle
    /** Frees the stretched copy; a no-op when the input already fit. */
    release(): void
}

/** `handle` at `width` x `height`: itself when it fits, else a stretched copy
 *  the caller releases once it has mixed. */
function fitToSize(handle: ImageHandle, width: number, height: number, gpu: GPUContext | undefined): FittedImage {
    if (handle.width === width && handle.height === height) return { handle, release: () => {} }
    if (handle.isGPU) {
        const id = gpu?.resizeTexture(handle.textureId, width, height)
        if (!gpu || !id) return { handle, release: () => {} }
        return { handle: createGPUImageHandle("fit", id, width, height), release: () => gpu.releaseTexture(id) }
    }
    return { handle: stretchCPU(handle, width, height), release: () => {} }
}

export interface FittedInputs {
    width: number
    height: number
    /** In the order given; a missing input stays null. */
    handles: Array<ImageHandle | null>
    /** Frees every stretched copy, once the node has mixed. */
    release(): void
}

/** `inputs` in port order, each fitted to the size the rule picks. Null when
 *  none is present. */
export function fitInputs(inputs: ReadonlyArray<ImageHandle | null | undefined>, gpu: GPUContext | undefined): FittedInputs | null {
    const size = mixOutputSize(inputs)
    if (!size) return null
    const fitted = inputs.map(h => h ? fitToSize(h, size.width, size.height, gpu) : null)
    return {
        width: size.width,
        height: size.height,
        handles: fitted.map(f => f?.handle ?? null),
        release: () => { for (const f of fitted) f?.release() },
    }
}

/** ResizeTexture's filter on the CPU: bilinear at texel centres, the edges
 *  clamped. For the test-only CPU paths. */
function stretchCPU(src: CPUImageHandle, width: number, height: number): CPUImageHandle {
    const out = createCPUImageHandle("fit", width, height)
    const sw = src.width
    const sh = src.height
    for (let y = 0; y < height; y++) {
        const fy = Math.min(Math.max((y + 0.5) * sh / height - 0.5, 0), sh - 1)
        const y0 = Math.floor(fy)
        const y1 = Math.min(y0 + 1, sh - 1)
        const ty = fy - y0
        for (let x = 0; x < width; x++) {
            const fx = Math.min(Math.max((x + 0.5) * sw / width - 0.5, 0), sw - 1)
            const x0 = Math.floor(fx)
            const x1 = Math.min(x0 + 1, sw - 1)
            const tx = fx - x0
            for (let c = 0; c < 4; c++) {
                const top = src.data[(y0 * sw + x0) * 4 + c] * (1 - tx) + src.data[(y0 * sw + x1) * 4 + c] * tx
                const bottom = src.data[(y1 * sw + x0) * 4 + c] * (1 - tx) + src.data[(y1 * sw + x1) * 4 + c] * tx
                out.data[(y * width + x) * 4 + c] = Math.round(top * (1 - ty) + bottom * ty)
            }
        }
    }
    return out
}
