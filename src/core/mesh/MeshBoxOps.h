#pragma once

// The rest of box modeling (docs/design/3d-character-workflow.md, Set A 3),
// as Maya names and does them. Each reads the mesh, never writes it, and
// builds the result through MeshRebuild (ids of what survives kept),
// selecting what it made: one WholeMesh undo step, as the modeling ops in
// MeshModeling.h, and routed through the same symmetry (MeshSymmetry.h).
//
//   { "op": "fill", "edges": [...] }        Fill Hole: each closed loop of
//       open-border edges becomes a face; no edges fills every hole.
//   { "op": "flip", "faces": [...] }        Reverse: the faces wind the
//       other way (their normals turn round).
//   { "op": "duplicate", "faces": [...] }   Duplicate Face: a copy of the
//       faces, apart from the mesh, selected; the originals stay.
//   { "op": "subdivide", "faces": [...] }   Add Divisions: each face into
//       quads round a point at its middle; a neighbour takes the new
//       point on the edge it shares.
//   { "op": "connect", "edges" | "verts": [...] }   Connect: in each face
//       with two of the edges, a new edge between their middles; with two
//       of the vertices, a new edge between them.
//   { "op": "knife", "path": [{ "edge": id, "factor": t } | { "vert": id }, ...] }
//       Multi-Cut: a cut through each face two points in a row share, a
//       point on an edge at `factor` from its first end, or a vertex.
//   { "op": "edgeSlide", "edges": [...], "face": id, "factor": t }
//       Slide Edge: each vertex of the edges slides along its rail on the
//       side of `face` (a face beside the edges), `factor` of the rail's
//       length (0 to 0.98).

#include "mesh/MeshOps.h"

#include <string>

namespace magerie::mesh {

bool IsBoxOp(const std::string& name);

bool RunBoxOp(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error);

} // namespace magerie::mesh
