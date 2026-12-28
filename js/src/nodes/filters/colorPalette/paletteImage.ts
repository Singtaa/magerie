// Color Palette's Image output. Each style's kernel is a pure function of the
// pixel position, the palette (OKLab + display shares) and a seed hashed from
// the palette: same palette and style, same picture. What is cheaper to lay
// out once (gradient anchors, shapes) is laid out here in JS from that seed
// and passed as uniforms.
//
// One unit = the output's SHORTER side, so a wide output gets more picture,
// not a stretched one.

import type { GPUContext } from "../../../pipeline"
import { defineFilterKernel } from "../../_kernel"
import { mulberry32 } from "../../../utils"
import type { PaletteImageColor, PaletteImageStyle } from "./types"

export const PALETTE_IMAGE_STYLES = ["gradient", "strokes", "shapes", "bands"] as const
export const DEFAULT_PALETTE_IMAGE_STYLE: PaletteImageStyle = "bands"

// Uniform layout (float4 slots):
//   0          n, seed low 16 bits, seed high 16 bits, unused
//   1          per style: gradient/strokes (anchorCount), shapes (bgIndex,
//              shapeCount), bands (dir.x, dir.y, repeats)
//   2..13      palette: OKLab L, a, b, display share (shares sum to 1)
//   14..       per style: gradient/strokes one slot per anchor (x, y, sigma,
//              colourIndex); shapes two slots per shape (x, y, size, angle)
//              (kind, colourIndex, opacity, aspect)
const MAX_COLORS = 12
const PAL_SLOT = 2
const PRIM_SLOT = PAL_SLOT + MAX_COLORS
const MAX_SHAPES = 28
const UNIFORM_SLOTS = PRIM_SLOT + 2 * MAX_SHAPES

const PRELUDE = `
float paHash(int x, int y, uint s) {
    uint h = (uint(x) * 374761393u) ^ (uint(y) * 668265263u) ^ (s * 2246822519u);
    h = (h ^ (h >> 13u)) * 1274126177u;
    h = h ^ (h >> 16u);
    return float(h >> 8u) * (1.0 / 16777216.0);
}
float paNoise(float2 p, uint s) {
    float2 i = floor(p);
    float2 f = p - i;
    float2 u = f * f * (3.0 - 2.0 * f);
    int xi = int(i.x);
    int yi = int(i.y);
    float a = paHash(xi, yi, s);
    float b = paHash(xi + 1, yi, s);
    float c = paHash(xi, yi + 1, s);
    float d = paHash(xi + 1, yi + 1, s);
    return a + (b - a) * u.x + (c - a) * u.y + (a - b - c + d) * u.x * u.y;
}
float paFbm(float2 p, uint s) {
    float f = 0.0;
    float amp = 0.5;
    float fr = 1.0;
    for (int i = 0; i < 4; i++) {
        f += amp * paNoise(p * fr, s + uint(i) * 17u);
        fr *= 2.03;
        amp *= 0.5;
    }
    return f;
}
float paFbm2(float2 p, uint s) {
    return 0.5 * paNoise(p, s) + 0.25 * paNoise(p * 2.03, s + 17u);
}
float paToSrgb(float c) {
    c = clamp(c, 0.0, 1.0);
    return c <= 0.0031308 ? 12.92 * c : 1.055 * pow(c, 1.0 / 2.4) - 0.055;
}
float3 paLabToSrgb(float3 lab) {
    float l = lab.x + 0.3963377774 * lab.y + 0.2158037573 * lab.z;
    float m = lab.x - 0.1055613458 * lab.y - 0.0638541728 * lab.z;
    float s = lab.x - 0.0894841775 * lab.y - 1.291485548 * lab.z;
    l = l * l * l;
    m = m * m * m;
    s = s * s * s;
    return float3(
        paToSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
        paToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
        paToSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s));
}
`

const HEADER = `
    int n = int(uniforms[0].x + 0.5);
    uint seed = uint(uniforms[0].y + 0.5) | (uint(uniforms[0].z + 0.5) << 16u);
    float px = 1.0 / float(min(OUT_W, OUT_H));
    float2 p = (float2(float(gid.x), float(gid.y)) + 0.5) * px;
`

