#pragma once

// The .mmesh layer kinds: the one list of their numbers, which MeshFormat.cpp
// and every branch that adds a layer read. A new layer takes the next number
// here, in the same commit as its first use, so two branches that each take
// one meet in a merge conflict on the list's last line or in the check below,
// never in a file. A number is never given to another layer, even once its
// own is gone: old files still carry it. What each layer holds is beside its
// writer in MeshFormat.cpp.
//
// Reserved: taken by a branch not on main yet, or planned and not written.
// A file that holds a number this build does not know is read past.

#include <cstddef>
#include <cstdint>

namespace magerie::mesh::layer {

constexpr uint8_t CornerUV = 1;
constexpr uint8_t VertexWeights = 2;
constexpr uint8_t VertexFloat = 3;
constexpr uint8_t Skeleton = 4;
constexpr uint8_t Clip = 5;
constexpr uint8_t RigControls = 6;
constexpr uint8_t Parts = 7;
constexpr uint8_t Slots = 8;
constexpr uint8_t CornerNormal = 9;
constexpr uint8_t CornerColour = 10;
constexpr uint8_t JointBind = 11;     // reserved: joint binds (docs/design/3d-rest-vs-bind.md)
constexpr uint8_t Worn = 12;
constexpr uint8_t Keyed = 13;
constexpr uint8_t Pose = 14;
constexpr uint8_t ControlPose = 15;
constexpr uint8_t BodyFit = 16;       // reserved: the body fit (the Windows sessions' creature branches)
constexpr uint8_t JointMotion = 17;
constexpr uint8_t PartFrame = 18;
constexpr uint8_t BendJoints = 19;
constexpr uint8_t Fed = 20;
constexpr uint8_t Sockets = 21;
constexpr uint8_t Hold = 22;
constexpr uint8_t ClipEdit = 23;
constexpr uint8_t CornerGlowUV = 24;

/** Every number above, in order. The next free one is its count plus 1. */
constexpr uint8_t kAll[] = {
    CornerUV, VertexWeights, VertexFloat, Skeleton, Clip, RigControls, Parts, Slots, CornerNormal, CornerColour,
    JointBind, Worn, Keyed, Pose, ControlPose, BodyFit, JointMotion, PartFrame, BendJoints, Fed, Sockets, Hold, ClipEdit,
    CornerGlowUV,
};

constexpr bool EachOnceInOrder() {
    for (size_t i = 0; i < sizeof(kAll); ++i)
        if (kAll[i] != i + 1) return false;
    return true;
}
static_assert(EachOnceInOrder(), "two .mmesh layers share a number, or one is skipped: take the next free number in MeshLayers.h");

} // namespace magerie::mesh::layer
