#pragma once

// The weight brush's rule (docs/design/3d-weight-brush.md sections 2 and 3):
// one joint's share of a vertex set, the others scaled to fill the rest; a
// dab of the brush over the mesh; and the paintWeights op a stroke lands as.

#include "mesh/MeshData.h"
#include "mesh/MeshOps.h"

#include <cstdint>
#include <string>
#include <vector>

namespace magerie::mesh {

enum class WeightBrush : uint8_t { Add, Subtract, Replace, Smooth };

/** Joint `joint`'s (an index into the rig) share of vertex `vert`, 0 to 1. */
float JointShare(const MeshData& mesh, int32_t vert, uint16_t joint);

/** Sets joint `joint`'s share of vertex `vert` to `share` (clamped 0 to 1),
 *  the vertex's other joints scaled to fill the rest. With no other joint
 *  and a share below 1, the rest goes to the joint's parent (`parent`, -1
 *  for none: the joint keeps it all). Four joints at most: a fifth takes the
 *  smallest's place. */
void SetJointShare(MeshData& mesh, int32_t vert, uint16_t joint, int32_t parent, float share);

/** One dab: a sphere of `radius` around `centre` (the mesh's space), soft at
 *  its rim. `strength` 0 to 1; `value` is Replace's target share. */
struct WeightDab {
    double centre[3] = {0, 0, 0};
    double radius = 0.05;
    WeightBrush mode = WeightBrush::Add;
    float strength = 0.5f;
    float value = 1.0f;
    uint16_t joint = 0;
};

/** Paints `dab` on `mesh` (which has a rig with that joint), positions read
 *  from `shape` (the mesh itself, or the same mesh posed: same vertex
 *  order). Only shown, unlocked vertices change. Appends each vertex it
 *  changed to `changed` (indices, unsorted, maybe repeated). */
void PaintWeightDab(MeshData& mesh, const MeshData& shape, const WeightDab& dab, std::vector<int32_t>& changed);

/** { op: "paintWeights", joint: id or name, verts: [ids], values: number
 *  or [a number each] }: each vertex's share of the joint set (the rule
 *  above), one undo step. A stroke lands with weights: [[[joint index,
 *  weight], ..] each] in place of values (each vertex whole, as the stroke
 *  left it) and twin: the mirrored joint's id when Symmetry painted it too;
 *  joint and twin name the step. */
bool RunPaintWeights(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error);

} // namespace magerie::mesh
