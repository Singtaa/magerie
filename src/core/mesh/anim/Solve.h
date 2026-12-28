#pragma once

// The rig controls' solvers (docs/design/3d-rig-controls.md section 3): a
// two-bone limb aimed by IK with a pole, and a foot rolled on its heel, ball
// and tip. Headless and pure: the same numbers in give the same pose out, on
// both platforms (only + - * / and sqrt on the happy path; joint limits add
// atan2 and asin). EvaluatePose (anim/Pose.h) calls SolveLimbs on
// every evaluation, after the clips are sampled and blended and before the
// twists and WorldFromLocal, so the editor's draw and the export's bake see
// the one solve.

#include "mesh/MeshRig.h"

#include <array>
#include <cstddef>
#include <cstdint>
#include <vector>

namespace magerie::mesh::anim {

using Vec3 = std::array<double, 3>;
using Quat = std::array<double, 4>;  // x, y, z, w

/** A two-bone chain solved on world places: `a` the root, `b` the middle
 *  (elbow, knee), `c` the end (wrist, ankle). `rootTurn` turns the whole
 *  chain about `a`; `midTurn` then turns the lower bone about the new
 *  middle, both world turns. Bone lengths hold (no stretch). The middle
 *  lands in the plane through `a`, the target and the pole, on the pole's
 *  side. A target out of reach points the straight chain at it; one nearer
 *  than the bones' difference folds the chain toward it. `reached`: the end
 *  is on the target. Each bone keeps its roll about the bend: the turn that
 *  carries the old bend plane onto the new one, so no bone twists for
 *  nothing. */
struct TwoBone {
    Quat rootTurn{0, 0, 0, 1}, midTurn{0, 0, 0, 1};
    Vec3 mid{}, end{};
    bool reached = false;
};
TwoBone SolveTwoBone(const Vec3& a, const Vec3& b, const Vec3& c, const Vec3& target, const Vec3& pole);

/** A joint's turn limits: degrees on its X, Y and Z channels, the channels
 *  of its local turn seen in its orient frame and read in its rotate order
 *  (Joint::orient, Joint::rotateOrder), as the editor shows them. `hinge`
 *  0 to 2: the turn is about that axis only (its swing dropped), within
 *  min to max of its channel; -1 a ball. */
struct JointLimits {
    double min[3] = {-180, -180, -180};
    double max[3] = {180, 180, 180};
    int8_t hinge = -1;
};

/** The joint's motion (Joint::motion) as limits; false when it holds
 *  nothing (a ball from -180 to 180). */
bool LimitsOf(const Joint& joint, JointLimits& out);

/** `local` (x, y, z, w: the joint's turn relative to its parent) held
 *  within `limits`: a ball's channels clamped, a hinge's turn about its
 *  axis alone, clamped. The turn itself when nothing is past a limit. */
Quat Held(const Joint& joint, const JointLimits& limits, const Quat& local);

/** One IK limb for SolveLimbs: joint indices (the root an ancestor of the
 *  middle, the middle of the end), where the end goes in the mesh's space
 *  (PoseMatrices' space), and a point the bend plane passes through. With
 *  `orientEnd`, the end also takes `endTurn` as its world turn (an IK hand
 *  or foot control keeps the hand's turn). Limits: null for none. */
struct IKLimb {
    int32_t root = -1, mid = -1, end = -1;
    double target[3] = {0, 0, 0};
    double pole[3] = {0, 0, 0};
    bool orientEnd = false;
    double endTurn[4] = {0, 0, 0, 1};
    const JointLimits* rootLimits = nullptr;
    const JointLimits* midLimits = nullptr;
};

/** Solves `count` limbs in order on a pose in SampleLocal's shape (places 3
 *  a joint, turns 4 a joint, each relative to its parent): rewrites the
 *  root's and the middle's local turns, and the end's with `orientEnd`.
 *  Each limb reads the world of its root's parents from `places` and
 *  `turns` as they stand, so a limb solved earlier is seen by a later one.
 *  Places are untouched. A limits clamp runs on the solved turn, the root's
 *  first, and the middle is solved again from where the clamped root put
 *  it, so a limit costs reach, never the middle's aim. A limb with an index
 *  out of range or not a chain is skipped; the count solved is returned. */
size_t SolveLimbs(const Rig& rig, const IKLimb* limbs, size_t count, std::vector<double>& places, std::vector<double>& turns);

/** A foot control's roll: `control` its world matrix (column-major, a turn
 *  and a place), the heel, ball and tip pivots in its frame on the ground
 *  under the foot, `ankleAt` the ankle's place in its frame (zero: the
 *  control sits on the ankle). The control's up is its +Y; forward is the
 *  heel to the tip on the ground.
 *  - `roll` (degrees): below 0 the foot turns back on the heel; from 0 to
 *    `ballAngle` it turns over the ball with the toes planted; past that it
 *    turns on the tip, toes and all. Positive lifts the heel.
 *  - `rock`: side to side about the heel-to-tip line; positive lowers the
 *    edge on the up x forward side (+X for a control facing +Z).
 *  - `toeTap`: the toes alone turn up about the ball; the foot stays.
 *  `ankle` and `ball` are the ankle and toe joints (the ball joint a child
 *  of the ankle). */
struct FootRollIn {
    int32_t ankle = -1, ball = -1;
    double control[16] = {1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1};
    double heel[3] = {0, 0, 0}, ballPivot[3] = {0, 0, 0}, tip[3] = {0, 0, 0};
    double ankleAt[3] = {0, 0, 0};
    double roll = 0, rock = 0, toeTap = 0;
    double ballAngle = 30;
};

/** The ankle's world target (column-major: its place goes to
 *  IKLimb::target, its turn to IKLimb::endTurn) and the ball joint's local
 *  turn under that ankle. All zero values are the control's own frame and
 *  a ball turn of none. */
struct FootRollOut {
    double ankle[16] = {1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1};
    double ballTurn[4] = {0, 0, 0, 1};
};
FootRollOut FootRoll(const Rig& rig, const FootRollIn& in);

/** A turn's Euler degrees (X, Y, Z channels) in `order`, the inverse of
 *  the editor's compose (the first axis of the order turns first). The
 *  middle angle stays within [-90, 90]. */
Vec3 EulerDegrees(const Quat& q, RotateOrder order);
Quat FromEuler(const Vec3& degrees, RotateOrder order);

} // namespace magerie::mesh::anim
