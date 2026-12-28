#pragma once

// Which side a name or a joint is on, and its other side: one rule for every
// reader (the mirror and symmetrize ops' weights, Snap to Symmetry's parts,
// a skin bind's mirror). Names first; a joint whose name says nothing (Head.01
// and Head.02) or names a side with no joint of the other name pairs by its
// mirrored rest place instead.

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

namespace magerie::mesh {

struct Rig;

/** A name's other side, the name itself when it has no side:
 *   - Left and Right as words, in any of three cases (mixamorig:LeftArm,
 *     left_hand, LEFT_EYE);
 *   - a side token between separators (. _ - space) anywhere in the name,
 *     a side letter with or without a number after it: hand.L, upper_arm_r,
 *     L_Eye, EXP_L1_Brow;
 *   - a capital side letter ending a name after a small letter or a digit:
 *     ThighL, Arm2R. */
std::string MirrorName(const std::string& name);

/** Each joint's twin across a plane, and how it was found. */
struct JointPairs {
    std::vector<uint16_t> twin;  // a joint's twin; itself when centre or unpaired
    size_t byName = 0;           // joints paired by name (both of a pair count)
    size_t byPosition = 0;       // joints paired by their mirrored rest place
    size_t centre = 0;           // joints on the plane, their own twin
    size_t unpaired = 0;         // joints off the plane with no twin
    std::vector<std::string> unpairedNames;
    double tolerance = 0;        // the rest-place tolerance used, metres
};

/** The rule: a pair by name where both names are joints (and differ);
 *  then, among the rest, a joint within the tolerance of the plane is its
 *  own twin, and two joints each the nearest to the other's mirrored rest
 *  place, within the tolerance, are a pair. The tolerance is 0.2% of the
 *  skeleton's size (about 2.6 mm on a 1.3 m body), at least 0.1 mm. A joint
 *  left over is unpaired: a weight on it is copied as it is, so the op says
 *  how many (never silently). */
JointPairs PairJoints(const Rig& rig, int axis);

/** The rule's answer as a JSON member: "joints":{byName, byPosition,
 *  centre, unpaired, unpairedNames (up to 20), tolerance}. */
std::string JointPairsJson(const JointPairs& pairs);

} // namespace magerie::mesh
