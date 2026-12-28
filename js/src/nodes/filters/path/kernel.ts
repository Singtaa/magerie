// The Path node's two passes, both on the GPU, nothing read back:
//
//   1. The profile: one thread per point. Each finds the ground under every
//      point (averaged along the arc to its neighbours), takes a point's own
//      height where it has one, and grades the line to Max Slope. A forward
//      and a backward pass give the highest profile at or under the targets
//      (Cut: the line cuts through a rise), the same with max the lowest at
//      or over them (Fill: it bridges a dip); Both is their average, which
//      keeps the slope too. Out: an N x 1 picture, point i's height.
//   2. The field: one thread per pixel. The nearest stretch of the line (by
//      the edge, so a wide stretch wins over a narrow one beside it) gives
//      four channels: distance to the centre line, distance past the edge,
//      the line's height there, the line's width there.
//
// Lengths in the uniforms are pixels; the field writes shares of the
// picture's longer side, so it reads the same at any Working Size.

import { defineFilterKernel, LUMA_HELPER } from "../../_kernel"

/** Points the passes take: one uniform slot each, under Metal's 4 KB. A
 *  longer line is thinned to this, ends kept. */
export const PATH_MAX_POINTS = 160

/** The uniform slots: [0] the header, then one per point. */
export const PATH_UNIFORM_SLOTS = 1 + PATH_MAX_POINTS

/**
 * t0 the ground (a blank picture when none is wired), sampled at shares.
 *   uniforms  [0] x points; y the longer side in pixels; z Max Slope (height
 *                 per longer side); w 1 when a ground is wired
 *             [1 + i] point i: x, y, width in pixels; height, or -1 to take
 *                 the ground
 *   params    xy the picture's size in pixels (the shares the ground is
 *             sampled at); z the grade: 0 Cut, 1 Fill, 2 Both
 */
export const PATH_PROFILE_KERNEL = defineFilterKernel({
    name: "pathProfile",
    uniforms: PATH_UNIFORM_SLOTS,
    prelude: LUMA_HELPER,
    body: `
    int n = int(uniforms[0].x);
    int me = int(gid.x);
    if (me >= n) { WRITE_OUTPUT(float4(0.0, 0.0, 0.0, 1.0)); return; }
    float longer = max(uniforms[0].y, 1.0);
    float slope = max(uniforms[0].z, 0.0);
    float hasGround = uniforms[0].w;
    float2 size = max(params.xy, float2(1.0, 1.0));

    // The two envelopes, each a forward and a backward pass: lo the highest
    // profile at or under the targets that keeps to the slope (Cut), hi the
    // lowest at or over them (Fill).
    float lo[${PATH_MAX_POINTS}];
    float hi[${PATH_MAX_POINTS}];
    LOOP for (int j = 0; j < n; j++) {
        float4 pt = uniforms[1 + j];
        float target = pt.w;
        if (target < 0.0) {
            // The ground here, averaged along the arc halfway to each
            // neighbour: one rock under one point does not lift the line.
            float2 here = pt.xy;
            float2 prev = uniforms[1 + max(j - 1, 0)].xy;
            float2 next = uniforms[1 + min(j + 1, n - 1)].xy;
            float sum = 0.0;
            for (int k = -2; k <= 2; k++) {
                float a = float(k) * 0.25;
                float2 q = a < 0.0 ? lerp(here, prev, -a) : lerp(here, next, a);
                sum += luma(SAMPLE_INPUT(q / size).rgb);
            }
            target = hasGround > 0.5 ? sum / 5.0 : 0.0;
        }
        lo[j] = target;
        hi[j] = target;
        if (j > 0) {
            float run = distance(pt.xy, uniforms[j].xy) / longer * slope;
            lo[j] = min(lo[j], lo[j - 1] + run);
            hi[j] = max(hi[j], hi[j - 1] - run);
        }
    }
    LOOP for (int j = n - 2; j >= me; j--) {
        float run = distance(uniforms[1 + j].xy, uniforms[2 + j].xy) / longer * slope;
        lo[j] = min(lo[j], lo[j + 1] + run);
        hi[j] = max(hi[j], hi[j + 1] - run);
    }
    float v = params.z > 1.5 ? (lo[me] + hi[me]) * 0.5 : params.z > 0.5 ? hi[me] : lo[me];
    WRITE_OUTPUT(float4(v, v, v, 1.0));`,
})

/**
 * t0 the profile (PATH_PROFILE_KERNEL's N x 1 picture, read at (i, 0)).
 *   uniforms  as the profile's
 *   out       r distance to the centre line, g distance past the edge (0 on
 *             the line), b the line's height there, a the line's width
 *             there: lengths as shares of the longer side
 */
export const PATH_FIELD_KERNEL = defineFilterKernel({
    name: "pathField",
    uniforms: PATH_UNIFORM_SLOTS,
    body: `
    int n = int(uniforms[0].x);
    float longer = max(uniforms[0].y, 1.0);
    float2 p = float2(float(gid.x), float(gid.y)) + float2(0.5, 0.5);
    float bestEdge = 1e30;
    float bestD = 0.0;
    float bestW = uniforms[1].z;
    float bestH = READ_INPUT(uint2(0u, 0u)).r;
    LOOP for (int j = 0; j < max(n - 1, 1); j++) {
        float4 a = uniforms[1 + j];
        float4 b = uniforms[1 + min(j + 1, n - 1)];
        float2 ab = b.xy - a.xy;
        float len2 = dot(ab, ab);
        float t = len2 > 1e-8 ? clamp(dot(p - a.xy, ab) / len2, 0.0, 1.0) : 0.0;
        float d = distance(p, a.xy + ab * t);
        float w = lerp(a.z, b.z, t);
        float edge = d - w * 0.5;
        if (edge < bestEdge) {
            bestEdge = edge;
            bestD = d;
            bestW = w;
            float ha = READ_INPUT(uint2(uint(j), 0u)).r;
            float hb = READ_INPUT(uint2(uint(min(j + 1, n - 1)), 0u)).r;
            bestH = lerp(ha, hb, t);
        }
    }
    WRITE_OUTPUT(float4(bestD / longer, max(bestEdge, 0.0) / longer, bestH, bestW / longer));`,
})

/** The longest side of the board preview, in pixels. */
export const PATH_PREVIEW_MAX = 256

/**
 * The board preview: the field's distance channel as opaque grey, black on
 * the line, at most PATH_PREVIEW_MAX a side. The field's alpha is the line's
 * width, a few percent, so the field itself shows as near clear.
 *   t0        the field
 *   params.xy the field's size
 */
export const PATH_PREVIEW_KERNEL = defineFilterKernel({
    name: "pathPreview",
    body: `
    float2 at = (float2(float(gid.x), float(gid.y)) + float2(0.5, 0.5)) * params.xy / float2(float(OUT_W), float(OUT_H));
    uint2 src = uint2(min(at, params.xy - float2(1.0, 1.0)));
    float d = saturate(READ_INPUT(src).r);
    WRITE_OUTPUT(float4(d, d, d, 1.0));`,
})
