#pragma once

// The bodyPart op: a part built whole from its dials, the same settings
// giving the same mesh on both platforms.
//
//   { "op": "bodyPart", "part": "weapon" | "torso" | "arm" | "leg" | "hand" | "foot" | "head", "settings"?: { ... } }
//
// Every build has the Weapon. The body parts (mesh/body/) are in a build
// made with MAGERIE_BODY_PARTS on; without it the op names what it has.

#include <string>

namespace magerie::json { class Value; }

namespace magerie::mesh {

class MeshData;
struct OpOutcome;

bool RunPartOp(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error);

} // namespace magerie::mesh
