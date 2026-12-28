#pragma once

// Selections built from the mesh's shape (docs/design/3d-mesh.md, 11 and
// 13.2's Select menu): edge loops and rings, grow and shrink, linked parts.
// Index level, no ids: the `select` op (MeshOps.cpp) turns its selectors into
// these calls, so the editor and agents select the same way.

#include "mesh/MeshData.h"

#include <cstdint>
#include <vector>

namespace magerie::mesh {

enum class SelectKind : uint8_t { Vert, Edge, Face };

// Maya's edge loop through `edge`: across each vertex with four edges to the
// edge opposite (the one sharing no face with the way in), and along an open
// border to the border's next edge. It stops at any other vertex (a pole, a
// border's inner end) and closes when it comes round. Ascending indices.
std::vector<int32_t> EdgeLoop(const MeshData& m, int32_t edge);

// The edge ring through `edge`: across each quad to its opposite edge, then
// through that edge's other face, both ways, until a face that is no quad,
// an open border, or the start. Ascending indices.
std::vector<int32_t> EdgeRing(const MeshData& m, int32_t edge);

// The selected elements of a kind, as a mark by index.
std::vector<uint8_t> SelectedMark(const MeshData& m, SelectKind kind);

// Grow (Maya's >): every element of the kind touching a vertex of the
// selection (vertices: the selected ones and their neighbours along an edge).
std::vector<uint8_t> GrowSelection(const MeshData& m, SelectKind kind, const std::vector<uint8_t>& sel);

// Shrink (Maya's <), grow's opposite: an element stays only if every vertex
// of it is inside the selection (each element of the kind round that vertex
// is selected). Vertices: a selected vertex stays if all its neighbours are.
std::vector<uint8_t> ShrinkSelection(const MeshData& m, SelectKind kind, const std::vector<uint8_t>& sel);

// Linked: every element of the kind in a connected part (through shared
// vertices) that holds part of the selection.
std::vector<uint8_t> LinkedSelection(const MeshData& m, SelectKind kind, const std::vector<uint8_t>& sel);

} // namespace magerie::mesh
