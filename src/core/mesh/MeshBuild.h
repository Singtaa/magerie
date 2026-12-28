#pragma once

// The building ops (docs/design/3d-character-gap.md sections 4 and 7):
// geometry from points, where the modeling ops start from a shape. The
// fields of each are in js/src/magerie-mesh.d.ts.
//
//   build      vertices and faces; a corner counts into verts, then into
//              join, vertices the mesh has, so new faces share old edges
//   loft       quads through rings of points or of vertex ids; closed rings
//              face outward whichever way they were listed; caps, loop (a
//              band closed on itself), skip (holes); it writes its UVs
//   weights    the named vertices' joints, for a skin
//   attribute  a named number on the named vertices
//
// build and loft also take "weights" and "attributes" as they go: an entry
// a vertex for build, a ring for loft (one for the ring, one a point, or
// null). Each op adds to the mesh or sets a layer, as one WholeMesh undo
// step. Ids mint in a fixed order: a loft's faces ring by ring, column by
// column, then the start cap, then the end cap; its vertices ring by ring,
// point by point, so a script knows a hole's rim without reading.

#include "mesh/MeshOps.h"

#include <string>

namespace magerie::mesh {

/** True when `name` is one of the building ops. */
bool IsBuildingOp(const std::string& name);

bool RunBuildingOp(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error);

} // namespace magerie::mesh
