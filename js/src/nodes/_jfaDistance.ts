// Jump Flooding (Rong & Tan 2006) for the distance and bevel nodes: a
// per-pixel nearest-seed texture in O(log max(w, h)) ping-pong passes, each
// sampling 9 neighbours at ±step. JFA+1 (one extra step=1 pass) closes the
// error vanilla JFA leaves on small or isolated seeds.
//
// Seeds carry FLOAT positions: boundary seeds store the sub-pixel
// iso-crossing (anti-aliased EDT, Gustavson & Strand 2011), so the field
// along a curved edge is smooth, not stair-stepped. RG = seed (x, y), B =
// valid flag. 16F can't hold sub-pixel coords past ~512 px, hence RGBA32F.
//
// Edges: every neighbour-reading kernel here is an `edges` kernel. The wrap
// variant reads its neighbours round the image edge and measures the offset
// to a seed the short way round the torus (MIN_IMAGE below), so a tiling mask
// gives a tiling field. Seeds still store their own position, inside the
// image.

import type { GPUContext } from "../pipeline"
import { defineFilterKernel, KERNEL_LUMA_PRELUDE } from "./_kernel"
import { ShaderOutputFormat } from "./shaderOutputFormat"
import { edgeIndex } from "./_edges"

const SQRT2 = Math.SQRT2

// The offset `d` (pixels) from a pixel to a seed, the short way round when
// the kernel wraps: on a torus a seed half an image away to the right is as
// near as one half an image away to the left. A no-op in the clamp variant.
const MIN_IMAGE = (d: string): string => `if (EDGE_WRAP == 1) {
        float2 imageSize = float2(float(OUT_W), float(OUT_H));
        ${d} = ${d} - round(${d} / imageSize) * imageSize;
    }`

// Seeds are BG for "inside", FG for "outside". Boundary seeds store the
// sub-pixel edge crossing, interior seeds their own integer coords.
// params.x = threshold (0..1, luma)
// params.y = mode (0 = "inside" -> BG pixels become seeds; 1 = "outside" -> FG)
export const JFA_SEED_KERNEL = defineFilterKernel({
    name: "jfaSeed",
    edges: true,
    prelude: KERNEL_LUMA_PRELUDE,
    body: `
    int w = int(OUT_W);
    int h = int(OUT_H);

    float thresh = params.x;
    int mode = int(params.y + 0.5);

    float l = luma(READ_INPUT(gid).rgb);
    bool isForeground = l >= thresh;
    bool isSeed = (mode == 0) ? !isForeground : isForeground;

    if (!isSeed) {
        WRITE_OUTPUT(float4(0.0, 0.0, 0.0, 1.0));  // B = 0 -> not a seed
        return;
    }

    // 4-neighbour luma (clamped, or round the edge) for the boundary test +
    // gradient.
    float lL = luma(READ_INPUT(uint2(EDGE_COORD(int2(int(gid.x) - 1, int(gid.y)), w, h))).rgb);
    float lR = luma(READ_INPUT(uint2(EDGE_COORD(int2(int(gid.x) + 1, int(gid.y)), w, h))).rgb);
    float lU = luma(READ_INPUT(uint2(EDGE_COORD(int2(int(gid.x), int(gid.y) - 1), w, h))).rgb);
    float lD = luma(READ_INPUT(uint2(EDGE_COORD(int2(int(gid.x), int(gid.y) + 1), w, h))).rgb);

    bool boundary = (l > 0.0 && l < 1.0)
        || ((lL >= thresh) != isForeground) || ((lR >= thresh) != isForeground)
        || ((lU >= thresh) != isForeground) || ((lD >= thresh) != isForeground);

    float2 seedPos = float2(gid);
    if (boundary) {
        // Sub-pixel iso-crossing: p + grad * (thresh - l) / |grad|^2 lands on
        // the luma == threshold line (first-order). Clamp so a near-flat
        // gradient can't fling the seed far.
        float2 grad = float2((lR - lL) * 0.5, (lD - lU) * 0.5);
        float gl2 = dot(grad, grad);
        if (gl2 > 1e-8) {
            float2 off = grad * ((thresh - l) / gl2);
            // Clamp to half a pixel: the iso-crossing for an edge pixel is within
            // its own cell, so the seed never crosses a neighbour's centre. Also
            // caps the overshoot on a hard (non-AA) edge where central differences
            // underestimate the gradient magnitude.
            off = clamp(off, float2(-0.5, -0.5), float2(0.5, 0.5));
            seedPos += off;
        }
    }

    WRITE_OUTPUT(float4(seedPos.x, seedPos.y, 1.0, 1.0));  // B = 1 -> seed`,
})

