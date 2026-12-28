// Paint Mottle's dabs and smear, written once in the kernel's dialect
// (PAINT_MOTTLE_BODY over PAINT_NOISE_PRELUDE) and once here as the CPU twin
// the tests hold the GPU to.
//
// The mottle is two layers of dabs, each a tiling noise (_paintNoise.ts) cut
// into Levels flat steps with a soft edge, so they read as strokes, not
// noise: big dabs at Scale cells across, fine ones at Fine Scale, the fine
// laid over the big (Overlay at 60%). The mottle goes over the picture's
// straight colour with Overlay at Amount. Then everything is smeared along
// a slow flow: Smear pixels along the gradient of a third, broad noise, nine
// bilinear samples, each weighted by its alpha. The picture's own alpha is
// kept.

import type { PaintMottleParams } from "../../../node-types"
import { edgeIndex } from "../../_edges"
import { paintNoiseFbm, paintNoisePeriod } from "../../_paintNoise"

/** The flow the smear follows: broad, about 4 cells across. */
const MOTTLE_FLOW_SCALE = 4
/** The fine dabs' and the flow's seeds, offset from Seed. */
const FINE_SEED = 51, FLOW_SEED = 97

/** The dab helpers, MSL and HLSL alike (after PAINT_NOISE_PRELUDE). */
export const PAINT_MOTTLE_PRELUDE = `
float pmDab(float2 uv, int2 period, float levels, uint seed) {
    float t = pnFbm(uv, period, 3, seed) * (levels - 1.0);
    float i = floor(t);
    return (i + smoothstep(0.42, 0.58, t - i)) / (levels - 1.0);
}
float pmOverlay(float a, float b) {
    return a < 0.5 ? 2.0 * a * b : 1.0 - 2.0 * (1.0 - a) * (1.0 - b);
}
float pmMottle(float2 uv, int2 big, int2 fine, float levels, uint seed) {
    float b = pmDab(uv, big, levels, seed);
    float f = pmDab(uv, fine, levels, seed + 51u);
    return lerp(b, pmOverlay(b, f), 0.6);
}
`

/** params.x Amount, params.y Levels, params.z Smear (px), params.w Seed;
 *  uniforms[0] the big and fine cells (x, y, x, y), uniforms[1].xy the
 *  flow's cells. Reads through EDGE_COORD. */
export const PAINT_MOTTLE_BODY = `
    float amount = params.x;
    float levels = params.y;
    float smear = params.z;
    uint seed = uint(params.w + 0.5);
    int2 big = int2(uniforms[0].xy + float2(0.5, 0.5));
    int2 fine = int2(uniforms[0].zw + float2(0.5, 0.5));
    int2 flow = int2(uniforms[1].xy + float2(0.5, 0.5));
    float2 size = float2(float(OUT_W), float(OUT_H));
    float2 pc = float2(gid) + float2(0.5, 0.5);
    float2 dir = float2(1.0, 0.0);
    float k = 0.25 * size.x / float(flow.x);
    float gx = pnFbm((pc + float2(k, 0.0)) / size, flow, 3, seed + 97u) - pnFbm((pc - float2(k, 0.0)) / size, flow, 3, seed + 97u);
    float gy = pnFbm((pc + float2(0.0, k)) / size, flow, 3, seed + 97u) - pnFbm((pc - float2(0.0, k)) / size, flow, 3, seed + 97u);
    float gl = sqrt(gx * gx + gy * gy);
    if (gl > 0.00001) dir = float2(gx, gy) / gl;
    int n = smear > 0.0 ? 9 : 1;
    float3 acc = float3(0.0, 0.0, 0.0);
    float wsum = 0.0;
    LOOP for (int s = 0; s < n; s++) {
        float t = n > 1 ? (float(s) / float(n - 1) - 0.5) * smear : 0.0;
        float2 p = pc + dir * t;
        float2 q = p - float2(0.5, 0.5);
        float2 fl = floor(q);
        float2 f = q - fl;
        int2 i = int2(fl);
        float4 c00 = READ_INPUT(EDGE_COORD(i, OUT_W, OUT_H));
        float4 c10 = READ_INPUT(EDGE_COORD(i + int2(1, 0), OUT_W, OUT_H));
        float4 c01 = READ_INPUT(EDGE_COORD(i + int2(0, 1), OUT_W, OUT_H));
        float4 c11 = READ_INPUT(EDGE_COORD(i + int2(1, 1), OUT_W, OUT_H));
        float4 c = lerp(lerp(c00, c10, f.x), lerp(c01, c11, f.x), f.y);
        float m = pmMottle(p / size, big, fine, levels, seed);
        float3 sc = c.rgb / max(c.a, 0.000001);
        float3 o = float3(pmOverlay(sc.r, m), pmOverlay(sc.g, m), pmOverlay(sc.b, m));
        acc += lerp(sc, o, amount) * c.a;
        wsum += c.a;
    }
    float a = READ_INPUT(gid).a;
    float3 res = acc / max(wsum, 0.000001);
    WRITE_OUTPUT(float4(clamp(res, 0.0, 1.0) * a, a));`

