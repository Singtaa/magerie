// Connected-component labelling on a binary mask. Downstream "Flood Fill to
// X" filters key on each component's colour to vary regions independently
// (per-blade brightness, per-stone tint).
//
// GPU: iterative neighbour-min CCL (`_gpuCCL.ts`), then a Mulberry32 shader
// turning each canonical label into a deterministic RGB (collisions are
// vanishingly rare). Components wider than ~256 px may under-converge into a
// few sub-labels (see `_gpuCCL.ts`).
//
// CPU fallback: two-pass union-find raster CCL.
//   Pass 1: scan, take smallest already-labelled neighbour, union rest.
//   Pass 2: resolve canonical via union-find, hash to RGB.
//
// Background (below threshold) is transparent black. Same colour = same
// component is the contract every consumer relies on: colours are
// deterministic per (seed, canonicalId).

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext, GPUContext } from "../../../pipeline"
import type { FloodFillParams } from "../../../node-types"
import { createCPUImageHandle, createGPUImageHandle, uploadCPUHandleToGPU } from "../../imageHandles"
import { defineFilterKernel } from "../../_kernel"
import { runKernelOrFallback, gpuTextureId } from "../../_kernelFallback"
import { mulberry32 } from "../../../utils"
import { waitingFor } from "../../_waiting"

// params: (seed, 0, 0, 0). Label-texture bound at slot 0.
export const FF_COLORISE_KERNEL = defineFilterKernel({
    name: "floodFillColorise",
    prelude: `
uint mulberry32_next(INOUT(uint) s) {
    s = s + 0x6D2B79F5u;
    uint t = (s ^ (s >> 15)) * (1u | s);
    t = (t + ((t ^ (t >> 7)) * (61u | t))) ^ t;
    return t ^ (t >> 14);
}

uint decodeLabel(float4 px) {
    uint r = uint(px.r * 255.0 + 0.5);
    uint g = uint(px.g * 255.0 + 0.5);
    uint b = uint(px.b * 255.0 + 0.5);
    uint a = uint(px.a * 255.0 + 0.5);
    return r | (g << 8) | (b << 16) | (a << 24);
}`,
    body: `
    uint label = decodeLabel(READ_INPUT(gid));
    if (label == 0u) {
        WRITE_OUTPUT(float4(0.0, 0.0, 0.0, 0.0));
        return;
    }

    uint seed = uint(params.x + 0.5);
    uint canonical = label - 1u;
    uint state = (seed * 0xF3A1u) ^ (canonical * 0x9E3779B1u);
    mulberry32_next(state);
    uint r = mulberry32_next(state) & 0xFFu;
    uint g = mulberry32_next(state) & 0xFFu;
    uint b = mulberry32_next(state) & 0xFFu;
    WRITE_OUTPUT(float4(
        float(r) / 255.0,
        float(g) / 255.0,
        float(b) / 255.0,
        1.0
    ));`,
})

const LUMA_R = 0.299
const LUMA_G = 0.587
const LUMA_B = 0.114

function ufFind(parent: Int32Array, x: number): number {
    let root = x
    while (parent[root] !== root) root = parent[root]
    // Path compression.
    let cur = x
    while (parent[cur] !== root) {
        const next = parent[cur]
        parent[cur] = root
        cur = next
    }
    return root
}

function ufUnion(parent: Int32Array, a: number, b: number): void {
    const ra = ufFind(parent, a)
    const rb = ufFind(parent, b)
    if (ra === rb) return
    if (ra < rb) parent[rb] = ra
    else parent[ra] = rb
}

