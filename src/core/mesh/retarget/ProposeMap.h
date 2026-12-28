#pragma once

// A map proposed for a body with no map file (Conform's agent path): which
// body joint feeds each template joint, read from the body's joint names,
// then its chains and its rest places. An agent reads the proposal, corrects
// it, and passes it back as the map; nothing here edits the mesh.
//
// By name: a prefix all the joints share goes (mixamorig:), the side by the
// one side rule (MeshSides.h), then each name to a role by words (Hips,
// pelvis; LeftUpLeg, thigh_l, upper_leg.L; clavicle, shoulder ...). A chain
// fills by depth: the first spine joint is spine and the last is chest, a
// finger's joints are its 1 to 3 in turn, a limb's first twist
// bone its twist joint. By position: a template joint still unmapped whose
// parent is mapped takes the nearest unused joint under that parent's body
// joint, on its side, when it lies within 8% of the body's height of the
// template's place (a rig of Bone.001 names). Face joints go by
// name only; a socket by its own name (socket_hand_l for socket.hand.L). A
// body joint with no weight is mapped { at, weights: null }.

#include <string>

namespace magerie::json { class Value; }

namespace magerie::mesh {

class MeshData;

/** The proposal as JSON: { joints: { template joint: entry }, keep?,
 *  prefix, left: "+x" | "-x", matched: [{ template, body, by: "name" |
 *  "chain" | "position" | "mirror" (a right twin found by place), distance }], unplaced: [template joints left to
 *  proportion], unused: [{ joint, weighted, under }], alternatives:
 *  [{ template, chosen, others }] }. `templ` is a skeleton template file's
 *  JSON ({ joints: [{ name, parent?, at, group?, twist? }] }). Empty with
 *  `error` for a mesh with no skeleton. `distance` is the body joint's
 *  place from the template's, as a share of the height. */
std::string ProposeMapJson(const MeshData& mesh, const json::Value& templ, std::string& error);

} // namespace magerie::mesh