// Soft gradient: anchors blended by a sharp-centred falloff over a gently
// warped position, so each anchor is its own colour at its centre.
const MESH = `
    int na = int(uniforms[1].x + 0.5);
    float2 wp = p + 0.12 * (float2(paFbm(p * 2.2, seed), paFbm(p * 2.2 + float2(9.0, 3.0), seed)) - 0.5);
    float3 lab = float3(0.0, 0.0, 0.0);
    float wsum = 0.0;
    LOOP for (int k = 0; k < na; k++) {
        float4 an = uniforms[${PRIM_SLOT} + k];
        float2 d = wp - an.xy;
        float d2 = dot(d, d);
        float g = exp(-d2 / (2.0 * an.z * an.z));
        float wt = g * g / (d2 + 0.004) + 0.000001;
        lab += uniforms[${PAL_SLOT} + int(an.w + 0.5)].xyz * wt;
        wsum += wt;
    }
    lab = lab / wsum;
    lab.x += (paHash(int(gid.x), int(gid.y), 7u) - 0.5) * 0.012;
`

const WRITE = `
    WRITE_OUTPUT(float4(paLabToSrgb(lab), 1.0));`

const GRADIENT_KERNEL = defineFilterKernel({
    name: "paletteImageGradient",
    uniforms: UNIFORM_SLOTS,
    prelude: PRELUDE,
    body: HEADER + MESH + WRITE,
})

// Three layers of tapered strokes (big, medium, small) over the gradient. A
// layer is a grid of cells, each seeding 1-2 strokes that follow a smooth
// flow field; a pixel takes the highest-priority stroke that covers it, so
// strokes overlap like paint instead of averaging into mud.
const STROKES_KERNEL = defineFilterKernel({
    name: "paletteImageStrokes",
    uniforms: UNIFORM_SLOTS,
    prelude: PRELUDE,
    body: HEADER + MESH + `
    LOOP for (int li = 0; li < 3; li++) {
        float cells = li == 0 ? 9.0 : (li == 1 ? 18.0 : 34.0);
        float slen = li == 0 ? 0.16 : (li == 1 ? 0.075 : 0.035);
        float swid = li == 0 ? 0.045 : (li == 1 ? 0.02 : 0.009);
        int per = li == 2 ? 1 : 2;
        float cs = 1.0 / cells;
        int cx = int(floor(p.x * cells));
        int cy = int(floor(p.y * cells));
        float bestPri = -1.0;
        float bestA = 0.0;
        float3 bestC = lab;
        // A stroke reaches at most 1.3 * slen from its seed: 2 cells on every layer.
        LOOP for (int oy = -2; oy <= 2; oy++) {
            LOOP for (int ox = -2; ox <= 2; ox++) {
                LOOP for (int k = 0; k < per; k++) {
                    int gx = cx + ox;
                    int gy = cy + oy;
                    uint s = seed + uint(li) * 101u + uint(k) * 7u;
                    float pri = paHash(gx, gy, s + 6u);
                    if (pri <= bestPri) continue;
                    float2 c = (float2(float(gx), float(gy)) + float2(paHash(gx, gy, s), paHash(gx, gy, s + 1u))) * cs;
                    float ang = 6.2831853 * paFbm(c * 1.6, seed + 31u) + (paHash(gx, gy, s + 2u) - 0.5) * 0.5;
                    float ca = cos(ang);
                    float sa = sin(ang);
                    float2 d = p - c;
                    float along = d.x * ca + d.y * sa;
                    float across = -d.x * sa + d.y * ca;
                    float len = slen * (0.7 + 0.6 * paHash(gx, gy, s + 3u));
                    float wid = swid * (0.7 + 0.6 * paHash(gx, gy, s + 4u));
                    float t = along / len;
                    if (abs(t) >= 1.0) continue;
                    float taper = wid * sqrt(1.0 - t * t);
                    float edge = 1.0 - smoothstep(taper * 0.75, taper, abs(across));
                    if (edge <= 0.0) continue;
                    // Uneven paint load across the brush, as lightness.
                    float bristle = 0.82 + 0.18 * paNoise(float2(across / wid * 6.0 + paHash(gx, gy, s + 5u) * 50.0, t * 1.5), s);
                    float tp = paHash(gx, gy, s + 8u);
                    int ci = n - 1;
                    float accS = 0.0;
                    LOOP for (int q = 0; q < n; q++) {
                        accS += uniforms[${PAL_SLOT} + q].w;
                        if (tp <= accS) { ci = q; break; }
                    }
                    float3 sc = uniforms[${PAL_SLOT} + ci].xyz;
                    sc.x += (paHash(gx, gy, s + 9u) - 0.5) * 0.04 + (bristle - 0.91) * 0.15;
                    bestPri = pri;
                    bestA = edge;
                    bestC = sc;
                }
            }
        }
        if (bestPri >= 0.0) lab = lerp(lab, bestC, bestA);
    }
` + WRITE,
})

