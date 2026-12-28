#pragma once

// The Modifiers' ops (docs/design/painted-textures.md): what the 3D nodes that
// take a mesh and give a mesh run, through magerie.mesh.modify. Each is an
// ordinary op record, so the editor and agents can run them too, and each
// builds a new mesh (one WholeMesh step):
//
//   { "op": "subdivideSurface", "levels": 1..5, "smooth": true }
//     every face into quads, `levels` times; smooth is Catmull-Clark (a
//     crease of 0.5 or more and an open border keep their line), else the
//     shape is kept. Corner UVs, parts, materials and hard edges carried.
//   { "op": "displace", "amount": m, "size": m, "detail": 1..8, "seed": n }
//     every vertex along its normal by 3D value noise, -amount..amount, one
//     feature every `size` metres, `detail` octaves each half the last.

//   { "op": "damage", "corners": 0..8, "depth": m, "dents": 0..8,
//     "dentSize": m, "dentDepth": m, "softness": m, "seed": n }
//     One-Click-Damage's idea as a distance field over the mesh's box (Y up):
//     `corners` of its eight corners (a top one three times as likely)
//     knocked off by a jittered plane about `depth` in, and `dents` shallow
//     spheres about `dentSize` across pressed `dentDepth` into the top or
//     the front (+Z), each blended in by a smooth max `softness` wide. Every
//     vertex moves onto the new surface (Newton steps along the field), so a
//     dense mesh takes the whole shape and a low one moves its corner points
//     onto the cuts.
//   { "op": "decimate", "triangles": n }
//     edge collapses, least visible first (Garland and Heckbert's quadric
//     error), until `triangles` are left or none can go without turning a
//     face over. The result is triangles, smooth, with no UVs. Answers
//     decimated: { triangles }.
//
// The bevel op's `angle` (MeshModeling.cpp) is the Modifiers' too: with no
// edges, every edge whose faces bend more than that many degrees.

#include "mesh/MeshOps.h"

#include <string>

namespace magerie::json { class Value; }

namespace magerie::mesh {

bool IsModifyOp(const std::string& name);
bool RunModifyOp(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error);

/** The Modifiers' noise: 3D lattice value noise, quintic fade, -1..1, summed
 *  over `octaves` (each twice the frequency and half the weight), divided
 *  by the weights. `p` in features (metres / size). */
double ModifyNoise(double x, double y, double z, int octaves, uint32_t seed);

} // namespace magerie::mesh
