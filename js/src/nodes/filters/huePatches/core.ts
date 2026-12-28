// Hue Patches' tinting, written once in the kernel's dialect (HUE_PATCHES_BODY
// over PAINT_NOISE_PRELUDE) and once here as the CPU twin the tests hold the
// GPU to.
//
// A slow tiling noise (_paintNoise.ts) picks, per pixel, how much of each
// tint to lay in: Tint A where the noise is low, Tint B where it is high,
// neither through the middle. A tint goes in as a Color blend (W3C: the
// tint's hue and saturation at the picture's own luminosity), so the value
// never moves. Amount scales both. The picture's alpha is kept.

import type { HuePatchesParams } from "../../../node-types"
import { hexToRgb } from "../../../utils"
import { paintNoiseFbm, paintNoisePeriod } from "../../_paintNoise"

/** The Color blend's helpers, MSL and HLSL alike. */
export const HUE_PATCHES_PRELUDE = `
float hpLum(float3 c) {
    return dot(c, float3(0.3, 0.59, 0.11));
}
float3 hpColor(float3 base, float3 tint) {
    float l = hpLum(base);
    float d = l - hpLum(tint);
    float3 c = tint + float3(d, d, d);
    float L = hpLum(c);
    float n = min(min(c.r, c.g), c.b);
    float x = max(max(c.r, c.g), c.b);
    if (n < 0.0) c = float3(L, L, L) + (c - float3(L, L, L)) * (L / (L - n));
    if (x > 1.0) c = float3(L, L, L) + (c - float3(L, L, L)) * ((1.0 - L) / (x - L));
    return c;
}
`

/** params.x Amount, params.y Seed; uniforms[0].rgb Tint A, uniforms[1].rgb
 *  Tint B, uniforms[2].xy the noise's cells across and down. */
export const HUE_PATCHES_BODY = `
    float4 px = READ_INPUT(gid);
    float a = px.a;
    float3 c = px.rgb / max(a, 0.000001);
    float2 uv = (float2(gid) + float2(0.5, 0.5)) / float2(float(OUT_W), float(OUT_H));
    float n = pnFbm(uv, int2(uniforms[2].xy + float2(0.5, 0.5)), 3, uint(params.y + 0.5));
    float wa = (1.0 - smoothstep(0.3, 0.5, n)) * params.x;
    float wb = smoothstep(0.5, 0.7, n) * params.x;
    float3 outc = lerp(c, hpColor(c, uniforms[0].rgb), wa);
    outc = lerp(outc, hpColor(outc, uniforms[1].rgb), wb);
    WRITE_OUTPUT(float4(clamp(outc, 0.0, 1.0) * a, a));`

const f32 = Math.fround

function smoothstep(e0: number, e1: number, x: number): number {
    const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)))
    return t * t * (3 - 2 * t)
}

const lum = (r: number, g: number, b: number) => 0.3 * r + 0.59 * g + 0.11 * b

/** W3C Color blend: the tint's hue and saturation at the base's luminosity. */
function colorBlend(base: [number, number, number], tint: [number, number, number]): [number, number, number] {
    const d = lum(...base) - lum(...tint)
    let c: [number, number, number] = [tint[0] + d, tint[1] + d, tint[2] + d]
    const L = lum(...c)
    const n = Math.min(...c), x = Math.max(...c)
    if (n < 0) c = c.map(v => L + (v - L) * (L / (L - n))) as [number, number, number]
    if (x > 1) c = c.map(v => L + (v - L) * ((1 - L) / (x - L))) as [number, number, number]
    return c
}

/** The two tints as straight 0..1 rgb. */
export function huePatchesTints(p: HuePatchesParams): [[number, number, number], [number, number, number]] {
    const a = hexToRgb(p.tintA), b = hexToRgb(p.tintB)
    return [[a.r, a.g, a.b], [b.r, b.g, b.b]]
}

/** The kernel on the CPU: RGBA bytes in, RGBA bytes out, the same size. */
export function huePatchesCPU(src: Uint8Array | Uint8ClampedArray, w: number, h: number, p: HuePatchesParams): Uint8Array {
    const out = new Uint8Array(w * h * 4)
    const [ta, tb] = huePatchesTints(p)
    const period = paintNoisePeriod(p.scale, w, h)
    const seed = Math.round(p.seed) >>> 0
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4
            const a = src[i + 3] / 255
            const k = Math.max(a, 0.000001)
            const c: [number, number, number] = [src[i] / 255 / k, src[i + 1] / 255 / k, src[i + 2] / 255 / k]
            const n = paintNoiseFbm(f32((x + 0.5) / w), f32((y + 0.5) / h), period, 3, seed)
            const wa = (1 - smoothstep(0.3, 0.5, n)) * p.amount
            const wb = smoothstep(0.5, 0.7, n) * p.amount
            const ca = colorBlend(c, ta)
            const m: [number, number, number] = [c[0] + (ca[0] - c[0]) * wa, c[1] + (ca[1] - c[1]) * wa, c[2] + (ca[2] - c[2]) * wa]
            const cb = colorBlend(m, tb)
            for (let ch = 0; ch < 3; ch++) {
                const v = m[ch] + (cb[ch] - m[ch]) * wb
                out[i + ch] = Math.round(f32(Math.min(1, Math.max(0, v)) * a) * 255)
            }
            out[i + 3] = src[i + 3]
        }
    }
    return out
}
