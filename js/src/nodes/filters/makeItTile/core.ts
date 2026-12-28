// Make It Tile's mix, written once in the kernel's dialect (MAKE_IT_TILE_PRELUDE)
// and once here as the CPU twin the tests hold the GPU to.
//
// Across x the picture is mixed with its copy shifted half a width: the copy
// shows near the left and right edges (the mask runs from 0 in the middle to
// 1 at the edge), where it joins round the wrap, and its own seam sits in the
// middle where it is not shown. Across y that result is mixed the same way
// with its copy shifted half a height. Raggedness bends each seam line with a
// little 1D noise along it, kept clear of the middle (the copy's own seam)
// and of the edge.

import type { MakeItTileParams } from "../../../node-types"

/** The kernel's helpers, MSL and HLSL alike (the _kernel.ts subset). */
export const MAKE_IT_TILE_PRELUDE = `
uint mitHash(uint n) {
    n = (n << 13u) ^ n;
    return n * (n * n * 15731u + 789221u) + 1376312589u;
}
float mitNoise(float t, uint seed) {
    float i = floor(t);
    float f = t - i;
    float s = f * f * (3.0 - 2.0 * f);
    uint k = uint(i) + 4096u;
    float a = float(mitHash(k ^ seed) & 65535u) / 65535.0;
    float b = float(mitHash((k + 1u) ^ seed) & 65535u) / 65535.0;
    return lerp(a, b, s);
}
float mitMask(float d, float along, float band, float soft, float rag, uint seed, float px) {
    float wave = mitNoise(along * 6.0, seed) * 0.67 + mitNoise(along * 13.0, seed + 7919u) * 0.33 - 0.5;
    float hw = max(band * 0.5 * soft, px);
    float c = clamp(1.0 - band * 0.5 + wave * rag * band, hw + px, 1.0 - hw - px);
    return smoothstep(c - hw, c + hw, d);
}
`

/** params.x Width, params.y Softness X, params.z Raggedness, params.w Seed;
 *  uniforms[0].x Softness Y. */
export const MAKE_IT_TILE_BODY = `
    uint w;
    uint h;
    INPUT_SIZE(w, h);
    float2 size = float2(float(w), float(h));
    uint hx = w / 2u;
    uint hy = h / 2u;
    uint seed = uint(params.w + 0.5);
    float band = params.x;
    float rag = params.z;
    uint2 g0 = gid;
    uint2 g2 = uint2(gid.x, (gid.y + hy) % h);
    float2 uv0 = (float2(g0) + 0.5) / size;
    float2 uv2 = (float2(g2) + 0.5) / size;
    float mx0 = mitMask(abs(uv0.x - 0.5) * 2.0, uv0.y, band, params.y, rag, seed, 2.0 / size.x);
    float mx2 = mitMask(abs(uv2.x - 0.5) * 2.0, uv2.y, band, params.y, rag, seed, 2.0 / size.x);
    float4 a0 = lerp(READ_INPUT(g0), READ_INPUT(uint2((g0.x + hx) % w, g0.y)), mx0);
    float4 a2 = lerp(READ_INPUT(g2), READ_INPUT(uint2((g2.x + hx) % w, g2.y)), mx2);
    float my = mitMask(abs(uv0.y - 0.5) * 2.0, uv0.x, band, uniforms[0].x, rag, seed + 104729u, 2.0 / size.y);
    WRITE_OUTPUT(lerp(a0, a2, my));`

const f32 = Math.fround

function hash(n: number): number {
    n = ((n << 13) ^ n) >>> 0
    return (Math.imul(n, (Math.imul(Math.imul(n, n), 15731) + 789221) >>> 0) + 1376312589) >>> 0
}

function noise(t: number, seed: number): number {
    const i = Math.floor(t)
    const f = t - i
    const s = f * f * (3 - 2 * f)
    const k = (i + 4096) >>> 0
    const a = (hash((k ^ seed) >>> 0) & 65535) / 65535
    const b = (hash(((k + 1) ^ seed) >>> 0) & 65535) / 65535
    return a + (b - a) * s
}

function smoothstep(e0: number, e1: number, x: number): number {
    const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)))
    return t * t * (3 - 2 * t)
}

/** 0 keeps the picture, 1 shows its half-shifted copy. `d` runs from 0 in
 *  the middle to 1 at the edge; `along` is the position along the seam. */
export function tileMask(d: number, along: number, band: number, soft: number, rag: number, seed: number, px: number): number {
    const wave = noise(along * 6, seed) * 0.67 + noise(along * 13, (seed + 7919) >>> 0) * 0.33 - 0.5
    const hw = Math.max(band * 0.5 * soft, px)
    const c = Math.min(Math.max(1 - band * 0.5 + wave * rag * band, hw + px), 1 - hw - px)
    return smoothstep(c - hw, c + hw, d)
}

/** The kernel on the CPU: RGBA bytes in, RGBA bytes out, the same size. */
export function makeItTileCPU(src: Uint8Array | Uint8ClampedArray, w: number, h: number, p: MakeItTileParams): Uint8Array {
    const out = new Uint8Array(w * h * 4)
    const hx = Math.floor(w / 2), hy = Math.floor(h / 2)
    const seed = Math.round(p.seed) >>> 0
    const seedY = (seed + 104729) >>> 0
    const at = (x: number, y: number, c: number) => src[(y * w + x) * 4 + c] / 255
    for (let y = 0; y < h; y++) {
        const y2 = (y + hy) % h
        const v0 = (y + 0.5) / h, v2 = (y2 + 0.5) / h
        for (let x = 0; x < w; x++) {
            const u = (x + 0.5) / w
            const dx = Math.abs(u - 0.5) * 2
            const mx0 = tileMask(dx, v0, p.width, p.softnessX, p.raggedness, seed, 2 / w)
            const mx2 = tileMask(dx, v2, p.width, p.softnessX, p.raggedness, seed, 2 / w)
            const my = tileMask(Math.abs(v0 - 0.5) * 2, u, p.width, p.softnessY, p.raggedness, seedY, 2 / h)
            const xs = (x + hx) % w
            for (let c = 0; c < 4; c++) {
                const a0 = at(x, y, c) + (at(xs, y, c) - at(x, y, c)) * mx0
                const a2 = at(x, y2, c) + (at(xs, y2, c) - at(x, y2, c)) * mx2
                out[(y * w + x) * 4 + c] = Math.round(f32(a0 + (a2 - a0) * my) * 255)
            }
        }
    }
    return out
}
