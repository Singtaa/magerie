#pragma once

// A mesh's rig (docs/design/3d-character-gap.md section 11): a skeleton and
// the clips that move it, as data a script fills and the .glb carries.
//
//   { "op": "skeleton", "joints": [{ "name", "parent"?, "at": [x, y, z] }, ..] }
//   { "op": "clip", "name", "fps"?, "loop"?, "markers"?: { name: seconds },
//     "rotations"?: { joint: [[x, y, z, w], ..] },
//     "translations"?: { joint: [[x, y, z], ..] } }
//   { "op": "clip", "name", "remove": true }
//
// A joint has a stable id (minted by the rig, never reused), a name, a
// parent named before it, and a rest place in the mesh's own space; its rest
// rotation is none. Its orient is the frame the editor rotates, keys and
// mirrors in, a change of basis that never touches a key or a weight
// (docs/design/3d-rigging-plan.md section 3). A clip is frames at a steady
// rate: a rotation a frame for any joint (relative to its parent) and a
// place a frame for any joint (relative to its parent's rest frame, in place
// of its own rest offset). The vertices' weights (MeshData.h) name joints by
// their index here.
//
// The mesh holds its rig through one shared pointer and a rig its clips
// through one each, so an edit that leaves the rig alone copies neither.

#include <array>
#include <cstdint>
#include <memory>
#include <string>
#include <utility>
#include <vector>

namespace magerie::json { class Value; }

