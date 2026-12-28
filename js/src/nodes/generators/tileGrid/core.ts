// Tile Grid maths: one kernel for the three outputs (Height, Random, UV), and
// its JS twin, which the CPU fallback runs and the tests compare the GPU to.
// The full spec, for a port: docs/design/texture-node-spec.md, "Tile Grid".
//
// A cell is (row, column) of a columns x rows grid. Row r shifts right by
// fract(r * rowOffset + offsetJitter * (rand - 0.5)) of a cell; along a row the
// cell boundaries move by up to 0.45 * lengthJitter of a cell. Every per-cell
// random is an integer hash of (seed, salt, row, column mod columns), so the
// grid repeats across both edges whatever the params: it tiles by construction.

import type { TileGridParams } from "../../../node-types"
import { defineFilterKernel } from "../../_kernel"
import { ShaderOutputFormat } from "../../shaderOutputFormat"
import type { TileGridOutput } from "./types"

/** The kernel's output selector (uniforms[1].w). */
const TILE_GRID_OUTPUT: Record<TileGridOutput, number> = { height: 0, random: 1, uv: 2 }

/** Hash salts, one per random draw: shared by the kernel and the JS twin. */
const SALT = { rowShift: 1, boundary: 2, size: 3, lift: 4, random: 5 } as const

export const TILE_GRID_KERNEL = defineFilterKernel({
    name: "tileGrid",
    uniforms: 2,
    prelude: `
uint tgMix(uint x) {
    x = x ^ (x >> 16u);
    x = x * 0x7feb352du;
    x = x ^ (x >> 15u);
    x = x * 0x846ca68bu;
    x = x ^ (x >> 16u);
    return x;
}

float tgRand(uint seed, uint salt, uint row, uint col) {
    uint h = tgMix(seed * 0x9e3779b9u ^ salt);
    h = tgMix(h ^ row);
    h = tgMix(h ^ (col * 0x85ebca6bu));
    return float(h >> 8u) / 16777216.0;
}

float tgBound(uint seed, uint row, int j, int cols, float lengthJitter) {
    int jm = ((j % cols) + cols) % cols;
    return float(j) + lengthJitter * 0.45 * (2.0 * tgRand(seed, ${SALT.boundary}u, row, uint(jm)) - 1.0);
}
`,
    body: `
    int cols = int(params.x);
    int rows = int(params.y);
    float rowOffset = params.z;
    float offsetJitter = params.w;
    float lengthJitter = uniforms[0].x;
    float sizeJitter = uniforms[0].y;
    float jointWidth = uniforms[0].z;
    float bevel = uniforms[0].w;
    float roundness = uniforms[1].x;
    float heightJitter = uniforms[1].y;
    uint seed = uint(uniforms[1].z);
    int which = int(uniforms[1].w);

    float cw = float(OUT_W) / float(cols);
    float ch = float(OUT_H) / float(rows);
    float px = (float(gid.x) + 0.5) / cw;
    float py = (float(gid.y) + 0.5) / ch;
    int row = min(int(floor(py)), rows - 1);
    uint ur = uint(row);
    float v = py - float(row);

    float shift = float(row) * rowOffset + offsetJitter * (tgRand(seed, ${SALT.rowShift}u, ur, 0u) - 0.5);
    shift = shift - floor(shift);
    float x = px - shift;
    int j = int(floor(x));
    float bL = tgBound(seed, ur, j, cols, lengthJitter);
    float bR = tgBound(seed, ur, j + 1, cols, lengthJitter);
    if (x < bL) {
        j = j - 1;
        bR = bL;
        bL = tgBound(seed, ur, j, cols, lengthJitter);
    } else if (x >= bR) {
        j = j + 1;
        bL = bR;
        bR = tgBound(seed, ur, j + 1, cols, lengthJitter);
    }
    uint uc = uint(((j % cols) + cols) % cols);

    float m = min(cw, ch);
    float sc = 1.0 - sizeJitter * 0.5 * tgRand(seed, ${SALT.size}u, ur, uc);
    float halfJoint = jointWidth * m * 0.5;
    float2 d = float2((x - 0.5 * (bL + bR)) * cw, (v - 0.5) * ch);
    float ex = max((bR - bL) * cw * 0.5 * sc - halfJoint, 0.0);
    float ey = max(ch * 0.5 * sc - halfJoint, 0.0);
    float rad = roundness * min(ex, ey);
    float2 q = abs(d) - float2(ex - rad, ey - rad);
    float dist = length(max(q, float2(0.0, 0.0))) + min(max(q.x, q.y), 0.0) - rad;
    float profile = clamp((0.5 - dist) / max(bevel * m, 1.0), 0.0, 1.0);

    float4 color;
    if (which == ${TILE_GRID_OUTPUT.random}) {
        float r = tgRand(seed, ${SALT.random}u, ur, uc);
        color = float4(r, r, r, 1.0);
    } else if (which == ${TILE_GRID_OUTPUT.uv}) {
        float uu = clamp((d.x + ex) / max(2.0 * ex, 0.0001), 0.0, 1.0);
        float vv = clamp((d.y + ey) / max(2.0 * ey, 0.0001), 0.0, 1.0);
        color = float4(uu, vv, 0.0, 1.0);
    } else {
        float hgt = profile * (1.0 - heightJitter * tgRand(seed, ${SALT.lift}u, ur, uc));
        color = float4(hgt, hgt, hgt, 1.0);
    }
    WRITE_OUTPUT(color);`,
})

