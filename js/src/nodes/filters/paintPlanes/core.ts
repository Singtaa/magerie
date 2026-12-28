// Paint Planes' cut, written once in the kernel's dialect (PAINT_PLANES_BODY)
// and once here as the CPU twin the tests hold the GPU to.
//
// The value (the straight Rec.601 luma) is first blurred by Smooth, so the
// planes follow the big forms and not the grain. Its range is measured on
// the GPU (computeHistogramRange: the first and last non-empty 8-bit bin, no
// readback), and the blurred value, stretched over that range, is cut into
// Levels flat planes. Each border is a smoothstep as wide as Soften pixels,
// measured from the value's own slope there, so the steps stay crisp but do
// not alias. The planes are put back into the input's own range, as a grey
// premultiplied by the input's alpha.
//
// The blur is stored as 32-bit floats. A narrow border amplifies its input,
// so an 8-bit blur's rounding (Metal and D3D round a step apart) came out
// several steps off on Windows, and half floats flipped a plane here and
// there. Float32 error is too small to move a byte even at the narrowest.

import type { PaintPlanesParams } from "../../../node-types"
import { edgeIndex } from "../../_edges"
import { gaussianBlurCPUFloat } from "../../_gaussianBlur"

/** params.x Levels, params.y Soften (px). Slot 3 is the 2x1 range texture
 *  (min, max luma in .r), slot 4 the unblurred input (its alpha). The main
 *  input is the blurred value; its neighbours read through EDGE_COORD. */
export const PAINT_PLANES_BODY = `
    float levels = params.x;
    float soften = params.y;
    float lo = READ_INPUT_N(3, uint2(0u, 0u)).r;
    float hi = READ_INPUT_N(3, uint2(1u, 0u)).r;
    float range = max(hi - lo, 1.0 / 255.0);
    int2 g = int2(gid);
    float4 c = READ_INPUT(g);
    float4 cl = READ_INPUT(EDGE_COORD(g + int2(-1, 0), OUT_W, OUT_H));
    float4 cr = READ_INPUT(EDGE_COORD(g + int2(1, 0), OUT_W, OUT_H));
    float4 cu = READ_INPUT(EDGE_COORD(g + int2(0, -1), OUT_W, OUT_H));
    float4 cd = READ_INPUT(EDGE_COORD(g + int2(0, 1), OUT_W, OUT_H));
    float v = luma(c.rgb / max(c.a, 0.00001));
    float vl = luma(cl.rgb / max(cl.a, 0.00001));
    float vr = luma(cr.rgb / max(cr.a, 0.00001));
    float vu = luma(cu.rgb / max(cu.a, 0.00001));
    float vd = luma(cd.rgb / max(cd.a, 0.00001));
    float slope = 0.5 * sqrt((vr - vl) * (vr - vl) + (vd - vu) * (vd - vu));
    float steps = levels - 1.0;
    float t = clamp((v - lo) / range, 0.0, 1.0) * steps;
    float hw = clamp(0.5 * soften * slope / range * steps, 0.0001, 0.5);
    float i = floor(t);
    float q = (i + smoothstep(0.5 - hw, 0.5 + hw, t - i)) / steps;
    float outv = lo + q * range;
    float a = READ_INPUT_N(4, gid).a;
    WRITE_OUTPUT(float4(outv * a, outv * a, outv * a, a));`

const f32 = Math.fround

function smoothstep(e0: number, e1: number, x: number): number {
    const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)))
    return t * t * (3 - 2 * t)
}

/** The straight Rec.601 luma of one premultiplied pixel, 0..1 floats. */
function straightLuma(d: Float32Array, i: number): number {
    const k = Math.max(d[i + 3], 0.00001)
    return f32(0.299 * (d[i] / k) + 0.587 * (d[i + 1] / k) + 0.114 * (d[i + 2] / k))
}

/** computeHistogramRange's luma mode on the CPU: the first and last
 *  non-empty 8-bit bin over 255, skipping clear pixels; 0, 0 when all are. */
function lumaRange(d: Float32Array): [number, number] {
    let lo = 256, hi = -1
    for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] < 0.5 / 255) continue
        const bin = Math.min(255, Math.max(0, Math.round(straightLuma(d, i) * 255)))
        if (bin < lo) lo = bin
        if (bin > hi) hi = bin
    }
    return hi < 0 ? [0, 0] : [lo / 255, hi / 255]
}

/** The cut on the CPU, from the blurred value and its range. */
function planesCut(blurred: Float32Array, alphaOf: Uint8Array | Uint8ClampedArray, w: number, h: number,
    levels: number, soften: number, range: [number, number], wrap: boolean): Uint8Array {
    const out = new Uint8Array(w * h * 4)
    const [lo, hi] = range
    const span = Math.max(hi - lo, 1 / 255)
    const steps = levels - 1
    const lum = (x: number, y: number) => straightLuma(blurred, (edgeIndex(y, h, wrap) * w + edgeIndex(x, w, wrap)) * 4)
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const v = lum(x, y)
            const dx = lum(x + 1, y) - lum(x - 1, y), dy = lum(x, y + 1) - lum(x, y - 1)
            const slope = 0.5 * Math.sqrt(dx * dx + dy * dy)
            const t = Math.min(1, Math.max(0, (v - lo) / span)) * steps
            const hw = Math.min(0.5, Math.max(0.0001, 0.5 * soften * slope / span * steps))
            const i = Math.floor(t)
            const q = (i + smoothstep(0.5 - hw, 0.5 + hw, t - i)) / steps
            const o = lo + q * span
            const idx = (y * w + x) * 4
            const a = alphaOf[idx + 3] / 255
            const c = Math.round(f32(o * a) * 255)
            out[idx] = c; out[idx + 1] = c; out[idx + 2] = c; out[idx + 3] = alphaOf[idx + 3]
        }
    }
    return out
}

/** The whole node on the CPU: RGBA bytes in, RGBA bytes out, the same size. */
export function paintPlanesCPU(src: Uint8Array | Uint8ClampedArray, w: number, h: number, p: PaintPlanesParams, wrap: boolean): Uint8Array {
    const blurred = gaussianBlurCPUFloat(new Uint8Array(src), w, h, p.smooth, wrap)
    return planesCut(blurred, src, w, h, Math.max(2, Math.round(p.levels)), Math.max(0, p.soften), lumaRange(blurred), wrap)
}
