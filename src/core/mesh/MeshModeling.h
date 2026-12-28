#pragma once

// The modeling ops (docs/design/3d-mesh.md section 12, phase 2b): extrude,
// inset, bevel, loopCut, merge, bridge, dissolve, delete, and the box ops
// of MeshBoxOps.h (fill, flip, duplicate, subdivide, connect, knife,
// edgeSlide). Each reads the
// mesh, never writes it, and builds the result through MeshRebuild (ids of
// what survives kept), selecting what it made; the engine installs it as one
// WholeMesh undo step. On a failure nothing changes and `error` says why.

#include "mesh/MeshOps.h"

#include <string>

namespace magerie::mesh {

/** True when `name` is one of the modeling ops. */
bool IsModelingOp(const std::string& name);

bool RunModelingOp(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error);

} // namespace magerie::mesh
