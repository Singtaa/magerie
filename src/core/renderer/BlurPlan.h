#pragma once

// How ApplyBlur runs a large radius, the same on Metal and D2D.
//
// A separable Gaussian costs 2r+1 taps per pixel per pass, so a big radius on a
// big picture is the slowest thing on a map board (radius 160 at 4096: about
// 340 ms). Past a sigma of 12 the blurred picture has no detail finer than a
// few pixels, so ApplyBlur boxes the input down by a power of two, blurs that
// small float copy, and brings it back with a cubic B-spline. The small blur's
// sigma is cut by what the box and the B-spline add (their variances sum), so
// the result keeps the full-size blur's width. The small sigma stays at 6 cells
// or more; at that the difference from the full-size blur stays under one
// 8-bit level (js/tests/blur-reduced-size.test.tsx holds it).

#include <algorithm>
#include <cmath>

namespace magerie {

struct BlurPlan {
    int factor = 1;           // 1: blur at full size
    int pad = 0;              // cells each side that read the edge rule
    int smallW = 0, smallH = 0;
    float smallSigma = 0.0f;  // in cells
    int smallKernelRadius = 0;
};

inline constexpr float kBlurMinSmallSigma = 6.0f;
inline constexpr int kBlurMaxFactor = 32;

// The tiled separable pass (blurTiled / csBlurTiled): a group of
// kBlurTileAlong x kBlurTileAcross threads stages its strip of the picture
// (kBlurTileSpan cells, kBlurTileOutputs a thread) and the kernel's reach on
// each side in threadgroup memory once, so a tap reads that memory, not the
// texture. Its kernel radius is at most kBlurTileMaxRadius; past it ApplyBlur
// keeps the one-texture-read-per-tap separable kernel.
inline constexpr int kBlurTileAlong = 64;
inline constexpr int kBlurTileOutputs = 4;
inline constexpr int kBlurTileSpan = kBlurTileAlong * kBlurTileOutputs;
inline constexpr int kBlurTileAcross = 2;
inline constexpr int kBlurTileMaxRadius = 64;

// The tiled pass's parameters, the same bytes on Metal and D3D11 (the HLSL
// cbuffer reads the weights as float4s). weights[i] is tap i's (and -i's)
// share: exp(-i^2 / 2 sigma^2) over the sum of all 2 radius + 1 taps.
struct BlurTileParams {
    int direction = 0;  // 0 along rows, 1 along columns
    int radius = 0;     // taps each side, 1..kBlurTileMaxRadius
    int wrap = 0;       // Edges: 0 clamps, 1 wraps round
    int _pad = 0;
    float weights[kBlurTileMaxRadius + 4] = {};
};
static_assert(sizeof(BlurTileParams) % 16 == 0, "BlurTileParams: a 16-byte multiple for a cbuffer");

inline BlurTileParams PlanBlurTile(float sigma, int radius, bool wrap) {
    BlurTileParams p;
    p.radius = std::clamp(radius, 1, kBlurTileMaxRadius);
    p.wrap = wrap ? 1 : 0;
    double w[kBlurTileMaxRadius + 1];
    double sum = 0.0;
    const double twoSigmaSq = 2.0 * double(sigma) * double(sigma);
    for (int i = 0; i <= p.radius; i++) {
        w[i] = std::exp(-double(i) * double(i) / twoSigmaSq);
        sum += i == 0 ? w[i] : 2.0 * w[i];
    }
    for (int i = 0; i <= p.radius; i++) p.weights[i] = float(w[i] / sum);
    return p;
}

inline BlurPlan PlanBlur(int width, int height, float sigma) {
    BlurPlan plan;
    int f = 1;
    while (f * 2 <= kBlurMaxFactor && sigma / float(f * 2) >= kBlurMinSmallSigma) f *= 2;
    if (f < 2 || width <= 0 || height <= 0) return plan;
    const float ff = float(f);
    // Box of f pixels: (f^2 - 1) / 12. Cubic B-spline: 1/3 cell^2 = f^2 / 3.
    const float var = sigma * sigma - (ff * ff - 1.0f) / 12.0f - ff * ff / 3.0f;
    plan.factor = f;
    plan.smallSigma = std::sqrt(std::max(var, 1.0f)) / ff;
    plan.smallKernelRadius = std::min(512, int(std::ceil(3.0f * plan.smallSigma)));
    // The small blur's reach plus the B-spline's 2 cells.
    plan.pad = plan.smallKernelRadius + 2;
    plan.smallW = (width + f - 1) / f + 2 * plan.pad;
    plan.smallH = (height + f - 1) / f + 2 * plan.pad;
    return plan;
}

}  // namespace magerie
