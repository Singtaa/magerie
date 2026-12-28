// The Stamp's one pass: every pixel finds where it sits in the stamp's
// footprint, how much of the stamp reaches it (the falloff), and mixes the
// height under it toward the stamp by that much:
//
//   h = lerp(h, combine(h, base + span * shape), falloff * strength)
//
// The falloff is computed twice, as the map study's rule 4 says: once clean
// (f0), then again with the rim noise added to the distance, scaled by
// 1 - f0. Inside the eased edge f0 is 1, so the top stays whole and only the
// rim wanders.

import { defineFilterKernel, LUMA_HELPER } from "../../_kernel"
import { PAINT_NOISE_PRELUDE } from "../../_paintNoise"
import type { StampCombine } from "../../../node-types"

/** The combines, in the kernel's order (params.x). */
export const STAMP_COMBINES: readonly StampCombine[] = ["override", "max", "min", "add", "subtract", "blend"]

/** Lattice cells before the rim noise repeats: far past any stamp's rim. */
const RIM_NOISE_PERIOD = 1024

const PRELUDE = `${PAINT_NOISE_PRELUDE}
${LUMA_HELPER}
float stampEase(float t, float smooth) {
    t = clamp(t, 0.0, 1.0);
    return smooth > 0.5 ? t * t * (3.0 - 2.0 * t) : t;
}
float stampCombine(int mode, float h, float s) {
    if (mode == 0) return s;
    if (mode == 1) return max(h, s);
    if (mode == 2) return min(h, s);
    if (mode == 3) return h + s;
    if (mode == 4) return h - s;
    return (h + s) * 0.5;
}
`

/**
 * t0 the height under the stamp (blank when none is wired), t3 the Shape
 * picture.
 *   params    x combine (STAMP_COMBINES), y 1 box else radial, z 1 a Shape
 *             picture is wired
 *   uniforms  [0] centre x, y and half width, half height, in pixels
 *             [1] cos, sin of the turn; base; span
 *             [2] falloff share; 1 smooth ease; strength; rim noise share
 *             [3] rim bumps across the stamp; seed
 */
export const STAMP_KERNEL = defineFilterKernel({
    name: "stamp",
    extraInputs: 1,
    uniforms: 4,
    prelude: PRELUDE,
    body: `
    float2 c = uniforms[0].xy;
    float2 halfSize = max(uniforms[0].zw, float2(0.0001, 0.0001));
    float2 dp = float2(float(gid.x), float(gid.y)) + float2(0.5, 0.5) - c;
    float cs = uniforms[1].x;
    float sn = uniforms[1].y;
    float2 p = float2(cs * dp.x + sn * dp.y, -sn * dp.x + cs * dp.y) / halfSize;
    float d = params.y > 0.5 ? max(abs(p.x), abs(p.y)) : length(p);

    float falloff = max(uniforms[2].x, 0.0001);
    float smoothEase = uniforms[2].y;
    float f0 = stampEase((1.0 - d) / falloff, smoothEase);
    float2 cell = (p + float2(1.0, 1.0)) * 0.5 * uniforms[3].x / ${RIM_NOISE_PERIOD}.0;
    float n = (pnFbm(cell, int2(${RIM_NOISE_PERIOD}, ${RIM_NOISE_PERIOD}), 3, uint(uniforms[3].y)) - 0.5) * 2.0 * uniforms[2].w;
    float f = stampEase((1.0 - (d + n * (1.0 - f0))) / falloff, smoothEase) * uniforms[2].z;

    float shape = params.z > 0.5 ? luma(SAMPLE_INPUT_N(3, (p + float2(1.0, 1.0)) * 0.5).rgb) : 1.0;
    float s = uniforms[1].z + uniforms[1].w * shape;
    float h = luma(READ_INPUT(gid).rgb);
    float v = lerp(h, stampCombine(int(params.x), h, s), f);
    WRITE_OUTPUT(float4(v, v, v, 1.0));`,
})
