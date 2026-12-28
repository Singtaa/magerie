#pragma once

// The shell op (docs/design/3d-character-gap.md sections 20 and 23): a
// second skin over part of a mesh, for hair, a beard, a brow.
//
//   { "op": "shell", "by": "hair", "at": 0.5, "lift": 0.012 }
//
// Kept where the vertex attribute `by` is at or over `at` (keep: "below"
// for the other side), a crossed face cut along the line, the rest lifted
// `lift` metres along the vertex normals. taper, liftBy, crossings, part
// and faces: js/src/magerie-mesh.d.ts.

#include "mesh/MeshOps.h"

namespace magerie::mesh {

bool RunShell(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error);

} // namespace magerie::mesh
