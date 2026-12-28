#pragma once

// A body and the skeleton it wears (docs/design/3d-rigging-plan.md step 3).
//
// Wearing: a Mesh node wired to a Skeleton node holds that node's rig, the
// same shared pointer, so every reader of a mesh's rig (posing, the clip
// transport, the Scene, export) reads a wearer as it reads any rigged mesh.
// The Skeleton node is the truth: the board wears its wearers again after
// each of its steps, and the wearer's own copy is a cache.
//
//   Wear     the rig in place of the mesh's own, weights moved onto its
//            joints: by id when the mesh already wore this skeleton, by name
//            when it is a first wear (an imported body's own rig). A joint
//            that is gone hands its weight to its nearest ancestor still
//            there, and the outcome names it.
//   Unwear   the wire cut: the mesh keeps its joints and weights, so it
//            still stands alone; the clips stay with the skeleton.
//
//   { "op": "bind", "method"?: "geodesic" | "heat",
//     "resolution"?: number | "auto", "vertices"?: [ids] }
//
// Bind: automatic weights (mesh/bind) for every vertex against the mesh's
// rig, or only `vertices` with the rest kept. One undo step; its outcome
// is the report, joints by name.

#include <memory>
#include <string>

namespace magerie::json { class Value; }

namespace magerie::mesh {

class MeshData;
struct OpOutcome;
struct Rig;

/** `rig` worn as `from`'s (the Skeleton node's id), or the wire cut when
 *  `rig` is null. `out.edit` is false when nothing changes (the same rig
 *  worn again). */
bool RunWear(const MeshData& mesh, std::shared_ptr<const Rig> rig, const std::string& from, OpOutcome& out, std::string& error);

/** The Skeleton node takes a body's rig (joints, clips, controls) as its
 *  own: an empty skeleton first wired to a body rigged elsewhere. */
bool RunAdoptRig(const MeshData& mesh, std::shared_ptr<const Rig> rig, OpOutcome& out, std::string& error);

/** A Skeleton node's joints fitted to a body built from dials (a Creature
 *  part, docs/design/3d-body-parts.md), after each build: a joint the body
 *  names takes the body's rest place and frame, any other moves with its
 *  parent. Ids, the kept pose, clips and controls stay, so the pose still
 *  bends the same joints. `moved`: the joints that moved; 0 and no
 *  replacement when none did. */
// A joint the body names keeps a move or turn made by hand since the last
// fit (Joint::fitted): it lands on the body's place plus that move, its
// orient that turn on the body's.
bool RunFitRig(const MeshData& mesh, const Rig& body, OpOutcome& out, size_t& moved, std::string& error);

bool RunBindOp(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error);

} // namespace magerie::mesh
