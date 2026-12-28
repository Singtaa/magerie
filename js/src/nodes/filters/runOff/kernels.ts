// Run-off's three kernels (docs/design/run-off.md section 5), single-source.
// Directions are in pixels, rows counting down the picture: "down" (0, 1) is
// down the picture. Every intermediate is RGBA16F:
//   r  water: the source, then the strongest faded source above (streaks)
//   g  the pool: the lip's shelter, then the strongest faded one above
//   b  the lip itself, carried through, so a streak or pool starts BELOW it
//   a  the shelter g started from, so the finish knows how far it has faded

import { defineFilterKernel, LUMA_HELPER } from "../../_kernel"

/** 1 inside the picture; on Tile every read is inside (it wraps round). */
const INSIDE = `
float runoff_inside(float2 u, float wrap) {
    if (wrap > 0.5) return 1.0;
    return step(0.0, u.x) * step(u.x, 1.0) * step(0.0, u.y) * step(u.y, 1.0);
}
`

/** Sources: where water leaves a surface. t0 the height (luma), t3 Start.
 *  params: x lip size (px), y threshold, z gather. uniforms[0]: down (x, y),
 *  seed, gather width (px); uniforms[1].x a level lip's streak width (px). */
export const RUNOFF_SOURCES_KERNEL = defineFilterKernel({
    name: "runOffSources",
    edges: true,
    extraInputs: 1,
    uniforms: 2,
    prelude: LUMA_HELPER,
    body: `
    float2 inv = float2(1.0 / float(OUT_W), 1.0 / float(OUT_H));
    float2 px = float2(gid) + 0.5;
    float2 d = uniforms[0].xy;
    float2 q = float2(-d.y, d.x);
    float th = max(params.y, 0.0001);
    float h = luma(SAMPLE_INPUT(px * inv).rgb);
    float below = luma(SAMPLE_INPUT((px + d * params.x) * inv).rgb);
    // A lip: the height falls away going down, past the threshold.
    float lip = smoothstep(th, th * 2.0, h - below);
    // Water gathers where it leaves: at the lip's low points along it, or,
    // on a level lip, at Seed's places.
    float g = uniforms[0].w;
    float sum = 0.0;
    float lo = 1.0e9;
    float hi = -1.0e9;
    for (int k = -4; k <= 4; k++) {
        float hk = luma(SAMPLE_INPUT((px + q * (g * float(k) / 4.0)) * inv).rgb);
        sum += hk;
        lo = min(lo, hk);
        hi = max(hi, hk);
    }
    float m = sum / 9.0;
    float varies = saturate((hi - lo) / (th * 2.0));
    // 1 at the lowest point near, 0 at the lip's own average and above.
    float low = smoothstep(0.2, 0.8, saturate((m - h) / max(m - lo, 0.0001)));
    float seed = uniforms[0].z;
    float t = dot(px, q) / max(uniforms[1].x, 1.0);
    float i0 = floor(t);
    float n0 = frac(sin(i0 * 127.1 + seed * 311.7) * 43758.5453);
    float n1 = frac(sin((i0 + 1.0) * 127.1 + seed * 311.7) * 43758.5453);
    float n = lerp(n0, n1, smoothstep(0.0, 1.0, t - i0));
    float placed = lerp(smoothstep(0.5, 0.75, n), low, varies);
    float start = luma(SAMPLE_INPUT_N(3, px * inv).rgb);
    float source = max(lip * lerp(1.0, placed, params.z), start);
    // Shelter grows with the overhang: a small lip pools faint grime, a fall
    // of eight thresholds or more pools full.
    float shelter = lip * saturate((h - below) / (th * 8.0));
    WRITE_OUTPUT(float4(source, shelter, lip, shelter));`,
})

/** Run: one doubling pass. t0 the last pass. params: x the step n (px),
 *  y the streak's fade over n, z the pool's fade over n, w the side reach
 *  (px). uniforms[0]: down (x, y). */
export const RUNOFF_RUN_KERNEL = defineFilterKernel({
    name: "runOffRun",
    edges: true,
    uniforms: 1,
    prelude: INSIDE,
    body: `
    float2 inv = float2(1.0 / float(OUT_W), 1.0 / float(OUT_H));
    float2 px = float2(gid) + 0.5;
    float2 d = uniforms[0].xy;
    float2 q = float2(-d.y, d.x);
    float wrap = float(EDGE_WRAP);
    float4 self = READ_INPUT(gid);
    float2 u0 = (px - d * params.x) * inv;
    float2 u1 = (px - d * params.x + q * params.w) * inv;
    float2 u2 = (px - d * params.x - q * params.w) * inv;
    float4 s0 = SAMPLE_INPUT(u0) * runoff_inside(u0, wrap);
    float side = max(SAMPLE_INPUT(u1).r * runoff_inside(u1, wrap), SAMPLE_INPUT(u2).r * runoff_inside(u2, wrap));
    float streak = max(self.r, max(s0.r, side * 0.8) * params.y);
    // The pool keeps the shelter it came from beside its faded value.
    float cand = s0.g * params.z;
    bool take = cand > self.g;
    float pool = take ? cand : self.g;
    float shelter = take ? s0.a : self.a;
    WRITE_OUTPUT(float4(streak, pool, self.b, shelter));`,
})

/** Finish: one output picture, white where stained. t0 the run.
 *  params: x strength, w which (0 Stains, 1 Pools). */
export const RUNOFF_FINISH_KERNEL = defineFilterKernel({
    name: "runOffFinish",
    body: `
    float4 r = READ_INPUT(gid);
    // A streak and a pool start below the lip, not on it.
    float below = 1.0 - r.b;
    // The pool's fade from its shelter says how far below the lip it is, as
    // a share of Pool Size: a dense band, full to half the size, gone at it.
    float t = log(max(r.g, 0.0001) / max(r.a, 0.0001)) / log(0.05);
    float band = (1.0 - smoothstep(0.5, 1.0, t)) * r.a * step(0.0001, r.g);
    float pool = band * below;
    float streak = r.r * below;
    float v = params.w < 0.5 ? max(streak, pool) : pool;
    v = saturate(v * params.x);
    WRITE_OUTPUT(float4(v, v, v, 1.0));`,
})
