#pragma once

// Scene's insides, shared by its translation units (Scene.cpp, the model,
// the file and the view; SceneTimeline.cpp, the timeline; SceneLights.cpp,
// the scene's light, its effects and its lights). Not for outside scene/:
// the public surface is Scene.h.

#include "scene/Scene.h"
#include "async/DecodedImage.h"
#include "effect/Effect.h"
#include "mesh/MeshDraw.h"
#include "mesh/anim/Animate.h"
#include "scene/SceneView.h"

#include <array>
#include <memory>
#include <string>
#include <unordered_map>
#include <vector>

namespace magerie::scene {

using Affine = std::array<double, 12>;   // 3x4 column-major: three columns, then the translation

inline Affine Identity() { return {1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0}; }

// Whether any of a source's slots gives off a wired light (its glow ids).
inline bool Glowing(const std::vector<std::string>& glows) {
    for (const std::string& id : glows)
        if (!id.empty()) return true;
    return false;
}

struct Scene::Impl {
    std::unordered_map<uint32_t, size_t> byId;        // object id -> index
    std::unordered_map<uint32_t, size_t> sourceById;  // source id -> index
    // World matrices and shown state by object index, made on demand.
    uint64_t worldRevision = 0;
    std::vector<Affine> world;
    std::vector<uint8_t> shown;
    // The GPU view, its renderer, and what it was built from.
    std::unique_ptr<SceneView> view;
    IRenderer* renderer = nullptr;
    uint64_t viewContent = 0, viewRevision = 0;
    std::vector<std::vector<int>> pieces;   // by source index: a slot's SceneView source (-1 none)
    // The view's CPU half made ahead (Prepare), for the content it was made
    // from: the next view build only uploads it, then lets it go.
    struct Prepared {
        uint64_t content = 0;
        std::vector<std::vector<MeshDrawList>> lists;   // by source index, by slot
        std::vector<DecodedImage> pictures;              // by picture
    } prepared;
    uint64_t preparing = 0;   // the content a StartPrepare was taken from (0 none)
    // Posed bodies: by source index, a copy of its mesh to skin into and the
    // lists built from it; poseRevision bumps on each new pose, viewPose is
    // the one the view's surfaces show.
    struct Posed {
        std::shared_ptr<const mesh::MeshData> from;
        std::shared_ptr<mesh::MeshData> mesh;
        std::vector<MeshDrawList> lists;
        std::vector<double> joints;   // each joint's matrix in the pose (16 a joint)
        uint64_t revision = 0;
        uint64_t live = 0;   // the live pose's version it shows (0: a block's pose)
    };
    // The rest pose's joints by source index, for a parent with no block.
    struct Rest {
        std::shared_ptr<const mesh::MeshData> from;
        std::vector<double> joints;
    };
    mutable std::unordered_map<size_t, Rest> rest;
    uint64_t jointRevision = 0, viewJoints = 0;
    std::unordered_map<size_t, Posed> posed;
    uint64_t poseRevision = 0, viewPose = 0;
    bool needPose = false;
    uint64_t liveEpoch = 0;   // LivePoseEpoch() at the last PoseLive (0: pose again)
    std::vector<double> poseWorld;
    std::vector<float> positions;
    // A wired effect's simulation by object id: the particles at a time are
    // the same from any start (effect::Sim), so it only saves steps.
    mutable std::unordered_map<uint32_t, std::unique_ptr<effect::Sim>> sims;
    // A fired wired effect plays its model once: the model it was made
    // from, and that model with no loop, by object id.
    mutable std::unordered_map<uint32_t, std::pair<std::shared_ptr<const effect::EffectModel>, std::shared_ptr<const effect::EffectModel>>> once;
};

// The clip layers a body's blocks give its rig at time t (the block then,
// blending from the one before): their count, 0 when none plays.
size_t LayersAt(const std::vector<ClipBlock>& blocks, uint32_t object, const mesh::Rig& rig, double t, mesh::anim::ClipLayer layers[2]);
// A place by its keys at time t: each keyed field (position, size, turn)
// its value then, the rest as `trs` holds them.
Trs TrsAt(const std::vector<Key>& keys, uint32_t object, const Trs& trs, double t);
// The 3x4 matrix of a place, and b then a (a under b).
Affine FromTrs(const Trs& p);
Affine Then(const Affine& b, const Affine& a);

// The keyed value of an object's field at time t, as ApplyKeys reads it;
// false when the field has no keys.
bool KeyedAt(const std::vector<Key>& keys, uint32_t object, KeyField field, double t, float v[3]);
// A turn in degrees (x y z, applied y, then x, then z) as a quaternion, and back.
void QuatOfDegrees(const float d[3], float q[4]);
void DegreesOfQuat(const float q[4], float d[3]);
// An effect's or a light's numbers are all finite (and a light's reach above 0).
bool FiniteEffect(const Effect& e);
bool FiniteLight(const LightObject& l);

} // namespace magerie::scene