// params.x = step (px)
export const JFA_STEP_KERNEL = defineFilterKernel({
    name: "jfaStep",
    edges: true,
    body: `
    int w = int(OUT_W);
    int h = int(OUT_H);

    int step = int(params.x + 0.5);
    float2 p = float2(gid);

    float2 bestSeed = float2(0.0, 0.0);
    bool haveSeed = false;
    float bestDist2 = 1e30;

    for (int dy = -1; dy <= 1; dy++) {
        for (int dx = -1; dx <= 1; dx++) {
            int2 n = EDGE_COORD(int2(int(gid.x) + dx * step, int(gid.y) + dy * step), w, h);
            float4 nb = READ_INPUT(uint2(n));
            if (nb.b < 0.5) continue;   // not a seed
            float2 seed = nb.rg;
            float2 d = seed - p;
            ${MIN_IMAGE("d")}
            float d2 = dot(d, d);
            if (d2 < bestDist2) {
                bestDist2 = d2;
                bestSeed = seed;
                haveSeed = true;
            }
        }
    }

    WRITE_OUTPUT(float4(bestSeed.x, bestSeed.y, haveSeed ? 1.0 : 0.0, 1.0));`,
})

/**
 * An RGBA32F texture: RG = the nearest seed's float (x, y), B < 0.5 where no
 * seed was reached (treat as infinite distance). The caller releases it.
 *
 * @param threshold - Luma threshold (0..1). Pixels with luma ≥ threshold
 *                    are foreground.
 * @param mode      - "inside"  → seeds = BG pixels (FG carries distance-to-edge).
 *                    "outside" → seeds = FG pixels (BG carries distance-from-edge).
 * @param wrap      - Read round the edge and measure round the torus (a tiling
 *                    mask). Remap the result with a wrap variant too.
 * @returns         - undefined on shader failure.
 */
export function runJFASeedTransform(
    gpu: GPUContext,
    inputTextureId: string,
    w: number,
    h: number,
    threshold: number,
    mode: "inside" | "outside",
    wrap = false,
): { seedTextureId: string } | undefined {
    if (!gpu.compileAndRunShader) return undefined

    const seedFormat = ShaderOutputFormat.RGBA32F

    const modeIdx = mode === "inside" ? 0 : 1
    const seed = gpu.compileAndRunShader(
        JFA_SEED_KERNEL.forPlatform(wrap), inputTextureId, w, h,
        threshold, modeIdx, 0, 0,
        undefined, undefined, seedFormat,
    )
    if (!seed?.textureId) return undefined

    // Largest power of 2 below max(w, h), halving to 1, then JFA+1.
    let maxStep = 1
    while (maxStep < Math.max(w, h)) maxStep *= 2
    maxStep = Math.max(1, maxStep / 2)
    const steps: number[] = []
    for (let s = maxStep; s >= 1; s = s >> 1) steps.push(s)
    steps.push(1) // JFA+1

    let prev = seed.textureId
    for (const step of steps) {
        const next = gpu.compileAndRunShader(
            JFA_STEP_KERNEL.forPlatform(wrap), prev, w, h,
            step, 0, 0, 0,
            undefined, undefined, seedFormat,
        )
        if (!next?.textureId) {
            gpu.releaseTexture(prev)
            return undefined
        }
        gpu.releaseTexture(prev)
        prev = next.textureId
    }

    return { seedTextureId: prev }
}

