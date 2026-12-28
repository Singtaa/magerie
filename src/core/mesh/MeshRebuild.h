#pragma once

// A new mesh made from an old one, for the modeling ops (docs/design/
// 3d-mesh.md section 12). An op names the faces of the result over vertex
// handles: a kept vertex of the old mesh or a new one at a position. Finish
// builds the mesh and keeps every id that survives: a kept vertex its own,
// an edge between two kept vertices the id of the old edge between them, a
// kept face its own; everything else mints from the old mesh's counters in
// a fixed order (kept vertices in old order, then new ones as added; kept
// faces in old order, then new ones as added; edges in the order the faces
// make them). The op's whole change is one WholeMesh step.

#include "mesh/MeshData.h"
#include "mesh/MeshOps.h"

#include <array>
#include <string>
#include <vector>

namespace magerie::mesh {

using Vec3 = std::array<double, 3>;

class MeshRebuild {
public:
    explicit MeshRebuild(const MeshData& from);

    /** The handle of old vertex `index`: the same one each call. */
    int32_t Keep(int32_t index);
    /** A new vertex. `like`: the old vertices it comes from, each with its
     *  share, for the attribute layers (a copy of one vertex names it alone;
     *  a point along an edge names both ends). None leaves its layers empty. */
    int32_t Add(const Vec3& co, std::vector<std::pair<int32_t, double>> like = {});
    void Move(int32_t handle, const Vec3& co);
    Vec3 Position(int32_t handle) const;

    /** A face over handles, in winding order. `keep` is the old face whose
     *  id it keeps (kNone mints one); `like` the old face whose material and
     *  flags it takes. Repeats in a row are dropped; fewer than three
     *  corners drop the face. Returns its number, for Select. */
    size_t MakeFace(const std::vector<int32_t>& handles, int32_t keep, int32_t like);
    /** A second old face made face `face` is like, for the UVs of the corners
     *  that were its corners and not the first's (two triangles joined). */
    void AlsoLike(size_t face, int32_t old);

    /** The result's selection: a face with its edges and corners, an edge
     *  with its two ends, a vertex. */
    void SelectFace(size_t face);
    void SelectEdge(int32_t a, int32_t b);
    void SelectVertex(int32_t handle);

    /** Builds the mesh into `out` (replacement, WholeMesh inverse, the ids
     *  made, edit) with `label`. False, with a reason, when the faces do
     *  not make a valid mesh. */
    bool Finish(const std::string& label, OpOutcome& out, std::string& error);

private:
    struct VertRec {
        int32_t old = kNone;
        Vec3 co{};
        bool selected = false;
        std::vector<std::pair<int32_t, double>> like;
    };
    struct FaceRec {
        std::vector<int32_t> handles;
        int32_t keep = kNone;
        int32_t like = kNone;
        int32_t also = kNone;
        bool selected = false;
    };
    const MeshData& _from;
    std::vector<int32_t> _handleOf;   // old vertex index -> handle
    std::vector<VertRec> _verts;
    std::vector<FaceRec> _faces;
    std::vector<std::array<int32_t, 2>> _edgeSel;
};

/** Plain vector arithmetic for the ops. */
inline Vec3 operator+(const Vec3& a, const Vec3& b) { return {a[0] + b[0], a[1] + b[1], a[2] + b[2]}; }
inline Vec3 operator-(const Vec3& a, const Vec3& b) { return {a[0] - b[0], a[1] - b[1], a[2] - b[2]}; }
inline Vec3 operator*(const Vec3& a, double s) { return {a[0] * s, a[1] * s, a[2] * s}; }
double Dot(const Vec3& a, const Vec3& b);
Vec3 Cross(const Vec3& a, const Vec3& b);
double Length(const Vec3& a);
/** The unit vector, or zero for a zero one. */
Vec3 Unit(const Vec3& a);
Vec3 PositionOf(const MeshData& m, int32_t vert);
/** A face's unit normal (Newell's), or zero for a degenerate face. */
Vec3 UnitNormal(const MeshData& m, int32_t face);

} // namespace magerie::mesh
