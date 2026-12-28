#pragma once

// UV seams, the unwrap and island moves (docs/design/3d-character-workflow.md,
// Set A 5), as Blender and Maya name them.
//
//   { "op": "seam", "mark": [edge ids], "clear": [edge ids] }
//     Mark Seam and Clear Seam, either or both. A seam is content (it is in
//     the hash): one undo step.

//   { "op": "unwrap", "faces": [..], "margin": 0.01, "up": "y", "rect": [..],
//     "density": d, "rotate": false }
//     The named faces (every face when absent) cut into pieces along seams,
//     where the named faces end (a border, or a face left out), and where two
//     faces disagree on their winding. Each piece is flattened by LSCM (least
//     squares conformal maps: angles kept as near as can be), two of its
//     corners far apart pinned. A piece that is not a disc (a closed body, a
//     tube cut only round its ends) cannot lie flat without folding, so it is
//     first split by the way its faces point (the six axis directions, as
//     Maya's Automatic mapping); a split part that still is not a disc is
//     laid flat along its mean normal. Each island then stands up: turned so
//     the mesh's `up` (+Y when absent; "-x", "z" and so on name another)
//     runs up the picture (+v), by the exact angle the island climbs at, so
//     a dial that changes the proportions does not turn it. With no `up`
//     named, an island lying mostly across Y (a cap, a sole) takes -Z as its
//     up, heel to the top. Then pack (MeshPack): every piece at one scale in
//     `rect` (the picture's square when absent), or at `density`,
//     `margin` apart, standing as it was laid (`rotate: true` lets pack turn
//     one a quarter where that packs tighter). One island's faces unwrapped
//     into a rect of its own stay in that box, upright, under a dial. Faces
//     left out keep their UVs. One undo step; the answer carries
//     "unwrapped": { "islands", "split" } (split: pieces that had to be split
//     for want of seams) beside pack's "packed".

//   { "op": "uvTransform", "faces": [..], "matrix": [a, b, c, d, e, f] }
//     Every corner of the named faces to u' = a u + c v + e and
//     v' = b u + d v + f: the UV Editor's move, scale and turn. One undo step.

#include "mesh/MeshOps.h"

#include <cstdint>
#include <string>

namespace magerie::mesh {

bool RunSeam(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error);
bool RunUnwrap(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error);
bool RunUVTransform(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error);
// `to`'s UVs on the named faces (indices) set to `from`'s through k:
// u' = k0 u + k2 v + k4, v' = k1 u + k3 v + k5. `to` is a copy of `from`.
// The uvTransform op, and the UV Editor's draft while a drag is live.
void TransformFaceUVs(const MeshData& from, MeshData& to, const std::vector<int32_t>& faces, const double k[6]);

// The visible face whose corners' UVs hold (u, v), the last drawn on top
// (the highest index), of `slots` only; kNone where none does.
int32_t UVFaceAt(const MeshData& mesh, double u, double v, SlotMask slots = kAllSlots);

} // namespace magerie::mesh