/**
 * Grayscale clamp(d / params.x, 0, 1) from the seed texture; unreached
 * pixels map to 1. params.x = normaliser (px), params.y = profile (0 linear,
 * 1 rounded, 2 chisel).
 */
export const JFA_DISTANCE_REMAP_KERNEL = defineFilterKernel({
    name: "jfaDistanceRemap",
    edges: true,
    body: `
    // Remap (#430 float coords): Euclidean distance to the nearest FLOAT seed,
    // normalised to clamp(d / params.x, 0, 1). B < 0.5 = never reached a seed.
    float normaliser = max(params.x, 1.0);
    float mode = params.y;   // #436 fu profile: 0 linear, 1 rounded, 2 chisel

    float4 sd = READ_INPUT(gid);
    float v;
    if (sd.b < 0.5) {
        v = 1.0;
    } else {
        float2 d = sd.rg - float2(gid);
        ${MIN_IMAGE("d")}
        float t = clamp(length(d) / normaliser, 0.0, 1.0);
        v = (mode < 0.5) ? t : (mode < 1.5) ? sqrt(max(2.0 * t - t * t, 0.0)) : (t * t * (3.0 - 2.0 * t));
    }

    WRITE_OUTPUT(float4(v, v, v, 1.0));`,
})

// The bevel normal straight from the seed geometry, not a Sobel of the height:
// direction = unit vector to the sub-pixel seed, slope = 1/distance inside the
// ramp (0 on plateau and background). No derivative of a quantized height, so
// no striations under a specular glint. normalMap's packing (R=x, G=-y, B=z,
// [0,1]).
//   inTex(0) = JFA seed (RG=float pos, B=valid); maskTex(3) = original mask (FG/BG)
//   params.x = distance, params.y = threshold, params.z = normalIntensity
export const JFA_BEVEL_NORMAL_KERNEL = defineFilterKernel({
    name: "jfaBevelNormal",
    edges: true,
    extraInputs: 1,
    prelude: KERNEL_LUMA_PRELUDE,
    body: `
    float distance = max(params.x, 1.0);
    float thresh = params.y;
    float intensity = params.z;
    float mode = params.w;   // #436 fu profile: 0 linear, 1 rounded, 2 chisel

    float2 uv = (float2(gid) + 0.5) / float2(OUT_W, OUT_H);
    bool isFG = luma(SAMPLE_INPUT_N(3, uv).rgb) >= thresh;

    float4 sd = READ_INPUT(gid);
    float3 N = float3(0.0, 0.0, 1.0);
    if (isFG && sd.b >= 0.5) {
        float2 toSeed = sd.rg - float2(gid);
        ${MIN_IMAGE("toSeed")}
        float dist = length(toSeed);
        if (dist > 0.001 && dist < distance) {
            // Height rises INTO the interior (away from the edge seed), as tall as
            // the bevel is wide (#1214): the in-plane gradient is f'(t) along
            // normalize(p - seed), so Intensity 1 is a true quarter-round / 45-degree
            // chamfer at any distance. f' scales the magnitude; the exact seed
            // direction is untouched -> profiled, no Sobel.
            float t = clamp(dist / distance, 0.0, 1.0);
            float fp = (mode < 0.5) ? 1.0 : (mode < 1.5) ? ((1.0 - t) / sqrt(max(2.0 * t - t * t, 1e-4))) : (6.0 * t * (1.0 - t));
            float2 grad = fp * normalize(-toSeed);
            N = normalize(float3(-grad.x * intensity, -grad.y * intensity, 1.0));
        }
    }
    WRITE_OUTPUT(float4(N * 0.5 + 0.5, 1.0));`,
})

