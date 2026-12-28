// The voxel resolution a geodesic bind needs. Two surfaces nearer than about
// three voxels share a voxel's neighbours, and the walk crosses between them
// (fingers run together; a forearm binds to the hip it hangs beside). So the
// pick finds the thinnest gap that matters and asks for three voxels across
// it, within a time budget.
//
// The gap: from each vertex, a ray along its normal to the first surface it
// meets from outside (a back face first means the vertex sits inside another
// piece, a sleeve on its arm: no gap). It matters only between limbs that are
// not neighbours in the skeleton: the nearest bones of the two ends are
// neither the same joint's nor parent and child. An armpit, a collar or a
// knuckle is a crease the bind should blend across, not a gap. A few
// vertices (the closest 5 per cent) are noise and do not decide it.
//
// The cost: a solid voxel costs the walk about kWalkNs times the log of the
// solid count (the heap's depth), and every grid cell
// the solid pass about kCellNs (measured on the Mac, js/tests/skin-bind's
// timing test, which prints the prediction beside the time). The solid count
// comes from counting it at two coarse resolutions (a few milliseconds).

#include "mesh/bind/BindInternal.h"

#include <algorithm>
#include <cmath>

namespace magerie::mesh::bind::detail {

namespace {

constexpr double kVoxelsAcross = 3;
constexpr uint32_t kDefaultResolution = 128;
constexpr uint32_t kMaxResolution = 512;
constexpr double kWalkNs = 175;  // times log2 of the solid count: the heap
constexpr double kCellNs = 14;

// The solid at `resolution`, from two coarse counts: solid voxels grow as
// the resolution to a power between 2 (all thin surface) and 3 (all
// volume), fitted from 48 and 64.
struct SolidFit {
    double at64 = 0, power = 3;
};
SolidFit FitSolid(const Mesh& m, const std::vector<Bone>& bones, const std::vector<uint32_t>& shellOf) {
    SolidFit f;
    const double a = std::max<uint32_t>(1, CountSolid(m, bones, 48, shellOf));
    f.at64 = std::max<uint32_t>(1, CountSolid(m, bones, 64, shellOf));
    f.power = std::clamp(std::log(f.at64 / a) / std::log(64.0 / 48.0), 2.0, 3.0);
    return f;
}

double Predict(const Mesh& m, const std::vector<Bone>& bones, uint32_t resolution, const SolidFit& f) {
    const GridShape g = ShapeOfGrid(m, bones, resolution);
    const double solid = f.at64 * std::pow(static_cast<double>(resolution) / 64.0, f.power);
    return (solid * std::log2(std::max(solid, 2.0)) * kWalkNs + static_cast<double>(g.cells) * kCellNs) * 1e-6;
}

uint32_t NearestJoint(V3 p, const std::vector<Bone>& bones) {
    double best = INFINITY;
    uint32_t joint = 0;
    for (const Bone& b : bones) {
        const double d = SegmentDistance(p, b.a, b.b);
        if (d < best || (d == best && b.joint < joint)) {
            best = d;
            joint = b.joint;
        }
    }
    return joint;
}

} // namespace

ResolutionPick PickFor(const Mesh& m, const std::vector<Bone>& bones, const Skeleton& s, uint32_t resolution,
                       double budgetMs) {
    ResolutionPick out;
    const uint32_t nv = m.VertexCount();
    const double longest = ShapeOfGrid(m, bones, kDefaultResolution).longest;

    // The gaps that matter, out to what the default already separates.
    std::vector<double> gaps;
    {
        const Adjacency adj = MakeAdjacency(m);
        const std::vector<V3> normals = VertexNormals(m);
        std::vector<uint32_t> all(m.TriangleCount());
        for (uint32_t t = 0; t < m.TriangleCount(); ++t) all[t] = t;
        TriangleTree tree;
        tree.Build(m, all);
        const uint32_t coarsest = resolution ? std::min(std::max(resolution, 16u), kDefaultResolution) : kDefaultResolution;
        const double reach = kVoxelsAcross * longest / coarsest;
        auto related = [&](uint32_t a, uint32_t b) {
            return a == b || s.parent[a] == static_cast<int32_t>(b) || s.parent[b] == static_cast<int32_t>(a);
        };
        for (uint32_t v = 0; v < nv; ++v) {
            const V3 n = normals[v];
            if (!(Len(n) > 0)) continue;
            const V3 p = Pos(m, v);
            const TriangleTree::Hit hit = tree.FirstHit(p, p + n * reach, v, &adj);
            if (hit.triangle == UINT32_MAX) continue;
            const uint32_t* t = &m.triangles[hit.triangle * 3];
            const V3 face = Cross(Pos(m, t[1]) - Pos(m, t[0]), Pos(m, t[2]) - Pos(m, t[0]));
            if (!(Dot(face, n) < 0)) continue;  // a back face: inside another piece
            if (related(NearestJoint(p, bones), NearestJoint(hit.point, bones))) continue;
            gaps.push_back(hit.distance * reach);
        }
        std::sort(gaps.begin(), gaps.end());
    }
    const SolidFit fit = FitSolid(m, bones, Shells(m));

    if (resolution) {
        out.resolution = out.wanted = std::clamp<uint32_t>(resolution, 16, kMaxResolution);
    } else {
        out.wanted = kDefaultResolution;
        if (gaps.size() >= 4) {
            out.thinnestGap = static_cast<float>(gaps[gaps.size() / 20]);
            const double want = std::ceil(kVoxelsAcross * longest / std::max(gaps[gaps.size() / 20], 1e-9));
            out.wanted = static_cast<uint32_t>(std::clamp(want, static_cast<double>(kDefaultResolution),
                                                          static_cast<double>(kMaxResolution)));
        }
        out.resolution = out.wanted;
        while (out.resolution > kDefaultResolution && Predict(m, bones, out.resolution, fit) > budgetMs) {
            out.resolution = std::max(kDefaultResolution, out.resolution * 9 / 10);
            out.budgetLimited = true;
        }
    }
    out.predictedMs = Predict(m, bones, out.resolution, fit);
    const GridShape g = ShapeOfGrid(m, bones, out.resolution);
    out.voxelSize = static_cast<float>(g.h);
    for (double gap : gaps) {
        if (gap < kVoxelsAcross * g.h) ++out.closeVertices;
    }
    out.ok = true;
    return out;
}

} // namespace magerie::mesh::bind::detail
