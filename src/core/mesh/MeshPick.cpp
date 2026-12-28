#include "mesh/MeshPick.h"

#include <algorithm>
#include <cmath>
#include <limits>

namespace magerie::mesh {

namespace {

// Möller-Trumbore: t along the ray and the hit's barycentrics (u towards
// b, v towards c), or false.
bool RayTriangleUV(const double o[3], const double d[3], const float* a, const float* b, const float* c, double& t, double& u, double& v) {
    const double e1[3] = {b[0] - a[0], b[1] - a[1], b[2] - a[2]};
    const double e2[3] = {c[0] - a[0], c[1] - a[1], c[2] - a[2]};
    const double p[3] = {d[1] * e2[2] - d[2] * e2[1], d[2] * e2[0] - d[0] * e2[2], d[0] * e2[1] - d[1] * e2[0]};
    const double det = e1[0] * p[0] + e1[1] * p[1] + e1[2] * p[2];
    if (std::fabs(det) < 1e-14) return false;
    const double inv = 1.0 / det;
    const double s[3] = {o[0] - a[0], o[1] - a[1], o[2] - a[2]};
    u = (s[0] * p[0] + s[1] * p[1] + s[2] * p[2]) * inv;
    if (u < 0.0 || u > 1.0) return false;
    const double q[3] = {s[1] * e1[2] - s[2] * e1[1], s[2] * e1[0] - s[0] * e1[2], s[0] * e1[1] - s[1] * e1[0]};
    v = (d[0] * q[0] + d[1] * q[1] + d[2] * q[2]) * inv;
    if (v < 0.0 || u + v > 1.0) return false;
    t = (e2[0] * q[0] + e2[1] * q[1] + e2[2] * q[2]) * inv;
    return t > 1e-9;
}

bool RayTriangle(const double o[3], const double d[3], const float* a, const float* b, const float* c, double& t) {
    double u, v;
    return RayTriangleUV(o, d, a, b, c, t, u, v);
}

// Never picked: a hidden or locked part's (a locked surface still hides what is behind it).
bool Hidden(const Vertex& v) { return (v.flags & kUntouchable) != 0; }

// A whole angle is a multiple of 90 degrees, to a hair.
bool Square(double degrees) {
    const double r = std::fmod(std::fabs(degrees), 90.0);
    return r < 1e-6 || 90.0 - r < 1e-6;
}

// Distance from p to segment ab in 2D, and the parameter of the nearest point.
double SegmentDistance(double px, double py, double ax, double ay, double bx, double by, double& u) {
    const double dx = bx - ax, dy = by - ay;
    const double len2 = dx * dx + dy * dy;
    u = len2 > 1e-12 ? std::clamp(((px - ax) * dx + (py - ay) * dy) / len2, 0.0, 1.0) : 0.0;
    const double cx = ax + dx * u - px, cy = ay + dy * u - py;
    return std::sqrt(cx * cx + cy * cy);
}

void FaceCentre(const MeshData& m, int32_t f, double out[3]) {
    out[0] = out[1] = out[2] = 0;
    const std::vector<int32_t> vs = m.FaceVertices(f);
    for (int32_t v : vs)
        for (int k = 0; k < 3; ++k) out[k] += m.Vertices()[static_cast<size_t>(v)].co[k];
    const double n = vs.empty() ? 1.0 : static_cast<double>(vs.size());
    for (int k = 0; k < 3; ++k) out[k] /= n;
}

bool Inside(double x, double y, double x0, double y0, double x1, double y1) {
    return x >= std::min(x0, x1) && x <= std::max(x0, x1) && y >= std::min(y0, y1) && y <= std::max(y0, y1);
}

} // namespace

int32_t RayFace(const MeshData& m, const double o[3], const double d[3], double& tBest, int32_t part) {
    tBest = std::numeric_limits<double>::infinity();
    int32_t best = kNone;
    const auto& verts = m.Vertices();
    for (size_t fi = 0; fi < m.Faces().size(); ++fi) {
        if ((m.Faces()[fi].flags & kHidden) != 0) continue;
        if (part >= 0 && m.Faces()[fi].material != part) continue;
        const std::vector<int32_t> vs = m.FaceVertices(static_cast<int32_t>(fi));
        // A fan: exact for the convex faces box modeling makes.
        for (size_t i = 1; i + 1 < vs.size(); ++i) {
            double t;
            if (RayTriangle(o, d, verts[static_cast<size_t>(vs[0])].co, verts[static_cast<size_t>(vs[i])].co,
                            verts[static_cast<size_t>(vs[i + 1])].co, t) && t < tBest) {
                tBest = t;
                best = static_cast<int32_t>(fi);
            }
        }
    }
    return best;
}

int32_t PickSurface(const MeshData& m, const PickView& view, double sx, double sy, double uv[2]) {
    double o[3], d[3];
    RayAt(view.camera, view.Aspect(), view.width, view.height, sx, sy, o, d);
    double tBest = std::numeric_limits<double>::infinity();
    int32_t best = kNone;
    const auto& verts = m.Vertices();
    const auto& loops = m.Loops();
    for (size_t fi = 0; fi < m.Faces().size(); ++fi) {
        if ((m.Faces()[fi].flags & kHidden) != 0) continue;
        const std::vector<int32_t> ls = m.FaceLoops(static_cast<int32_t>(fi));
        for (size_t i = 1; i + 1 < ls.size(); ++i) {
            const Loop& a = loops[static_cast<size_t>(ls[0])];
            const Loop& b = loops[static_cast<size_t>(ls[i])];
            const Loop& c = loops[static_cast<size_t>(ls[i + 1])];
            double t, bu, bv;
            if (!RayTriangleUV(o, d, verts[static_cast<size_t>(a.v)].co, verts[static_cast<size_t>(b.v)].co,
                               verts[static_cast<size_t>(c.v)].co, t, bu, bv) || t >= tBest) continue;
            tBest = t;
            best = static_cast<int32_t>(fi);
            for (int k = 0; k < 2; ++k) uv[k] = (1.0 - bu - bv) * a.uv[k] + bu * b.uv[k] + bv * c.uv[k];
        }
    }
    return best;
}

double SurfaceScale(const MeshData& m, const PickView& view, int32_t face) {
    if (face < 0 || static_cast<size_t>(face) >= m.Faces().size()) return 0.0;
    const auto& verts = m.Vertices();
    const auto& loops = m.Loops();
    const std::vector<int32_t> ls = m.FaceLoops(face);
    double screenArea = 0.0, uvArea = 0.0;
    std::vector<double> sx(ls.size()), sy(ls.size());
    for (size_t i = 0; i < ls.size(); ++i) {
        const auto& co = verts[static_cast<size_t>(loops[static_cast<size_t>(ls[i])].v)].co;
        const double p[3] = {co[0], co[1], co[2]};
        double depth;
        if (!Project(view.camera, view.Aspect(), view.width, view.height, p, sx[i], sy[i], depth)) return 0.0;
    }
    for (size_t i = 1; i + 1 < ls.size(); ++i) {
        const Loop& a = loops[static_cast<size_t>(ls[0])];
        const Loop& b = loops[static_cast<size_t>(ls[i])];
        const Loop& c = loops[static_cast<size_t>(ls[i + 1])];
        screenArea += std::fabs((sx[i] - sx[0]) * (sy[i + 1] - sy[0]) - (sx[i + 1] - sx[0]) * (sy[i] - sy[0])) * 0.5;
        uvArea += std::fabs((b.uv[0] - a.uv[0]) * (c.uv[1] - a.uv[1]) - (c.uv[0] - a.uv[0]) * (b.uv[1] - a.uv[1])) * 0.5;
    }
    return uvArea > 1e-12 ? std::sqrt(screenArea / uvArea) : 0.0;
}

bool VisibleFromEye(const MeshData& m, const OrbitCamera& camera, const double p[3]) {
    const CameraBasis b = BasisOf(camera);
    double d[3] = {p[0] - b.eye[0], p[1] - b.eye[1], p[2] - b.eye[2]};
    double origin[3] = {b.eye[0], b.eye[1], b.eye[2]};
    if (camera.ortho) {
        // Along the view, from the point's place on the eye's plane.
        const double depth = d[0] * b.forward[0] + d[1] * b.forward[1] + d[2] * b.forward[2];
        for (int k = 0; k < 3; ++k) {
            d[k] = b.forward[k] * depth;
            origin[k] = p[k] - d[k];
        }
    }
    const double dist = std::sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]);
    if (dist < 1e-12) return true;
    for (double& x : d) x /= dist;
    double t;
    if (RayFace(m, origin, d, t) == kNone) return true;
    // A face through the point itself (one it belongs to) does not hide it.
    return t >= dist * (1.0 - 1e-4) - 1e-5;
}

