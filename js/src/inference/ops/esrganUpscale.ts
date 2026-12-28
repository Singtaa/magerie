// On-device upscale op (Real-ESRGAN) over the CoreML runtime (#359).
//
// RGBA in -> RGBA out at the model's scale (x4). Tiles the input to the model's
// fixed square input, runs each tile, and stitches the result. Tile + scale are
// read from the model so this works for any fixed-square-tile upscaler.
//
// NOTE: pre/post + stitch are JS per-pixel loops. Fine for a one-shot op; move
// to native/GPU if it ends up on an interactive path (#359). Tiling is currently
// non-overlapping (edge-clamped) - good enough for the first end-to-end; an
// overlap-blend pass to fully hide tile seams is a follow-up.

import { describeModel, predict } from "../runtime"
import type { RGBAImage } from "../types"

function clamp255(v: number): number {
    const r = Math.round(v * 255)
    return r < 0 ? 0 : r > 255 ? 255 : r
}

// RGBA (tile x tile) -> float32 NCHW [1,3,tile,tile] in [0,1] (RGB, drops alpha).
function rgbaToNCHW(rgba: Uint8Array, tile: number): Float32Array {
    const n = tile * tile
    const out = new Float32Array(3 * n)
    for (let i = 0; i < n; i++) {
        out[i] = rgba[i * 4] / 255
        out[n + i] = rgba[i * 4 + 1] / 255
        out[2 * n + i] = rgba[i * 4 + 2] / 255
    }
    return out
}

// float32 NCHW [1,3,dim,dim] -> RGBA (dim x dim), opaque.
function nchwToRGBA(t: Float32Array, dim: number): Uint8Array {
    const m = dim * dim
    const rgba = new Uint8Array(4 * m)
    for (let i = 0; i < m; i++) {
        rgba[i * 4] = clamp255(t[i])
        rgba[i * 4 + 1] = clamp255(t[m + i])
        rgba[i * 4 + 2] = clamp255(t[2 * m + i])
        rgba[i * 4 + 3] = 255
    }
    return rgba
}

/** Upscale an RGBA image with a loaded Real-ESRGAN CoreML model. */
export async function upscaleImageESRGAN(modelId: number, src: RGBAImage): Promise<RGBAImage> {
    const info = describeModel(modelId)
    if (!info.ok || info.inputs.length === 0 || info.outputs.length === 0) {
        throw new Error(`upscale: model describe failed (${info.error ?? "no io"})`)
    }
    const inShape = info.inputs[0].shape
    const outShape = info.outputs[0].shape
    const tile = inShape[inShape.length - 1]
    const scale = Math.round(outShape[outShape.length - 1] / tile)
    const inputName = info.inputs[0].name
    if (tile <= 0 || scale <= 0) throw new Error(`upscale: bad model dims (tile=${tile} scale=${scale})`)

    const W = src.width
    const H = src.height
    const outW = W * scale
    const outH = H * scale
    const out = new Uint8Array(outW * outH * 4)
    const upDim = tile * scale

    const tilesX = Math.ceil(W / tile)
    const tilesY = Math.ceil(H / tile)
    const tileRGBA = new Uint8Array(tile * tile * 4)

    for (let ty = 0; ty < tilesY; ty++) {
        for (let tx = 0; tx < tilesX; tx++) {
            // Extract a tile from the source, clamping past the edges.
            for (let y = 0; y < tile; y++) {
                const sy = Math.min(ty * tile + y, H - 1)
                for (let x = 0; x < tile; x++) {
                    const sx = Math.min(tx * tile + x, W - 1)
                    const si = (sy * W + sx) * 4
                    const di = (y * tile + x) * 4
                    tileRGBA[di] = src.data[si]
                    tileRGBA[di + 1] = src.data[si + 1]
                    tileRGBA[di + 2] = src.data[si + 2]
                    tileRGBA[di + 3] = 255
                }
            }

            const nchw = rgbaToNCHW(tileRGBA, tile)
            const outs = await predict(modelId, [{ name: inputName, shape: [1, 3, tile, tile], data: nchw }])
            const up = nchwToRGBA(outs[0].data, upDim)

            // Copy only the region backed by real source pixels (drop the
            // edge-clamped padding of the final row/column tiles).
            const validW = Math.min(tile, W - tx * tile) * scale
            const validH = Math.min(tile, H - ty * tile) * scale
            const ox = tx * tile * scale
            const oy = ty * tile * scale
            for (let y = 0; y < validH; y++) {
                for (let x = 0; x < validW; x++) {
                    const ui = (y * upDim + x) * 4
                    const oi = ((oy + y) * outW + (ox + x)) * 4
                    out[oi] = up[ui]
                    out[oi + 1] = up[ui + 1]
                    out[oi + 2] = up[ui + 2]
                    out[oi + 3] = up[ui + 3]
                }
            }
        }
    }

    return { data: out, width: outW, height: outH }
}
