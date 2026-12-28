#pragma once

// join: another mesh added beside this one as its own piece, with all it
// carries (docs/design/3d-character-gap.md row 10).
//
//   { "op": "join", "data", "scale"?, "turn"?: [x, y, z, w], "at"?: [x, y, z],
//     "joint"?: name or index, "slots"?: true,
//     "mounts"?: { name: { "at"?, "turn"? } } }
//
// `data`: the piece as a .mmesh in base64 (the mesh tool turns `from`, a
// Mesh node, into it, so the op is whole for undo and replay). A `from`
// with no `data` (a part node's own join) is read where it is: a Mesh node,
// an editable mesh or a snapshot handle. Scaled, turned, moved to `at`;
// its vertices, edges, faces, UVs, hard edges and named numbers arrive
// under new ids, sharing nothing with what is there.
// `joint`: a thing carried, `at` from that joint's rest place, every vertex
// riding it alone. Without: a piece's own weights and skeleton kept, each
// joint found by name here; a piece with neither arrives unweighted.
// `slots`: the piece's named submeshes on their own slots (one alike here
// shared, else added), as an attached part's: a Weapon in a Hand keeps its
// slot ("Greatsword").
// `mounts`: ways to hold the piece; its first plug named as one picks that
// mount's `at` and `turn` over the op's (a Hand's "grip", "strap" and
// "clasp": a sword in the fist, a shield on the forearm, a book by its
// spine). No such plug: the op's own.

#include <cstdint>
#include <memory>
#include <string>
#include <vector>

namespace magerie::json { class Value; }

namespace magerie::mesh {

class MeshData;
struct OpOutcome;

bool RunJoin(const json::Value& op, const MeshData& mesh, const std::vector<uint8_t>& piece, OpOutcome& out, std::string& error);

/** The selected faces (shown ones) as a mesh of their own, for Copy
 *  (Cmd+C): their vertices, UVs, corner layers, named numbers, edge marks,
 *  submeshes and slots, no skeleton and no weights, so a paste into any
 *  mesh (join with part "new") takes it. False with no face selected. */
bool SelectedPiece(const MeshData& m, MeshData& piece);

/** The join with the piece as a mesh, not bytes. */
bool JoinMesh(const json::Value& op, const MeshData& mesh, const MeshData& piece, OpOutcome& out, std::string& error);

// merge (docs/design/3d-skeleton-mesh-ports.md section 8): several meshes
// as one, the first copied and each other joined to it in order, weights
// matched by joint name. Each other piece's submeshes come after the ones
// there, under a folder named as the piece (its own folders kept), and its
// slots are shared with an equal slot of the same picture, else added; past
// kMaxSlots it fails, saying so in plain words. Hidden submeshes stay hidden.
struct MergePiece {
    const MeshData* mesh = nullptr;
    std::string name;                   // the piece's folder, and its error's subject
    std::vector<std::string> pictures;  // each slot's picture, "" for none
};
struct MergeResult {
    std::shared_ptr<MeshData> mesh;
    std::vector<std::vector<uint8_t>> slotOf;   // a piece's slot to the merged mesh's
};
bool MergeMeshes(const std::vector<MergePiece>& pieces, MergeResult& out, std::string& error);

} // namespace magerie::mesh
