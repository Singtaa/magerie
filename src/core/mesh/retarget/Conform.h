#pragma once

// The mesh side of retarget (Retarget.h): one op that puts a body on a
// template's skeleton, and a pose check that reads a rigged body's weights
// by number.
//
//   { "op": "conformSkeleton",
//     "template": { "joints": [{ name, parent?, at, aim?, up?, twist?, group? }], "orient"?: { primary, secondary, up },
//                   "rotateOrder"? },
//     "map": { "prefix"?: "", "joints": { "<template joint>": "<body joint>"
//              | { "at": "<body joint>", "weights"?: "<body joint>" | null }
//              | { "between": ["<a>", "<b>"], "t"?: 0.5, "weights"?: "<body joint>" | null }
//              | { "weights": "<body joint>" }  (placed by the template's proportions)
//              | null },
//              "keep"?: ["<body joint>" | "<pattern with *>" | { "under": "<body joint>" }] },
//     "symmetric"?: true }
//
// The template is a skeleton template file as it is (assets/skeleton-
// templates): the centre and left joints, each left joint mirrored to .R.
// The map is a map file's `joints`: a right joint with no entry takes its
// left twin's, each body name's side swapped. One undo step: the body's own
// skeleton and its rig controls go; the template's joints, placed and
// oriented, come with the weights moved across, and the clips with them
// where joints map one to one. The answer's "conform" member reports the
// fit, the transfer and the clips.

#include <array>
#include <cstdint>
#include <memory>
#include <string>
#include <utility>
#include <vector>
#include "mesh/retarget/Retarget.h"

namespace magerie::json { class Value; }

namespace magerie::mesh {

class MeshData;
struct Rig;
struct OpOutcome;

bool IsConformOp(const std::string& name);

/** Resolve a conform map against a rig, with the same prefix, mirror and
 *  interpolation rules as the body conform. Lists are in template order. */
bool ReadConformMap(const json::Value& templ, const json::Value& map, const Rig& rig,
                    std::vector<std::string>& names, std::vector<retarget::TemplateJoint>& joints,
                    std::vector<retarget::MapEntry>& entries, std::vector<std::string>& missing, std::string& error);

/** The skeletonTemplate op's frames (MeshJoints.cpp): the template in `op`
 *  read as conformSkeleton reads it, with `mirror` as the op has it, and
 *  each joint's frame at `places` (its joints in the op's order). `orients`
 *  stays empty for a template that gives no frame data (every joint then
 *  keeps the identity); `orders` is each joint's turn order; `twists`, each
 *  joint's twist driver (an index, -1 for none) and share. */
bool TemplateFrames(const json::Value& op, bool mirror, const std::vector<std::array<double, 3>>& places,
                    std::vector<std::array<double, 4>>& orients, std::vector<uint8_t>& orders, std::string& error,
                    std::vector<std::pair<int32_t, double>>* twists = nullptr);
bool RunConformOp(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error);

/** The body posed in each of `poses` ([{ name, turns: { joint: [x, y, z]
 *  degrees about its orient's axes }, mirror?: true }]), measured: the rest's
 *  weight faults and each pose's, as JSON (PoseCheck.cpp). `options` (may be
 *  null): { hidden?: count hidden parts too, floor?: how far past its line
 *  a fault must be, before?: { map: { template joint: body joint } } } with
 *  `before` the body as it was before the conform, posed through the map so
 *  each pose says which faults the conform added. Empty with `error` for a
 *  mesh with no weights or a bad pose. */
std::string PoseCheckJson(const MeshData& mesh, const json::Value& poses, const json::Value* options, const MeshData* before, std::string& error);

/** The body in one stock pose, to show: a copy of the mesh with each vertex
 *  where the pose puts it (no rig change, nothing kept), and in
 *  `faultsJson` the pose's counts as PoseCheckJson gives them plus
 *  `faults`, `vertices` (how many are at fault), `marks` (their posed
 *  places, x y z each; compared, only the ones the conform added) and
 *  `kept` (compared: the ones the body had already). Null with `error` as
 *  PoseCheckJson. */
std::shared_ptr<MeshData> PosePreview(const MeshData& mesh, const json::Value& pose, const json::Value* options, const MeshData* before,
                                      std::string& faultsJson, std::string& error);

} // namespace magerie::mesh
