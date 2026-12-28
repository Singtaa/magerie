// The mip chain a `tex2Dlod` read samples (kernel.ts SL_SAMPLE_LOD).
//
// An input is stored premultiplied gamma. Its chain is linear light,
// premultiplied, RGBA16F: a decode pass writes level 0 in that form and the
// native side (`gpu.buildMipChain`, Metal `generateMipmapsForTexture` / D3D11
// `GenerateMips`) box-filters every smaller level from it. Box-averaging
// premultiplied linear values is the same blend the kernel's own four-texel
// sample does, so a level is what a game's sRGB texture mips to, and a
// transparent texel adds no colour to its parent.
//
// A Data input's chain skips the decode: its level 0 is the picture as
// stored, in RGBA16F.
//
// The executor keeps one chain per slot a program reads at a level, keyed by
// the input's texture id, content revision and Data toggle (execute.ts).

import type { GPUContext } from "../../../pipeline"
import { defineFilterKernel } from "../../_kernel"

/** compileAndRunShader's RGBA16F output format. */
const OUTPUT_RGBA16F = 1

const DECODE_KERNEL = defineFilterKernel({
    name: "sl-mip-decode",
    prelude: `
float3 slm_decode(float3 c) {
    float3 s = max(c, float3(0.0, 0.0, 0.0));
    float3 hi = pow((s + float3(0.055, 0.055, 0.055)) / 1.055, float3(2.4, 2.4, 2.4));
    return lerp(s / 12.92, hi, step(float3(0.04045, 0.04045, 0.04045), s));
}
`.trim(),
    body: `    float4 p = READ_INPUT(gid);
    float3 straight = p.a > 0.0 ? p.rgb / p.a : float3(0.0, 0.0, 0.0);
    WRITE_OUTPUT(float4(slm_decode(straight) * p.a, p.a));`,
})

/** A Data input's level 0: the picture as stored. */
const COPY_KERNEL = defineFilterKernel({
    name: "sl-mip-data",
    body: `    WRITE_OUTPUT(READ_INPUT(gid));`,
})

export interface SizedTexture {
    textureId: string
    width: number
    height: number
}

/** `texture` as linear premultiplied RGBA16F, the same size; "" on failure.
 *  The caller owns the result. */
function decodeLinear(gpu: GPUContext, texture: SizedTexture, raw = false): string {
    // shader-twin: ok DECODE_KERNEL and COPY_KERNEL are single-source defineFilterKernels; forPlatform picks MSL or HLSL
    const result = gpu.compileAndRunShader(
        (raw ? COPY_KERNEL : DECODE_KERNEL).forPlatform(), texture.textureId, texture.width, texture.height,
        0, 0, 0, 0, [], [], OUTPUT_RGBA16F,
    )
    return result?.textureId ?? ""
}

/**
 * The mip chain for an input (premultiplied gamma, as Magerie stores it), or
 * "" when the host cannot build one. `authored` replaces levels 1..k with
 * pictures of their own (each exactly its level's size), decoded the same
 * way: the parity suite's `lod.sl` golden has solid-colour levels no filter
 * would make. The caller owns the result and releases it.
 */
export function slMipChain(gpu: GPUContext, input: SizedTexture, authored: readonly SizedTexture[] = [], raw = false): string {
    if (!gpu.buildMipChain || !input.textureId) return ""
    const decoded: string[] = []
    try {
        const level0 = decodeLinear(gpu, input, raw)
        if (!level0) return ""
        decoded.push(level0)
        for (const level of authored) {
            const d = decodeLinear(gpu, level, raw)
            if (!d) return ""
            decoded.push(d)
        }
        return gpu.buildMipChain(level0, decoded.slice(1))
    } finally {
        // The chain is a copy; the decoded levels are done with.
        for (const id of decoded) gpu.releaseTexture(id)
    }
}
