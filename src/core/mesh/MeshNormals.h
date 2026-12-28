// Authored normals (docs/design/3d-vertex-normals.md, #1397): the normals op
// writes a normal a corner into the mesh's Normal corner layer (MeshData's
// CornerLayer), and BuildSurface draws it over the computed one, so the
// view, picture(), the scene, the Bake's Normal map and the .glb all take
// it. A corner left at zero draws the computed normal.
#pragma once

#include <cstdint>
#include <string>
#include <vector>

namespace magerie::json { class Value; }

namespace magerie::mesh {

class MeshData;
struct OpOutcome;

// { op: "normals", mode, from?, offset?, direction?, blend?, lift?, angle?, faces? }.
// Each mode starts from the normal the corner draws with now (stored or
// computed), so modes stack:
//   radiate: n = normalize(lerp(n, out from `from`, blend) + lift * up),
//            `from` the faces' middle by default (moved by `offset`),
//            blend 1, lift 0, up +Y;
//   lean:    n = normalize(lerp(n, direction, blend)), blend 1;
//   angle:   each corner the area-weighted mean of the faces at its vertex
//            within `angle` degrees (default 30) of its own face;
//   clear:   back to computed (the layer goes when no corner keeps one).
// `faces` limits it (every face an edit may change when absent). A whole-mesh
// replacement, one undo step.
bool RunNormals(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error);

// Every corner of `faces` back to computed: shade's smooth or flat on those
// faces is an explicit re-shade. Drops the layer when no corner keeps one.
void ClearAuthoredNormals(MeshData& mesh, const std::vector<int32_t>& faces);

// Every authored normal turned as the 4x4 column-major `matrix` turns the
// surface (its 3x3 inverse transpose, so a stretch leans them right), then
// unit length. Unset corners stay unset.
void TurnAuthoredNormals(MeshData& mesh, const double matrix[16]);

// A normal [x, y, z] through `r`, a 3x3 row-major rotation (MeshJoin's).
void RotateNormal(const double r[9], float n[3]);

} // namespace magerie::mesh
