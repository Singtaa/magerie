#pragma once

// The kept pose (docs/design/3d-rig-controls.md, posing stages 1 and 2):
// each joint's turn and move from rest (Rig::pose) and the controls' own
// values (Rig::controlPose: IK, poles, foot roll, hand
// curl), kept with the skeleton, saved, one undo step a change. What every
// view of a body wearing the skeleton shows when no clip plays, unless the
// Skeleton editor has a live pose set over it while a drag runs
// (LivePose.h).

//   { "op": "pose", "set": [{ "joint": id | name, "turn"?: [x, y, z, w], "move"?: [x, y, z] },
//                           { "control": name, "move"?, "turn"?, "roll"?, "rock"?, "toeTap"?,
//                             "curl"?, "spread"?, "ik"?: true | false }, ..] }
//   { "op": "pose", "reset": [joint | control, ..] }   back to rest
//   { "op": "pose", "reset": true }                    Back to Rest Pose
//   { "op": "pose", "ikfk": { "control": name, "to": "ik" | "fk" } }
//   any of them with "controls": a template's spec (mesh/controls)
//   { "op": "hold", "set": [{ "joint": id | name, "turn": [x, y, z, w], "place"?: [x, y, z] }, ..] }
//   { "op": "hold", "clear": [joint, ..] | true }     let go
//
// A turn is relative to the joint's parent, as a clip's key; a move is
// added to the joint's rest offset, in its parent's frame. A control's
// values are its own (MeshRig.h ControlValue). A set entry leaves what it
// does not name as it was; a joint or control back at rest keeps no
// entry. ikfk switches a limb and snaps the other side to where the limb
// is now, so nothing moves: to IK, the hand or foot control and the pole go
// where the FK limb is; to FK, the chain's joints take the solved turns.
// An op carrying `controls` (a template's spec) stores them with the rig
// when it has none, or adds the spec's limb controls to a stored FK-only
// list, so every view solves the same limbs. Refused on a body that wears a Skeleton node: its pose is
// the Skeleton node's. Main thread only (ShowPose's store).

// The hold pose (Rig::hold, MeshRig.h ApplyHold) is not the kept pose: its
// joints keep their turns over every clip too, so a hand holding a weapon
// stays closed on it while a clip opens it. A set entry replaces the joint's
// held turn, and its place from its parent when given (an imported rig's
// clips may key finger translations). clear lets go of the joints it names,
// or all. One undo step; refused on a body that wears a Skeleton node.

#include "mesh/anim/LivePose.h"
#include "mesh/controls/Controls.h"
#include "mesh/MeshRig.h"

#include <array>
#include <memory>
#include <string>
#include <vector>

namespace magerie::json { class Value; }

namespace magerie::mesh {
class MeshData;
struct OpOutcome;
}

