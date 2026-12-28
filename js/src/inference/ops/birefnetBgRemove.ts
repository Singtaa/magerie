// On-device background removal over the CoreML runtime (#359).
//
// RGBA in -> RGBA cutout out (original RGB, alpha = foreground matte). Generic
// over any automatic salient-matte model with a fixed square input: we downscale
// + ImageNet-normalize to the model's input, predict a single-channel matte, then
// resize it back and apply it as alpha at full resolution, with a matte
// steepen + 1px erode to remove the soft edge halo from the low-res matte.
// EA ships full U2Net (Apache-2.0, ~84 MB CoreML); BiRefNet is a future quality
// upgrade (its Swin backbone does not convert to CoreML cleanly yet - see #359).
//
// NOTE: resize/normalize/compose are JS per-pixel loops - fine for a one-shot op;
// move to native/GPU if it lands on an interactive path (#359). Lasso scoping
// (optional refinement) is a follow-up.

import { describeModel, predict } from "../runtime"
import type { RGBAImage } from "../types"

const MEAN = [0.485, 0.456, 0.406]
const STD = [0.229, 0.224, 0.225]

function clamp01(v: number): number {
    return v < 0 ? 0 : v > 1 ? 1 : v
}

// Bilinear-sample one channel of an RGBA buffer at normalized (u, v) in [0,1].
function sampleRGBA(data: Uint8Array, W: number, H: number, u: number, v: number, ch: number): number {
    const fx = clamp01(u) * (W - 1)
    const fy = clamp01(v) * (H - 1)
    const x0 = Math.floor(fx), y0 = Math.floor(fy)
    const x1 = Math.min(x0 + 1, W - 1), y1 = Math.min(y0 + 1, H - 1)
    const dx = fx - x0, dy = fy - y0
    const a = data[(y0 * W + x0) * 4 + ch]
    const b = data[(y0 * W + x1) * 4 + ch]
    const c = data[(y1 * W + x0) * 4 + ch]
    const d = data[(y1 * W + x1) * 4 + ch]
    return a * (1 - dx) * (1 - dy) + b * dx * (1 - dy) + c * (1 - dx) * dy + d * dx * dy
}

// Bilinear-sample a single-channel SxS mask at normalized (u, v).
function sampleMask(mask: Float32Array, S: number, u: number, v: number): number {
    const fx = clamp01(u) * (S - 1)
    const fy = clamp01(v) * (S - 1)
    const x0 = Math.floor(fx), y0 = Math.floor(fy)
    const x1 = Math.min(x0 + 1, S - 1), y1 = Math.min(y0 + 1, S - 1)
    const dx = fx - x0, dy = fy - y0
    const a = mask[y0 * S + x0], b = mask[y0 * S + x1], c = mask[y1 * S + x0], d = mask[y1 * S + x1]
    return a * (1 - dx) * (1 - dy) + b * dx * (1 - dy) + c * (1 - dx) * dy + d * dx * dy
}

// Brightest RGB value in the image (U2Net normalizes by max, not 255).
function maxRGB(data: Uint8Array): number {
    let m = 0
    for (let i = 0; i < data.length; i += 4) {
        if (data[i] > m) m = data[i]
        if (data[i + 1] > m) m = data[i + 1]
        if (data[i + 2] > m) m = data[i + 2]
    }
    return m > 0 ? m : 255
}

// Downscale RGBA WxH to an ImageNet-normalized NCHW [1,3,S,S] float tensor.
// Matches U2Net preprocessing: scale by the image max (not 255), then ImageNet
// mean/std. Using 255 instead degrades the matte on any image whose brightest
// pixel is below 255.
function toNormNCHW(src: RGBAImage, S: number): Float32Array {
    const n = S * S
    const out = new Float32Array(3 * n)
    const max = maxRGB(src.data)
    for (let Y = 0; Y < S; Y++) {
        const v = (Y + 0.5) / S
        for (let X = 0; X < S; X++) {
            const u = (X + 0.5) / S
            const r = sampleRGBA(src.data, src.width, src.height, u, v, 0) / max
            const g = sampleRGBA(src.data, src.width, src.height, u, v, 1) / max
            const b = sampleRGBA(src.data, src.width, src.height, u, v, 2) / max
            const idx = Y * S + X
            out[idx] = (r - MEAN[0]) / STD[0]
            out[n + idx] = (g - MEAN[1]) / STD[1]
            out[2 * n + idx] = (b - MEAN[2]) / STD[2]
        }
    }
    return out
}

