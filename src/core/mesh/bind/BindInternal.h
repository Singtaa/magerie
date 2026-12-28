#pragma once

// What the bind files share; nothing outside src/core/mesh/bind includes it
// (SkinBind.h is the module's one header).

#include "mesh/bind/SkinBind.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <string>
#include <utility>
#include <vector>

namespace magerie::mesh::bind::detail {

struct V3 {
    double x = 0, y = 0, z = 0;
};
inline V3 operator+(V3 a, V3 b) { return {a.x + b.x, a.y + b.y, a.z + b.z}; }
inline V3 operator-(V3 a, V3 b) { return {a.x - b.x, a.y - b.y, a.z - b.z}; }
inline V3 operator*(V3 a, double s) { return {a.x * s, a.y * s, a.z * s}; }
inline double Dot(V3 a, V3 b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
inline V3 Cross(V3 a, V3 b) { return {a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x}; }
inline double Len(V3 a) { return std::sqrt(Dot(a, a)); }
inline double Get(V3 a, int axis) { return axis == 0 ? a.x : axis == 1 ? a.y : a.z; }

inline V3 Pos(const Mesh& m, uint32_t v) {
    return {m.positions[v * 3], m.positions[v * 3 + 1], m.positions[v * 3 + 2]};
}
inline V3 JointAt(const Skeleton& s, uint32_t j) { return {s.at[j * 3], s.at[j * 3 + 1], s.at[j * 3 + 2]}; }

/** A bone: a segment (or a point, a == b) owned by a joint. */
struct Bone {
    uint16_t joint = 0;
    V3 a, b;
};

/** The bones of the joints `allowed` names (empty: all), in joint order then
 *  child order. A joint with no deforming child owns its own point. */
std::vector<Bone> MakeBones(const Skeleton& s, const std::vector<uint8_t>& allowed);

/** Distance from p to the segment ab (a point when a == b). */
double SegmentDistance(V3 p, V3 a, V3 b);

/** A row of (joint, weight) pairs to four slots: a joint named twice summed,
 *  weights at or under 0 dropped, the heaviest `maxInfluences` kept (ties to
 *  the lower joint), scaled to sum 1, then any under `minWeight` dropped (the
 *  heaviest always stays) and scaled again. All zero when nothing is left. */
void WriteRow(std::vector<std::pair<uint16_t, double>>& pairs, uint32_t maxInfluences, double minWeight,
              Weights& out, uint32_t vertex);

/** The row of vertex v as pairs (unused slots left out), appended. */
void AppendRow(const Weights& w, uint32_t v, double scale, std::vector<std::pair<uint16_t, double>>& out);

void ResizeWeights(Weights& w, uint32_t vertices);

/** "" when the mesh is usable, else why not. */
std::string CheckMesh(const Mesh& m);
std::string CheckSkeleton(const Skeleton& s);

/** Each vertex's neighbours across triangle edges, sorted, as CSR. */
struct Adjacency {
    std::vector<uint32_t> start;  // VertexCount() + 1
    std::vector<uint32_t> next;
};
Adjacency MakeAdjacency(const Mesh& m);

/** Area-weighted vertex normals, unit length (0 for an isolated vertex). */
std::vector<V3> VertexNormals(const Mesh& m);

/** The mesh's box: min and max corners. */
void Bounds(const Mesh& m, V3& lo, V3& hi);

/** The closest point on a triangle to p, as barycentric weights of its
 *  three corners (Ericson, Real-Time Collision Detection, 5.1.5). */
V3 ClosestOnTriangle(V3 p, V3 a, V3 b, V3 c, double bary[3]);

/** A bounding-volume tree over some of a mesh's triangles, built by sorted
 *  median splits so the same input gives the same tree on every platform. */
class TriangleTree {
public:
    void Build(const Mesh& m, std::vector<uint32_t> triangles);
    bool Empty() const { return _nodes.empty(); }
    struct Hit {
        uint32_t triangle = UINT32_MAX;
        double distance = 0;
        double bary[3] = {0, 0, 0};
        V3 point;
    };
    /** The nearest point of any triangle to p; ties go to the lower triangle. */
    Hit Closest(V3 p) const;
    /** True when the open segment pq crosses a triangle not touching vertex
     *  `skip` (UINT32_MAX for none) or its neighbours. */
    bool Blocks(V3 p, V3 q, uint32_t skip, const Adjacency* adjacency) const;
    /** The first triangle the segment pq crosses, skipping as Blocks does:
     *  `distance` is its share of pq (0 to 1). No triangle: UINT32_MAX. */
    Hit FirstHit(V3 p, V3 q, uint32_t skip, const Adjacency* adjacency) const;

private:
    struct Node {
        V3 lo, hi;
        uint32_t left = 0, count = 0;  // a leaf: _tris[left .. left + count); else children left, left + 1
    };
    const Mesh* _mesh = nullptr;
    std::vector<Node> _nodes;
    std::vector<uint32_t> _tris;
    void Split(uint32_t node, uint32_t first, uint32_t count, std::vector<V3>& centres);
};

/** Milliseconds since `start` (steady clock), for reports only. */
double MsSince(int64_t startNs);
int64_t NowNs();

/** How far a bind is, for BindOptions::progress. Bind gives each pass a
 *  span of 0 to 1; a pass names its phases within it. Ticks call the hook by
 *  work done, never by time, at most about 64 times a phase. */
class Progress {
public:
    explicit Progress(const std::function<bool(float, const char*)>& hook) : _hook(hook ? &hook : nullptr) {}
    void Span(double from, double to) {
        _spanFrom = from;
        _spanTo = to;
    }
    /** A phase from `from` to `to` of the current span. False: cancelled. */
    bool Phase(double from, double to, const char* name) {
        _from = from;
        _to = to;
        _name = name;
        _next = 0;
        return Call(0);
    }
    /** `done` of `total` through the current phase. False: cancelled. */
    bool Tick(uint64_t done, uint64_t total) {
        if (!_hook || _stopped) return !_stopped;
        if (done < _next) return true;
        _next = done + (total / 64 > 0 ? total / 64 : 1);
        return Call(total ? std::min(1.0, static_cast<double>(done) / static_cast<double>(total)) : 1.0);
    }
    bool Done(const char* name) {
        _spanFrom = _spanTo = _from = _to = 1;
        _name = name;
        return Call(1);
    }
    bool Stopped() const { return _stopped; }

private:
    bool Call(double share) {
        if (!_hook || _stopped) return !_stopped;
        const double inSpan = _from + (_to - _from) * share;
        const float f = static_cast<float>(_spanFrom + (_spanTo - _spanFrom) * inSpan);
        if (!(*_hook)(f, _name)) _stopped = true;
        return !_stopped;
    }
    const std::function<bool(float, const char*)>* _hook;
    double _spanFrom = 0, _spanTo = 1, _from = 0, _to = 1;
    const char* _name = "";
    uint64_t _next = 0;
    bool _stopped = false;
};

// The geodesic voxel pass (BindVoxel.cpp): for each vertex, the distance to
// each of its nearest bones through the voxelised solid. A vertex no bone
// reaches has an empty list.
struct VoxelDistances {
    std::vector<uint32_t> start;  // VertexCount() + 1
    std::vector<std::pair<uint16_t, float>> pairs;  // (bone index, metres), nearest first
    bool cancelled = false;
};
VoxelDistances GeodesicDistances(const Mesh& m, const std::vector<Bone>& bones, uint32_t resolution,
                                 const std::vector<uint32_t>& shellOf, Progress& progress, Report& report);
/** Only the solid: report.solidVoxels at `resolution`, no walk. */
uint32_t CountSolid(const Mesh& m, const std::vector<Bone>& bones, uint32_t resolution,
                    const std::vector<uint32_t>& shellOf);

/** The voxel grid's longest side and cell count at `resolution`, as
 *  GeodesicDistances lays it out (the mesh and the bones' bounds). */
struct GridShape {
    double longest = 0, h = 0;
    uint64_t cells = 0;
};
GridShape ShapeOfGrid(const Mesh& m, const std::vector<Bone>& bones, uint32_t resolution);

/** PickResolution with the bones made (BindAuto.cpp). */
ResolutionPick PickFor(const Mesh& m, const std::vector<Bone>& bones, const Skeleton& s, uint32_t resolution,
                       double budgetMs);

/** Heat diffusion (BindHeat.cpp): (bone index, heat) pairs a vertex. A shell
 *  whose vertices see no bone gets none, and is named in `failedShells`. */
VoxelDistances HeatWeights(const Mesh& m, const std::vector<Bone>& bones, const std::vector<uint32_t>& shellOf,
                           uint32_t shellCount, std::vector<uint8_t>& failedShells, Progress& progress,
                           Report& report);

} // namespace magerie::mesh::bind::detail
