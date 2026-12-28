#include "mesh/MeshGizmo.h"

#include "mesh/MeshPick.h"
#include "mesh/MeshPrimitives.h"

#include <algorithm>
#include <cmath>
#include <limits>

namespace magerie::mesh {

namespace {

constexpr double kPi = 3.14159265358979323846;
constexpr double kHandleSlop = 7.0;       // px either side of a line handle
constexpr double kCentreRadius = 9.0;     // px: Move's and Scale's centre
constexpr double kViewRingFactor = 1.18;  // Rotate's outer ring, x the axis length
constexpr double kSnapReach = 30.0;       // px: V and C snap within this of the pointer
constexpr int kRingSides = 64;

const double kWorldAxes[3][3] = {{1, 0, 0}, {0, 1, 0}, {0, 0, 1}};
using Axes = const double (*)[3];

double Dot(const double* a, const double* b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }

// World metres per screen pixel at a point's depth.
double PerPixel(const PickView& v, const double p[3]) {
    double sx, sy, depth;
    if (v.camera.ortho || !Project(v.camera, v.Aspect(), v.width, v.height, p, sx, sy, depth)) depth = v.camera.distance;
    double s, c;
    DetSinCos(v.camera.fovY * 0.5 / 360.0, s, c);
    return 2.0 * depth * (s / c) / std::max(1.0, v.height);
}

bool Screen(const PickView& v, const double p[3], double& x, double& y) {
    double depth;
    return Project(v.camera, v.Aspect(), v.width, v.height, p, x, y, depth);
}

double SegDist(double px, double py, double ax, double ay, double bx, double by) {
    const double dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    const double u = len2 > 1e-12 ? std::clamp(((px - ax) * dx + (py - ay) * dy) / len2, 0.0, 1.0) : 0.0;
    return std::hypot(ax + dx * u - px, ay + dy * u - py);
}

int AxisOf(GizmoHandle h) {
    switch (h) {
        case GizmoHandle::X: return 0;
        case GizmoHandle::Y: return 1;
        case GizmoHandle::Z: return 2;
        default: return -1;
    }
}

// A plane handle's normal axis: XY is normal to Z.
int PlaneNormalOf(GizmoHandle h) {
    switch (h) {
        case GizmoHandle::XY: return 2;
        case GizmoHandle::YZ: return 0;
        case GizmoHandle::ZX: return 1;
        default: return -1;
    }
}

uint8_t ColourOf(int axis, bool hot) { return hot ? kGizmoActive : static_cast<uint8_t>(kGizmoX + axis); }

void Corner(Axes ax, const double pivot[3], int a, double ta, int b, double tb, double out[3]) {
    for (int k = 0; k < 3; ++k) out[k] = pivot[k] + ax[a][k] * ta + ax[b][k] * tb;
}

// Move's plane squares: between 0.22 and 0.42 of the axis length.
constexpr double kPlaneNear = 0.22, kPlaneFar = 0.42;

bool PlaneQuad(Axes ax, const PickView& v, const double pivot[3], double L, int a, int b, double xs[4], double ys[4]) {
    const double t[4][2] = {{kPlaneNear, kPlaneNear}, {kPlaneFar, kPlaneNear}, {kPlaneFar, kPlaneFar}, {kPlaneNear, kPlaneFar}};
    for (int i = 0; i < 4; ++i) {
        double p[3];
        Corner(ax, pivot, a, t[i][0] * L, b, t[i][1] * L, p);
        if (!Screen(v, p, xs[i], ys[i])) return false;
    }
    return true;
}

bool InsideQuad(const double xs[4], const double ys[4], double x, double y) {
    // Same side of every edge (either winding).
    int pos = 0, neg = 0;
    for (int i = 0; i < 4; ++i) {
        const int j = (i + 1) % 4;
        const double c = (xs[j] - xs[i]) * (y - ys[i]) - (ys[j] - ys[i]) * (x - xs[i]);
        if (c > 0) ++pos;
        if (c < 0) ++neg;
    }
    return pos == 0 || neg == 0;
}

void RingPoints(Axes ax, const PickView& v, const double pivot[3], double L, int axis, std::vector<double>& xy) {
    xy.clear();
    const int a = (axis + 1) % 3, b = (axis + 2) % 3;
    for (int i = 0; i <= kRingSides; ++i) {
        const double t = 2 * kPi * i / kRingSides;
        double p[3];
        Corner(ax, pivot, a, std::cos(t) * L, b, std::sin(t) * L, p);
        double x, y;
        if (!Screen(v, p, x, y)) { xy.clear(); return; }
        xy.push_back(x);
        xy.push_back(y);
    }
}

double RingDistance(const std::vector<double>& xy, double x, double y) {
    double best = std::numeric_limits<double>::infinity();
    for (size_t i = 0; i + 3 < xy.size(); i += 2) best = std::min(best, SegDist(x, y, xy[i], xy[i + 1], xy[i + 2], xy[i + 3]));
    return best;
}

// A turn about the unit axis (x, y, z), column-major.
void Rodrigues(double x, double y, double z, double cs, double sn, double ic, double m[16]) {
    m[0] = cs + x * x * ic;     m[4] = x * y * ic - z * sn; m[8] = x * z * ic + y * sn;
    m[1] = y * x * ic + z * sn; m[5] = cs + y * y * ic;     m[9] = y * z * ic - x * sn;
    m[2] = z * x * ic - y * sn; m[6] = z * y * ic + x * sn; m[10] = cs + z * z * ic;
}

void Identity(double m[16]) {
    for (int i = 0; i < 16; ++i) m[i] = (i % 5 == 0) ? 1.0 : 0.0;
}

// A scale by s along the unit axis a (I + (s - 1) a a^T), or of all three
// when a is null; column-major, no translation.
void ScaleMatrix(const double* a, double s, double m[16]) {
    Identity(m);
    for (int r = 0; r < 3; ++r)
        for (int c = 0; c < 3; ++c) m[c * 4 + r] = a ? (r == c ? 1.0 : 0.0) + (s - 1) * a[r] * a[c] : (r == c ? s : 0.0);
}

// The point on line (p + t a) nearest the ray (o + s d); false when they are
// parallel on screen (an axis seen end on).
bool AxisParam(const double p[3], const double a[3], const double o[3], const double d[3], double& t) {
    const double w0[3] = {p[0] - o[0], p[1] - o[1], p[2] - o[2]};
    const double b = Dot(a, d), dd = Dot(a, w0), e = Dot(d, w0);
    const double denom = 1.0 - b * b;
    if (std::fabs(denom) < 1e-6) return false;
    t = (b * e - dd) / denom;
    return true;
}

bool RayPlane(const double o[3], const double d[3], const double p[3], const double n[3], double hit[3]) {
    const double dn = Dot(d, n);
    if (std::fabs(dn) < 1e-9) return false;
    const double w[3] = {p[0] - o[0], p[1] - o[1], p[2] - o[2]};
    const double s = Dot(w, n) / dn;
    if (s <= 0) return false;
    for (int k = 0; k < 3; ++k) hit[k] = o[k] + d[k] * s;
    return true;
}

double ScreenAngle(const PickView& v, const double pivot[3], double sx, double sy) {
    double px, py;
    Screen(v, pivot, px, py);
    return std::atan2(-(sy - py), sx - px);  // y up, counter-clockwise positive
}

// Where V or C would snap a move: the nearest vertex (or point on an edge) on
// screen to the pointer, among those that are not moving.
bool SnapTarget(const PickView& v, const GizmoSnapContext& c, double sx, double sy, double out[3]) {
    if (!c.mesh || (c.snap != GizmoSnap::Vertex && c.snap != GizmoSnap::Edge)) return false;
    const auto& verts = c.mesh->Vertices();
    auto moving = [&](int32_t i) { return c.moving && static_cast<size_t>(i) < c.moving->size() && (*c.moving)[static_cast<size_t>(i)]; };
    double best = kSnapReach;
    bool found = false;
    if (c.snap == GizmoSnap::Vertex) {
        for (size_t i = 0; i < verts.size(); ++i) {
            if (moving(static_cast<int32_t>(i)) || (verts[i].flags & kHidden)) continue;
            const double p[3] = {verts[i].co[0], verts[i].co[1], verts[i].co[2]};
            double x, y;
            if (!Screen(v, p, x, y)) continue;
            const double d = std::hypot(x - sx, y - sy);
            if (d < best) { best = d; found = true; for (int k = 0; k < 3; ++k) out[k] = p[k]; }
        }
        return found;
    }
    for (const Edge& e : c.mesh->Edges()) {
        if (moving(e.v[0]) || moving(e.v[1])) continue;
        const float* a = verts[static_cast<size_t>(e.v[0])].co;
        const float* b = verts[static_cast<size_t>(e.v[1])].co;
        const double pa[3] = {a[0], a[1], a[2]}, pb[3] = {b[0], b[1], b[2]};
        double ax, ay, bx, by;
        if (!Screen(v, pa, ax, ay) || !Screen(v, pb, bx, by)) continue;
        const double dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
        const double u = len2 > 1e-12 ? std::clamp(((sx - ax) * dx + (sy - ay) * dy) / len2, 0.0, 1.0) : 0.0;
        const double d = std::hypot(ax + dx * u - sx, ay + dy * u - sy);
        if (d < best) {
            best = d;
            found = true;
            for (int k = 0; k < 3; ++k) out[k] = pa[k] + (pb[k] - pa[k]) * u;
        }
    }
    return found;
}

} // namespace

GizmoFrame::GizmoFrame() {
    for (int i = 0; i < 3; ++i)
        for (int k = 0; k < 3; ++k) axes[i][k] = kWorldAxes[i][k];
}

GizmoFrame GizmoFrame::Of(const double rows[3][3]) {
    GizmoFrame f;
    for (int i = 0; i < 3; ++i)
        for (int k = 0; k < 3; ++k) f.axes[i][k] = rows[i][k];
    f.world = false;
    return f;
}

const char* GizmoToolWord(GizmoTool tool) {
    switch (tool) {
        case GizmoTool::Rotate: return "rotate";
        case GizmoTool::Scale: return "scale";
        default: return "move";
    }
}

void DrawGizmo(GizmoTool tool, const PickView& v, const double pivot[3], GizmoHandle hot, GizmoShapes& out, const GizmoFrame& frame) {
    Axes ax = frame.axes;
    out = GizmoShapes{};
    if (tool == GizmoTool::Select) return;
    double px, py;
    if (!Screen(v, pivot, px, py)) return;
    const double L = kGizmoScreenLength * PerPixel(v, pivot);
    const float fx = static_cast<float>(px), fy = static_cast<float>(py);

    if (tool == GizmoTool::Rotate) {
        std::vector<double> xy;
        for (int axis = 0; axis < 3; ++axis) {
            if (frame.only >= 0 && frame.only != axis) continue;
            RingPoints(ax, v, pivot, L, axis, xy);
            const uint8_t col = ColourOf(axis, AxisOf(hot) == axis);
            for (size_t i = 0; i + 3 < xy.size(); i += 2)
                out.segments.push_back({static_cast<float>(xy[i]), static_cast<float>(xy[i + 1]), static_cast<float>(xy[i + 2]),
                                        static_cast<float>(xy[i + 3]), 2.0f, col});
        }
        if (frame.only >= 0) {
            out.discs.push_back({fx, fy, 3.0f, kGizmoView});
            return;
        }
        const double R = kGizmoScreenLength * kViewRingFactor;
        const uint8_t col = hot == GizmoHandle::View ? kGizmoActive : kGizmoView;
        for (int i = 0; i < kRingSides; ++i) {
            const double t0 = 2 * kPi * i / kRingSides, t1 = 2 * kPi * (i + 1) / kRingSides;
            out.segments.push_back({static_cast<float>(px + R * std::cos(t0)), static_cast<float>(py + R * std::sin(t0)),
                                    static_cast<float>(px + R * std::cos(t1)), static_cast<float>(py + R * std::sin(t1)), 1.5f, col});
        }
        out.discs.push_back({fx, fy, 3.0f, kGizmoView});
        return;
    }

    if (tool == GizmoTool::Move) {
        for (int a = 0; a < 3; ++a) {
            const int b = (a + 1) % 3;
            const int normal = 3 - a - b;
            double xs[4], ys[4];
            if (!PlaneQuad(ax, v, pivot, L, a, b, xs, ys)) continue;
            const bool on = PlaneNormalOf(hot) == normal;
            const uint8_t col = on ? kGizmoActive : static_cast<uint8_t>(kGizmoPlaneX + normal);
            out.triangles.push_back({static_cast<float>(xs[0]), static_cast<float>(ys[0]), static_cast<float>(xs[1]), static_cast<float>(ys[1]),
                                     static_cast<float>(xs[2]), static_cast<float>(ys[2]), col});
            out.triangles.push_back({static_cast<float>(xs[0]), static_cast<float>(ys[0]), static_cast<float>(xs[2]), static_cast<float>(ys[2]),
                                     static_cast<float>(xs[3]), static_cast<float>(ys[3]), col});
        }
    }
    for (int axis = 0; axis < 3; ++axis) {
        double tip[3];
        for (int k = 0; k < 3; ++k) tip[k] = pivot[k] + ax[axis][k] * L;
        double tx, ty;
        if (!Screen(v, tip, tx, ty)) continue;
        const uint8_t col = ColourOf(axis, AxisOf(hot) == axis);
        const double dx = tx - px, dy = ty - py, len = std::hypot(dx, dy);
        if (len < 1e-3) continue;  // seen end on
        const double ux = dx / len, uy = dy / len;
        if (tool == GizmoTool::Move) {
            // The shaft stops where the arrow head starts.
            const double head = std::min(16.0, len * 0.3);
            const double bx = tx - ux * head, by = ty - uy * head;
            out.segments.push_back({fx, fy, static_cast<float>(bx), static_cast<float>(by), 2.0f, col});
            out.triangles.push_back({static_cast<float>(tx), static_cast<float>(ty), static_cast<float>(bx - uy * 6), static_cast<float>(by + ux * 6),
                                     static_cast<float>(bx + uy * 6), static_cast<float>(by - ux * 6), col});
        } else {
            out.segments.push_back({fx, fy, static_cast<float>(tx), static_cast<float>(ty), 2.0f, col});
            const float h = 5.5f;
            const float cx = static_cast<float>(tx), cy = static_cast<float>(ty);
            out.triangles.push_back({cx - h, cy - h, cx + h, cy - h, cx + h, cy + h, col});
            out.triangles.push_back({cx - h, cy - h, cx + h, cy + h, cx - h, cy + h, col});
        }
    }
    const uint8_t centre = hot == GizmoHandle::View ? kGizmoActive : kGizmoView;
    if (tool == GizmoTool::Scale) {
        const float h = 6.5f;
        out.triangles.push_back({fx - h, fy - h, fx + h, fy - h, fx + h, fy + h, centre});
        out.triangles.push_back({fx - h, fy - h, fx + h, fy + h, fx - h, fy + h, centre});
    } else {
        out.discs.push_back({fx, fy, 6.0f, kGizmoShadow});
        out.discs.push_back({fx, fy, 4.5f, centre});
    }
}

GizmoHandle HitGizmo(GizmoTool tool, const PickView& v, const double pivot[3], double sx, double sy, const GizmoFrame& frame) {
    Axes ax = frame.axes;
    if (tool == GizmoTool::Select) return GizmoHandle::None;
    double px, py;
    if (!Screen(v, pivot, px, py)) return GizmoHandle::None;
    const double L = kGizmoScreenLength * PerPixel(v, pivot);
    const GizmoHandle axisHandle[3] = {GizmoHandle::X, GizmoHandle::Y, GizmoHandle::Z};

    if (tool == GizmoTool::Rotate) {
        GizmoHandle best = GizmoHandle::None;
        double bestD = kHandleSlop;
        std::vector<double> xy;
        for (int axis = 0; axis < 3; ++axis) {
            if (frame.only >= 0 && frame.only != axis) continue;
            RingPoints(ax, v, pivot, L, axis, xy);
            const double d = RingDistance(xy, sx, sy);
            if (d <= bestD) { bestD = d; best = axisHandle[axis]; }
        }
        if (frame.only >= 0) return best;
        const double ring = std::fabs(std::hypot(sx - px, sy - py) - kGizmoScreenLength * kViewRingFactor);
        if (ring <= bestD) best = GizmoHandle::View;
        return best;
    }

    if (std::hypot(sx - px, sy - py) <= kCentreRadius) return GizmoHandle::View;
    GizmoHandle best = GizmoHandle::None;
    double bestD = kHandleSlop;
    for (int axis = 0; axis < 3; ++axis) {
        double tip[3], tx, ty;
        for (int k = 0; k < 3; ++k) tip[k] = pivot[k] + ax[axis][k] * L;
        if (!Screen(v, tip, tx, ty)) continue;
        const double d = SegDist(sx, sy, px, py, tx, ty);
        if (d <= bestD) { bestD = d; best = axisHandle[axis]; }
    }
    if (best != GizmoHandle::None || tool != GizmoTool::Move) return best;
    const GizmoHandle planeHandle[3] = {GizmoHandle::YZ, GizmoHandle::ZX, GizmoHandle::XY};
    for (int a = 0; a < 3; ++a) {
        const int b = (a + 1) % 3;
        double xs[4], ys[4];
        if (PlaneQuad(ax, v, pivot, L, a, b, xs, ys) && InsideQuad(xs, ys, sx, sy)) return planeHandle[3 - a - b];
    }
    return GizmoHandle::None;
}

bool BeginGizmoDrag(GizmoDrag& drag, GizmoTool tool, GizmoHandle handle, const PickView& v, const double pivot[3], double sx, double sy,
                    const GizmoFrame& frame) {
    drag = GizmoDrag{};
    drag.frame = frame;
    Axes ax = drag.frame.axes;
    drag.tool = tool;
    drag.handle = handle;
    for (int k = 0; k < 3; ++k) drag.pivot[k] = pivot[k];
    drag.startX = sx;
    drag.startY = sy;
    if (tool == GizmoTool::Rotate) {
        drag.lastAngle = ScreenAngle(v, pivot, sx, sy);
        return true;
    }
    if (tool != GizmoTool::Move) return true;
    double o[3], d[3];
    RayAt(v.camera, v.Aspect(), v.width, v.height, sx, sy, o, d);
    const int axis = AxisOf(handle);
    if (axis >= 0) return AxisParam(pivot, ax[axis], o, d, drag.startT);
    double n[3];
    const int normal = PlaneNormalOf(handle);
    if (normal >= 0) {
        for (int k = 0; k < 3; ++k) n[k] = ax[normal][k];
    } else {
        const CameraBasis b = BasisOf(v.camera);
        for (int k = 0; k < 3; ++k) n[k] = b.forward[k];
    }
    return RayPlane(o, d, pivot, n, drag.startHit);
}

void GizmoDragMatrix(GizmoDrag& drag, const PickView& v, double sx, double sy, const GizmoSnapContext& c, double m[16]) {
    Identity(m);
    Axes ax = drag.frame.axes;
    const int axis = AxisOf(drag.handle);
    const CameraBasis basis = BasisOf(v.camera);
    const double toEye[3] = {-basis.forward[0], -basis.forward[1], -basis.forward[2]};

    if (drag.tool == GizmoTool::Move) {
        double o[3], d[3], t[3] = {0, 0, 0};
        RayAt(v.camera, v.Aspect(), v.width, v.height, sx, sy, o, d);
        double plane[3] = {0, 0, 0};   // the plane a constrained snap keeps to
        bool constrainAxis = false, constrainPlane = false;
        if (axis >= 0) {
            double s;
            if (AxisParam(drag.pivot, ax[axis], o, d, s))
                for (int k = 0; k < 3; ++k) t[k] = ax[axis][k] * (s - drag.startT);
            constrainAxis = true;
        } else {
            const int normal = PlaneNormalOf(drag.handle);
            for (int k = 0; k < 3; ++k) plane[k] = normal >= 0 ? ax[normal][k] : basis.forward[k];
            double hit[3];
            if (RayPlane(o, d, drag.pivot, plane, hit))
                for (int k = 0; k < 3; ++k) t[k] = hit[k] - drag.startHit[k];
            constrainPlane = normal >= 0;
        }
        double target[3];
        if (SnapTarget(v, c, sx, sy, target)) {
            for (int k = 0; k < 3; ++k) t[k] = target[k] - drag.pivot[k];
            if (constrainAxis) {
                const double along = Dot(t, ax[axis]);
                for (int k = 0; k < 3; ++k) t[k] = ax[axis][k] * along;
            } else if (constrainPlane) {
                const double off = Dot(t, plane);
                for (int k = 0; k < 3; ++k) t[k] -= plane[k] * off;
            }
        } else if (c.snap == GizmoSnap::Grid && c.gridStep > 0 && !drag.frame.world) {
            // A turned frame (Normal, Custom): the travel along each free
            // axis of the frame in whole steps.
            double snapped[3] = {0, 0, 0};
            for (int k = 0; k < 3; ++k) {
                const double along = Dot(t, ax[k]);
                const bool free = constrainAxis ? k == axis : (constrainPlane ? std::fabs(Dot(ax[k], plane)) < 0.5 : true);
                const double q = free ? std::round(along / c.gridStep) * c.gridStep : 0.0;
                for (int j = 0; j < 3; ++j) snapped[j] += ax[k][j] * q;
            }
            for (int k = 0; k < 3; ++k) t[k] = snapped[k];
        } else if (c.snap == GizmoSnap::Grid && c.gridStep > 0) {
            // The pivot lands on the grid along every free axis.
            for (int k = 0; k < 3; ++k) {
                const bool free = constrainAxis ? k == axis : (constrainPlane ? plane[k] == 0 : true);
                if (!free) continue;
                t[k] = std::round((drag.pivot[k] + t[k]) / c.gridStep) * c.gridStep - drag.pivot[k];
            }
        }
        m[12] = t[0];
        m[13] = t[1];
        m[14] = t[2];
        return;
    }

    if (drag.tool == GizmoTool::Rotate) {
        const double now = ScreenAngle(v, drag.pivot, sx, sy);
        double delta = now - drag.lastAngle;
        while (delta > kPi) delta -= 2 * kPi;
        while (delta < -kPi) delta += 2 * kPi;
        drag.lastAngle = now;
        drag.angle += delta;
        double a[3];
        for (int k = 0; k < 3; ++k) a[k] = axis >= 0 ? ax[axis][k] : toEye[k];
        // A turn counter-clockwise on screen is a positive turn about an
        // axis that points at the viewer.
        double theta = drag.angle * (Dot(a, toEye) >= 0 ? 1.0 : -1.0);
        if (c.snap == GizmoSnap::Grid) theta = std::round(theta / (kPi / 12)) * (kPi / 12);  // 15 degrees
        const double cs = std::cos(theta), sn = std::sin(theta), ic = 1 - cs;
        const double x = a[0], y = a[1], z = a[2];
        Rodrigues(x, y, z, cs, sn, ic, m);
        return;
    }

    if (drag.tool == GizmoTool::Scale) {
        double px, py;
        Screen(v, drag.pivot, px, py);
        double s = 1.0;
        if (axis >= 0) {
            double tip[3], tx, ty;
            const double L = kGizmoScreenLength * PerPixel(v, drag.pivot);
            for (int k = 0; k < 3; ++k) tip[k] = drag.pivot[k] + ax[axis][k] * L;
            Screen(v, tip, tx, ty);
            const double dx = tx - px, dy = ty - py, len = std::hypot(dx, dy);
            if (len > 1e-3) s = 1.0 + ((sx - drag.startX) * dx + (sy - drag.startY) * dy) / (len * len);
        } else {
            // The centre: the drag's direction decides, not its distance
            // from the pivot (which flipped the sense once the pointer
            // crossed the middle). Right or up grows, left or
            // down shrinks, doubling or halving per handle length of travel:
            // never zero, never negative.
            const double travel = (sx - drag.startX) - (sy - drag.startY);
            s = std::exp2(travel / kGizmoScreenLength);
        }
        if (c.snap == GizmoSnap::Grid) {
            s = std::round(s * 10.0) / 10.0;
            if (axis < 0) s = std::max(s, 0.1);
        }
        if (std::fabs(s) < 1e-3) s = s < 0 ? -1e-3 : 1e-3;
        ScaleMatrix(axis >= 0 ? ax[axis] : nullptr, s, m);
    }
}

bool GizmoTakesNumber(const GizmoDrag& drag) {
    if (drag.handle == GizmoHandle::None) return false;
    if (drag.tool == GizmoTool::Move) return AxisOf(drag.handle) >= 0;
    if (drag.tool == GizmoTool::Rotate) return AxisOf(drag.handle) >= 0 || drag.handle == GizmoHandle::View;
    return drag.tool == GizmoTool::Scale && (AxisOf(drag.handle) >= 0 || drag.handle == GizmoHandle::View);
}

void GizmoTypedMatrix(const GizmoDrag& drag, const PickView& v, double value, double m[16]) {
    Identity(m);
    Axes ax = drag.frame.axes;
    if (!GizmoTakesNumber(drag) || !std::isfinite(value)) return;
    const int axis = AxisOf(drag.handle);
    if (drag.tool == GizmoTool::Move) {
        for (int k = 0; k < 3; ++k) m[12 + k] = ax[axis][k] * value;
    } else if (drag.tool == GizmoTool::Rotate) {
        // About the frame's axis by the right hand; the view ring turns
        // counter-clockwise on screen.
        double a[3];
        const CameraBasis basis = BasisOf(v.camera);
        for (int k = 0; k < 3; ++k) a[k] = axis >= 0 ? ax[axis][k] : -basis.forward[k];
        const double theta = value * kPi / 180.0;
        Rodrigues(a[0], a[1], a[2], std::cos(theta), std::sin(theta), 1 - std::cos(theta), m);
    } else {
        const double s = std::fabs(value) < 1e-3 ? (value < 0 ? -1e-3 : 1e-3) : value;
        ScaleMatrix(axis >= 0 ? ax[axis] : nullptr, s, m);
    }
}

const char* GizmoAxisWord(const GizmoDrag& drag) {
    switch (AxisOf(drag.handle)) {
        case 0: return "X";
        case 1: return "Y";
        case 2: return "Z";
        default: return "";
    }
}

} // namespace magerie::mesh
