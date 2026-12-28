// On-device content-aware fill (inpainting) over the CoreML runtime (#360).
//
// RGBA image + a single-channel fill mask -> RGBA with the masked region filled
// with plausible surrounding content. Model-agnostic: the op detects the loaded
// model's input signature and feeds it accordingly, so the model swaps cleanly:
//   - Big-LaMa (EA default, ~99 MB CoreML): two inputs, image [1,3,S,S] in [0,1]
//     + mask [1,1,S,S] with 1 = hole. Output RGB in [0,1]. Strong at structure
//     (Fourier convolutions) - the quality pick.
//   - MI-GAN (smaller fallback): one input, cat([known-0.5, image*known]) ->
//     [1,4,S,S] (known = 1 outside the hole). Output RGB in [-1,1].
//
// To give the model tight local context we crop a square window around the fill
// bbox (>= the model input size), resize that crop to SxS, predict, resize back,
// and composite only the hole + a feathered seam into the full-res image. The
// hole is dilated first so the contaminated selection-edge ring is replaced too.
//
// The per-pixel pre/post stages (dilate, crop resample + pack, feathered
// composite) run NATIVE via `magerie.imaging` (src/core/imaging, #355): with
// the model at ~66 ms on DirectML they were ~4 s of QuickJS loop time. The
// JS implementations below remain as the fallback for binding-less contexts
// and as the parity reference (js/tests/imaging-native-parity.test.tsx pins
// native == JS). Any semantic change must land in BOTH.

import { describeModel, predict } from "../runtime"
import type { MLTensorSpec, RGBAImage } from "../types"

// magerie.imaging is declared in js/src/magerie-imaging.d.ts.

function nativeImaging() {
    return typeof magerie !== "undefined" ? magerie.imaging : undefined
}

// Extra source-pixel context kept around the fill bbox before cropping.
const PAD = 64

function clamp01(v: number): number {
    return v < 0 ? 0 : v > 1 ? 1 : v
}

function clamp255(v: number): number {
    const r = Math.round(v)
    return r < 0 ? 0 : r > 255 ? 255 : r
}

interface BBox {
    x0: number
    y0: number
    x1: number
    y1: number
}

// Tight bbox of the fill region (mask >= 128), or null when nothing is selected.
function fillBBox(mask: Uint8Array, W: number, H: number): BBox | null {
    let x0 = W, y0 = H, x1 = -1, y1 = -1
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            if (mask[y * W + x] >= 128) {
                if (x < x0) x0 = x
                if (x > x1) x1 = x
                if (y < y0) y0 = y
                if (y > y1) y1 = y
            }
        }
    }
    if (x1 < 0) return null
    return { x0, y0, x1: x1 + 1, y1: y1 + 1 }
}

// Square-ish crop window around the fill bbox, >= the model input size, clamped
// to the image (gives the model local context for a coherent fill).
function cropWindow(bb: BBox, W: number, H: number, S: number): BBox {
    const bw = bb.x1 - bb.x0
    const bh = bb.y1 - bb.y0
    let size = Math.max(bw, bh) + PAD * 2
    if (size < S) size = S
    const cx = (bb.x0 + bb.x1) / 2
    const cy = (bb.y0 + bb.y1) / 2
    const half = size / 2
    let x0 = Math.round(cx - half)
    let y0 = Math.round(cy - half)
    let x1 = Math.round(cx + half)
    let y1 = Math.round(cy + half)
    if (x0 < 0) x0 = 0
    if (y0 < 0) y0 = 0
    if (x1 > W) x1 = W
    if (y1 > H) y1 = H
    return { x0, y0, x1, y1 }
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

interface ModelIO {
    isLaMa: boolean
    S: number
    imageName: string
    maskName: string
}

// Detect the inpaint model's input signature from its describe() metadata.
// LaMa = two inputs (3-channel image + 1-channel mask); MI-GAN = one 4-channel
// input. The model input size S is the last dim of the image/4-ch input.
function detectModel(inputs: ReadonlyArray<MLTensorSpec>): ModelIO {
    const img = inputs.find(i => i.shape[i.shape.length - 3] === 3)
    const msk = inputs.find(i => i.shape[i.shape.length - 3] === 1)
    if (inputs.length >= 2 && img && msk) {
        const S = img.shape[img.shape.length - 1]
        return { isLaMa: true, S, imageName: img.name, maskName: msk.name }
    }
    const S = inputs[0].shape[inputs[0].shape.length - 1]
    return { isLaMa: false, S, imageName: inputs[0].name, maskName: "" }
}

// Sample the crop window to SxS. Returns the bilinear RGB (0..255) at the model
// grid and the nearest-sampled hole flag (1 = inside the fill region).
function sampleCrop(
    src: RGBAImage, fill: Uint8Array, win: BBox, S: number,
    onPixel: (idx: number, r: number, g: number, b: number, hole: number) => void,
): void {
    const W = src.width, H = src.height
    const cw = win.x1 - win.x0, ch = win.y1 - win.y0
    for (let Y = 0; Y < S; Y++) {
        const sy = win.y0 + ((Y + 0.5) / S) * ch - 0.5
        const v = H > 1 ? clamp01(sy / (H - 1)) : 0
        const myi = Math.min(H - 1, Math.max(0, Math.round(sy)))
        for (let X = 0; X < S; X++) {
            const sx = win.x0 + ((X + 0.5) / S) * cw - 0.5
            const u = W > 1 ? clamp01(sx / (W - 1)) : 0
            const mx = Math.min(W - 1, Math.max(0, Math.round(sx)))
            const hole = fill[myi * W + mx] >= 128 ? 1 : 0
            const r = sampleRGBA(src.data, W, H, u, v, 0)
            const g = sampleRGBA(src.data, W, H, u, v, 1)
            const b = sampleRGBA(src.data, W, H, u, v, 2)
            onPixel(Y * S + X, r, g, b, hole)
        }
    }
}

// Separable max-filter dilation of a binary (0/255) mask by `r` px each side.
// Grows the fill region so the contaminated selection-edge ring is inpainted too.
function dilateMask(mask: Uint8Array, W: number, H: number, r: number): Uint8Array {
    if (r <= 0) return mask
    const tmp = new Uint8Array(W * H)
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            let m = 0
            for (let k = -r; k <= r; k++) {
                const xx = x + k < 0 ? 0 : x + k >= W ? W - 1 : x + k
                if (mask[y * W + xx] >= 128) { m = 255; break }
            }
            tmp[y * W + x] = m
        }
    }
    const out = new Uint8Array(W * H)
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            let m = 0
            for (let k = -r; k <= r; k++) {
                const yy = y + k < 0 ? 0 : y + k >= H ? H - 1 : y + k
                if (tmp[yy * W + x] >= 128) { m = 255; break }
            }
            out[y * W + x] = m
        }
    }
    return out
}

