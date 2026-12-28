// The GPU half of the Terrain node: the height picture box-filtered down to
// the grid, one texel a vertex, each height packed in 16 bits. Only this small
// picture is read back (without a wait), so a 4096 px map costs the same
// readback as a 256 px one, and the averaging gives the grid more than 8 bits
// of height even from an 8-bit map: smooth slopes, no terraces.
//
// Vertex (i, k) of an n x n grid sits at (i, k) / (n - 1) of the picture, its
// corners on the picture's corners. It averages taps x taps bilinear samples
// spread over its cell (each one already the mean of four texels), so a cell
// many texels wide is averaged, not point sampled. A Holes picture is averaged
// the same way into B: the cover the mesh builder cuts the grid open by.

import { defineFilterKernel, LUMA_HELPER } from "../../_kernel"
import type { GPUContext } from "../../../pipeline"

const PACK_HEIGHTS_BODY = `
    float cells = float(OUT_W - 1);
    float2 at = float2(float(gid.x), float(gid.y)) / cells;
    int taps = int(params.x);
    float sum = 0.0;
    float holes = 0.0;
    LOOP for (int j = 0; j < taps; j++) {
        LOOP for (int i = 0; i < taps; i++) {
            float2 offset = (float2(float(i), float(j)) + float2(0.5, 0.5)) / float(taps) - float2(0.5, 0.5);
            sum += luma(SAMPLE_INPUT(at + offset / cells).rgb);
            holes += luma(SAMPLE_INPUT_N(3, at + offset / cells).rgb);
        }
    }
    float cover = params.y > 0.5 ? saturate(holes / float(taps * taps)) : 0.0;
    float h = saturate(sum / float(taps * taps));
    float q = floor(h * 65535.0 + 0.5);
    float high = floor(q / 256.0);
    float low = q - high * 256.0;
    WRITE_OUTPUT(float4(high / 255.0, low / 255.0, cover, 1.0));
`

const PACK_HEIGHTS_KERNEL = defineFilterKernel({
    name: "terrainHeights",
    extraInputs: 1,
    prelude: LUMA_HELPER,
    body: PACK_HEIGHTS_BODY,
})

/** RGBA8, the binding's own format: the bytes are the packed heights. */
const RGBA8 = 0
/** A tap a side covers about two texels; past 8 a side the cell is sampled, not averaged. */
const MAX_TAPS = 8

/** Taps a side for a cell `texels` wide. */
export function tapsFor(texels: number): number {
    return Math.max(1, Math.min(MAX_TAPS, Math.ceil(texels / 2)))
}

/** The height picture as `samples` x `samples` packed heights (an owned
 *  texture), the Holes picture's cover beside each when one is given, or an
 *  error in words. */
export function packHeights(gpu: GPUContext, height: { textureId: string; width: number; height: number }, samples: number, holes?: string): { textureId: string } | { error: string } {
    const texels = Math.max(height.width, height.height) / (samples - 1)
    const out = gpu.compileAndRunShader(
        PACK_HEIGHTS_KERNEL.forPlatform(), height.textureId, samples, samples,
        tapsFor(texels), holes ? 1 : 0, 0, 0, [holes ?? ""], [], RGBA8,
    )
    if (!out || !out.textureId) return { error: out?.error || "Terrain could not read the height" }
    return { textureId: out.textureId }
}
