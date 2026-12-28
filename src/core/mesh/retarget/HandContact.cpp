#include "mesh/retarget/HandContact.h"

#include "mesh/MeshData.h"
#include "mesh/MeshDraw.h"
#include "mesh/MeshRig.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <numeric>

namespace magerie::mesh::retarget {
namespace {

using V3 = std::array<double, 3>;
using V2 = std::array<double, 2>;

double Dot(const V3& a, const V3& b) { return std::inner_product(a.begin(), a.end(), b.begin(), 0.0); }
V3 Cross(const V3& a, const V3& b) { return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]}; }
V3 Unit(const V3& v) {
    const double size = std::sqrt(Dot(v, v));
    return {v[0] / size, v[1] / size, v[2] / size};
}

V2 XY(const V3& p) { return {p[0], p[1]}; }
double Side(const V2& a, const V2& b, const V2& p) {
    return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
}

struct ProjectedTriangle {
    std::array<V2, 3> corners;
    V3 lo, hi;
    V3 plane;
};

void Project(const V3& a, V3 b, V3 c, std::vector<ProjectedTriangle>& triangles) {
    double area = Side(XY(a), XY(b), XY(c));
    if (std::abs(area) < 1e-13) return;
    if (area < 0) {
        std::swap(b, c);
        area = -area;
    }
    const double x = ((b[2] - a[2]) * (c[1] - a[1]) - (c[2] - a[2]) * (b[1] - a[1])) / area;
    const double y = ((b[0] - a[0]) * (c[2] - a[2]) - (c[0] - a[0]) * (b[2] - a[2])) / area;
    triangles.push_back({{XY(a), XY(b), XY(c)}, {std::min({a[0], b[0], c[0]}), std::min({a[1], b[1], c[1]}), std::min({a[2], b[2], c[2]})},
                         {std::max({a[0], b[0], c[0]}), std::max({a[1], b[1], c[1]}), std::max({a[2], b[2], c[2]})}, {x, y, a[2] - x * a[0] - y * a[1]}});
}

// The difference between the two depth planes is affine, so its maximum
// lies at a corner of the convex polygon shared by the projected triangles.
void Separate(const ProjectedTriangle& left, const ProjectedTriangle& right, double& depth) {
    std::array<V2, 8> polygon, next;
    std::copy(left.corners.begin(), left.corners.end(), polygon.begin());
    size_t size = 3;
    for (size_t edge = 0; edge < 3 && size > 0; ++edge) {
        const V2& a = right.corners[edge];
        const V2& b = right.corners[(edge + 1) % 3];
        size_t count = 0;
        V2 previous = polygon[size - 1];
        double previousSide = Side(a, b, previous);
        for (size_t i = 0; i < size; ++i) {
            const V2& p = polygon[i];
            const double side = Side(a, b, p);
            if ((side < 0) != (previousSide < 0)) {
                const double t = previousSide / (previousSide - side);
                next[count++] = {previous[0] + t * (p[0] - previous[0]), previous[1] + t * (p[1] - previous[1])};
            }
            if (side >= 0) next[count++] = p;
            previous = p;
            previousSide = side;
        }
        std::copy_n(next.begin(), count, polygon.begin());
        size = count;
    }
    const V3 delta = {right.plane[0] - left.plane[0], right.plane[1] - left.plane[1], right.plane[2] - left.plane[2]};
    for (size_t i = 0; i < size; ++i) depth = std::max(depth, Dot(delta, {polygon[i][0], polygon[i][1], 1}));
}

} // namespace

