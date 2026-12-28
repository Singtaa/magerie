// Internal to mesh/retarget: the conform's "Match the template's rest pose"
// (gap 5). Conform.cpp calls it on the new skeleton.
#pragma once

#include "mesh/MeshRig.h"
#include "mesh/retarget/Retarget.h"

#include <cstdint>
#include <vector>

namespace magerie::mesh {

/** What a joint is turned to: its bone, from it to `aim`, made to point
 *  along `direction` (the template's rest bone, unit). `aim` -1: not turned
 *  by itself, only carried by its parent. */
struct RestTarget {
    int32_t aim = -1;
    retarget::V3 direction{0, 0, 0};
};

struct RestMatch {
    uint32_t joints = 0;    // joints turned
    double worstTurn = 0;   // the most one turned, degrees
    int32_t worstJoint = -1;
    uint32_t stayed = 0;    // vertices with no weight, left where they were
};

/** Each joint with a target turned, parents first, so its bone points the
 *  template's way: the swing only, the shortest turn, nothing about the
 *  bone's own axis; every joint below follows. `verts` (the skin, hidden
 *  parts too) moves by `weights` (the new skeleton's) as that rest change
 *  skins it; `rig`'s places become the new rest and its frames turn with
 *  their joints. The rig carries no clips: none can follow a blended skin
 *  into a baked rest exactly, so the caller drops them first. */
RestMatch MatchRest(Rig& rig, const std::vector<RestTarget>& targets, const std::vector<retarget::Weights4>& weights, std::vector<retarget::V3>& verts);

} // namespace magerie::mesh
