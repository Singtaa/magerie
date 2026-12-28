#include "mesh/MeshViewCube.h"

#include <algorithm>
#include <cmath>

namespace magerie::mesh {

namespace {

struct Axis {
    CubePart part;
    double dir[3];
    float rgb[3];
    bool positive;
};

// The grid's axis inks for X and Z (core/MeshView.h), and a green for Y.
const Axis kAxes[6] = {
    {CubePart::PosX, {1, 0, 0}, {0.89f, 0.32f, 0.32f}, true},
    {CubePart::NegX, {-1, 0, 0}, {0.89f, 0.32f, 0.32f}, false},
    {CubePart::PosY, {0, 1, 0}, {0.45f, 0.78f, 0.30f}, true},
    {CubePart::NegY, {0, -1, 0}, {0.45f, 0.78f, 0.30f}, false},
    {CubePart::PosZ, {0, 0, 1}, {0.32f, 0.52f, 0.92f}, true},
    {CubePart::NegZ, {0, 0, -1}, {0.32f, 0.52f, 0.92f}, false},
};

double Dot(const double* a, const double* b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }

// A world direction on the widget: x right, y down; depth > 0 is away.
void OnScreen(const CameraBasis& b, double cx, double cy, const double v[3], double scale, double& x, double& y, double& depth) {
    x = cx + Dot(v, b.right) * scale;
    y = cy - Dot(v, b.up) * scale;
    depth = Dot(v, b.forward);
}

// The cube's face along an axis: four corners on screen, in order.
void FaceCorners(const CameraBasis& b, double cx, double cy, const double n[3], double out[8]) {
    // Two directions across the face.
    double u[3] = {0, 0, 0}, w[3] = {0, 0, 0};
    if (std::fabs(n[0]) > 0.5) { u[1] = 1; w[2] = 1; }
    else if (std::fabs(n[1]) > 0.5) { u[0] = 1; w[2] = 1; }
    else { u[0] = 1; w[1] = 1; }
    const double su[4] = {-1, 1, 1, -1}, sw[4] = {-1, -1, 1, 1};
    for (int i = 0; i < 4; ++i) {
        double p[3];
        for (int k = 0; k < 3; ++k) p[k] = n[k] + u[k] * su[i] + w[k] * sw[i];
        double depth;
        OnScreen(b, cx, cy, p, kCubeHalf, out[i * 2], out[i * 2 + 1], depth);
    }
}

bool InsideQuad(const double q[8], double x, double y) {
    int sign = 0;
    for (int i = 0; i < 4; ++i) {
        const double ax = q[i * 2], ay = q[i * 2 + 1], bx = q[((i + 1) % 4) * 2], by = q[((i + 1) % 4) * 2 + 1];
        const double cross = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
        const int s = cross > 0 ? 1 : cross < 0 ? -1 : 0;
        if (s == 0) continue;
        if (sign == 0) sign = s;
        else if (s != sign) return false;
    }
    return true;
}

bool Facing(const CameraBasis& b, const double n[3]) { return Dot(n, b.forward) < -1e-6; }

CubeShape Disc(double x, double y, double r, float red, float green, float blue, float alpha) {
    CubeShape s;
    s.kind = CubeShape::Kind::Disc;
    s.x = static_cast<float>(x);
    s.y = static_cast<float>(y);
    s.radius = static_cast<float>(r);
    s.rgba[0] = red; s.rgba[1] = green; s.rgba[2] = blue; s.rgba[3] = alpha;
    return s;
}

} // namespace

void CubeCentre(double viewportWidth, double& cx, double& cy) {
    cx = viewportWidth - kCubeMarginRight - kCubeRadius;
    cy = kCubeTop + kCubeRadius;
}

std::vector<CubeShape> ViewCubeShapes(const CameraBasis& b, double cx, double cy, CubePart hover) {
    std::vector<CubeShape> out;
    if (hover != CubePart::None) out.push_back(Disc(cx, cy, kCubeRadius, 1, 1, 1, 0.07f));

    // Each axis and the cube, back to front by depth.
    struct Item { double depth; int axis; };   // axis -1: the cube
    Item items[7];
    for (int i = 0; i < 6; ++i) items[i] = {Dot(kAxes[i].dir, b.forward), i};
    items[6] = {0.0, -1};
    std::stable_sort(items, items + 7, [](const Item& a, const Item& c) { return a.depth > c.depth; });

    const double L[3] = {-0.45, 0.6, 0.66};
    const double lenL = std::sqrt(Dot(L, L));
    for (const Item& it : items) {
        if (it.axis < 0) {
            for (const Axis& a : kAxes) {
                if (!Facing(b, a.dir)) continue;
                double q[8];
                FaceCorners(b, cx, cy, a.dir, q);
                // Lit as the mesh is (core/MeshView.h): view-space normal.
                const double nv[3] = {Dot(a.dir, b.right), Dot(a.dir, b.up), -Dot(a.dir, b.forward)};
                const double k = 0.45 + 0.4 * std::max(0.0, Dot(nv, L) / lenL);
                const float g = static_cast<float>(std::min(1.0, 0.62 * k + (hover == CubePart::Body ? 0.14 : 0.0)));
                CubeShape s;
                s.kind = CubeShape::Kind::Polygon;
                for (double v : q) s.points.push_back(static_cast<float>(v));
                s.rgba[0] = s.rgba[1] = s.rgba[2] = g;
                s.rgba[3] = 1;
                out.push_back(std::move(s));
            }
            continue;
        }
        const Axis& a = kAxes[it.axis];
        double x, y, depth;
        OnScreen(b, cx, cy, a.dir, kCubeAxis, x, y, depth);
        const bool lit = hover == a.part;
        if (a.positive) {
            CubeShape line;
            line.kind = CubeShape::Kind::Line;
            line.points = {static_cast<float>(cx), static_cast<float>(cy), static_cast<float>(x), static_cast<float>(y)};
            line.width = 2.0f;
            line.rgba[0] = a.rgb[0]; line.rgba[1] = a.rgb[1]; line.rgba[2] = a.rgb[2]; line.rgba[3] = 1;
            out.push_back(std::move(line));
        }
        const double r = a.positive ? kCubeDisc : kCubeDiscNeg;
        if (lit) out.push_back(Disc(x, y, r + 2.0, 1, 1, 1, 0.95f));
        // The far side's discs fade a little, so the near ones read first.
        const float alpha = a.positive ? (depth > 0 ? 0.8f : 1.0f) : (lit ? 0.9f : 0.5f);
        out.push_back(Disc(x, y, r, a.rgb[0], a.rgb[1], a.rgb[2], alpha));
    }
    return out;
}

CubePart HitViewCube(const CameraBasis& b, double cx, double cy, double x, double y) {
    // The discs, nearest first.
    int order[6] = {0, 1, 2, 3, 4, 5};
    std::stable_sort(order, order + 6, [&](int i, int j) { return Dot(kAxes[i].dir, b.forward) < Dot(kAxes[j].dir, b.forward); });
    for (int i : order) {
        const Axis& a = kAxes[i];
        double ax, ay, depth;
        OnScreen(b, cx, cy, a.dir, kCubeAxis, ax, ay, depth);
        const double r = (a.positive ? kCubeDisc : kCubeDiscNeg) + 2.0;
        // A disc behind the cube is under it: the cube wins there.
        if (depth > 0) {
            bool covered = false;
            for (const Axis& f : kAxes) {
                if (!Facing(b, f.dir)) continue;
                double q[8];
                FaceCorners(b, cx, cy, f.dir, q);
                if (InsideQuad(q, x, y)) covered = true;
            }
            if (covered) continue;
        }
        if (std::hypot(x - ax, y - ay) <= r) return a.part;
    }
    for (const Axis& f : kAxes) {
        if (!Facing(b, f.dir)) continue;
        double q[8];
        FaceCorners(b, cx, cy, f.dir, q);
        if (InsideQuad(q, x, y)) return CubePart::Body;
    }
    if (std::hypot(x - cx, y - cy) <= kCubeRadius) return CubePart::Ring;
    return CubePart::None;
}

bool CubeView(CubePart part, const char*& name, double& yaw, double& pitch) {
    pitch = 0;
    switch (part) {
        case CubePart::PosZ: name = "Front"; yaw = 0; return true;
        case CubePart::NegZ: name = "Back"; yaw = 180; return true;
        case CubePart::PosX: name = "Right"; yaw = 90; return true;
        case CubePart::NegX: name = "Left"; yaw = -90; return true;
        case CubePart::PosY: name = "Top"; yaw = 0; pitch = 90; return true;
        case CubePart::NegY: name = "Bottom"; yaw = 0; pitch = -90; return true;
        default: return false;
    }
}

void CubePartAt(const CameraBasis& b, double cx, double cy, CubePart part, double& x, double& y) {
    x = cx;
    y = cy;
    for (const Axis& a : kAxes) {
        if (a.part != part) continue;
        double depth;
        OnScreen(b, cx, cy, a.dir, kCubeAxis, x, y, depth);
    }
}

const char* CubePartWord(CubePart part) {
    switch (part) {
        case CubePart::Ring: return "ring";
        case CubePart::Body: return "cube";
        case CubePart::PosX: return "x";
        case CubePart::NegX: return "-x";
        case CubePart::PosY: return "y";
        case CubePart::NegY: return "-y";
        case CubePart::PosZ: return "z";
        case CubePart::NegZ: return "-z";
        default: return "none";
    }
}

} // namespace magerie::mesh
