#pragma once

// Keyed clips (docs/design/3d-animation.md sections 2 and 7; 3D order,
// item 3: "drag a limb in the Animate view, keys on the
// timeline"): a clip on the skeleton made of sparse keys on its joints and
// controls, each key the whole of its joint's or control's value (the kept
// pose's shapes, MeshRig.h JointPose and ControlValue) at a frame. Between
// two keys a value moves by the earlier key's ease (Linear, Smooth, Hold);
// before the first key it holds the first, after the last the last. A
// joint or control with no keys in the clip is at rest there.

// The ops:
//   { "op": "newClip", "name"?, "frames"?, "fps"?, "loop"? }
//       a keyed clip with the kept pose keyed at frame 0 on every joint and
//       every control but the FK ones (their joints carry them), so every
//       later change in it keys at the playhead (THE RULE never meets an
//       unkeyed control in a new clip). Named clip1, clip2, .. when no name
//       is given; 61 frames at 30 a second by default.
//   { "op": "key", "clip", "at", "set": [{ joint | control, ..fields }, ..], "ease"? }
//       a key at frame `at` on each entry's joint or control: the clip's
//       value there with the entry's fields over it (the pose op's entry
//       shape, anim/Pose.h); an entry with no fields keys the value as it is.
//       A key already at that frame is replaced; its ease kept unless given.
//   { "op": "key", "clip", "at", "remove": [joint | control | { joint | control, "at" }, ..] }
//       an entry's own `at` names its key's frame (then the op's may go).
//   { "op": "key", "clip", "at", "reset": true | [joint | control, ..] }
//       rest keyed at the frame on every keyed joint and control (true) or
//       the ones named; a limb keeps its IK or FK.

// More key ops:
//   { "op": "key", "clip", "move": [{ joint | control, "from", "to" }, ..] }
//       keys retimed; a key landing on another replaces it.
//   { "op": "key", "clip", "ease", "keys": [{ joint | control, "at" }, ..] }
//       each key at its own frame given the ease ("linear", "smooth" or
//       "hold"), its value kept; a key that has it already is no change.
//   { "op": "key", "clip", "at", "ikfk": { "control", "to": "ik" | "fk" } }
//       the limb switched at that frame with the pose op's snap (nothing
//       moves there), keyed on what the snap set.
//   any of them with "controls": a template's spec, as the pose op takes it.
//   { "op": "clipSettings", "clip", "name"?, "frames"?, "fps"?, "loop"? }
//       renamed, its length in frames (keys past the end go), its frame
//       rate (the keys keep their time in seconds: their frames scale).

// Every op is one undo step. The clip of the same name in Rig::clips is the
// keyed clip's bake (BakeKeyed), rebuilt after each op, after a joint edit
// (MeshJoints.cpp WithRemappedRig) and when a file is read; it is what every
// player plays (the 3D editor's transport, the Scene, the board preview) and
// what a .glb export writes, and it is never saved. `{ "op": "clip", "name",
// "remove": true }` removes a keyed clip and its bake. Refused on a body
// that wears a Skeleton node: its clips are the Skeleton node's.

#include "mesh/controls/Controls.h"
#include "mesh/MeshRig.h"

#include <memory>
#include <string>
#include <vector>

namespace magerie::json { class Value; }

namespace magerie::mesh {
class MeshData;
struct OpOutcome;
}

namespace magerie::mesh::anim {

bool IsKeyOp(const std::string& name);
bool RunKeyOp(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error);

/** The clip's pose at `frame` (fractions between frames): an entry for each
 *  keyed joint and control, sorted as Rig::pose and Rig::controlPose; an
 *  unkeyed one has none (rest). */
void KeyedPoseAt(const KeyedClip& clip, double frame, std::vector<JointPose>& pose, std::vector<ControlValue>& values);

/** The clip baked to a key a frame on each joint it moves off rest: each
 *  frame's pose by KeyedPoseAt, then PoseLocal and SolveControls with
 *  `list` (the hold left out, as an export wants), or with `held` as a
 *  view poses it, PosedLocal (Clip::played). Twists are the player's to
 *  add, as for any clip. */
std::shared_ptr<const Clip> BakeKeyed(const Rig& rig, const std::vector<controls::Control>& list, const KeyedClip& clip, bool held = false);

/** Each keyed clip's joint channels kept to the rig's joints (by id), and
 *  each baked into `rig.clips` under its name, in place of an earlier bake
 *  or at the end, with its played bake while the rig holds joints. The
 *  controls solved are the rig's kept ones. */
void RebakeKeyed(Rig& rig);

/** The keyed clips as JSON for magerie.mesh.keyedClips: [{ name, fps,
 *  frames, loop, joints: [{ joint, name, frames, eases }], controls:
 *  [{ control, frames, eases }] }]; eases 0 linear, 1 smooth, 2 hold. */
std::string KeyedClipsJson(const Rig& rig);

} // namespace magerie::mesh::anim
