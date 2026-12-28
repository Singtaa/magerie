#pragma once

// Scatter's copies built natively: the C++ twin of computeScatterPlacements
// + flattenScatterInstances (js/src/nodes/generators/scatter/core.ts). The
// JS loop costs about 14 us a copy in QuickJS, so 4096 copies were 60 ms a
// run; here 65536 are a few ms. Byte-identical to the JS twin (same
// Mulberry32 streams, same double arithmetic, no fused multiply-add), so a
// saved board draws the same copies either way.

#include <cstdint>
#include <vector>

namespace magerie {

// The layout as JS resolves it (scatterLayoutRecipe in core.ts): defaults
// applied, counts rounded and clamped, so both twins start from one set of
// numbers.
struct ScatterLayout {
    bool   grid = false;
    double seed = 42;
    int    count = 20;            // random
    int    gridX = 8, gridY = 8;  // grid
    double jitter = 0.5;          // grid, 0..1
    double scaleMin = 0.5, scaleMax = 1.0;
    double rotationRange = 360;   // degrees
    bool   rotationCentred = false;
    double opacityMin = 0.5, opacityMax = 1.0;
    double softnessMin = 0, softnessMax = 0;
    int    atlasCols = 1, atlasRows = 1;
    // Random layout: the least distance between copies' centres, a share of
    // the longer side (0 is off), measured across the edges when they wrap.
    double spacing = 0;
    bool   spacingWraps = false;
};

// Tries per copy for Spacing, its own place first (SCATTER_SPACING_TRIES).
constexpr int kScatterSpacingTries = 30;

// 16 floats a copy, IRenderer::ApplyScatter's instance layout, in order.
std::vector<float> BuildScatterInstances(const ScatterLayout& layout, int outWidth, int outHeight);

}  // namespace magerie
