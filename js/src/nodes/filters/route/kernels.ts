// Route's GPU passes around the native search: the cost packed to 16 bits at
// the search size, and the route drawn as a line mask from its points.

import { defineFilterKernel, LUMA_HELPER } from "../../_kernel"

/** The cost's luma, sampled at the search size, in 16 bits: R the high
 *  byte, G the low, B 0, A 1. Written to RGBA8, so every byte lands exact. */
export const ROUTE_PACK_KERNEL = defineFilterKernel({
    name: "routePack",
    prelude: LUMA_HELPER,
    body: `
    float2 uv = (float2(gid) + 0.5) / float2(float(OUT_W), float(OUT_H));
    float v = floor(saturate(luma(SAMPLE_INPUT(uv).rgb)) * 65535.0 + 0.5);
    float hi = floor(v / 256.0);
    WRITE_OUTPUT(float4(hi / 255.0, (v - hi * 256.0) / 255.0, 0.0, 1.0));`,
})

/** The points' fixed-point steps per pixel for an output whose longer side
 *  is `longest`: 16 bits must reach it, and no finer than 1/16 px. */
export function routePointScale(longest: number): number {
    return Math.max(1, Math.min(16, Math.floor(65535 / Math.max(1, longest))))
}

/** The route as a white line on black. t3 holds the points, one a texel
 *  (R, G the x in 16 bits, B, A the y, in 1/params.z px of the output);
 *  params.x the point count, params.y the line's half width in pixels.
 *  Anti-aliased over one pixel. */
export const ROUTE_MASK_KERNEL = defineFilterKernel({
    name: "routeMask",
    extraInputs: 1,
    body: `
    float2 p = float2(gid) + 0.5;
    int count = int(params.x + 0.5);
    float best = 1e20;
    float2 a = float2(0.0, 0.0);
    for (int i = 0; i < count; i++) {
        float4 t = READ_INPUT_N(3, uint2(uint(i), 0u));
        float2 b = float2(floor(t.r * 255.0 + 0.5) * 256.0 + floor(t.g * 255.0 + 0.5),
                          floor(t.b * 255.0 + 0.5) * 256.0 + floor(t.a * 255.0 + 0.5)) / params.z;
        if (i > 0) {
            float2 ab = b - a;
            float len2 = max(dot(ab, ab), 1e-6);
            float s = saturate(dot(p - a, ab) / len2);
            best = min(best, length(p - (a + ab * s)));
        } else {
            best = length(p - b);
        }
        a = b;
    }
    float cover = saturate(params.y + 0.5 - best);
    WRITE_OUTPUT(float4(cover, cover, cover, 1.0));`,
})