namespace magerie::mesh::anim {

/** What a `set` list named: the joints by id and the controls by name, in
 *  the order first named, and every name for the step's label. */
struct SetNamed {
    std::vector<uint32_t> joints;
    std::vector<std::string> controls;
    std::vector<std::string> names;
};

/** The pose op's `set` entries ({ joint | control, turn?, move?, roll?, ..
 *  ik? }) put over `pose` and `values`; what an entry leaves out stays as
 *  it was, and an entry naming no field still names its target (the key op
 *  keys it as it is). `opName` begins each error ("pose: no joint .."). */
bool ApplySet(const Rig& rig, const std::vector<controls::Control>& list, const json::Value& set, const char* opName, std::vector<JointPose>& pose,
              std::vector<ControlValue>& values, SetNamed& named, std::string& error);

/** The IK/FK switch with its snap (the pose op's ikfk) on `pose` and
 *  `values`: to IK the square and pole go where the FK limb is, to FK the
 *  chain's joints take the solved turns, so nothing moves. Nothing when the
 *  limb is in that mode already or its chain is broken. What changed goes
 *  into `named` (null: not asked). */
void SnapIkFk(const Rig& rig, const std::vector<controls::Control>& list, const controls::Control& c, bool toIk, std::vector<JointPose>& pose,
              std::vector<ControlValue>& values, SetNamed* named);

bool IsPoseOp(const std::string& name);
bool RunPoseOp(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error);

/** Each joint's place (3) and turn (4) relative to its parent with `pose`
 *  over the rest: SampleLocal's shape, before twists. FK only. */
void PoseLocal(const Rig& rig, const std::vector<JointPose>& pose, std::vector<double>& places, std::vector<double>& turns);

/** PoseLocal with the hold over it (MeshRig.h ApplyHold): the pose a view
 *  draws before the controls solve, what an ik or pole control's space
 *  (SpaceOf, ControlWorld) is read from. */
void HeldLocal(const Rig& rig, const std::vector<JointPose>& pose, std::vector<double>& places, std::vector<double>& turns);

/** The controls' own values over a pose in SampleLocal's shape: each
 *  hand's curl and spread, then the limbs in IK (a foot rolled first),
 *  solved by SolveLimbs. `flip`: an ik control to take as in the other
 *  mode than its value says ("" none), for the snap. */
void SolveControls(const Rig& rig, const std::vector<controls::Control>& list, const std::vector<ControlValue>& values, std::vector<double>& places,
                   std::vector<double>& turns, const std::string& flip = "");

/** The joints the controls in IK set (each limb's three, a foot's toe),
 *  a flag a joint; `flip` as for SolveControls. */
std::vector<char> SolvedJoints(const Rig& rig, const std::vector<controls::Control>& list, const std::vector<ControlValue>& values, const std::string& flip = "");

/** The controls solved over the held pose, the hold not yet laid over
 *  what they set: PoseLocal, the hold on every joint but SolvedJoints (a
 *  held shoulder still carries the arm), SolveControls. So an IK limb
 *  solves from its unheld joints, and the IK-to-FK snap keys the unheld
 *  IK: let go, and the limb is as it was before the hold. */
void SolvedLocal(const Rig& rig, const std::vector<controls::Control>& list, const std::vector<JointPose>& pose, const std::vector<ControlValue>& values,
                 std::vector<double>& places, std::vector<double>& turns, const std::string& flip = "");

/** The local pose every view and edit reads (twists still to add):
 *  SolvedLocal, then the hold over all of it, so a held joint wins over
 *  curl, spread and IK. A keyed clip's bake (BakeKeyed) solves without it,
 *  as an export leaves the hold out; its playback holds again. */
void PosedLocal(const Rig& rig, const std::vector<controls::Control>& list, const std::vector<JointPose>& pose, const std::vector<ControlValue>& values,
                std::vector<double>& places, std::vector<double>& turns, const std::string& flip = "");

/** The one pose function: PosedLocal, the twists, WorldFromLocal. World
 *  matrices, 16 a joint (PoseLayers' shape). */
void PoseWorld(const Rig& rig, const std::vector<controls::Control>& list, const std::vector<JointPose>& pose, const std::vector<ControlValue>& values,
               std::vector<double>& world);

/** The controls the kept pose is solved with: the rig's stored ones (none
 *  stored: FK only, nothing to solve). */
std::vector<controls::Control> KeptControls(const Rig& rig);

/** The kept pose's world: PoseWorld with KeptControls. */
void KeptWorld(const Rig& rig, std::vector<double>& world);

/** `control`'s entry in `values`, null when it is at rest. */
const ControlValue* ValueOf(const std::vector<ControlValue>& values, const std::string& control);

/** Whether an ik control's limb is in IK under `values`. */
bool InIk(const controls::Control& ik, const std::vector<ControlValue>& values);

/** Where an ik or pole control is under a pose in SampleLocal's shape
 *  (after SolveControls): a column-major world matrix, an ik control's at
 *  its target with its turn, a pole's at its point. False for another kind
 *  or a broken chain. */
bool ControlWorld(const Rig& rig, const std::vector<controls::Control>& list, const controls::Control& c, const std::vector<ControlValue>& values,
                  const std::vector<double>& places, const std::vector<double>& turns, double out[16]);

/** A pole's place at rest: in the rest chain's bend plane, half the chain's
 *  length from the middle joint (a straight chain: along poleDir). */
std::array<double, 3> RestPole(const Rig& rig, const controls::Control& c);

/** The frame an ik or pole control's values are in: the skeleton root over
 *  the chain (its world turn and place under the pose, and its rest place),
 *  so the character's root carries its hands and feet. */
struct ControlSpace {
    std::array<double, 4> turn{0, 0, 0, 1};
    std::array<double, 3> at{0, 0, 0}, rest{0, 0, 0};
};
ControlSpace SpaceOf(const Rig& rig, const controls::Control& c, const std::vector<double>& places, const std::vector<double>& turns);

/** What a view of a body wearing `rig` (its SharedRig) from Skeleton node
 *  `skeletonNodeId` ("" for none) shows when no clip plays: the live pose
 *  set for that node and this rig, else the rig's kept pose and its hold
 *  (KeptWorld; either alone too), else nullptr
 *  (the rest). A kept pose's `rig` is null and its version unique, like a
 *  live pose's, so a reader that compares versions reskins when it moves.
 *  A live one is valid until the next SetLivePose or ClearLivePose, a kept
 *  one while its rig lives. */
const LivePose* ShowPose(const std::string& skeletonNodeId, const std::shared_ptr<const Rig>& rig);

} // namespace magerie::mesh::anim
