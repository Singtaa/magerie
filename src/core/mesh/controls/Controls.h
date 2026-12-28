#pragma once

// Rig controls (docs/design/3d-rig-controls.md, posing stages 1 and 2). A
// control is what an animator grabs: a shape drawn on a joint, coloured by
// its side. Shapes are display only; zero is rest.
//   - fk: picks the joint it drives; its value is the joint's kept pose.
//   - ik: a two-bone limb's end (hand, foot) placed by IK (anim/Solve.h);
//     drives the chain [root, mid, end]. Its pole is a control of its own.
//     A foot's (with a toe) rolls, rocks and taps its toes.
//   - pole: the point the limb's bend plane passes through.
//   - curl: a hand's curl and spread, turning its fingers' joints.
// An ik, pole or curl control's values are its own (Rig::controlPose,
// anim/Pose.h), each an offset from rest.

// Kept in the rig's controls text (Rig::controls) as
//   { "controls": [{ "id", "name", "kind", "drives": [jointId],
//                    "shape", "frame": "joint" | "world", "size", "group", "move",
//                    ik: "pole", "ik", "toe"?, "poleDir"; pole: "pole" (its ik control);
//                    curl: "curl", "spread" ([x, y, z] degrees a driven joint) }, ..] }
// by joint id, so a rename keeps them; a joint removed takes its control.
// A template's controls are by joint name ("spec"):
//   [{ "joint", "name"?, "shape"?, "frame"?, "size"?, "group"?, "move"? },
//    { "kind": "ik", "name", "chain": [root, mid, end], "pole": poleName,
//      "poleDir"?: [x, y, z], "mode"?: "ik" | "fk", "toe"?, .. },
//    { "kind": "curl", "name", "joint", "curl": { joint: [x, y, z] }, "spread": { .. }, .. }, ..]
// a left one's twin made for the right joints; a joint no fk entry names
// gets a small circle in the extras group, a socket's in props (a twist
// joint none: its driver turns it).

#include "mesh/MeshRig.h"

#include <array>
#include <cstdint>
#include <string>
#include <vector>

namespace magerie::json { class Value; }

namespace magerie::mesh::controls {

enum class Shape : uint8_t { Circle, Square, Cube, Sphere, Pin, Arrows4, Arrow, Diamond, Gear };
enum class Kind : uint8_t { Fk, Ik, Pole, Curl };

struct Control {
    uint32_t id = 0;   // stable once stored; 0 for one made from a spec
    std::string name;
    std::vector<uint32_t> drives;   // joint ids
    Shape shape = Shape::Circle;
    bool worldFrame = false;   // drawn level with the ground at rest, not in the joint's orient
    float size = 1;            // times the skeleton's size
    std::string group = "body";   // body, arms, legs, hands, face, props, extras
    bool move = false;         // free to move as well as turn
    Kind kind = Kind::Fk;
    // ik: its pole control's name; pole: its ik control's name.
    std::string pole;
    bool ik = false;           // ik: the limb is in IK when no value says otherwise
    uint32_t toe = 0;          // ik: a foot's toe joint id (roll, rock, toe tap); 0 none
    float poleDir[3] = {0, 0, 1};  // ik, pole: the pole's side of a straight rest chain, mesh axes
    // curl: [x, y, z] degrees on each driven joint's channels at a full curl
    // and a full spread.
    std::vector<std::array<float, 3>> curl, spread;
};

const char* KindName(Kind kind);
// A control's or joint's code name as a person reads it: "foot.L.ik" reads
// "Left Foot", "knee.R.pole" "Right Knee Pole", "hand.L.curl" "Left Hand
// Curl", "upperArm.R" "Right Upper Arm". Undo labels and Animate's card and
// timeline use it; agents and the data keep the code names.
std::string PlainName(const std::string& name);

const char* ShapeName(Shape shape);

/** The controls a template's spec makes on `rig`. False with `error` when
 *  the spec is not a list of { joint, .. }; a joint the rig lacks is
 *  passed over (a template's spec fits many skeletons). */
bool FromSpec(const Rig& rig, const json::Value& spec, std::vector<Control>& out, std::string& error);

/** An FK circle on every joint but a twist joint. */
std::vector<Control> AllFk(const Rig& rig);

/** The rig's stored controls, each with the joints it drives still in the
 *  rig (one with none left goes). False when the text holds no list. */
bool Stored(const Rig& rig, std::vector<Control>& out);

/** The controls shown: stored, else a spec's (`defaults`, null for none),
 *  else AllFk. A stored list with only FK controls (stored before the limb
 *  controls came, posing stage 1) takes the spec's IK, pole and curl
 *  controls after its own. */
std::vector<Control> Resolve(const Rig& rig, const json::Value* defaults);

/** The control named `name` in `list`, null when none. */
const Control* Find(const std::vector<Control>& list, const std::string& name);

/** An ik control's chain as joint indices (root, mid, end): false when a
 *  joint is gone or the three are not a chain (mid under root, end under
 *  mid). */
bool ChainOf(const Rig& rig, const Control& ik, int32_t out[3]);

/** The list as the rig's controls text, ids given from 1 where 0. */
std::string StoredText(std::vector<Control> list);

/** The list for magerie.mesh.controls: a JSON array of { id, name, kind,
 *  drives, shape, frame, size, group, side, move }. */
std::string InfoJson(const Rig& rig, const std::vector<Control>& list);

/** The control's side, by the first joint it drives. */
Side SideOf(const Rig& rig, const Control& control);

} // namespace magerie::mesh::controls
