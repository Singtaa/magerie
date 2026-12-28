// The Image Exporter's Alpha input: a game texture packs a height (or any
// data) into the file's alpha, and the colour has to stay exact where that
// data is 0. The pipeline stores premultiplied colour, so an alpha-0 pixel
// holds no colour at all; Alpha Merge cannot keep it. The pack therefore runs
// at EXPORT time, not in the executor: one GPU pass takes RGB from the Image
// input (divided by its own alpha in float) and A from the Alpha input's
// luma, into a straight RGBA16F texture that `gpu.exportTexture(..., straight
// = true)` writes as it is. The node's preview stays the premultiplied Image
// input.
//
// An Alpha input of another size is resampled (bilinear) to the Image's
// size, and the note says so. JPEG has no alpha: the input is ignored and
// the note says that instead.

import { defineFilterKernel, LUMA_HELPER } from "../../_kernel"
import { ShaderOutputFormat } from "../../shaderOutputFormat"
import type { AlphaExportGpu, AlphaExportResult, ExportTextureRef } from "./types"

/** The Image Exporter's Alpha socket. */
export const EXPORT_ALPHA_PORT = "in-alpha"

/** The executor's error (and the Export button's alert) for a Material with
 *  the Alpha input wired: which channel file would take it is no one's guess. */
export const MATERIAL_ALPHA_REFUSAL = "Alpha goes with an Image input. A Material writes one file per channel: unwire Alpha."

// t0: the Image input (premultiplied), at the output size. Slot 3: the Alpha
// input, point-read at the same size, sampled when it differs.
export const EXPORT_ALPHA_PACK_KERNEL = defineFilterKernel({
    name: "exportAlphaPack",
    extraInputs: 1,
    prelude: LUMA_HELPER,
    body: `
    float4 c = READ_INPUT(gid);
    INPUT_N_DIMS(3, aw, ah);
    float4 aSrc;
    if (aw == OUT_W && ah == OUT_H) {
        aSrc = READ_INPUT_N(3, gid);
    } else {
        float2 uv = (float2(gid) + 0.5) / float2(OUT_W, OUT_H);
        aSrc = SAMPLE_INPUT_N(3, uv);
    }
    float3 rgb = c.a > 0.0 ? c.rgb / c.a : float3(0.0, 0.0, 0.0);
    WRITE_OUTPUT(float4(clamp(rgb, 0.0, 1.0), clamp(luma(aSrc.rgb), 0.0, 1.0)));`,
})

/** The node's status line after an export with the Alpha input wired. */
export function alphaExportNote(format: string, image: { width: number; height: number }, alpha: { width: number; height: number }): string {
    if (format === "jpeg" || format === "jpg") return "JPEG has no alpha: the Alpha input is ignored."
    if (alpha.width === image.width && alpha.height === image.height) return "Alpha from the Alpha input."
    return `Alpha resampled from ${alpha.width}×${alpha.height} to ${image.width}×${image.height}, the Image's size.`
}

/**
 * Writes the Image with the Alpha input as the file's alpha. `alpha` null:
 * the plain export. JPEG: the plain export, with the note.
 */
export function exportImageWithAlpha(
    gpu: AlphaExportGpu,
    image: ExportTextureRef,
    alpha: ExportTextureRef | null,
    path: string,
    format: string,
    quality: number,
): AlphaExportResult {
    if (!alpha) return { ok: gpu.exportTexture(image.textureId, path, format, quality), note: "" }
    const note = alphaExportNote(format, image, alpha)
    if (format === "jpeg" || format === "jpg") {
        return { ok: gpu.exportTexture(image.textureId, path, format, quality), note }
    }
    const packed = gpu.compileAndRunShader(
        EXPORT_ALPHA_PACK_KERNEL.forPlatform(), image.textureId, image.width, image.height,
        0, 0, 0, 0, [alpha.textureId], undefined, ShaderOutputFormat.RGBA16F,
    )
    if (!packed?.textureId) {
        return { ok: false, note, error: `Could not pack the Alpha input${packed?.error ? `: ${packed.error}` : "."}` }
    }
    try {
        return { ok: gpu.exportTexture(packed.textureId, path, format, quality, true), note }
    } finally {
        gpu.releaseTexture(packed.textureId)
    }
}
