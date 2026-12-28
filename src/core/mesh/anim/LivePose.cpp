#include "mesh/anim/LivePose.h"

#include "mesh/MeshRig.h"

#include <unordered_map>

namespace magerie::mesh::anim {

namespace {

std::unordered_map<std::string, LivePose>& Poses() {
    static auto* poses = new std::unordered_map<std::string, LivePose>();
    return *poses;
}

uint64_t s_epoch = 1;   // 0 is "never looked" for a reader
uint64_t s_versions = 0;

} // namespace

bool SetLivePose(const std::string& skeletonNodeId, std::shared_ptr<const Rig> rig, std::vector<double> world) {
    if (!rig || skeletonNodeId.empty() || world.size() != rig->joints.size() * 16) return false;
    LivePose& pose = Poses()[skeletonNodeId];
    pose.rig = std::move(rig);
    pose.world = std::move(world);
    pose.version = NewPoseVersion();
    ++s_epoch;
    return true;
}

void ClearLivePose(const std::string& skeletonNodeId) {
    if (Poses().erase(skeletonNodeId) > 0) ++s_epoch;
}

const LivePose* FindLivePose(const std::string& skeletonNodeId) {
    if (skeletonNodeId.empty()) return nullptr;
    auto it = Poses().find(skeletonNodeId);
    return it == Poses().end() ? nullptr : &it->second;
}

uint64_t LivePoseEpoch() {
    return s_epoch;
}

uint64_t NewPoseVersion() {
    return ++s_versions;
}

} // namespace magerie::mesh::anim