// Separable box blur of a float mask (feathers the composite seam).
function boxBlur(mask: Float32Array, W: number, H: number, r: number): Float32Array {
    if (r <= 0) return mask
    const tmp = new Float32Array(W * H)
    const inv = 1 / (2 * r + 1)
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            let s = 0
            for (let k = -r; k <= r; k++) {
                const xx = x + k < 0 ? 0 : x + k >= W ? W - 1 : x + k
                s += mask[y * W + xx]
            }
            tmp[y * W + x] = s * inv
        }
    }
    const out = new Float32Array(W * H)
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            let s = 0
            for (let k = -r; k <= r; k++) {
                const yy = y + k < 0 ? 0 : y + k >= H ? H - 1 : y + k
                s += tmp[yy * W + x]
            }
            out[y * W + x] = s * inv
        }
    }
    return out
}

/** Content-aware fill an RGBA image with a loaded inpaint CoreML model (LaMa or
 *  MI-GAN, auto-detected). `fillMask` is one byte per pixel (length W*H); >=128
 *  marks the region to fill. Returns a full-res RGBA copy with the masked region
 *  inpainted; pixels outside the mask are preserved verbatim. */
export async function inpaintImage(modelId: number, src: RGBAImage, fillMask: Uint8Array): Promise<RGBAImage> {
    const info = describeModel(modelId)
    if (!info.ok || info.inputs.length === 0 || info.outputs.length === 0) {
        throw new Error(`inpaint: model describe failed (${info.error ?? "no io"})`)
    }
    const io = detectModel(info.inputs)
    const S = io.S
    if (S <= 0) throw new Error(`inpaint: bad model input size (${S})`)

    const W = src.width, H = src.height
    if (fillMask.length !== W * H) {
        throw new Error(`inpaint: mask length ${fillMask.length} != ${W * H}`)
    }

    // Start from a verbatim copy; an empty selection is a no-op.
    const out = new Uint8Array(src.data)
    if (!fillBBox(fillMask, W, H)) return { data: out, width: W, height: H }

    // Dilate the hole before inpainting. A selection sits right on the object
    // edge, leaving a thin ring of object-coloured pixels the model treats as
    // "known" and faithfully re-grows (the ghost/halo of a removed object).
    // Growing the hole a little drops that contaminated ring so the model fills
    // purely from clean surroundings - the standard removal-quality fix.
    const D = Math.min(24, Math.max(4, Math.round(Math.max(W, H) * 0.012)))
    let fill: Uint8Array | null = null
    const native = nativeImaging()
    if (native?.dilateMask) {
        const dilated = native.dilateMask(fillMask, W, H, D)
        if (dilated instanceof ArrayBuffer) fill = new Uint8Array(dilated)
    }
    if (!fill) fill = dilateMask(fillMask, W, H, D)
    const bb = fillBBox(fill, W, H)
    if (!bb) return { data: out, width: W, height: H }

    const win = cropWindow(bb, W, H, S)
    const cw = win.x1 - win.x0, ch = win.y1 - win.y0
    const sN = S * S

    // Build the model input(s) by resampling the crop to SxS.
    let predictInputs: Array<{ name: string; shape: number[]; data: Float32Array }>
    if (io.isLaMa) {
        // LaMa: image [1,3,S,S] in [0,1] + mask [1,1,S,S] (1 = hole).
        let image: Float32Array | null = null
        let mask: Float32Array | null = null
        if (native?.lamaPack) {
            const packed = native.lamaPack(src.data, W, H, fill, win.x0, win.y0, win.x1, win.y1, S)
            if (packed && packed.image instanceof ArrayBuffer) {
                image = new Float32Array(packed.image)
                mask = new Float32Array(packed.mask)
            }
        }
        if (!image || !mask) {
            image = new Float32Array(3 * sN)
            mask = new Float32Array(sN)
            const img = image, msk = mask
            sampleCrop(src, fill, win, S, (idx, r, g, b, hole) => {
                img[idx] = r / 255
                img[sN + idx] = g / 255
                img[2 * sN + idx] = b / 255
                msk[idx] = hole
            })
        }
        predictInputs = [
            { name: io.imageName, shape: [1, 3, S, S], data: image },
            { name: io.maskName, shape: [1, 1, S, S], data: mask },
        ]
    } else {
        // MI-GAN: cat([known-0.5, image*known]) -> [1,4,S,S], image in [-1,1].
        const input = new Float32Array(4 * sN)
        sampleCrop(src, fill, win, S, (idx, r, g, b, hole) => {
            const known = hole ? 0 : 1
            input[idx] = known - 0.5
            input[sN + idx] = ((r * 2) / 255 - 1) * known
            input[2 * sN + idx] = ((g * 2) / 255 - 1) * known
            input[3 * sN + idx] = ((b * 2) / 255 - 1) * known
        })
        predictInputs = [{ name: io.imageName, shape: [1, 4, S, S], data: input }]
    }

    const outs = await predict(modelId, predictInputs)
    const pred = outs[0].data // [1,3,S,S]

    // Native fast path for the whole feather + composite stage.
    if (native?.inpaintComposite) {
        const composited = native.inpaintComposite(
            out, W, H, fill, win.x0, win.y0, win.x1, win.y1, pred, S, io.isLaMa)
        if (composited instanceof ArrayBuffer) {
            return { data: new Uint8Array(composited), width: W, height: H }
        }
    }

    // Feathered blend weight at crop resolution: 1 = use model, 0 = keep source.
    // The hole interior is fully model-owned (blend = 1) so the contaminated
    // source pixels there are replaced; the feather ramps OUTWARD into the known
    // region over a few px to hide the seam. max(fill, blur(fill)) keeps the
    // interior at 1 (a plain blur would erode it for holes smaller than the
    // kernel) while adding the outward ramp.
    const cropFill = new Float32Array(cw * ch)
    for (let y = 0; y < ch; y++) {
        for (let x = 0; x < cw; x++) {
            cropFill[y * cw + x] = fill[(win.y0 + y) * W + (win.x0 + x)] >= 128 ? 1 : 0
        }
    }
    const blurred = boxBlur(cropFill, cw, ch, 4)
    const blend = new Float32Array(cw * ch)
    for (let i = 0; i < blend.length; i++) blend[i] = cropFill[i] > 0 ? 1 : blurred[i]

    // LaMa output is [0,1]; MI-GAN output is [-1,1].
    const toRGB = io.isLaMa ? (o: number) => o * 255 : (o: number) => (o * 0.5 + 0.5) * 255

    // Composite model output (resampled crop -> source) into the hole + seam.
    for (let y = 0; y < ch; y++) {
        const v = (y + 0.5) / ch
        for (let x = 0; x < cw; x++) {
            const b = blend[y * cw + x]
            if (b <= 0) continue
            const u = (x + 0.5) / cw
            const fx = clamp01(u) * (S - 1), fy = clamp01(v) * (S - 1)
            const px0 = Math.floor(fx), py0 = Math.floor(fy)
            const px1 = Math.min(px0 + 1, S - 1), py1 = Math.min(py0 + 1, S - 1)
            const ddx = fx - px0, ddy = fy - py0
            const oi = ((win.y0 + y) * W + (win.x0 + x)) * 4
            for (let c = 0; c < 3; c++) {
                const base = c * sN
                const s00 = pred[base + py0 * S + px0]
                const s01 = pred[base + py0 * S + px1]
                const s10 = pred[base + py1 * S + px0]
                const s11 = pred[base + py1 * S + px1]
                const o = s00 * (1 - ddx) * (1 - ddy) + s01 * ddx * (1 - ddy) + s10 * (1 - ddx) * ddy + s11 * ddx * ddy
                out[oi + c] = clamp255(out[oi + c] * (1 - b) + toRGB(o) * b)
            }
            // Filled pixels are opaque (premultiplied output: a=255 -> identity).
            out[oi + 3] = clamp255(out[oi + 3] * (1 - b) + 255 * b)
        }
    }

    return { data: out, width: W, height: H }
}