PickHit Pick(const MeshData& m, const PickView& view, PickKind kind, double sx, double sy) {
    PickHit hit;
    hit.kind = kind;
    const double aspect = view.Aspect();
    if (kind == PickKind::Object || kind == PickKind::Face) {
        double o[3], d[3], t;
        RayAt(view.camera, aspect, view.width, view.height, sx, sy, o, d);
        const int32_t f = RayFace(m, o, d, t);
        if (f == kNone || (kind == PickKind::Face && (m.Faces()[static_cast<size_t>(f)].flags & kLocked))) return hit;
        hit.index = f;
        hit.id = m.Faces()[static_cast<size_t>(f)].id;
        hit.depth = t;
        return hit;
    }
    const auto& verts = m.Vertices();
    double best = kPickRadius;
    if (kind == PickKind::Vertex) {
        for (size_t vi = 0; vi < verts.size(); ++vi) {
            if (Hidden(verts[vi])) continue;
            const double p[3] = {verts[vi].co[0], verts[vi].co[1], verts[vi].co[2]};
            double x, y, depth;
            if (!Project(view.camera, aspect, view.width, view.height, p, x, y, depth)) continue;
            const double dist = std::hypot(x - sx, y - sy);
            // Nearer on screen wins; at a tie, nearer to the eye.
            if (dist > best || (dist == best && hit.Hit() && depth >= hit.depth)) continue;
            if (!view.xray && !VisibleFromEye(m, view.camera, p)) continue;
            best = dist;
            hit.index = static_cast<int32_t>(vi);
            hit.id = verts[vi].id;
            hit.depth = depth;
        }
        return hit;
    }
    const auto& edges = m.Edges();
    for (size_t ei = 0; ei < edges.size(); ++ei) {
        const Vertex& a = verts[static_cast<size_t>(edges[ei].v[0])];
        const Vertex& b = verts[static_cast<size_t>(edges[ei].v[1])];
        if (Hidden(a) || Hidden(b)) continue;
        const double pa[3] = {a.co[0], a.co[1], a.co[2]}, pb[3] = {b.co[0], b.co[1], b.co[2]};
        double ax, ay, ad, bx, by, bd;
        if (!Project(view.camera, aspect, view.width, view.height, pa, ax, ay, ad)) continue;
        if (!Project(view.camera, aspect, view.width, view.height, pb, bx, by, bd)) continue;
        double u;
        const double dist = SegmentDistance(sx, sy, ax, ay, bx, by, u);
        if (dist > best) continue;
        // Visibility at the point nearest the pointer (screen u is close
        // enough to the 3D one for an 8 px pick).
        const double p[3] = {pa[0] + (pb[0] - pa[0]) * u, pa[1] + (pb[1] - pa[1]) * u, pa[2] + (pb[2] - pa[2]) * u};
        if (!view.xray && !VisibleFromEye(m, view.camera, p)) continue;
        best = dist;
        hit.index = static_cast<int32_t>(ei);
        hit.id = edges[ei].id;
        hit.depth = ad + (bd - ad) * u;
    }
    return hit;
}

