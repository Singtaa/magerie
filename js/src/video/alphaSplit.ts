// Two-stream alpha split (#419 V2b): one premultiplied-RGBA frame becomes the
// two opaque streams the format needs (docs/archive/reviews/alpha-spike-419.md),
// a straight-RGB COLOR frame and an alpha-as-grayscale LUMA-MATTE frame. Our
// compositors recombine them; no codec carries the alpha.
//
// REFERENCE-ONLY (#419 V2q): the bake runs the native
// magerie.video.appendFrameExportSplit (one readback, a C++ fill), since this
// JS per-pixel path costs ~320 ms/frame at 1024x1024. This module and its unit
// tests stay as the byte-exact spec the native EncodeSplitFrame
// (AppleVideoEngine.mm) mirrors.

/** Straight (un-premultiplied) RGB, opaque. Where alpha>0 the premultiplied RGB is
 *  divided back out; alpha=0 pixels go to RGB 0 (the matte zeroes them anyway).
 *  Output alpha is forced 255 (the stream is opaque H.264). */
export function unpremultiplyColor(src: Uint8Array, w: number, h: number): Uint8Array {
    const out = new Uint8Array(w * h * 4)
    for (let i = 0; i < out.length; i += 4) {
        const a = src[i + 3]
        if (a > 0) {
            const inv = 255 / a
            out[i] = Math.min(255, Math.round(src[i] * inv))
            out[i + 1] = Math.min(255, Math.round(src[i + 1] * inv))
            out[i + 2] = Math.min(255, Math.round(src[i + 2] * inv))
        }
        out[i + 3] = 255
    }
    return out
}

/** Alpha replicated to a full-range grayscale RGB, opaque. The matte's luma IS the
 *  source alpha, so a soft edge stays a soft edge. */
export function alphaToMatte(src: Uint8Array, w: number, h: number): Uint8Array {
    const out = new Uint8Array(w * h * 4)
    for (let i = 0; i < out.length; i += 4) {
        const a = src[i + 3]
        out[i] = out[i + 1] = out[i + 2] = a
        out[i + 3] = 255
    }
    return out
}