const f32 = Math.fround

function smoothstep(e0: number, e1: number, x: number): number {
    const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)))
    return t * t * (3 - 2 * t)
}

function overlay(a: number, b: number): number {
    return a < 0.5 ? 2 * a * b : 1 - 2 * (1 - a) * (1 - b)
}

function dab(u: number, v: number, period: [number, number], levels: number, seed: number): number {
    const t = paintNoiseFbm(u, v, period, 3, seed) * (levels - 1)
    const i = Math.floor(t)
    return (i + smoothstep(0.42, 0.58, t - i)) / (levels - 1)
}

/** The grey mottle at uv (0..1 over the picture), as the kernel draws it. */
function mottleAt(u: number, v: number, big: [number, number], fine: [number, number], levels: number, seed: number): number {
    const b = dab(u, v, big, levels, seed)
    const f = dab(u, v, fine, levels, (seed + FINE_SEED) >>> 0)
    return b + (overlay(b, f) - b) * 0.6
}

/** The three noises' cells on a w x h picture: big, fine, flow. */
export function mottlePeriods(p: PaintMottleParams, w: number, h: number): [[number, number], [number, number], [number, number]] {
    return [paintNoisePeriod(p.scale, w, h), paintNoisePeriod(p.fineScale, w, h), paintNoisePeriod(MOTTLE_FLOW_SCALE, w, h)]
}

/** The kernel on the CPU: RGBA bytes in, RGBA bytes out, the same size. */
export function paintMottleCPU(src: Uint8Array | Uint8ClampedArray, w: number, h: number, p: PaintMottleParams, wrap: boolean): Uint8Array {
    const out = new Uint8Array(w * h * 4)
    const [big, fine, flow] = mottlePeriods(p, w, h)
    const seed = Math.round(p.seed) >>> 0
    const flowSeed = (seed + FLOW_SEED) >>> 0
    const fbm = (x: number, y: number) => paintNoiseFbm(f32(x / w), f32(y / h), flow, 3, flowSeed)
    const read = (x: number, y: number, c: number) => src[(edgeIndex(y, h, wrap) * w + edgeIndex(x, w, wrap)) * 4 + c] / 255
    const n = p.smear > 0 ? 9 : 1
    const k = f32(0.25 * w / flow[0])
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const pcx = x + 0.5, pcy = y + 0.5
            const gx = fbm(pcx + k, pcy) - fbm(pcx - k, pcy)
            const gy = fbm(pcx, pcy + k) - fbm(pcx, pcy - k)
            const gl = Math.sqrt(gx * gx + gy * gy)
            const dx = gl > 0.00001 ? gx / gl : 1, dy = gl > 0.00001 ? gy / gl : 0
            const acc = [0, 0, 0]
            let wsum = 0
            for (let s = 0; s < n; s++) {
                const t = n > 1 ? (s / (n - 1) - 0.5) * p.smear : 0
                const px = f32(pcx + dx * t), py = f32(pcy + dy * t)
                const qx = px - 0.5, qy = py - 0.5
                const ix = Math.floor(qx), iy = Math.floor(qy)
                const fx = qx - ix, fy = qy - iy
                const c = [0, 0, 0, 0]
                for (let ch = 0; ch < 4; ch++) {
                    const top = read(ix, iy, ch) + (read(ix + 1, iy, ch) - read(ix, iy, ch)) * fx
                    const bottom = read(ix, iy + 1, ch) + (read(ix + 1, iy + 1, ch) - read(ix, iy + 1, ch)) * fx
                    c[ch] = top + (bottom - top) * fy
                }
                const m = mottleAt(f32(px / w), f32(py / h), big, fine, p.levels, seed)
                const ka = Math.max(c[3], 0.000001)
                for (let ch = 0; ch < 3; ch++) {
                    const sc = c[ch] / ka
                    acc[ch] += (sc + (overlay(sc, m) - sc) * p.amount) * c[3]
                }
                wsum += c[3]
            }
            const i = (y * w + x) * 4
            const a = src[i + 3] / 255
            for (let ch = 0; ch < 3; ch++) {
                const v = acc[ch] / Math.max(wsum, 0.000001)
                out[i + ch] = Math.round(f32(Math.min(1, Math.max(0, v)) * a) * 255)
            }
            out[i + 3] = src[i + 3]
        }
    }
    return out
}
