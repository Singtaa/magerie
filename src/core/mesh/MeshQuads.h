#pragma once

// Tris to Quads: pairs of triangles joined into quads where the quad would
// be flat and square enough, so a triangulated mesh (any imported .glb or
// game model) takes loops and rings again. Blender's join_triangles and
// Maya's Quadrangulate (polyQuad) side by side:
//
// - Each edge between two triangles is a candidate, scored as Blender's
//   quad_calc_error scores it (lower is better): how far the two ways of
//   splitting the quad bend, how far its corners are from square, and how
//   unequal the two splits' areas are (a concave quad's are). Best first,
//   greedily, each triangle joined once (Blender's heap,
//   source/blender/bmesh/operators/bmo_join_triangles.cc).
// - Hard limits, Blender's names and defaults: Max Face Angle (40 degrees
//   between the triangles' normals) and Max Shape Angle (40 degrees from
//   square at any corner); a bow-tie or concave quad never joins. Two
//   triangles named alone join whatever their angles (Blender's rule).
// - Borders kept by default, as Maya's keepTextureBorders, keepHardEdges and
//   keepGroupBorder are on: a UV seam or a UV break along the edge, a hard
//   edge or a flat face beside a smooth one, two parts (materials), and an
//   edge along a contour of the skin weights (its ends alike, the far
//   corners differing by more than half: the quad would straddle the change),
//   and an edge where the painted colours change from one face to the other.

// The op:
//   { "op": "trisToQuads", "faces"?: [...], "faceAngle"?: 40, "shapeAngle"?: 40,
//     "keep"?: { "uvs"?, "sharp"?, "parts"?, "weights"?, "colors"?: true } }
//
// No faces: every triangle of the mesh. The triangles left over are
// selected (where to look next); the answer says how many joined and how
// many stayed: "quads": { "joined": n, "left": m }. One WholeMesh undo step.
//
// Symmetric: a pair and its mirror across the op's "symmetry" plane (X when
// unsaid) join together or not at all, so a symmetric mesh stays symmetric.
// With symmetry and faces, the faces' mirrors join too.
// A pair whose edge has no twin (where the sides differ) joins alone.
//
// And the other way, Triangulate:
//   { "op": "triangulate", "faces"?: [...] }
// each named face (every face when none) of four corners or more cut into
// triangles: a quad along its shorter diagonal, an n-gon by ear clipping in
// its plane. UVs, parts and marks kept; the triangles made are selected.

#include "mesh/MeshOps.h"

#include <string>

namespace magerie::mesh {

bool RunTrisToQuads(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error);
bool RunTriangulate(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error);

} // namespace magerie::mesh
