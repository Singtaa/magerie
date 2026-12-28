// What a GPU bake reads: the mesh's triangles and two trees over them, laid
// out as one RGBA32F picture (docs/design/3d-character-gap.md, the bake
// section). The Bake node's kernels (js/src/nodes/3d/bake) compute every
// texel of every map from it; nothing here touches a pixel of a map.
//
// The picture is kBakeDataWidth wide; texel i is at (i % width, i / width).

//   triangles, from texel 0, 9 texels each, in the UV tree's leaf order:
//     0..2  a corner's place (xyz) and its u (w)
//     3..5  the same corner's normal (xyz) and its v (w)
//     6     the triangle's own normal (xyz), its island (w)
//     7     its island's box in the layout: lo u, lo v, hi u, hi v
//     8     its face's part (x)
//   UV tree, from `uvNodes`, 2 texels a node, over the triangles that have
//   area in the layout:
//     0     the node's box: lo u, lo v, hi u, hi v
//     1     x >= 0: its two children (x, y), node numbers
//           x < 0:  a leaf of y triangles from triangle -x - 1
//   ray tree, from `rayNodes`, 2 texels a node, over every triangle:
//     0     the box's low corner (xyz); w as the UV tree's x
//     1     the box's high corner (xyz); w as the UV tree's y, counting
//           ray triangles
//   ray triangles, from `rayTriangles`, 3 texels each, in the ray tree's
//   leaf order: a corner (xyz), and the two edges from it (xyz each).

// With a High mesh (the one whose detail the maps carry onto this one,
// docs/design/painted-textures.md), three more sections follow, over its
// triangles alone:
//   high ray tree, from `highNodes`, as the ray tree
//   high ray triangles, from `highTris`, as the ray triangles
//   high shading, from `highShading`, 3 texels a high ray triangle: each
//     corner's shading normal (xyz) and the surface's mean curvature there
//     (w, 1/m, positive where it bulges out; smoothed twice over the edges)

// Both trees split at the median of the longest axis of the centroids' box,
// four triangles a leaf, ties by triangle number: the same picture on every
// machine.

#pragma once

#include "mesh/MeshData.h"

#include <cstdint>
#include <string>
#include <vector>

namespace magerie::mesh {

constexpr int kBakeDataWidth = 1024;

struct BakeData {
    std::vector<float> texels;      // width * height * 4
    int width = kBakeDataWidth;
    int height = 0;
    int triangles = 0;              // every triangle of the surface
    int mapped = 0;                 // those with area in the layout (the UV tree's)
    int islands = 0;
    int uvNodes = 0;                // texel numbers
    int rayNodes = 0;
    int rayTriangles = 0;
    float lo[3] = {0, 0, 0};        // the mesh's box
    float hi[3] = {0, 0, 0};
    int highTriangles = 0;          // the High's, 0 with none
    int highNodes = 0;
    int highTris = 0;
    int highShading = 0;
    float highLo[3] = {0, 0, 0};
    float highHi[3] = {0, 0, 0};
};

// False with `error` set when there is nothing to bake: no faces, no UVs,
// no face with area in the layout, or more triangles than a picture holds.
// `uvParts` (part numbers, a face's `material`), when given, keeps the UV
// tree to those parts' faces: one material slot's picture, whose UVs other
// slots' faces overlap freely (each slot fills its own 0..1). The ray tree
// keeps every face, so the rest of the body still hides what it covers.
// `high`, when given, adds its sections (it needs faces, not UVs).
bool BuildBakeData(const MeshData& mesh, BakeData& out, std::string& error, const std::vector<int32_t>* uvParts = nullptr,
                   const MeshData* high = nullptr);

// Each vertex's mean curvature (1/m, positive where the surface bulges
// out), from its edges' bend against its area-weighted normal, smoothed
// `passes` times over the edges.
std::vector<float> VertexCurvature(const MeshData& mesh, int passes = 2);

} // namespace magerie::mesh
