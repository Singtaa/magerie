#pragma once

// Rigid binding: each submesh (a part) follows one joint whole, as a desk
// lamp's arm or a robot's forearm does. The weights go in the store every
// skin reads (MeshData's VertexWeights): each vertex of the part's faces on
// its joint alone, weight 1. No flag and no second store, so the weight
// brush paints on from there and a smooth Bind replaces it.
//
//   { "op": "bindParts", "parts"?: [{ "part": n, "joint": id | "name" | null }] }
//
// With `parts`, those parts to those joints (a joint by its id, or by its
// name; null: no joint, so the part stays still whatever the rig does).
// Without, every shown, unlocked part with faces to the joint whose
// bone runs furthest inside the part's box: a joint's bone runs from it to
// each child, and a joint with no child continues its parent's bone past
// it by that bone's length (a lamp's head beyond its hinge). A tie goes to
// the joint further down the chain; a part no bone enters takes a joint
// sitting in its box or on its edge (the deepest), and with none it stays
// still (a lamp's floor plate). A hidden or locked part is
// never changed (the edit rule of 3d-material-slots.md): naming one is an
// error. A vertex two parts share takes the joint of the last part bound.
// The other vertices keep their weights; a mesh with none gets the root
// joint for them.
//
// One undo step. Its answer: "bindParts": { "parts": [{ part, name, joint,
// guessed }] }, joint by name (null where the part stays still), guessed
// true where the op chose it.

#include <string>

namespace magerie::json { class Value; }

namespace magerie::mesh {

class MeshData;
struct OpOutcome;

bool RunBindPartsOp(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error);

} // namespace magerie::mesh
