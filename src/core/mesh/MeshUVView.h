#pragma once

// The pictures a mesh's UVs are judged by (docs/design/3d-character-gap.md,
// row 5): the mesh laid out flat in its picture's own space, and the checker
// that stands in for the picture on the surface.

#include "mesh/MeshData.h"
#include "MeshView.h"

#include <cstdint>
#include <vector>

namespace magerie::mesh {

// The UV layout as a draw list, u along x and v along y at z 0:
// - the picture's square (0..1) behind everything, drawn at about 0.39 of
//   its colour, so what no face uses reads as unused;
// - every visible face over it at the picture's full colour (a mirrored
//   face, one whose corners run clockwise in the picture, takes ink 1, the
//   selected tint);
// - every face's outline as a line, each UV edge and each UV corner once.
// The brightness is chosen through the normals: the mesh pass shades by the
// view-space normal, and UVViewMatrices' view does not turn.
// `bounds` gets [u0, v0, u1, v1]: the square and every corner outside it.
void BuildUVDrawList(const MeshData& mesh, MeshDrawList& out, float bounds[4]);

// The UV Editor's layout (Set A 5): as BuildUVDrawList, with the faces
// `selected` names (one byte a face) lit in ink 1, their edges and corners
// on top in it, and moved by `move` ([a, b, c, d, e, f]: u' = a u + c v + e,
// v' = b u + d v + f; null for none) while a drag holds them. A mirrored
// face takes ink 2. Only the faces of `slots` are in it: the islands that
// lie on the picture shown.
void BuildUVEditorDrawList(const MeshData& m, const std::vector<uint8_t>& selected, const double* move, SlotMask slots, MeshDrawList& out);

// Add Layout to Picture (Set A 5): every face's UV outline once as a line in
// ink 0, and a join at each UV corner, no surfaces; with UVLayoutMatrices the
// picture's square fills the output exactly (v = 1 the top row), so the
// lines land on the pixels a face's UVs name. Only the faces of `slots`.
void BuildUVLayoutLines(const MeshData& mesh, SlotMask slots, MeshDrawList& out);
void UVLayoutMatrices(float view[16], float projection[16]);

// View and projection (column-major, depth 0..1) looking straight at the UV
// plane, `bounds` whole in a square with a small margin, v up.
void UVViewMatrices(const float bounds[4], double aspect, float view[16], float projection[16]);

// The UV checker, `size` pixels square (a multiple of 8), premultiplied RGBA
// and opaque, row 0 the top (v = 1): 8 by 8 cells, light and dark in turn; a
// cell's hue is its column's (u) and it is brighter the higher its row (v), so a
// cell says where in the picture it is; each cell has a dark notch in the
// corner nearest (0, 0), so a mirrored or turned island shows.
void UVCheckerPixels(int size, std::vector<uint8_t>& rgba);

} // namespace magerie::mesh
