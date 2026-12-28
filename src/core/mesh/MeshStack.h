#pragma once
// Stacked UV islands (docs/design/3d-hand-paint-workflow.md, item 5): a
// mirrored pair of halves painted once. Two islands are stacked when they
// lie exactly on top of each other in the picture: as many faces, the same
// corner places. Mirror and Symmetrize leave the halves stacked (the twin
// takes the source's UVs corner for corner); these keep them so.
//
//   unwrap: a piece whose every face's mirror twin across the Symmetry's
//     plane (the op's "symmetry", X when absent) lies in one other piece of
//     as many faces, each corner at its twin corner's UV before the unwrap
//     (a stacked pair), is laid flat once: the + side's piece is flattened
//     and its twin takes its UVs corner for corner. Halves laid apart before
//     stay apart; "stack": false lays every piece apart.
//   pack: a stacked pair (mirror twins across the op's "symmetry", X when
//     absent, each corner at its twin corner's UV) is placed once; the second takes the
//     first's place. Islands that only overlap (a box projection's faces)
//     are laid apart as before. "stack": false places each on its own, and
//     "unstack": [face ids] takes the islands those faces are in out of
//     their stacks (the UV Editor's Unstack), each placed on its own.
//
//   { "op": "uvFlip", "faces": [..], "axis": "u" | "v" }
//     The UV Editor's Flip: each island the named faces are in, mirrored
//     across its own middle (u: left for right, the default; v: up for
//     down). The faces' winding in the picture turns over, as a mirrored
//     half's does. One undo step.

#include "mesh/MeshOps.h"

#include <cstdint>
#include <string>
#include <vector>

namespace magerie::json { class Value; }

namespace magerie::mesh {

/** Over unwrapped islands (`islandOf` a face's island, -1 for one left
 *  out; `uv` two a loop, the new UVs; `mesh` with the UVs before): each
 *  island whose mirror across `axis` is another island, and was stacked on
 *  it in `mesh`, gets that one's UVs corner for corner when the other is on
 *  the + side. Answers how many pairs now lie stacked. */
int32_t StackMirroredIslands(const MeshData& mesh, int axis, const std::vector<int32_t>& islandOf, int32_t islandCount,
                             std::vector<double>& uv);

/** Each island's stack (`islands`: each island's faces): the index of the
 *  island it is the mirror of across `axis` and lies exactly on in the
 *  picture, its own for one on none. Islands that lie on each other but
 *  are not mirror twins (a box projection's faces) are not a stack. An
 *  island holding a face flagged in `apart` (by face index; may be empty)
 *  stays on its own. */
std::vector<size_t> StackOf(const MeshData& mesh, int axis, const std::vector<std::vector<int32_t>>& islands, const std::vector<uint8_t>& apart);

/** Whether any of the faces flagged in `named` is in an island that lies
 *  on another (Unstack has something to do). */
bool AnyStacked(const MeshData& mesh, int axis, const std::vector<uint8_t>& named);

bool RunUVFlip(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error);

} // namespace magerie::mesh
