// Flow's kernels, single-source. t0 of the first two is the drainage result
// (nodes/_drainage.ts: R and G the filled height, B the water on a log scale).
// Rivers is a weighted jump flood: every river spot is a seed with its half
// width, and a pixel keeps the seed whose half width minus its distance is
// largest, so a river widens with its water in log2(width) passes of nine
// reads, not a search over a square as wide as the widest river.

import { defineFilterKernel } from "../../_kernel"
import { HEIGHT16_HELPER } from "../../_drainage"

/** The water through each spot as grey: the log scale as it comes, 0 a dry
 *  spot, 1 the water of the whole picture. */
export const FLOW_GREY_KERNEL = defineFilterKernel({
    name: "flowGrey",
    body: `
    float v = READ_INPUT(gid).b;
    WRITE_OUTPUT(float4(v, v, v, 1.0));`,
})

/** No seed: a half width no pixel can beat. */
const NO_SEED = "-1000000.0"

/** The seeds: t0 the drainage, t3 the height. params: x log(1 + n), y the
 *  water a river starts at (in spots), z the width of a river draining a
 *  quarter of the picture (px), w a quarter of the picture (spots). Out, as
 *  floats: the seed's x, y and half width, or no seed. A spot under a lake
 *  is no seed: Fill Hollows draws the lake. */
export const FLOW_RIVER_SEED_KERNEL = defineFilterKernel({
    name: "flowRiverSeed",
    extraInputs: 1,
    prelude: HEIGHT16_HELPER,
    body: `
    float4 d = READ_INPUT(gid);
    float water = exp(d.b * params.x) - 1.0;
    bool lake = filled16(d) > height16(READ_INPUT_N(3, gid).rgb);
    bool river = water >= params.y && !lake;
    float half_ = 0.5 * max(1.0, params.z * sqrt(water / max(params.w, 1.0)));
    WRITE_OUTPUT(river ? float4(float(gid.x), float(gid.y), half_, 1.0) : float4(-1.0, -1.0, ${NO_SEED}, 1.0));`,
})

/** One jump: t0 the seeds so far, params.x the step (px). Each pixel looks at
 *  itself and eight neighbours a step away and keeps the best seed. */
export const FLOW_RIVER_JUMP_KERNEL = defineFilterKernel({
    name: "flowRiverJump",
    body: `
    float2 p = float2(gid);
    int step_ = int(params.x);
    float4 best = READ_INPUT(gid);
    float bestScore = best.z - distance(p, best.xy);
    for (int dy = -1; dy <= 1; dy++) {
        for (int dx = -1; dx <= 1; dx++) {
            int2 g = int2(gid) + int2(dx, dy) * step_;
            if (g.x < 0 || g.y < 0 || g.x >= int(OUT_W) || g.y >= int(OUT_H)) continue;
            float4 s = READ_INPUT(uint2(g));
            float score = s.z - distance(p, s.xy);
            if (score > bestScore) { best = s; bestScore = score; }
        }
    }
    WRITE_OUTPUT(best);`,
})

/** The mask: 1 inside a river, soft over its last pixel. */
export const FLOW_RIVER_FINISH_KERNEL = defineFilterKernel({
    name: "flowRiverFinish",
    body: `
    float4 s = READ_INPUT(gid);
    float v = saturate(s.z - distance(float2(gid), s.xy) + 0.5);
    WRITE_OUTPUT(float4(v, v, v, 1.0));`,
})