// Bevel height + normal from an exact signed distance (SDF Shape's
// out-distance): no JFA seeds, so no Voronoi sawtooth.
//   inTex(0) = signed distance (R, pixels, positive inside)
//   HEIGHT params.x = distance;  NORMAL params.x = distance, params.y = intensity
export const BEVEL_DIST_HEIGHT_KERNEL = defineFilterKernel({
    name: "bevelDistHeight",
    body: `
    float distance = max(params.x, 1.0);
    float mode = params.y;   // #436 fu: 0 linear, 1 rounded (sphere), 2 chisel (ease)
    float d = READ_INPUT(gid).r;
    float t = clamp(max(d, 0.0) / distance, 0.0, 1.0);
    float v = (mode < 0.5) ? t : (mode < 1.5) ? sqrt(max(2.0 * t - t * t, 0.0)) : (t * t * (3.0 - 2.0 * t));
    WRITE_OUTPUT(float4(v, v, v, 1.0));`,
})

export const BEVEL_DIST_NORMAL_KERNEL = defineFilterKernel({
    name: "bevelDistNormal",
    edges: true,
    body: `
    int w = int(OUT_W);
    int h = int(OUT_H);
    float distance = max(params.x, 1.0);
    float intensity = params.y;
    float mode = params.z;   // #436 fu profile: 0 linear, 1 rounded, 2 chisel
    float d = READ_INPUT(gid).r;
    float3 N = float3(0.0, 0.0, 1.0);
    if (d > 0.0 && d < distance) {
        float dxp = READ_INPUT(uint2(EDGE_COORD(int2(int(gid.x) + 1, int(gid.y)), w, h))).r;
        float dxm = READ_INPUT(uint2(EDGE_COORD(int2(int(gid.x) - 1, int(gid.y)), w, h))).r;
        float dyp = READ_INPUT(uint2(EDGE_COORD(int2(int(gid.x), int(gid.y) + 1), w, h))).r;
        float dym = READ_INPUT(uint2(EDGE_COORD(int2(int(gid.x), int(gid.y) - 1), w, h))).r;
        // Gradient of the SMOOTH distance field points into the interior (increasing
        // height). The bevel is as tall as it is wide (#1214), so the height
        // gradient is f'(t) * gradD (|gradD| = 1 px/px); the profile derivative
        // scales the ANALYTIC gradient's magnitude (its DIRECTION stays from the smooth
        // field), so a sphere profile tilts the normal correctly with no Sobel pinwheel.
        float t = clamp(d / distance, 0.0, 1.0);
        float fp = (mode < 0.5) ? 1.0 : (mode < 1.5) ? ((1.0 - t) / sqrt(max(2.0 * t - t * t, 1e-4))) : (6.0 * t * (1.0 - t));
        float2 gradH = float2((dxp - dxm) * 0.5, (dyp - dym) * 0.5) * fp;
        N = normalize(float3(-gradH.x * intensity, -gradH.y * intensity, 1.0));
    }
    WRITE_OUTPUT(float4(N * 0.5 + 0.5, 1.0));`,
})

/**
 * The CPU twin, for tests with no GPU: a two-pass chamfer distance transform
 * (~2% off Euclidean), in place on `dist` (seeds 0, the rest Infinity). With
 * `wrap` the neighbours are read round the edge and both passes run twice, so
 * distance flows across the seam. Clamped, a neighbour past the edge is the
 * edge pixel itself, which never lowers a distance: the classic chamfer.
 */
export function chamferDistanceCPU(dist: Float32Array, w: number, h: number, wrap = false): void {
    const at = (x: number, y: number): number => dist[edgeIndex(y, h, wrap) * w + edgeIndex(x, w, wrap)]
    for (let round = 0; round < (wrap ? 2 : 1); round++) {
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                const idx = y * w + x
                if (dist[idx] === 0) continue
                dist[idx] = Math.min(dist[idx],
                    at(x - 1, y) + 1, at(x, y - 1) + 1,
                    at(x - 1, y - 1) + SQRT2, at(x + 1, y - 1) + SQRT2)
            }
        }
        for (let y = h - 1; y >= 0; y--) {
            for (let x = w - 1; x >= 0; x--) {
                const idx = y * w + x
                if (dist[idx] === 0) continue
                dist[idx] = Math.min(dist[idx],
                    at(x + 1, y) + 1, at(x, y + 1) + 1,
                    at(x + 1, y + 1) + SQRT2, at(x - 1, y + 1) + SQRT2)
            }
        }
    }
}