bool FlatView(const OrbitCamera& camera) {
    return camera.ortho && Square(camera.yaw) && Square(camera.pitch);
}

std::vector<int32_t> BoxSelect(const MeshData& m, const PickView& view, PickKind kind, double x0, double y0, double x1, double y1) {
    std::vector<int32_t> out;
    const double aspect = view.Aspect();
    const auto& verts = m.Vertices();
    // In a flat view the box takes what is behind too.
    const bool through = view.xray || FlatView(view.camera);
    // Each vertex projected once: inside the box and visible.
    std::vector<int8_t> in(verts.size(), -1);
    auto vertexIn = [&](int32_t vi) {
        int8_t& s = in[static_cast<size_t>(vi)];
        if (s < 0) {
            const Vertex& v = verts[static_cast<size_t>(vi)];
            const double p[3] = {v.co[0], v.co[1], v.co[2]};
            double x, y, depth;
            s = !Hidden(v) && Project(view.camera, aspect, view.width, view.height, p, x, y, depth)
                && Inside(x, y, x0, y0, x1, y1) && (through || VisibleFromEye(m, view.camera, p)) ? 1 : 0;
        }
        return s == 1;
    };
    if (kind == PickKind::Vertex) {
        for (size_t vi = 0; vi < verts.size(); ++vi)
            if (vertexIn(static_cast<int32_t>(vi))) out.push_back(static_cast<int32_t>(vi));
    } else if (kind == PickKind::Edge) {
        for (size_t ei = 0; ei < m.Edges().size(); ++ei) {
            const Edge& e = m.Edges()[ei];
            if (vertexIn(e.v[0]) && vertexIn(e.v[1])) out.push_back(static_cast<int32_t>(ei));
        }
    } else {
        for (size_t fi = 0; fi < m.Faces().size(); ++fi) {
            if ((m.Faces()[fi].flags & kUntouchable) != 0) continue;
            double c[3], x, y, depth;
            FaceCentre(m, static_cast<int32_t>(fi), c);
            if (!Project(view.camera, aspect, view.width, view.height, c, x, y, depth) || !Inside(x, y, x0, y0, x1, y1)) continue;
            if (!through && !VisibleFromEye(m, view.camera, c)) continue;
            out.push_back(static_cast<int32_t>(fi));
        }
    }
    return out;
}

} // namespace magerie::mesh