/** Params with every default filled and the counts whole. */
function resolveTileGridParams(p: Partial<TileGridParams>): Required<Omit<TileGridParams, "width" | "height">> {
    const clamp01 = (v: number | undefined, d: number) => Math.min(1, Math.max(0, v ?? d))
    return {
        columns: Math.max(1, Math.round(p.columns ?? 4)),
        rows: Math.max(1, Math.round(p.rows ?? 8)),
        rowOffset: clamp01(p.rowOffset, 0.5),
        offsetJitter: clamp01(p.offsetJitter, 0),
        lengthJitter: clamp01(p.lengthJitter, 0),
        sizeJitter: clamp01(p.sizeJitter, 0),
        jointWidth: Math.min(0.5, Math.max(0, p.jointWidth ?? 0.06)),
        bevel: Math.min(0.5, Math.max(0, p.bevel ?? 0.08)),
        round: clamp01(p.round, 0),
        heightJitter: clamp01(p.heightJitter, 0),
        seed: Math.max(0, Math.round(p.seed ?? 0)),
        bitDepth: p.bitDepth === "32" ? "32" : "8",
    }
}

/** The texture format for Bit Depth. The generators' shared helper
 *  (`_bitDepth.ts`, its format still being settled) replaces this body when
 *  it lands. */
export function tileGridOutputFormat(bitDepth: TileGridParams["bitDepth"] | undefined): number {
    return bitDepth === "32" ? ShaderOutputFormat.RGBA32F : ShaderOutputFormat.RGBA8
}

/** The kernel's b0 params, then its two b1 uniform slots. */
export function tileGridDispatchArgs(p: Partial<TileGridParams>, output: TileGridOutput): {
    params: [number, number, number, number]
    uniforms: number[]
} {
    const r = resolveTileGridParams(p)
    return {
        params: [r.columns, r.rows, r.rowOffset, r.offsetJitter],
        uniforms: [
            r.lengthJitter, r.sizeJitter, r.jointWidth, r.bevel,
            r.round, r.heightJitter, r.seed, TILE_GRID_OUTPUT[output],
        ],
    }
}