// Translucent shapes over the lightest colour; overlaps darken a little,
// like layered paper. The last shapes are one opaque shape per colour, so
// every colour shows at full strength somewhere.
const SHAPES_KERNEL = defineFilterKernel({
    name: "paletteImageShapes",
    uniforms: UNIFORM_SLOTS,
    prelude: PRELUDE,
    body: HEADER + `
    int bg = int(uniforms[1].x + 0.5);
    int ns = int(uniforms[1].y + 0.5);
    float3 lab = uniforms[${PAL_SLOT} + bg].xyz;
    float aa = 1.5 * px;
    LOOP for (int k = 0; k < ns; k++) {
        float4 g = uniforms[${PRIM_SLOT} + 2 * k];
        float4 h = uniforms[${PRIM_SLOT + 1} + 2 * k];
        float2 d = p - g.xy;
        float cr = cos(g.w);
        float sr = sin(g.w);
        float x = d.x * cr + d.y * sr;
        float y = -d.x * sr + d.y * cr;
        float sd = 0.0;
        if (h.x < 0.5) {
            sd = length(float2(x, y)) - g.z * 0.5;
        } else if (h.x < 1.5) {
            float rr = 0.02;
            float qx = abs(x) - g.z * 0.5 + rr;
            float qy = abs(y) - g.z * 0.5 * h.w + rr;
            sd = length(float2(max(qx, 0.0), max(qy, 0.0))) + min(max(qx, qy), 0.0) - rr;
        } else {
            sd = abs(length(float2(x, y)) - g.z * 0.5) - g.z * 0.12;
        }
        float cov = 1.0 - smoothstep(-aa, aa, sd);
        if (cov <= 0.0) continue;
        float kk = cov * h.z;
        float3 cc = uniforms[${PAL_SLOT} + int(h.y + 0.5)].xyz;
        float3 o = lerp(lab, cc, kk);
        o.x -= 0.2 * kk * (1.0 - kk) * (1.0 - abs(lab.x - cc.x));
        lab = o;
    }
    lab.x += (paFbm2(p * 180.0, 3u) - 0.5) * 0.03;
` + WRITE,
})

// Marbled bands: a three-pass domain warp, then the palette laid out in order
// along one direction, each band as wide as its colour's share, repeated, with
// a soft edge into the next band and a light vein where a band starts.
const BANDS_KERNEL = defineFilterKernel({
    name: "paletteImageBands",
    uniforms: UNIFORM_SLOTS,
    prelude: PRELUDE,
    body: HEADER + `
    float2 q = p;
    LOOP for (int k = 0; k < 3; k++) {
        float ox = paFbm(q * 1.7 + float2(float(k) * 3.1, 0.0), seed + uint(k) * 13u);
        float oy = paFbm(q * 1.7 + float2(0.0, float(k) * 5.7), seed + uint(k) * 29u);
        q += (float2(ox, oy) - 0.5) * 0.5;
    }
    float t = frac((q.x * uniforms[1].x + q.y * uniforms[1].y) * uniforms[1].z);
    int bi = n - 1;
    float acc = -1.0;
    float run = 0.0;
    LOOP for (int i = 0; i < n; i++) {
        float bw = uniforms[${PAL_SLOT} + i].w;
        if (t < run + bw) { bi = i; acc = run; break; }
        run += bw;
    }
    if (acc < 0.0) acc = run - uniforms[${PAL_SLOT} + bi].w;
    float sh = uniforms[${PAL_SLOT} + bi].w;
    float local = (t - acc) / sh;
    int nx = bi + 1 >= n ? 0 : bi + 1;
    float e = smoothstep(1.0 - min(0.5, 0.012 / sh), 1.0, local);
    float3 lab = lerp(uniforms[${PAL_SLOT} + bi].xyz, uniforms[${PAL_SLOT} + nx].xyz, e);
    float vv = local * sh / 0.0025;
    lab.x += exp(-vv * vv) * 0.12;
` + WRITE,
})

