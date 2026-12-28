#pragma once

// The pack op (docs/design/3d-character-gap.md row 6): the UV islands a
// mesh has, laid out again in a part of the picture, every island at the
// same size a metre.
//
//   { "op": "pack", "faces": [..], "rect": [u0, v0, u1, v1], "margin": 0.01,
//     "rotate": true, "density": 0.5, "hard": false,
//     "scales": [{ "faces": [..], "scale": 2 }] }
//
// An island is the faces joined through edges whose two ends have the same
// UV on both sides; a seam (a corner pair that differs) parts two islands,
// and so does a fold (one face turned over in the picture beside the other).
// `hard` (default false) parts them at hard edges too, so a baked map never
// breaks mid-island (a stair on the render).
// Each island is scaled so its area in the picture is its area on the mesh
// times one factor for all (times its own `scales` entry's scale: a face
// that wants more texels a metre, a sole that wants fewer), turned a
// quarter where that packs tighter (`rotate`, default true; never mirrored), and placed bottom-left first,
// the largest first, `margin` of the picture apart and half of it in from
// the rect's edge. The factor is the largest that fits, or `density` (the
// part of the picture's width one metre spans), refused when it does not
// fit. `faces` absent means every face; faces left out keep their UVs.

// One WholeMesh undo step. The answer carries
// "packed": { "islands", "density", "fill", "skipped" }: density as above
// (times the sheet's pixels, texels a metre), fill the part of the rect the
// islands' own faces cover, skipped the faces with no area in the picture
// (never laid out: a loft's caps), which stay as they are.

#include "mesh/MeshOps.h"

#include <cstdint>
#include <string>
#include <vector>

namespace magerie::mesh {

// Each face's UV island, numbered from 0 in the order of the islands' first
// faces; -1 for a face `named` (a flag a face, or null for every face)
// leaves out. `count` gets how many. Two faces across an edge with one UV
// on both sides join, unless one is turned over in the picture beside the
// other (a mirrored half folded onto its source): a fold parts them.
// partAtHardEdges parts them at a hard edge as well: one marked sharp, or
// one with a flat face on either side whose two faces turn apart.
std::vector<int32_t> UVIslands(const MeshData& mesh, const std::vector<uint8_t>* named, int32_t& count,
                               bool partAtHardEdges = false);

bool RunPack(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error);

// The pack op over islands already known (`islandOf`: a face's island, -1
// for a face left as it is), as the unwrap op hands over the pieces it
// flattened. `op` gives rect, margin, rotate and density as for pack;
// `turnByDefault` is rotate when `op` does not say (unwrap: false).
bool PackIslands(const json::Value& op, const MeshData& mesh, const std::vector<int32_t>& islandOf, int32_t islandCount,
                 OpOutcome& out, std::string& error, bool turnByDefault = true);

} // namespace magerie::mesh