// BiRefNet may emit logits or probabilities depending on the export; apply a
// sigmoid only when values fall outside [0,1].
function toProbabilities(mask: Float32Array): Float32Array {
    let min = Infinity, max = -Infinity
    for (let i = 0; i < mask.length; i++) {
        const v = mask[i]
        if (v < min) min = v
        if (v > max) max = v
    }
    if (min >= 0 && max <= 1) return mask
    const out = new Float32Array(mask.length)
    for (let i = 0; i < mask.length; i++) out[i] = 1 / (1 + Math.exp(-mask[i]))
    return out
}

/** Remove the background with a BiRefNet CoreML model. Returns a full-res cutout
 *  (original RGB, alpha = foreground matte). */
export async function bgRemoveBiRefNet(modelId: number, src: RGBAImage): Promise<RGBAImage> {
    const info = describeModel(modelId)
    if (!info.ok || info.inputs.length === 0 || info.outputs.length === 0) {
        throw new Error(`bg-removal: model describe failed (${info.error ?? "no io"})`)
    }
    const inShape = info.inputs[0].shape
    const S = inShape[inShape.length - 1]
    if (S <= 0) throw new Error(`bg-removal: bad model input size (${S})`)

    const nchw = toNormNCHW(src, S)
    const outs = await predict(modelId, [{ name: info.inputs[0].name, shape: [1, 3, S, S], data: nchw }])
    const mask = toProbabilities(outs[0].data)

    const W = src.width, H = src.height

    // Full-res matte from the SxS prediction. The matte is low-res (S^2) blown
    // up several x, so its edge is a wide soft ring (the "halo"). Steepen the
    // alpha around 0.5 to compress that ramp toward a crisp edge (keeps ~1px AA),
    // which removes most of the semi-transparent halo cheaply.
    const K = 5
    const alpha = new Float32Array(W * H)
    for (let Y = 0; Y < H; Y++) {
        const v = (Y + 0.5) / H
        for (let X = 0; X < W; X++) {
            const s = clamp01(sampleMask(mask, S, (X + 0.5) / W, v))
            alpha[Y * W + X] = clamp01((s - 0.5) * K + 0.5)
        }
    }

    // Then erode 1px: drops the contaminated boundary pixels (foreground RGB that
    // is actually a blend with the old background) without eating thin features.
    const tight = erodeAlpha(alpha, W, H, 1)

    // PREMULTIPLIED output: gpu.createTextureFromRGBA (and the renderer) expect
    // premultiplied RGBA, so background pixels must be (0,0,0,0) - not (white,0),
    // which renders as a white "mush" over the transparent areas. RGB *= alpha.
    const out = new Uint8Array(W * H * 4)
    for (let i = 0; i < W * H; i++) {
        const a = tight[i]
        out[i * 4] = Math.round(src.data[i * 4] * a)
        out[i * 4 + 1] = Math.round(src.data[i * 4 + 1] * a)
        out[i * 4 + 2] = Math.round(src.data[i * 4 + 2] * a)
        out[i * 4 + 3] = Math.round(a * 255)
    }
    return { data: out, width: W, height: H }
}

// Separable min-filter erosion (shrinks the matte by `r` px each side).
function erodeAlpha(alpha: Float32Array, W: number, H: number, r: number): Float32Array {
    if (r <= 0) return alpha
    const tmp = new Float32Array(W * H)
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            let m = 1
            for (let k = -r; k <= r; k++) {
                const xx = x + k < 0 ? 0 : x + k >= W ? W - 1 : x + k
                const a = alpha[y * W + xx]
                if (a < m) m = a
            }
            tmp[y * W + x] = m
        }
    }
    const out = new Float32Array(W * H)
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            let m = 1
            for (let k = -r; k <= r; k++) {
                const yy = y + k < 0 ? 0 : y + k >= H ? H - 1 : y + k
                const a = tmp[yy * W + x]
                if (a < m) m = a
            }
            out[y * W + x] = m
        }
    }
    return out
}
