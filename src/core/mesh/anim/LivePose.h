#pragma once

// The live pose: each Skeleton node's pose as its editor has it now (a
// native live pose per skeleton that every view of a wearer skins with: the
// rig and animation design, section 8). The Skeleton editor's Animate view
// writes it (IK, a drag, the keys at the playhead, playback); every view of
// a body wearing that skeleton reads it
// and skins with it (the 3D editor, the board preview, the Scene).
//
// Not saved, not undone: the editor's state, kept while the app runs.
// Held for the Rig it was set for: a rig edit makes a new Rig, so a pose
// set before it is never skinned onto a changed skeleton.
//
// Main thread only.

#include <cstdint>
#include <memory>
#include <string>
#include <vector>

namespace magerie::mesh { struct Rig; }

namespace magerie::mesh::anim {

struct LivePose {
    /** The rig the pose was set for; a wearer skins with it only while it
     *  wears this same Rig. */
    std::shared_ptr<const Rig> rig;
    /** Each joint's world matrix, PoseLayers' shape: 16 doubles a joint,
     *  column-major, in the rig's joint order. */
    std::vector<double> world;
    /** New on each Set (NewPoseVersion). */
    uint64_t version = 0;
};

/** Sets `skeletonNodeId`'s pose. False (nothing kept) when `rig` is null or
 *  `world` is not 16 doubles a joint of it. */
bool SetLivePose(const std::string& skeletonNodeId, std::shared_ptr<const Rig> rig, std::vector<double> world);

/** Back to rest: no pose for the skeleton. */
void ClearLivePose(const std::string& skeletonNodeId);

/** The skeleton's pose, nullptr when none is set. Valid until the next Set
 *  or Clear. */
const LivePose* FindLivePose(const std::string& skeletonNodeId);

/** Rises on every Set and Clear, of any skeleton: a view compares it before
 *  it looks a pose up. */
uint64_t LivePoseEpoch();

/** A pose version no pose has had: live poses and kept ones (Pose.h) share
 *  the count, so a reader that keeps the version it drew never mistakes
 *  one pose for another. */
uint64_t NewPoseVersion();

} // namespace magerie::mesh::anim