const KERNELS = {
    gradient: GRADIENT_KERNEL,
    strokes: STROKES_KERNEL,
    shapes: SHAPES_KERNEL,
    bands: BANDS_KERNEL,
}

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4))

function srgbToOklab(r: number, g: number, b: number): [number, number, number] {
    r = toLinear(r); g = toLinear(g); b = toLinear(b)
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
    return [
        0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ]
}

interface Prepared {
    n: number
    labs: [number, number, number][]
    /** Display share: sqrt of the cluster share, floored so a 2% accent still
     *  shows, normalised to sum to 1. */
    share: number[]
    seed: number
    /** Palette indices in a fixed colour order, so the layout does not depend
     *  on the node's Sort By (only Bands follows the palette order). */
    canon: number[]
}

function prepare(colors: readonly PaletteImageColor[]): Prepared {
    const n = Math.min(MAX_COLORS, colors.length)
    const cs = colors.slice(0, n)
    const labs = cs.map(c => srgbToOklab(c.r, c.g, c.b))
    const totalWeight = cs.reduce((a, c) => a + Math.max(0, c.weight || 0), 0)
    const raw = cs.map(c => Math.max(0.04, Math.sqrt(totalWeight > 0 ? Math.max(0, c.weight || 0) / totalWeight : 1 / n)))
    const rawSum = raw.reduce((a, b) => a + b, 0)
    const share = raw.map(w => w / rawSum)
    const key = (i: number) => {
        const c = cs[i]
        const q = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255)
        return ((q(c.r) << 16) | (q(c.g) << 8) | q(c.b)) >>> 0
    }
    const canon = cs.map((_, i) => i).sort((a, b) => key(a) - key(b) || share[a] - share[b])
    // FNV-1a over the quantised colours and shares, in the fixed order.
    let h = 2166136261
    for (const i of canon) {
        for (const v of [key(i), Math.round(share[i] * 1000)]) {
            h ^= v
            h = Math.imul(h, 16777619)
        }
    }
    return { n, labs, share, seed: h >>> 0, canon }
}

function pick(P: Prepared, t: number): number {
    let acc = 0
    for (let i = 0; i < P.n; i++) {
        acc += P.share[i]
        if (t <= acc) return i
    }
    return P.n - 1
}

/** Gradient anchors: one per colour, two for a colour over 22%, spread apart. */
function meshAnchors(P: Prepared, ax: number, ay: number): number[][] {
    const r = mulberry32(P.seed)
    const pts: { x: number; y: number; s: number; i: number }[] = []
    for (const i of P.canon) {
        const k = P.share[i] > 0.22 ? 2 : 1
        for (let j = 0; j < k; j++) pts.push({ x: r() * ax, y: r() * ay, i, s: 0.16 + 0.32 * Math.sqrt(P.share[i] / k) })
    }
    for (let it = 0; it < 40; it++) {
        for (const a of pts) {
            for (const b of pts) {
                if (a === b) continue
                const dx = a.x - b.x, dy = a.y - b.y, d = Math.hypot(dx, dy) + 1e-4
                if (d < 0.35) { a.x += dx / d * 0.004; a.y += dy / d * 0.004 }
                a.x = Math.min(ax - 0.05, Math.max(0.05, a.x))
                a.y = Math.min(ay - 0.05, Math.max(0.05, a.y))
            }
        }
    }
    return pts.map(p => [p.x, p.y, p.s, p.i])
}

/** Shapes: 7-16 translucent ones sized by share (big first), then one opaque
 *  anchor shape per non-background colour, spread around the centre. */