function tgMix(x: number): number {
    x = (x ^ (x >>> 16)) >>> 0
    x = Math.imul(x, 0x7feb352d) >>> 0
    x = (x ^ (x >>> 15)) >>> 0
    x = Math.imul(x, 0x846ca68b) >>> 0
    return (x ^ (x >>> 16)) >>> 0
}

/** The per-cell random: 24 hash bits as [0, 1), exact in float32. */
function tileGridRand(seed: number, salt: number, row: number, col: number): number {
    let h = tgMix((Math.imul(seed, 0x9e3779b9) ^ salt) >>> 0)
    h = tgMix((h ^ row) >>> 0)
    h = tgMix((h ^ Math.imul(col, 0x85ebca6b)) >>> 0)
    return (h >>> 8) / 16777216
}

/** RGBA in 0..1 for pixel (x, y) of a w x h output: the kernel, in JS. */
export function tileGridPixel(
    p: Partial<TileGridParams>, output: TileGridOutput, w: number, h: number, x: number, y: number,
): [number, number, number, number] {
    const r = resolveTileGridParams(p)
    const cols = r.columns, rows = r.rows, seed = r.seed
    const bound = (row: number, j: number) => {
        const jm = ((j % cols) + cols) % cols
        return j + r.lengthJitter * 0.45 * (2 * tileGridRand(seed, SALT.boundary, row, jm) - 1)
    }
    const cw = w / cols, ch = h / rows
    const px = (x + 0.5) / cw, py = (y + 0.5) / ch
    const row = Math.min(Math.floor(py), rows - 1)
    const v = py - row
    let shift = row * r.rowOffset + r.offsetJitter * (tileGridRand(seed, SALT.rowShift, row, 0) - 0.5)
    shift -= Math.floor(shift)
    const cx = px - shift
    let j = Math.floor(cx)
    let bL = bound(row, j), bR = bound(row, j + 1)
    if (cx < bL) { j -= 1; bR = bL; bL = bound(row, j) }
    else if (cx >= bR) { j += 1; bL = bR; bR = bound(row, j + 1) }
    const col = ((j % cols) + cols) % cols

    const m = Math.min(cw, ch)
    const sc = 1 - r.sizeJitter * 0.5 * tileGridRand(seed, SALT.size, row, col)
    const halfJoint = r.jointWidth * m * 0.5
    const dx = (cx - 0.5 * (bL + bR)) * cw, dy = (v - 0.5) * ch
    const ex = Math.max((bR - bL) * cw * 0.5 * sc - halfJoint, 0)
    const ey = Math.max(ch * 0.5 * sc - halfJoint, 0)
    const rad = r.round * Math.min(ex, ey)
    const qx = Math.abs(dx) - (ex - rad), qy = Math.abs(dy) - (ey - rad)
    const dist = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - rad
    const profile = Math.min(1, Math.max(0, (0.5 - dist) / Math.max(r.bevel * m, 1)))

    if (output === "random") {
        const v0 = tileGridRand(seed, SALT.random, row, col)
        return [v0, v0, v0, 1]
    }
    if (output === "uv") {
        const uu = Math.min(1, Math.max(0, (dx + ex) / Math.max(2 * ex, 0.0001)))
        const vv = Math.min(1, Math.max(0, (dy + ey) / Math.max(2 * ey, 0.0001)))
        return [uu, vv, 0, 1]
    }
    const hgt = profile * (1 - r.heightJitter * tileGridRand(seed, SALT.lift, row, col))
    return [hgt, hgt, hgt, 1]
}

/** A whole output as RGBA8 bytes (the CPU fallback). */
export function renderTileGridRGBA8(p: Partial<TileGridParams>, output: TileGridOutput, w: number, h: number): Uint8Array {
    const out = new Uint8Array(w * h * 4)
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const c = tileGridPixel(p, output, w, h, x, y)
            const o = (y * w + x) * 4
            for (let k = 0; k < 4; k++) out[o + k] = Math.round(c[k] * 255)
        }
    }
    return out
}