namespace magerie::mesh {

class MeshData;
struct OpOutcome;

// The order Euler angles turn in, for a joint's authored rotations.
enum class RotateOrder : uint8_t { XYZ, YZX, ZXY, XZY, YXZ, ZYX };
constexpr uint8_t kRotateOrders = 6;

// How a joint may turn, set on its card in the Skeleton editor (the
// jointMotion op; docs/design/3d-skeleton-mesh-ports.md section 11). A ball
// turns about any axis, each of its X, Y and Z channels held within min to
// max degrees; a hinge turns about one axis only, within min to max of that
// channel. The channels are its local turn seen in its orient frame, read in
// its rotate order, as the solver's JointLimits. The default, a ball from
// -180 to 180, holds nothing. Posing (the pose op, the kept pose, a keyed
// clip's bake) and the IK solver hold a turn within it; rest stays rest.
enum class MotionKind : uint8_t { Ball = 0, Hinge = 1 };
struct JointMotion {
    MotionKind kind = MotionKind::Ball;
    uint8_t axis = 0;  // a hinge's: 0 X, 1 Y, 2 Z
    float min[3] = {-180, -180, -180};
    float max[3] = {180, 180, 180};
    bool Holds() const {
        if (kind == MotionKind::Hinge) return true;
        for (int k = 0; k < 3; ++k) if (min[k] > -180 || max[k] < 180) return true;
        return false;
    }
};

struct Joint {
    uint32_t id = 0;          // stable: weights and tracks are remapped by it; 0 until the rig mints one
    std::string name;
    int32_t parent = -1;      // an earlier joint's index, -1 for a root
    float at[3] = {0, 0, 0};  // the rest place, in the mesh's space
    float orient[4] = {0, 0, 0, 1};  // x, y, z, w: the editing frame
    RotateOrder rotateOrder = RotateOrder::XYZ;
    // A twist joint: it adds `twistShare` of joint `twistFrom`'s turn about
    // its own bone (from its parent's place to its own) to its turn, so a
    // clip keyed on the limb turns it too. 0: none.
    uint32_t twistFrom = 0;
    float twistShare = 0;
    JointMotion motion;
    // A bend joint: the share is of the driver's whole turn, not its twist
    // (an elbow's or knee's helper, under the driver's parent, holding the
    // crease's ring at half the bend).
    bool bend = false;
    // A joint a built body names (MeshWear.h RunFitRig): where the last fit
    // put it and its orient then. A move or turn by hand since is the
    // difference, which the next fit keeps. Not fitted: the fit takes the
    // body's place and orient outright.
    bool fitted = false;
    float fitAt[3] = {0, 0, 0};
    float fitOrient[4] = {0, 0, 0, 1};
};

struct Track {
    int32_t joint = 0;
    std::vector<float> keys;  // a rotation: 4 a frame (x, y, z, w); a place: 3
};

// A joint off rest in the rig's kept pose (anim/Pose.h, the pose op): its
// turn relative to its parent (x, y, z, w, as a clip's key) and a move added
// to its rest offset, in its parent's frame. Zero is rest: a joint at rest
// keeps no entry.
// A joint the hold pose (Rig::hold) keeps: its id, its turn from its parent
// (x, y, z, w, as a clip's key) and, when placed, its place from its parent
// (as a clip's translation key; an imported rig's clips may key a finger's).
// A held place's bound, each coordinate (the op's and the reader's): past a
// float's range a place would save as infinity.
constexpr double kHoldPlaceMax = 1e6;

struct HeldJoint {
    uint32_t joint = 0;
    float turn[4] = {0, 0, 0, 1};
    bool placed = false;
    float place[3] = {0, 0, 0};
};

struct JointPose {
    uint32_t joint = 0;   // the joint's id
    float turn[4] = {0, 0, 0, 1};
    float move[3] = {0, 0, 0};
};

// A control's own values in the kept pose (anim/Pose.h, mesh/controls):
// an ik control's move and turn from its rest (the limb's end at rest, in
// the skeleton root's frame), a pole's move, a foot's roll, rock and toe
// tap (degrees), a hand's curl and spread (0 to 1 of the template's full
// curl), and whether the limb is in IK. By the control's name; zero is
// rest, and a control at rest keeps no entry.
struct ControlValue {
    std::string control;
    float move[3] = {0, 0, 0};
    float turn[4] = {0, 0, 0, 1};
    float roll = 0, rock = 0, toeTap = 0, curl = 0, spread = 0;
    int8_t ik = -1;   // -1: the control's own default; 0 FK; 1 IK
};

struct ClipEdit;

struct Clip {
    std::string name;
    float fps = 30;
    uint32_t frames = 0;
    bool loop = false;
    std::vector<std::pair<std::string, float>> markers;  // sorted by name; seconds
    std::vector<Track> rotations, translations;          // sorted by joint
    // A keyed clip's bake while the rig holds joints: each frame solved as a
    // view poses it (anim::PosedLocal, the hold in), what playback samples
    // (PoseMatrices, SampleLocal). Null otherwise. The clip's own tracks
    // stay unheld for an export and a retarget's checks; never saved.
    std::shared_ptr<const Clip> played;
    // An edited clip (anim/ClipEdit.h: Retime and Layers): `source` is the
    // clip as it came (imported, retargeted or a keyed clip's bake), never
    // changed by an edit, and this clip's tracks are `source` with `edit`
    // applied, made again whenever either changes. Both null for a clip with
    // no edits. A save writes `source` and the edit; an export, every player
    // and a retarget read this clip's own tracks.
    std::shared_ptr<const Clip> source;
    std::shared_ptr<const ClipEdit> edit;
    double Length() const { return frames > 1 ? (frames - 1) / static_cast<double>(fps) : 0; }
};

// A keyed clip (anim/Keys.h; docs/design/3d-animation.md sections 2
// and 4): sparse keys on joints and controls, a key holding the
// whole of its joint's or control's value (the kept pose's shapes) at a
// frame, with the ease toward the next key. Saved (.mmesh layer 13); the
// clip of the same name in Rig::clips is its bake, rebuilt from the keys
// and never saved. A joint or control with no keys is at rest in the clip.
enum class Ease : uint8_t { Linear = 0, Smooth = 1, Hold = 2 };
constexpr uint8_t kEases = 3;

struct JointKey {
    float frame = 0;
    JointPose value;   // value.joint is the channel's joint
    Ease ease = Ease::Smooth;
};

struct ControlKey {
    float frame = 0;
    ControlValue value;   // value.control is the channel's control
    Ease ease = Ease::Smooth;
};

struct KeyedClip {
    std::string name;
    float fps = 30;
    uint32_t frames = 61;   // as Clip::frames: 0 to frames - 1
    bool loop = false;
    struct JointChannel {
        uint32_t joint = 0;            // the joint's id
        std::vector<JointKey> keys;    // by frame, one a frame
    };
    struct ControlChannel {
        std::string control;
        std::vector<ControlKey> keys;
    };
    std::vector<JointChannel> joints;      // by joint id
    std::vector<ControlChannel> controls;  // by control name
};

// A clip's edits (anim/ClipEdit.h), kept beside the clip they edit and
// saved with it (.mmesh layer 23). Neither changes the clip's own keys.
//
// Retime: pins, each a moment of the source clip (`from`, seconds) placed at
// a new time of the played clip (`to`, seconds). The played clip's time runs
// through (0, 0), each pin, and on to the source's end at the source's own
// speed, smoothly between them (monotone, so it never runs backwards); two
// pins on one moment hold that pose for the time between them.
struct RetimePin {
    float from = 0;
    float to = 0;
};

// A layer: pose changes keyed over the clip, each key a joint's turn (x, y,
// z, w, after the clip's own turn, in the joint's frame) and move (added to
// its place, in its parent's frame) at a frame of the source clip, eased as
// a keyed clip's keys are. `keys` holds them in a keyed clip's shape (joint
// channels only; its fps is the source's when they were keyed). Weight 0 to
// 1 scales every change; a muted layer changes nothing.
struct EditLayer {
    std::string name;
    float weight = 1;
    bool muted = false;
    KeyedClip keys;
};

struct ClipEdit {
    std::vector<RetimePin> pins;    // by `to`, rising
    std::vector<EditLayer> layers;  // applied in order, the first over the clip
    bool Empty() const { return pins.empty() && layers.empty(); }
};

struct Rig {
    std::vector<Joint> joints;
    std::vector<std::shared_ptr<const Clip>> clips;  // in the order they were made
    // The keyed clips (anim/Keys.h), each baked into `clips` under its name.
    std::vector<std::shared_ptr<const KeyedClip>> keyed;
    uint32_t nextJointId = 1;
    // Rig controls and the skeleton's settings (docs/design/3d-rig-controls.md):
    // kept, saved, copied and undone with the rig, read by
    // nothing here and left out of every export.
    std::string controls, settings;
    // The kept pose (anim/Pose.h): the joints off rest, sorted by id. What
    // every view of a wearer shows when no clip plays; saved with the
    // skeleton (not with a body that wears it), left out of every export.
    std::vector<JointPose> pose;
    // The kept pose's control values, sorted by control name.
    std::vector<ControlValue> controlPose;
    // The hold pose (the hold op): joints kept at their own turns over every
    // clip, blend and pose, so a hand that holds something stays closed on it
    // while a clip opens it. Sorted by id; ApplyHold puts it in. Saved with
    // the skeleton, left out of every export (a game holds at run time).
    std::vector<HeldJoint> hold;
    // The file's armature: the node over the skin's root joints (a .glb's
    // "Armature"), its name and rest place, written back as their parent.
    // name "" for none.
    struct Armature {
        std::string name;
        float t[3] = {0, 0, 0};
        float r[4] = {0, 0, 0, 1};
        float s[3] = {1, 1, 1};
    } armature;
    int32_t JointIndex(const std::string& name) const;
    int32_t IndexOfJoint(uint32_t id) const;
    const Clip* FindClip(const std::string& name) const;
    const KeyedClip* FindKeyed(const std::string& name) const;
    // Gives every joint with id 0 the next id, in list order.
    void AssignMissingIds();
    // Drops the kept pose's and the hold's entries for joints the rig lacks.
    void PrunePose();
};

enum class Side : uint8_t { Centre, Left, Right };

/** A joint name's side by the one rule (MeshSides.h MirrorName): hand.L,
 *  upper_arm_r, L_Eye, EXP_L1_Brow, ThighL, LeftArm. Never stored: mirror,
 *  the conform and the editor's tint read it. */
Side SideOf(const std::string& name);

/** The name with its side swapped in the same style ("arm.L" -> "arm.R"),
 *  or empty for a centre name. */
std::string TwinName(const std::string& name);

/** The name with `side` added as a ".L" / ".R" suffix (its own side
 *  replaced when it has one). */
std::string WithSide(const std::string& name, Side side);

/** True when `name` is one of the rig ops. */
bool IsRigOp(const std::string& name);

bool RunRigOp(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error);

/** The joint edits (MeshJoints.cpp): addJoint, moveJoints, renameJoint,
 *  parentJoint, removeJoints, skeletonTemplate, controls. */
bool IsJointOp(const std::string& name);
bool RunJointOp(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error);

/** The mesh with `rig` in place of its own, every weight and track moved to
 *  the new rig's joints by id: a joint that is gone hands its weight to its
 *  nearest ancestor still there (none: the weight goes), and its tracks go.
 *  `rig` must keep a parent before each child. */
std::shared_ptr<MeshData> WithRemappedRig(const MeshData& mesh, std::shared_ptr<Rig> rig, const Rig& old);

/** The rig as JSON members for info(): `"skeleton":[..],"clips":[..]`, or
 *  nothing for a mesh with no rig. Starts with a comma when not empty. */
std::string RigInfoJson(const MeshData& mesh);

/** Each joint's world matrix (column-major, 16 doubles a joint) at `time`
 *  seconds of `clip`, or at rest when `clip` is null. Between frames
 *  rotations turn the short way and places move in a line; past the end a
 *  loop wraps and any other clip holds its last frame. The hold over it
 *  (ApplyHold) unless `held` is false: a retarget's checks measure the
 *  body's own pose. */
std::vector<double> PoseMatrices(const Rig& rig, const Clip* clip, double time, bool held = true);

/** Each joint's place (3 a joint) and turn (4, x y z w) relative to its
 *  parent at `time` seconds of `clip` (rest when null), sampled as
 *  PoseMatrices samples, before any twist is added: what a blend of several
 *  clips mixes (src/core/mesh/anim/Animate.h). */
void SampleLocal(const Rig& rig, const Clip* clip, double time, std::vector<double>& places, std::vector<double>& turns, bool endOfBlock = false);

/** The same from `clip`'s own tracks, never its played bake (Clip::played):
 *  what an edit's bake and an export read. */
void SampleOwn(const Rig& rig, const Clip& clip, double time, std::vector<double>& places, std::vector<double>& turns, bool endOfBlock = false);

/** World matrices (16 a joint) from local places and turns, parents first,
 *  into `out`: PoseMatrices' last step. Twists are the caller's to add. */
void WorldFromLocal(const Rig& rig, const std::vector<double>& places, const std::vector<double>& turns, std::vector<double>& out);

/** The same at frame `frame` of `clip` exactly (the last frame past the end). */
std::vector<double> PoseFrame(const Rig& rig, const Clip* clip, uint32_t frame);

/** The turn a twist or bend joint adds first, from its driver's turn
 *  `driver` (x, y, z, w, relative to its parent): a twist joint's share of
 *  the driver's turn about its own bone at rest, a bend joint's share of
 *  the whole turn. False for none (not driven, no bone, no turn). */
bool DrivenShare(const Rig& rig, const Joint& joint, const double driver[4], double out[4]);

/** Each twist or bend joint's turn with its share of its driver's added, in place:
 *  `turns` is 4 a joint (x, y, z, w), each relative to its parent, read as
 *  they were before any twist was added. */
void ApplyTwists(const Rig& rig, std::vector<double>& turns);

/** The hold pose (Rig::hold) over `places` (3 a joint) and `turns` (4 a
 *  joint), each from its parent: each held joint takes its own turn, and
 *  its place when it holds one, whatever the clip or pose gave it. Before ApplyTwists, so a held driver's twist joints follow it.
 *  Every pose a view shows goes through it (PoseMatrices, PoseFrame,
 *  anim::PoseLayers, anim::PosedLocal); an export's bake and a retarget's
 *  checks do not. `skip` (a flag a joint, or null): joints left as they
 *  are, the limbs an IK solve is about to set (anim::SolvedLocal). */
void ApplyHold(const Rig& rig, std::vector<double>& places, std::vector<double>& turns, const std::vector<char>* skip = nullptr);

/** The clip with a rotation track for every twist joint whose driver has
 *  one, sampled a frame at a time through ApplyTwists: what an export
 *  writes, since a game reads keys, not twist joints. `clip` itself when
 *  the rig has no twist joint it moves. */
std::shared_ptr<const Clip> WithTwistsBaked(const Rig& rig, const std::shared_ptr<const Clip>& clip);

/** Every vertex's place in that pose, 3 floats each, in the vertices'
 *  order: each weighted joint's move from rest, blended. A vertex with no
 *  weights stays where it is. `held` as PoseMatrices. */
std::vector<float> PosedPositions(const MeshData& mesh, const Clip* clip, double time, bool held = true);

/** A single weighted vertex with the same skinning as PosedPositions. The
 *  caller supplies world matrices for the mesh's rig. */
std::array<double, 3> PosedVertex(const MeshData& mesh, size_t vertex, const std::vector<double>& world);

/** The mesh with every vertex at its place in that pose and all else as it
 *  is: what a picture of the pose draws, so its normals, lines and UVs come
 *  from the same code as the rest pose's. */
MeshData PosedMesh(const MeshData& mesh, const Clip* clip, double time);

} // namespace magerie::mesh