void HandContact::Bind(const MeshData& mesh, int32_t left, int32_t right) {
    _mesh = &mesh;
    const Rig* rig = mesh.GetRig();
    if (!rig || !mesh.HasWeights()) return;
    std::vector<int32_t> sides(rig->joints.size(), -1);
    for (size_t j = 0; j < sides.size(); ++j) {
        if (j == static_cast<size_t>(left)) sides[j] = 0;
        else if (j == static_cast<size_t>(right)) sides[j] = 1;
        else if (const int32_t parent = rig->joints[j].parent; parent >= 0) sides[j] = sides[parent];
    }
    std::vector<int32_t> vertexSide(mesh.Vertices().size(), -1);
    for (size_t i = 0; i < vertexSide.size(); ++i) {
        const VertexWeights& weights = mesh.Weights()[i];
        std::array<float, 2> hand{};
        float total = 0;
        for (size_t k = 0; k < 4; ++k) {
            if (weights.weight[k] <= 0 || weights.joint[k] >= sides.size()) continue;
            const int32_t side = sides[weights.joint[k]];
            total += weights.weight[k];
            if (side >= 0) hand[side] += weights.weight[k];
        }
        for (int32_t side : {0, 1}) {
            if (hand[side] > total * 0.5f && hand[1 - side] == 0) vertexSide[i] = side;
        }
    }
    std::vector<uint32_t> slot(vertexSide.size(), UINT32_MAX);
    std::vector<uint32_t> corners;
    for (size_t face = 0; face < mesh.Faces().size(); ++face) {
        const Face& f = mesh.Faces()[face];
        if ((f.flags & kHidden) || f.corners < 3) continue;
        const auto vertices = mesh.FaceVertices(static_cast<int32_t>(face));
        const int32_t side = vertexSide[vertices.front()];
        if (side < 0 || std::any_of(vertices.begin(), vertices.end(), [&](int32_t vertex) { return vertexSide[vertex] != side; })) continue;
        for (int32_t vertex : vertices) if (slot[vertex] == UINT32_MAX) {
            slot[vertex] = static_cast<uint32_t>(_vertices.size());
            _vertices.push_back(static_cast<uint32_t>(vertex));
        }
        corners.clear();
        if (vertices.size() == 3) corners = {0, 1, 2};
        else FaceTriangles(mesh, static_cast<int32_t>(face), corners);
        for (size_t k = 0; k + 2 < corners.size(); k += 3) {
            _triangles[side].push_back({slot[vertices[corners[k]]], slot[vertices[corners[k + 1]]], slot[vertices[corners[k + 2]]]});
        }
    }
}

std::optional<double> HandContact::Gap(const std::vector<double>& world, const V3& span) const {
    if (!Available() || Dot(span, span) < 1e-12) return std::nullopt;
    const V3 z = Unit(span);
    const V3 x = Unit(Cross(z, std::abs(z[0]) < 0.75 ? V3{1, 0, 0} : V3{0, 1, 0}));
    const V3 y = Cross(z, x);
    std::vector<V3> points;
    points.reserve(_vertices.size());
    for (uint32_t vertex : _vertices) {
        const V3 p = PosedVertex(*_mesh, vertex, world);
        points.push_back({Dot(x, p), Dot(y, p), Dot(z, p)});
    }
    std::array<std::vector<ProjectedTriangle>, 2> projected;
    for (size_t side = 0; side < _triangles.size(); ++side) {
        projected[side].reserve(_triangles[side].size());
        for (const auto& tri : _triangles[side]) Project(points[tri[0]], points[tri[1]], points[tri[2]], projected[side]);
    }
    auto& right = projected[1];
    std::sort(right.begin(), right.end(), [](const auto& a, const auto& b) { return a.lo[0] < b.lo[0]; });
    double depth = -std::numeric_limits<double>::infinity();
    for (const auto& left : projected[0]) {
        for (const auto& r : right) {
            if (r.lo[0] > left.hi[0]) break;
            if (r.hi[0] < left.lo[0] || r.lo[1] > left.hi[1] || r.hi[1] < left.lo[1] || r.hi[2] - left.lo[2] <= depth) continue;
            Separate(left, r, depth);
        }
    }
    return std::isfinite(depth) ? std::optional<double>(-depth) : std::nullopt;
}

} // namespace magerie::mesh::retarget
