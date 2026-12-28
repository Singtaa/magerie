#pragma once

// IRenderer::ApplyScatter's option structs: the Scatter node's Angle input,
// its stamp atlas and its Mask as the place copies land
// (js/src/nodes/generators/scatter/README.md).

#include <cstdint>

namespace magerie {

// Scatter's angle map (#1396), ApplyScatter's `angle`. Mode 0 none, 1 the
// map's value (luma * turn), 2 along the map's lines.
struct ScatterAngleMap {
    void* texture = nullptr;
    int   mode = 0;
    float turn = 0.0f;   // radians at white, mode 1
};

// Scatter's stamp atlas, ApplyScatter's `atlas`: the stamp is a grid of
// cols x rows equal cells (an uneven split leaves the right and bottom
// remainder unused), and each copy draws the cell its float 14 names, row by
// row from the top left, clamped to the grid. 1 x 1 is the whole stamp. The
// cell is the stamp's size for the cull, the angle and the softness.
struct ScatterAtlas {
    int cols = 1;
    int rows = 1;
};

// Scatter's Mask as where copies land, ApplyScatter's `place` (Mask "Place").
// On, with a mask: before the composite each copy tries up to
// kScatterPlaceTries spots across the canvas, from its own hash stream
// (seed, copy index), and moves to the first where the mask's luma beats that
// try's own random, so copies gather where the mask is light and none land
// on black. A copy that finds no spot is dropped (opacity 0). The keep test
// is off: the mask has already chosen. Off: the mask only thins copies where
// they fall (the keep test). JS twin: scatterPlaceCentre in core.ts.
constexpr int kScatterPlaceTries = 64;
struct ScatterPlace {
    bool     on = false;
    uint32_t seed = 0;   // ToInt32 of the node's seed
};

}  // namespace magerie