function shapeList(P: Prepared, ax: number, ay: number): { bg: number; shapes: number[][] } {
    const r = mulberry32(P.seed ^ 0x9e3779b9)
    let bg = 0
    P.labs.forEach((c, i) => { if (c[0] > P.labs[bg][0]) bg = i })
    const CIRCLE = 0, RECT = 1, RING = 2
    const loose: number[][] = []
    const count = Math.max(7, Math.min(16, P.n * 2))
    for (let k = 0; k < count; k++) {
        let i = pick(P, r())
        if (i === bg && P.n > 1) i = (i + 1 + Math.floor(r() * (P.n - 1))) % P.n
        const kind = r() < 0.5 ? CIRCLE : r() < 0.6 ? RECT : RING
        loose.push([ax * (0.1 + 0.8 * r()), ay * (0.1 + 0.8 * r()), 0.12 + 0.3 * Math.sqrt(P.share[i]) * (0.6 + 0.8 * r()), r() * Math.PI,
            kind, i, 0.55 + 0.3 * r(), 0.35 + 0.9 * r()])
    }
    loose.sort((p, q) => q[2] - p[2])
    const anchorColors = P.canon.filter(i => i !== bg)
    const anchors = anchorColors.map((i, k) => {
        const kind = r() < 0.5 ? CIRCLE : RECT
        const size = 0.09 + 0.12 * Math.sqrt(P.share[i])
        const rot = r() * Math.PI
        const asp = 0.5 + 0.5 * r()
        const ang = (k / Math.max(1, anchorColors.length)) * Math.PI * 2 + r() * 0.6
        const rad = 0.18 + 0.2 * r()
        return [ax / 2 + Math.cos(ang) * rad, ay / 2 + Math.sin(ang) * rad, size, rot, kind, i, 1, asp]
    })
    return { bg, shapes: [...loose, ...anchors].slice(0, MAX_SHAPES) }
}

/** Exported for tests. */
function paletteImageUniforms(
    colors: readonly PaletteImageColor[],
    style: PaletteImageStyle,
    width: number,
    height: number,
): number[] {
    const u = new Array<number>(UNIFORM_SLOTS * 4).fill(0)
    const P = prepare(colors)
    const set = (slot: number, v: readonly number[]) => { for (let i = 0; i < 4; i++) u[slot * 4 + i] = v[i] ?? 0 }
    set(0, [P.n, P.seed & 0xffff, P.seed >>> 16, 0])
    for (let i = 0; i < P.n; i++) set(PAL_SLOT + i, [...P.labs[i], P.share[i]])
    const unit = Math.min(width, height)
    const ax = width / unit, ay = height / unit
    if (style === "gradient" || style === "strokes") {
        const anchors = meshAnchors(P, ax, ay)
        set(1, [anchors.length])
        anchors.forEach((a, k) => set(PRIM_SLOT + k, a))
    } else if (style === "shapes") {
        const { bg, shapes } = shapeList(P, ax, ay)
        set(1, [bg, shapes.length])
        shapes.forEach((s, k) => { set(PRIM_SLOT + 2 * k, s.slice(0, 4)); set(PRIM_SLOT + 2 * k + 1, s.slice(4)) })
    } else {
        const r = mulberry32(P.seed ^ 0x51ed27)
        const ang = r() * Math.PI
        set(1, [Math.cos(ang), Math.sin(ang), 3])
    }
    return u
}

export function isPaletteImageStyle(v: unknown): v is PaletteImageStyle {
    return typeof v === "string" && (PALETTE_IMAGE_STYLES as readonly string[]).includes(v)
}

/** undefined for an empty palette or without the GPU path. */
export function renderPaletteImage(
    gpu: GPUContext,
    colors: readonly PaletteImageColor[],
    style: PaletteImageStyle,
    width: number,
    height: number,
): string | undefined {
    if (colors.length === 0 || width < 1 || height < 1) return undefined
    const result = gpu.compileAndRunShader(  // shader-twin: ok KERNELS holds four defineFilterKernel constants; forPlatform() picks the dialect
        KERNELS[style].forPlatform(), "", width, height,
        0, 0, 0, 0,
        undefined, paletteImageUniforms(colors, style, width, height),
    )
    if (!result || !result.textureId) {
        if (result?.error) console.warn(`Color Palette image (${style}): ${result.error}`)
        return undefined
    }
    return result.textureId
}