export const floodFillNode: NodeDefinition<"floodFill"> = {
    type: "floodFill",
    displayName: "Flood Fill",
    description: "Gives each separate shape in a mask its own random color",
    category: "FILTERS",
    family: "floodFill",
    capabilities: { followsInput: true },

    ports: {
        inputs: [{ id: "in-image", name: "Mask", type: "image" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        threshold: {
            type: "slider",
            label: "Threshold",
            description: "Luminance threshold for binarisation. Pixels with luma >= threshold are foreground.",
            default: 0.5,
            min: 0,
            max: 1,
            step: 0.01,
        },
        seed: {
            type: "number",
            label: "Seed",
            description: "Random seed for the per-component colour hash. Same seed = same colours.",
            default: 42,
            min: 0,
            max: 99999,
            step: 1,
        },
        connectivity: {
            type: "select",
            label: "Connectivity",
            description: "Neighbourhood used for region detection. 8 includes diagonals (SD default); 4 is horizontal + vertical only.",
            default: "8",
            options: [
                { label: "4 (orthogonal)", value: "4" },
                { label: "8 (with diagonals)", value: "8" },
            ],
        },
    },

    getDefaultParams(): FloodFillParams {
        return {
            threshold: 0.5,
            seed: 42,
            connectivity: "8",
        }
    },

    async execute(
        params: FloodFillParams,
        context: ExecutionContext,
    ): Promise<PortOutput[]> {
        if (context.isCancelled()) {
            return [{ portId: "out-image", output: { type: "empty" } }]
        }

        const input = context.getInput("in-image")
        if (!input || input.type !== "image") {
            return waitingFor("in-image")
        }

        const handle = input.handle
        const w = handle.width
        const h = handle.height

        const threshold = Math.max(0, Math.min(1, params.threshold ?? 0.5))
        const seed = params.seed ?? 42
        const conn = params.connectivity ?? "8"
        const useDiagonals = conn === "8"

        const textureId = gpuTextureId(handle)
        const kernel = textureId ? (gpu: GPUContext): PortOutput[] | undefined => {
            if (!gpu.compileAndRunShader || !gpu.labelComponents) return undefined
            // Each region's label, whole at any size and shape: union-find,
            // three GPU passes (IRenderer::LabelComponents), then the colourise.
            const labels = gpu.labelComponents(textureId, threshold, conn === "4" ? 4 : 8)
            if (labels) {
                const out = gpu.compileAndRunShader(
                    FF_COLORISE_KERNEL.forPlatform(), labels, w, h,
                    seed, 0, 0, 0,
                )
                gpu.releaseTexture(labels)
                if (out?.textureId && out.textureId.length > 0) {
                    return [{
                        portId: "out-image",
                        output: { type: "image", handle: createGPUImageHandle("floodFill", out.textureId, w, h) },
                    }]
                }
            }
            return undefined
        } : null

        return runKernelOrFallback(context, "Flood Fill", kernel, () => {
            let src: Uint8Array | undefined
            if (context.gpu && handle.isGPU && handle.textureId) {
                const readback = context.gpu.readbackTexture(handle.textureId)
                if (readback) src = readback.data
            }
            if (!src && !handle.isGPU) src = handle.data
            if (!src) {
                return [{
                    portId: "out-image",
                    output: { type: "error", message: "FloodFill could not access input pixels" },
                }]
            }

            // labels[i] is 0 for background. parent[] is sized for the worst case
            // (every pixel a singleton).
            const labels = new Int32Array(w * h)
            const maxLabels = w * h + 1
            const parent = new Int32Array(maxLabels)
            let nextLabel = 1
            const thresh255 = Math.round(threshold * 255)

            for (let y = 0; y < h; y++) {
                if ((y & 63) === 0 && context.isCancelled()) {
                    return [{ portId: "out-image", output: { type: "empty" } }]
                }
                for (let x = 0; x < w; x++) {
                    const si = (y * w + x) * 4
                    const luma = src[si] * LUMA_R + src[si + 1] * LUMA_G + src[si + 2] * LUMA_B
                    if (luma < thresh255) continue

                    // 4-conn: left, top; 8-conn adds top-left, top-right.
                    let l1 = 0, l2 = 0, l3 = 0, l4 = 0
                    if (x > 0) l1 = labels[y * w + (x - 1)]
                    if (y > 0) l2 = labels[(y - 1) * w + x]
                    if (useDiagonals) {
                        if (x > 0 && y > 0) l3 = labels[(y - 1) * w + (x - 1)]
                        if (x < w - 1 && y > 0) l4 = labels[(y - 1) * w + (x + 1)]
                    }

                    let chosen = 0
                    if (l1 !== 0) chosen = l1
                    if (l2 !== 0 && (chosen === 0 || l2 < chosen)) chosen = l2
                    if (l3 !== 0 && (chosen === 0 || l3 < chosen)) chosen = l3
                    if (l4 !== 0 && (chosen === 0 || l4 < chosen)) chosen = l4

                    if (chosen === 0) {
                        const id = nextLabel++
                        parent[id] = id
                        labels[y * w + x] = id
                    } else {
                        labels[y * w + x] = chosen
                        if (l1 !== 0 && l1 !== chosen) ufUnion(parent, chosen, l1)
                        if (l2 !== 0 && l2 !== chosen) ufUnion(parent, chosen, l2)
                        if (l3 !== 0 && l3 !== chosen) ufUnion(parent, chosen, l3)
                        if (l4 !== 0 && l4 !== chosen) ufUnion(parent, chosen, l4)
                    }
                }
            }

            const colourCache = new Map<number, [number, number, number]>()
            const out = createCPUImageHandle("floodFill", w, h)
            const outData = out.data!

            for (let i = 0; i < w * h; i++) {
                const lbl = labels[i]
                const oi = i * 4
                if (lbl === 0) {
                    outData[oi] = 0
                    outData[oi + 1] = 0
                    outData[oi + 2] = 0
                    outData[oi + 3] = 0
                    continue
                }
                const canonical = ufFind(parent, lbl)
                let rgb = colourCache.get(canonical)
                if (!rgb) {
                    // Two draws for distinct channels, the third from the same stream:
                    // visually distinct colours without correlation.
                    const rand = mulberry32((seed * 0xF3A1) ^ (canonical * 0x9E3779B1))
                    rand()  // discard first to decorrelate from low-bit seeds
                    const r = Math.floor(rand() * 256)
                    const g = Math.floor(rand() * 256)
                    const b = Math.floor(rand() * 256)
                    rgb = [r, g, b]
                    colourCache.set(canonical, rgb)
                }
                outData[oi] = rgb[0]
                outData[oi + 1] = rgb[1]
                outData[oi + 2] = rgb[2]
                outData[oi + 3] = 255
            }

            return [{ portId: "out-image", output: { type: "image", handle: uploadCPUHandleToGPU("floodFill", out, context.gpu) } }]
        })
    },
}
