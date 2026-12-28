#pragma once

// The shaping tools, for tweaking proportions and topology a lot, as Blender
// and Maya name them. Each moves vertices only,
// so a mesh's UVs, parts, weights, hard edges and seams are never touched.
//
// Soft selection (Blender's Proportional Editing, Maya's Soft Select): an
// op's "soft": { "radius": metres, "falloff": "smooth", "connected": false }
// spreads a move past the selection. Every vertex within `radius` of a
// selected one moves by a share of the move, 1 at the selection, falling
// to 0 at the radius by the falloff's curve (Blender's: smooth, sphere,
// root, inverseSquare, sharp, linear, constant). `connected` (Blender's
// Connected Only, Maya's Surface falloff) measures along the edges, so the
// other leg or the other lip, near in space but not joined, stays put. The
// transform op and shrinkFatten take it. Under symmetry the selection's
// mirror seeds the falloff too and the far side follows mirrored
// (MeshSymmetry.h), so a soft move stays symmetric.

// The ops:
//   { "op": "shrinkFatten", "verts": [...], "distance": d, "soft"?, "symmetry"? }
//     Blender's Shrink/Fatten (Alt+S), Maya's Move along the normal (the N
//     handle): each vertex out along its own normal by `distance` metres
//     (negative: in), a soft one by its share.
//   { "op": "smooth", "verts": [...], "factor": 0.5, "repeat": 1, "symmetry"? }
//     Blender's Smooth Vertices, Maya's Average Vertices: each vertex
//     toward the middle of its neighbours. Shrink-free (Taubin's two steps,
//     out after in), so a body thins little; a vertex on an open border
//     smooths along the border only, one on a hard edge along its hard edges
//     only, so the outline and the creases hold.
//   { "op": "relax", "verts": [...], "factor": 0.5, "repeat": 1, "symmetry"? }
//     Maya's Relax: the spacing evened, the shape kept. Each vertex slides
//     toward the middle of its neighbours within the surface (along its
//     tangent plane, then back onto the faces it had), with the same border
//     and crease rules as smooth.
//   { "op": "vertexSlide", "verts": [...], "toward": [...], "factor": t, "symmetry"? }
//     Blender's Slide Vertex (Shift+V): each vertex along one of its edges,
//     the one toward its `toward` neighbour (a list as long as verts), `t`
//     of the way (0 to 1).
//
// Each is one undo step. The editor runs shrinkFatten and vertexSlide live
// (the pointer sizes them, a number can be typed); smooth and relax apply
// at once, and G repeats them.

#include "mesh/MeshData.h"
#include "mesh/MeshOps.h"
#include "mesh/MeshRebuild.h"
#include "mesh/MeshSymmetry.h"

#include <string>
#include <vector>

namespace magerie::json { class Value; }

namespace magerie::mesh {

enum class SoftFalloff : uint8_t { Smooth, Sphere, Root, InverseSquare, Sharp, Linear, Constant };

struct SoftSelect {
    bool on = false;
    double radius = 0.5;                      // metres
    SoftFalloff falloff = SoftFalloff::Smooth;
    bool connected = false;                   // along the edges (Connected Only)
};

/** "smooth", "sphere", ... (the record's word). */
const char* FalloffWord(SoftFalloff falloff);
/** False for a word that names none. */
bool FalloffOf(const std::string& word, SoftFalloff& out);
/** The share at `t` = 1 - distance / radius (1 at the selection, 0 at the
 *  radius), by Blender's curves. */
double FalloffShare(SoftFalloff falloff, double t);

/** The op's "soft", when it has one (`soft.on`); false with `error` when it
 *  is malformed. */
bool OpSoft(const json::Value& op, SoftSelect& soft, std::string& error);
/** The record's "soft" member's value. */
std::string SoftJson(const SoftSelect& soft);

/** Each vertex's share of a move whose selection is `seeds`: 1 on a seed,
 *  the falloff's out to the radius, 0 past it and on a hidden vertex. */
std::vector<float> SoftWeights(const MeshData& mesh, const std::vector<int32_t>& seeds, const SoftSelect& soft);

/** Who a shaping move moves: the leaders, each with its share, and with
 *  symmetry who follows each mirrored (`mirror.leaders` is empty without). */
struct ShapeMove {
    std::vector<int32_t> leaders;
    std::vector<float> weight;   // per leader
    SymmetricMove mirror;
    /** Every vertex the move touches, leaders and followers, ascending. */
    std::vector<int32_t> Touched() const;
};

/** The move of `selected` (vertex indices) under symmetry `axis` (-1 none)
 *  and soft selection `soft` (off: the selection alone, each at 1). */
ShapeMove PlanShapeMove(const MeshData& mesh, const std::vector<int32_t>& selected, int axis, const SoftSelect& soft);

/** A transform taken a share of the way: translation scaled, a turn by the
 *  share of its angle (so a soft turn twists, as Blender's does), any other
 *  linear part (a scale, on any axis) blended from the identity. */
class WeightedMatrix {
public:
    explicit WeightedMatrix(const double m[16]);
    /** `rel` (a point less the pivot) moved by the share `w`: the result,
     *  less the pivot. */
    void Apply(double w, const double rel[3], double out[3]) const;

private:
    double _m[16];
    bool _rotation = false;
    double _axis[3] = {0, 0, 1};
    double _angle = 0;
};

/** Each vertex's unit normal: its faces' area-weighted normals, summed. */
std::vector<Vec3> VertexNormals(const MeshData& mesh);

/** A frame for the gizmo from the mode's selection (Blender's Normal
 *  orientation): Z along its normal (the selected faces', else the selected
 *  vertices'), Y along the edge when one edge or two vertices are selected,
 *  X completing the right hand. Rows: X, Y, Z. False with nothing selected
 *  or no normal. */
bool SelectionFrame(const MeshData& mesh, int kind, double axes[3][3]);

bool IsShapingOp(const std::string& name);
/** A shaping op as a modeling op: the result as `out.replacement` (a live
 *  op's preview, a dry run). */
bool RunShapingOp(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error);
/** The same op on `mesh` itself, its undo the moved vertices alone. */
bool RunShapingOpInPlace(const json::Value& op, MeshData& mesh, OpOutcome& out, std::string& error);

/** The soft transform: the transform op's matrix about `pivot` over `plan`,
 *  on `mesh` in place, its moved vertices recorded in `inv`. */
void ApplySoftTransform(MeshData& mesh, const ShapeMove& plan, int axis, const double m[16], const double pivot[3], InverseRecord& inv);

} // namespace magerie::mesh
