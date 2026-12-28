#include "mesh/MeshPrimitives.h"

#include "json/Json.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <map>
#include <tuple>

namespace magerie::mesh {

namespace {

constexpr double kTwoPi = 6.283185307179586476925286766559;

// sin and cos on [-pi/4, pi/4] by Taylor series to the 17th / 16th power: the
// first dropped term is under 1e-16 there.
void SinCosSmall(double a, double& s, double& c) {
    const double a2 = a * a;
    double term = a;
    s = a;
    for (int k = 1; k <= 8; ++k) {
        term = -term * a2 / static_cast<double>((2 * k) * (2 * k + 1));
        s += term;
    }
    term = 1.0;
    c = 1.0;
    for (int k = 1; k <= 8; ++k) {
        term = -term * a2 / static_cast<double>((2 * k - 1) * (2 * k));
        c += term;
    }
}

double Clamp(double v, double lo, double hi) {
    if (!(v == v)) return lo;  // NaN
    return std::min(hi, std::max(lo, v));
}

int ClampInt(double v, int lo, int hi) {
    return static_cast<int>(Clamp(std::floor(v + 0.5), lo, hi));
}

// Adds a face whose front faces away from `ref` (the solid's inside): the
// winding is checked by the face's own normal, so every builder below can
// list corners in whichever order its loops make natural.
// `uvs` holds a corner's (u, v) in the corners' order, and turns with them.
using UV = std::array<float, 2>;
UV Uv(double u, double v) { return {static_cast<float>(u), static_cast<float>(v)}; }

void AddFaceOutward(MeshData& m, std::vector<int32_t> vs, std::vector<UV> uvs, const double ref[3]) {
    double cx = 0, cy = 0, cz = 0;
    double n[3] = {0, 0, 0};
    const size_t k = vs.size();
    for (size_t i = 0; i < k; ++i) {
        const float* a = m.Vertices()[vs[i]].co;
        const float* b = m.Vertices()[vs[(i + 1) % k]].co;
        cx += a[0];
        cy += a[1];
        cz += a[2];
        n[0] += (static_cast<double>(a[1]) - b[1]) * (static_cast<double>(a[2]) + b[2]);
        n[1] += (static_cast<double>(a[2]) - b[2]) * (static_cast<double>(a[0]) + b[0]);
        n[2] += (static_cast<double>(a[0]) - b[0]) * (static_cast<double>(a[1]) + b[1]);
    }
    cx /= static_cast<double>(k);
    cy /= static_cast<double>(k);
    cz /= static_cast<double>(k);
    const double d = n[0] * (cx - ref[0]) + n[1] * (cy - ref[1]) + n[2] * (cz - ref[2]);
    if (d < 0) {
        std::reverse(vs.begin() + 1, vs.end());
        std::reverse(uvs.begin() + 1, uvs.end());
    }
    m.AddFace(vs, 0, uvs[0].data());
}

void BuildCube(const PrimitiveSettings& s, MeshData& m) {
    const int n = s.subdivisions;
    std::map<std::tuple<int, int, int>, int32_t> lattice;
    auto vert = [&](int i, int j, int k) {
        const auto key = std::make_tuple(i, j, k);
        auto it = lattice.find(key);
        if (it != lattice.end()) return it->second;
        const double x = (static_cast<double>(i) / n - 0.5) * s.size;
        const double y = (static_cast<double>(j) / n - 0.5) * s.size;
        const double z = (static_cast<double>(k) / n - 0.5) * s.size;
        const int32_t index = m.AddVertex(x, y, z);
        lattice.emplace(key, index);
        return index;
    };
    const double centre[3] = {0, 0, 0};
    // Six sides: axis a at its min then its max; u and v run the other two.
    for (int a = 0; a < 3; ++a) {
        for (int side = 0; side < 2; ++side) {
            const int u = (a + 1) % 3, v = (a + 2) % 3;
            for (int p = 0; p < n; ++p) {
                for (int q = 0; q < n; ++q) {
                    std::vector<int32_t> quad;
                    std::vector<UV> uvs;
                    const int corners[4][2] = {{p, q}, {p + 1, q}, {p + 1, q + 1}, {p, q + 1}};
                    for (const auto& c : corners) {
                        int ijk[3];
                        ijk[a] = side * n;
                        ijk[u] = c[0];
                        ijk[v] = c[1];
                        quad.push_back(vert(ijk[0], ijk[1], ijk[2]));
                        // Each side holds the whole picture, upright seen
                        // from outside: Y up on the four walls, the top as
                        // seen from above with -Z up, the bottom from below
                        // with +Z up.
                        const double x = static_cast<double>(ijk[0]) / n, y = static_cast<double>(ijk[1]) / n, z = static_cast<double>(ijk[2]) / n;
                        if (a == 0) uvs.push_back(Uv(side ? 1.0 - z : z, y));
                        else if (a == 1) uvs.push_back(Uv(x, side ? 1.0 - z : z));
                        else uvs.push_back(Uv(side ? x : 1.0 - x, y));
                    }
                    AddFaceOutward(m, quad, uvs, centre);
                }
            }
        }
    }
}

void BuildPlane(const PrimitiveSettings& s, MeshData& m) {
    const int n = s.subdivisions;
    std::vector<int32_t> grid(static_cast<size_t>((n + 1) * (n + 1)));
    for (int k = 0; k <= n; ++k) {
        for (int i = 0; i <= n; ++i) {
            grid[static_cast<size_t>(k * (n + 1) + i)] =
                m.AddVertex((static_cast<double>(i) / n - 0.5) * s.size, 0.0, (static_cast<double>(k) / n - 0.5) * s.size);
        }
    }
    const double below[3] = {0, -1, 0};
    for (int k = 0; k < n; ++k) {
        for (int i = 0; i < n; ++i) {
            auto g = [&](int ii, int kk) { return grid[static_cast<size_t>(kk * (n + 1) + ii)]; };
            auto t = [&](int ii, int kk) { return Uv(static_cast<double>(ii) / n, 1.0 - static_cast<double>(kk) / n); };
            AddFaceOutward(m, {g(i, k), g(i + 1, k), g(i + 1, k + 1), g(i, k + 1)}, {t(i, k), t(i + 1, k), t(i + 1, k + 1), t(i, k + 1)}, below);
        }
    }
}

void BuildSphere(const PrimitiveSettings& s, MeshData& m) {
    const int seg = s.segments, rings = std::max(2, s.rings);
    const int32_t top = m.AddVertex(0, s.radius, 0);
    std::vector<int32_t> ring(static_cast<size_t>((rings - 1) * seg));
    for (int r = 1; r < rings; ++r) {
        double sp, cp;
        DetSinCos(static_cast<double>(r) / (2.0 * rings), sp, cp);
        for (int j = 0; j < seg; ++j) {
            double st, ct;
            DetSinCos(static_cast<double>(j) / seg, st, ct);
            ring[static_cast<size_t>((r - 1) * seg + j)] = m.AddVertex(s.radius * sp * st, s.radius * cp, s.radius * sp * ct);
        }
    }
    const int32_t bottom = m.AddVertex(0, -s.radius, 0);
    const double centre[3] = {0, 0, 0};
    auto at = [&](int r, int j) { return ring[static_cast<size_t>((r - 1) * seg + (j % seg))]; };
    // Longitude across, latitude up; the seam's far side is u = 1, and a
    // pole's corner sits over the middle of its triangle.
    auto t = [&](int r, double j) { return Uv(j / seg, 1.0 - static_cast<double>(r) / rings); };
    for (int j = 0; j < seg; ++j) AddFaceOutward(m, {top, at(1, j), at(1, j + 1)}, {t(0, j + 0.5), t(1, j), t(1, j + 1)}, centre);
    for (int r = 1; r < rings - 1; ++r) {
        for (int j = 0; j < seg; ++j) {
            AddFaceOutward(m, {at(r, j), at(r + 1, j), at(r + 1, j + 1), at(r, j + 1)}, {t(r, j), t(r + 1, j), t(r + 1, j + 1), t(r, j + 1)}, centre);
        }
    }
    for (int j = 0; j < seg; ++j) {
        AddFaceOutward(m, {bottom, at(rings - 1, j + 1), at(rings - 1, j)}, {t(rings, j + 0.5), t(rings - 1, j + 1), t(rings - 1, j)}, centre);
    }
}

void BuildCylinder(const PrimitiveSettings& s, MeshData& m, bool cone) {
    const int seg = s.segments;
    const double h = s.height * 0.5;
    std::vector<int32_t> bottom, top;
    // The caps hold a disc of the picture each: the top as seen from above,
    // the bottom as seen from below.
    std::vector<UV> bottomUV, topUV;
    for (int j = 0; j < seg; ++j) {
        double st, ct;
        DetSinCos(static_cast<double>(j) / seg, st, ct);
        bottom.push_back(m.AddVertex(s.radius * st, -h, s.radius * ct));
        bottomUV.push_back(Uv(0.5 + 0.5 * st, 0.5 + 0.5 * ct));
        topUV.push_back(Uv(0.5 + 0.5 * st, 0.5 - 0.5 * ct));
    }
    int32_t apex = kNone;
    if (cone) {
        apex = m.AddVertex(0, h, 0);
    } else {
        for (int j = 0; j < seg; ++j) {
            double st, ct;
            DetSinCos(static_cast<double>(j) / seg, st, ct);
            top.push_back(m.AddVertex(s.radius * st, h, s.radius * ct));
        }
    }
    const double axis[3] = {0, 0, 0};
    for (int j = 0; j < seg; ++j) {
        const int k = (j + 1) % seg;
        // The wall wraps the picture once around, its far side u = 1.
        const double u0 = static_cast<double>(j) / seg, u1 = static_cast<double>(j + 1) / seg;
        if (cone) AddFaceOutward(m, {bottom[j], bottom[k], apex}, {Uv(u0, 0), Uv(u1, 0), Uv((u0 + u1) * 0.5, 1)}, axis);
        else AddFaceOutward(m, {bottom[j], bottom[k], top[k], top[j]}, {Uv(u0, 0), Uv(u1, 0), Uv(u1, 1), Uv(u0, 1)}, axis);
    }
    const double above[3] = {0, h + 1.0, 0};
    const double below[3] = {0, -h - 1.0, 0};
    AddFaceOutward(m, bottom, bottomUV, above);  // its front faces away from a point above: down
    if (!cone) AddFaceOutward(m, top, topUV, below);
}

void BuildTorus(const PrimitiveSettings& s, MeshData& m) {
    const int seg = s.segments, sides = std::max(3, s.rings);
    std::vector<int32_t> grid(static_cast<size_t>(seg * sides));
    std::vector<std::array<double, 3>> centres(static_cast<size_t>(seg));
    for (int i = 0; i < seg; ++i) {
        double st, ct;
        DetSinCos(static_cast<double>(i) / seg, st, ct);
        centres[static_cast<size_t>(i)] = {s.radius * st, 0.0, s.radius * ct};
        for (int j = 0; j < sides; ++j) {
            double sp, cp;
            DetSinCos(static_cast<double>(j) / sides, sp, cp);
            const double out = s.radius + s.tube * cp;
            grid[static_cast<size_t>(i * sides + j)] = m.AddVertex(out * st, s.tube * sp, out * ct);
        }
    }
    for (int i = 0; i < seg; ++i) {
        const int i2 = (i + 1) % seg;
        for (int j = 0; j < sides; ++j) {
            const int j2 = (j + 1) % sides;
            // The tube's centre between the two rings is inside this quad's tube.
            double st, ct;
            DetSinCos((static_cast<double>(i) + 0.5) / seg, st, ct);
            const double ref[3] = {s.radius * st, 0.0, s.radius * ct};
            auto g = [&](int a, int b) { return grid[static_cast<size_t>(a * sides + b)]; };
            auto t = [&](int a, int b) { return Uv(static_cast<double>(a) / seg, static_cast<double>(b) / sides); };
            AddFaceOutward(m, {g(i, j), g(i2, j), g(i2, j2), g(i, j2)}, {t(i, j), t(i + 1, j), t(i + 1, j + 1), t(i, j + 1)}, ref);
        }
    }
}

} // namespace

void DetSinCos(double turns, double& s, double& c) {
    double t = turns - std::floor(turns);          // [0, 1)
    const double q = std::floor(t * 4.0 + 0.5);    // nearest quarter turn, 0..4
    const double r = t - q * 0.25;                 // [-1/8, 1/8]
    double ss, cc;
    SinCosSmall(r * kTwoPi, ss, cc);
    switch (static_cast<int>(q) & 3) {
        case 0: s = ss;  c = cc;  break;
        case 1: s = cc;  c = -ss; break;
        case 2: s = -ss; c = -cc; break;
        default: s = -cc; c = ss; break;
    }
}

bool ShapeFromName(std::string_view name, Shape& out) {
    static const std::pair<const char*, Shape> kNames[] = {
        {"cube", Shape::Cube}, {"sphere", Shape::Sphere}, {"cylinder", Shape::Cylinder},
        {"cone", Shape::Cone}, {"torus", Shape::Torus}, {"plane", Shape::Plane},
    };
    for (const auto& [n, s] : kNames) {
        if (name == n) {
            out = s;
            return true;
        }
    }
    return false;
}

const char* ShapeName(Shape shape) {
    switch (shape) {
        case Shape::Cube: return "cube";
        case Shape::Sphere: return "sphere";
        case Shape::Cylinder: return "cylinder";
        case Shape::Cone: return "cone";
        case Shape::Torus: return "torus";
        case Shape::Plane: return "plane";
    }
    return "cube";
}

PrimitiveSettings ReadSettings(const json::Value* v) {
    PrimitiveSettings s;
    if (!v || !v->IsObject()) return s;
    s.size = Clamp(v->NumberOr("size", s.size), 0.001, 1000.0);
    s.radius = Clamp(v->NumberOr("radius", s.radius), 0.001, 1000.0);
    s.height = Clamp(v->NumberOr("height", s.height), 0.001, 1000.0);
    s.tube = Clamp(v->NumberOr("tube", s.tube), 0.001, 1000.0);
    s.segments = ClampInt(v->NumberOr("segments", s.segments), 3, 256);
    s.rings = ClampInt(v->NumberOr("rings", s.rings), 2, 128);
    s.subdivisions = ClampInt(v->NumberOr("subdivisions", s.subdivisions), 1, 64);
    return s;
}

namespace {
std::string Num(double v) {
    char buf[32];
    std::snprintf(buf, sizeof buf, "%.17g", v);
    return buf;
}
} // namespace

std::string SettingsJson(Shape shape, const PrimitiveSettings& s) {
    switch (shape) {
        case Shape::Cube:
        case Shape::Plane:
            return "{\"size\":" + Num(s.size) + ",\"subdivisions\":" + std::to_string(s.subdivisions) + "}";
        case Shape::Sphere:
            return "{\"radius\":" + Num(s.radius) + ",\"segments\":" + std::to_string(s.segments) +
                   ",\"rings\":" + std::to_string(s.rings) + "}";
        case Shape::Cylinder:
        case Shape::Cone:
            return "{\"radius\":" + Num(s.radius) + ",\"height\":" + Num(s.height) +
                   ",\"segments\":" + std::to_string(s.segments) + "}";
        case Shape::Torus:
            return "{\"radius\":" + Num(s.radius) + ",\"tube\":" + Num(s.tube) +
                   ",\"segments\":" + std::to_string(s.segments) + ",\"rings\":" + std::to_string(s.rings) + "}";
    }
    return "{}";
}

void BuildPrimitive(Shape shape, const PrimitiveSettings& settings, MeshData& out) {
    out.Clear();
    switch (shape) {
        case Shape::Cube: BuildCube(settings, out); break;
        case Shape::Sphere: BuildSphere(settings, out); break;
        case Shape::Cylinder: BuildCylinder(settings, out, false); break;
        case Shape::Cone: BuildCylinder(settings, out, true); break;
        case Shape::Torus: BuildTorus(settings, out); break;
        case Shape::Plane: BuildPlane(settings, out); break;
    }
    // Flat shading by default; the Smooth flag is per face (7.2). A sphere
    // and a torus read as round only when smooth.
    if (shape == Shape::Sphere || shape == Shape::Torus) {
        for (Face& f : out.MutableFaces()) f.flags |= kSmooth;
    }
    // Every primitive rests on the ground, its lowest point at y 0, centred
    // on the origin across x and z: built centred, half of
    // it sat under the grid.
    float lowest = 0.0f;
    bool any = false;
    for (const Vertex& v : out.Vertices()) {
        if (!any || v.co[1] < lowest) lowest = v.co[1];
        any = true;
    }
    if (any && lowest != 0.0f) {
        for (Vertex& v : out.MutableVertices()) v.co[1] -= lowest;
    }
}

} // namespace magerie::mesh
