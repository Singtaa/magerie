#include "mesh/MeshModify.h"

#include "json/Json.h"
#include "mesh/MeshDraw.h"
#include "mesh/MeshRebuild.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <queue>
#include <unordered_map>
#include <vector>

namespace magerie::mesh {

namespace {

using UV = std::array<float, 2>;
using Value = std::array<float, 4>;   // a corner layer's, as many as its kind has

uint64_t PairKey(int32_t a, int32_t b) {
    if (a > b) std::swap(a, b);
    return (static_cast<uint64_t>(static_cast<uint32_t>(a)) << 32) | static_cast<uint32_t>(b);
}

// A mesh as plain lists: what the ops that change the topology read and
// write. Faces wind as the mesh's do; corner UVs and the corner layers but
// the normals (painted colours, second UVs) ride with their faces.
struct SoupLayer {
    CornerKind kind = CornerKind::Colour;
    std::vector<std::vector<Value>> faces;   // a value a corner
};
struct Soup {
    std::vector<Vec3> p;
    std::vector<std::vector<int32_t>> faces;
    std::vector<std::vector<UV>> uvs;
    std::vector<SoupLayer> layers;
    std::vector<uint16_t> material;
    std::vector<uint8_t> faceFlags;
    std::unordered_map<uint64_t, uint8_t> edgeFlags;   // kSharp, kSeam, by vertex pair
    std::unordered_map<uint64_t, uint8_t> crease;      // 0..255
};

Soup ToSoup(const MeshData& m) {
    Soup s;
    for (const CornerLayer& layer : m.CornerLayers()) {
        if (layer.kind == CornerKind::Normal) continue;
        const size_t comps = static_cast<size_t>(CornerComponents(layer.kind));
        SoupLayer kept{layer.kind, {}};
        for (int32_t f = 0; f < static_cast<int32_t>(m.Faces().size()); ++f) {
            std::vector<Value> values;
            for (int32_t l : m.FaceLoops(f)) {
                Value v{0, 0, 0, 0};
                std::copy_n(layer.values.begin() + static_cast<ptrdiff_t>(static_cast<size_t>(l) * comps), comps, v.begin());
                values.push_back(v);
            }
            kept.faces.push_back(std::move(values));
        }
        s.layers.push_back(std::move(kept));
    }
    s.p.reserve(m.Vertices().size());
    for (const Vertex& v : m.Vertices()) s.p.push_back({v.co[0], v.co[1], v.co[2]});
    for (int32_t f = 0; f < static_cast<int32_t>(m.Faces().size()); ++f) {
        std::vector<int32_t> vs;
        std::vector<UV> us;
        for (int32_t l : m.FaceLoops(f)) {
            const Loop& loop = m.Loops()[l];
            vs.push_back(loop.v);
            us.push_back({loop.uv[0], loop.uv[1]});
        }
        s.faces.push_back(std::move(vs));
        s.uvs.push_back(std::move(us));
        s.material.push_back(m.Faces()[f].material);
        s.faceFlags.push_back(static_cast<uint8_t>(m.Faces()[f].flags & kContentFlags));
    }
    for (const Edge& e : m.Edges()) {
        const uint8_t flags = static_cast<uint8_t>(e.flags & (kSharp | kSeam));
        if (flags) s.edgeFlags[PairKey(e.v[0], e.v[1])] = flags;
        if (e.crease) s.crease[PairKey(e.v[0], e.v[1])] = e.crease;
    }
    return s;
}

std::shared_ptr<MeshData> FromSoup(const Soup& s, const MeshData& like) {
    auto m = std::make_shared<MeshData>();
    m->SetNextIds(like.NextVertexId(), like.NextEdgeId(), like.NextFaceId());
    for (const Vec3& p : s.p) m->AddVertex(p[0], p[1], p[2]);
    std::vector<float> flat;
    for (size_t f = 0; f < s.faces.size(); ++f) {
        flat.clear();
        for (const UV& uv : s.uvs[f]) {
            flat.push_back(uv[0]);
            flat.push_back(uv[1]);
        }
        const int32_t made = m->AddFace(s.faces[f], s.faceFlags[f], flat.empty() ? nullptr : flat.data());
        if (made == kNone) continue;
        m->MutableFaces()[made].material = s.material[f];
        if (s.layers.empty()) continue;
        const std::vector<int32_t> loops = m->FaceLoops(made);
        for (const SoupLayer& layer : s.layers) {
            const size_t comps = static_cast<size_t>(CornerComponents(layer.kind));
            std::vector<float>& into = m->EnsureCorners(layer.kind).values;
            for (size_t k = 0; k < loops.size() && k < layer.faces[f].size(); ++k)
                std::copy_n(layer.faces[f][k].begin(), comps, into.begin() + static_cast<ptrdiff_t>(static_cast<size_t>(loops[k]) * comps));
        }
    }
    for (int32_t e = 0; e < static_cast<int32_t>(m->Edges().size()); ++e) {
        const Edge& edge = m->Edges()[e];
        const uint64_t key = PairKey(edge.v[0], edge.v[1]);
        auto fl = s.edgeFlags.find(key);
        auto cr = s.crease.find(key);
        if (fl == s.edgeFlags.end() && cr == s.crease.end()) continue;
        Edge& w = m->MutableEdges()[e];
        if (fl != s.edgeFlags.end()) w.flags = static_cast<uint8_t>(w.flags | fl->second);
        if (cr != s.crease.end()) w.crease = cr->second;
    }
    m->SetParts(like.Parts());
    m->SetSlots(like.Slots());
    m->SetSockets(like.Sockets());
    m->SetOrigin(MeshOrigin{MeshOrigin::Kind::Edited, {}, {}});
    return m;
}

void Land(std::shared_ptr<MeshData> m, const std::string& label, OpOutcome& out) {
    for (const Vertex& v : m->Vertices()) out.made.verts.push_back(v.id);
    for (const Edge& e : m->Edges()) out.made.edges.push_back(e.id);
    for (const Face& f : m->Faces()) out.made.faces.push_back(f.id);
    std::sort(out.made.verts.begin(), out.made.verts.end());
    std::sort(out.made.edges.begin(), out.made.edges.end());
    std::sort(out.made.faces.begin(), out.made.faces.end());
    out.edit = true;
    out.geometry = true;
    out.label = label;
    out.replacement = std::move(m);
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
}

// One level of subdivision: a point a face, a point an edge, every face of
// n corners into n quads.
Soup SubdivideOnce(const Soup& in, bool smooth) {
    const int32_t nv = static_cast<int32_t>(in.p.size());
    std::unordered_map<uint64_t, int32_t> edgeOf;
    struct E { int32_t a, b; int32_t f0 = -1, f1 = -1; int faces = 0; };
    std::vector<E> edges;
    std::vector<std::vector<int32_t>> faceEdges(in.faces.size());
    for (size_t f = 0; f < in.faces.size(); ++f) {
        const auto& vs = in.faces[f];
        for (size_t i = 0; i < vs.size(); ++i) {
            const int32_t a = vs[i], b = vs[(i + 1) % vs.size()];
            const uint64_t key = PairKey(a, b);
            auto it = edgeOf.find(key);
            int32_t e;
            if (it == edgeOf.end()) {
                e = static_cast<int32_t>(edges.size());
                edgeOf.emplace(key, e);
                edges.push_back({std::min(a, b), std::max(a, b)});
            } else {
                e = it->second;
            }
            E& rec = edges[e];
            if (rec.faces == 0) rec.f0 = static_cast<int32_t>(f);
            else if (rec.faces == 1) rec.f1 = static_cast<int32_t>(f);
            rec.faces++;
            faceEdges[f].push_back(e);
        }
    }
    const int32_t ne = static_cast<int32_t>(edges.size());
    std::vector<Vec3> facePt(in.faces.size());
    for (size_t f = 0; f < in.faces.size(); ++f) {
        Vec3 sum{0, 0, 0};
        for (int32_t v : in.faces[f]) sum = sum + in.p[v];
        facePt[f] = sum * (1.0 / static_cast<double>(in.faces[f].size()));
    }
    auto creased = [&](const E& e) {
        if (e.faces != 2) return true;
        auto it = in.crease.find(PairKey(e.a, e.b));
        return it != in.crease.end() && it->second >= 128;
    };
    Soup out;
    for (const SoupLayer& layer : in.layers) out.layers.push_back({layer.kind, {}});
    out.p.resize(static_cast<size_t>(nv + ne) + in.faces.size());
    std::vector<int32_t> valence(nv, 0), creases(nv, 0);
    std::vector<Vec3> edgeMidSum(nv, Vec3{0, 0, 0}), creaseEnds(nv, Vec3{0, 0, 0});
    for (int32_t e = 0; e < ne; ++e) {
        const E& rec = edges[e];
        const Vec3 mid = (in.p[rec.a] + in.p[rec.b]) * 0.5;
        const bool hard = creased(rec);
        out.p[nv + e] = (!smooth || hard) ? mid : (in.p[rec.a] + in.p[rec.b] + facePt[rec.f0] + facePt[rec.f1]) * 0.25;
        for (int32_t v : {rec.a, rec.b}) {
            valence[v]++;
            edgeMidSum[v] = edgeMidSum[v] + mid;
            if (hard) {
                creases[v]++;
                creaseEnds[v] = creaseEnds[v] + in.p[v == rec.a ? rec.b : rec.a];
            }
        }
    }
    std::vector<Vec3> faceSum(nv, Vec3{0, 0, 0});
    std::vector<int32_t> faceCount(nv, 0);
    for (size_t f = 0; f < in.faces.size(); ++f) {
        for (int32_t v : in.faces[f]) {
            faceSum[v] = faceSum[v] + facePt[f];
            faceCount[v]++;
        }
    }
    for (int32_t v = 0; v < nv; ++v) {
        const Vec3& s = in.p[v];
        if (!smooth || valence[v] == 0) {
            out.p[v] = s;
        } else if (creases[v] == 0 && faceCount[v] > 0) {
            const double n = valence[v];
            const Vec3 q = faceSum[v] * (1.0 / faceCount[v]);
            const Vec3 r = edgeMidSum[v] * (1.0 / n);
            out.p[v] = (q + r * 2.0 + s * (n - 3.0)) * (1.0 / n);
        } else if (creases[v] == 2) {
            out.p[v] = s * 0.75 + creaseEnds[v] * 0.125;
        } else {
            out.p[v] = s;
        }
    }
    for (size_t f = 0; f < in.faces.size(); ++f) out.p[static_cast<size_t>(nv + ne) + f] = facePt[f];
    // The faces, their corner UVs and what the old edges' halves carry.
    for (size_t f = 0; f < in.faces.size(); ++f) {
        const auto& vs = in.faces[f];
        const auto& us = in.uvs[f];
        const size_t n = vs.size();
        const int32_t fp = nv + ne + static_cast<int32_t>(f);
        UV centre{0, 0};
        for (const UV& u : us) {
            centre[0] += u[0] / static_cast<float>(n);
            centre[1] += u[1] / static_cast<float>(n);
        }
        auto edgeUV = [&](size_t i) {
            const UV& a = us[i];
            const UV& b = us[(i + 1) % n];
            return UV{(a[0] + b[0]) * 0.5f, (a[1] + b[1]) * 0.5f};
        };
        for (size_t li = 0; li < in.layers.size(); ++li) {
            const auto& cs = in.layers[li].faces[f];
            Value middle{0, 0, 0, 0};
            for (const Value& c : cs)
                for (size_t k = 0; k < 4; ++k) middle[k] += c[k];
            for (float& v : middle) v /= static_cast<float>(n);   // one division: white corners stay exactly 1
            auto between = [&](size_t i) {
                Value c;
                for (size_t k = 0; k < 4; ++k) c[k] = (cs[i][k] + cs[(i + 1) % n][k]) * 0.5f;
                return c;
            };
            for (size_t i = 0; i < n; ++i) out.layers[li].faces.push_back({cs[i], between(i), middle, between((i + n - 1) % n)});
        }
        for (size_t i = 0; i < n; ++i) {
            const size_t prev = (i + n - 1) % n;
            const int32_t eNext = nv + faceEdges[f][i], ePrev = nv + faceEdges[f][prev];
            out.faces.push_back({vs[i], eNext, fp, ePrev});
            out.uvs.push_back({us[i], edgeUV(i), centre, edgeUV(prev)});
            out.material.push_back(in.material[f]);
            out.faceFlags.push_back(static_cast<uint8_t>(in.faceFlags[f] | (smooth ? kSmooth : 0)));
        }
    }
    for (int32_t e = 0; e < ne; ++e) {
        const uint64_t key = PairKey(edges[e].a, edges[e].b);
        auto fl = in.edgeFlags.find(key);
        auto cr = in.crease.find(key);
        for (int32_t end : {edges[e].a, edges[e].b}) {
            const uint64_t half = PairKey(end, nv + e);
            if (fl != in.edgeFlags.end()) out.edgeFlags[half] = fl->second;
            if (cr != in.crease.end()) out.crease[half] = cr->second;
        }
    }
    return out;
}

// Each vertex's normal: its faces' normals weighted by their area.
std::vector<Vec3> VertexNormals(const MeshData& m) {
    std::vector<Vec3> n(m.Vertices().size(), Vec3{0, 0, 0});
    for (int32_t f = 0; f < static_cast<int32_t>(m.Faces().size()); ++f) {
        const auto vs = m.FaceVertices(f);
        Vec3 sum{0, 0, 0};
        for (size_t i = 0; i < vs.size(); ++i) {
            const Vec3 a = PositionOf(m, vs[i]), b = PositionOf(m, vs[(i + 1) % vs.size()]);
            sum = sum + Vec3{(a[1] - b[1]) * (a[2] + b[2]), (a[2] - b[2]) * (a[0] + b[0]), (a[0] - b[0]) * (a[1] + b[1])};
        }
        for (int32_t v : vs) n[v] = n[v] + sum;
    }
    for (Vec3& v : n) v = Unit(v);
    return n;
}

uint32_t Hash3(int32_t x, int32_t y, int32_t z, uint32_t seed) {
    uint32_t h = static_cast<uint32_t>(x) * 73856093u ^ static_cast<uint32_t>(y) * 19349663u ^
                 static_cast<uint32_t>(z) * 83492791u ^ seed * 2654435761u;
    h = (h ^ (h >> 13)) * 1274126177u;
    return h ^ (h >> 16);
}

double Lattice(int32_t x, int32_t y, int32_t z, uint32_t seed) {
    return static_cast<double>(Hash3(x, y, z, seed) & 0xFFFFFFu) / 16777215.0;
}

double Fade(double t) { return t * t * t * (t * (t * 6.0 - 15.0) + 10.0); }

double ValueNoise(double x, double y, double z, uint32_t seed) {
    const double fx = std::floor(x), fy = std::floor(y), fz = std::floor(z);
    const int32_t ix = static_cast<int32_t>(fx), iy = static_cast<int32_t>(fy), iz = static_cast<int32_t>(fz);
    const double u = Fade(x - fx), v = Fade(y - fy), w = Fade(z - fz);
    auto lerp = [](double a, double b, double t) { return a + (b - a) * t; };
    const double x00 = lerp(Lattice(ix, iy, iz, seed), Lattice(ix + 1, iy, iz, seed), u);
    const double x10 = lerp(Lattice(ix, iy + 1, iz, seed), Lattice(ix + 1, iy + 1, iz, seed), u);
    const double x01 = lerp(Lattice(ix, iy, iz + 1, seed), Lattice(ix + 1, iy, iz + 1, seed), u);
    const double x11 = lerp(Lattice(ix, iy + 1, iz + 1, seed), Lattice(ix + 1, iy + 1, iz + 1, seed), u);
    return 2.0 * lerp(lerp(x00, x10, v), lerp(x01, x11, v), w) - 1.0;
}

// splitmix64: the ops' random numbers, the same on every machine.
struct Random {
    uint64_t state;
    explicit Random(uint64_t seed) : state(seed * 0x9E3779B97F4A7C15ull + 0x632BE59BD9B4E019ull) {}
    uint64_t Next() {
        uint64_t z = (state += 0x9E3779B97F4A7C15ull);
        z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9ull;
        z = (z ^ (z >> 27)) * 0x94D049BB133111EBull;
        return z ^ (z >> 31);
    }
    double Uniform() { return static_cast<double>(Next() >> 11) / 9007199254740992.0; }
    double Between(double a, double b) { return a + (b - a) * Uniform(); }
    // About a normal spread of `sd`: four uniforms summed (Irwin-Hall).
    double Spread(double sd) { return (Uniform() + Uniform() + Uniform() + Uniform() - 2.0) * std::sqrt(3.0) * sd; }
};

uint32_t SeedOf(const json::Value& op) {
    const double s = op.NumberOr("seed", 1);
    return static_cast<uint32_t>(std::max(0.0, std::min(4294967295.0, std::floor(s))));
}

double SmoothMax(double a, double b, double k) {
    if (k <= 0) return std::max(a, b);
    const double h = std::clamp(0.5 - 0.5 * (b - a) / k, 0.0, 1.0);
    return a * h + b * (1.0 - h) + k * h * (1.0 - h);
}

bool RunSubdivideSurface(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    const int levels = static_cast<int>(std::floor(op.NumberOr("levels", 1)));
    if (levels < 0 || levels > 5) {
        error = "subdivideSurface: levels is 0 to 5";
        return false;
    }
    if (mesh.Faces().empty()) {
        error = "subdivideSurface: the mesh has no faces";
        return false;
    }
    const bool smooth = op.BoolOr("smooth", true);
    Soup s = ToSoup(mesh);
    for (int i = 0; i < levels; ++i) {
        if (s.faces.size() * 4 > 2000000) {
            error = "subdivideSurface: more than two million faces";
            return false;
        }
        s = SubdivideOnce(s, smooth);
    }
    Land(FromSoup(s, mesh), "Subdivide " + std::to_string(levels) + (levels == 1 ? " level" : " levels"), out);
    return true;
}

bool RunDisplace(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    const double amount = op.NumberOr("amount", 0.025);
    const double size = op.NumberOr("size", 1);
    const int detail = static_cast<int>(std::floor(op.NumberOr("detail", 2)));
    if (!(size > 0) || detail < 1 || detail > 8 || !std::isfinite(amount)) {
        error = "displace: size above 0, detail 1 to 8";
        return false;
    }
    const uint32_t seed = SeedOf(op);
    const std::vector<Vec3> n = VertexNormals(mesh);
    auto m = std::make_shared<MeshData>(mesh);
    auto& verts = m->MutableVertices();
    for (size_t v = 0; v < verts.size(); ++v) {
        const Vec3 p = {verts[v].co[0], verts[v].co[1], verts[v].co[2]};
        const double d = amount * ModifyNoise(p[0] / size, p[1] / size, p[2] / size, detail, seed);
        for (int k = 0; k < 3; ++k) verts[v].co[k] = static_cast<float>(p[k] + n[v][k] * d);
    }
    m->SetOrigin(MeshOrigin{MeshOrigin::Kind::Edited, {}, {}});
    out.edit = true;
    out.geometry = true;
    out.label = "Displace";
    out.replacement = std::move(m);
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
    return true;
}

struct Knock {
    Vec3 at, n;
    double depth, k;
};
struct Dent {
    Vec3 at;
    double r, k;
};

bool RunDamage(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    const int corners = static_cast<int>(std::floor(op.NumberOr("corners", 2)));
    const int dents = static_cast<int>(std::floor(op.NumberOr("dents", 2)));
    const double depth = op.NumberOr("depth", 0.22), dentSize = op.NumberOr("dentSize", 0.375);
    const double dentDepth = op.NumberOr("dentDepth", 0.018), softness = op.NumberOr("softness", 0.09);
    const double lean = op.NumberOr("lean", 0);
    if (!(lean >= 0) || !std::isfinite(lean)) {
        error = "damage: lean is 0 or more, metres";
        return false;
    }
    if (corners < 0 || corners > 8 || dents < 0 || dents > 8) {
        error = "damage: corners and dents are 0 to 8";
        return false;
    }
    if (!(depth >= 0) || !(dentSize > 0) || !(dentDepth >= 0) || !(softness >= 0)) {
        error = "damage: depth, dentDepth and softness at or above 0, dentSize above 0";
        return false;
    }
    if (mesh.Vertices().empty()) {
        error = "damage: the mesh has no vertices";
        return false;
    }
    Vec3 lo{1e30, 1e30, 1e30}, hi{-1e30, -1e30, -1e30};
    for (const Vertex& v : mesh.Vertices()) {
        for (int k = 0; k < 3; ++k) {
            lo[k] = std::min(lo[k], static_cast<double>(v.co[k]));
            hi[k] = std::max(hi[k], static_cast<double>(v.co[k]));
        }
    }
    const Vec3 centre = (lo + hi) * 0.5, half = (hi - lo) * 0.5;
    Random rng(SeedOf(op));
    // The corners: a top one (y +) three times as likely as a bottom one.
    std::vector<Vec3> signs;
    for (int sy : {1, -1})
        for (int sz : {-1, 1})
            for (int sx : {-1, 1}) signs.push_back({static_cast<double>(sx), static_cast<double>(sy), static_cast<double>(sz)});
    std::vector<double> weight;
    for (const Vec3& s : signs) weight.push_back(s[1] > 0 ? 3.0 : 1.0);
    std::vector<Knock> knocks;
    for (int i = 0; i < corners; ++i) {
        double total = 0;
        for (double w : weight) total += w;
        double pick = rng.Uniform() * total;
        size_t c = 0;
        while (c + 1 < weight.size() && (weight[c] == 0 || pick >= weight[c])) {
            pick -= weight[c];
            ++c;
        }
        weight[c] = 0;
        const Vec3 s = signs[c];
        Vec3 n = Unit(s) + Vec3{rng.Spread(0.3), rng.Spread(0.3), rng.Spread(0.3)};
        n[1] = std::abs(n[1]) * s[1];
        n = Unit(n);
        const Vec3 at = centre + Vec3{s[0] * half[0], s[1] * half[1], s[2] * half[2]};
        knocks.push_back({at, n, depth * rng.Between(0.64, 1.36), softness * rng.Between(0.67, 1.33)});
    }
    std::vector<Dent> dentList;
    for (int i = 0; i < dents; ++i) {
        const bool top = rng.Uniform() < 2.0 / 3.0;
        const int axis = top ? 1 : 2;
        Vec3 at = centre;
        at[axis] += half[axis];
        for (int k = 0; k < 3; ++k) {
            if (k != axis) at[k] += rng.Between(-0.7, 0.7) * half[k];
        }
        const double r = dentSize * rng.Between(0.8, 1.2);
        const double d = dentDepth * rng.Between(0.67, 1.33);
        at[axis] += r - d;
        dentList.push_back({at, r, softness * 0.67});
    }
    // Lean: each of the box's six faces tilts as one plane, its far edges up
    // to `lean` off true, a slope a side drawn from its own seed (after
    // every other draw, so lean 0 leaves the rest as it was).
    Random leanRng(SeedOf(op) + 11u);
    std::array<std::array<double, 2>, 6> slope{};
    for (auto& g : slope) g = {leanRng.Between(-0.7, 0.7), leanRng.Between(-0.7, 0.7)};
    const double wobble = 0.09 * depth, wobbleSize = std::max(2.2 * depth, 1e-3);
    const uint32_t wobbleSeed = SeedOf(op) + 5u;
    const std::vector<Vec3> normals = VertexNormals(mesh);
    auto m = std::make_shared<MeshData>(mesh);
    auto& verts = m->MutableVertices();
    const double span = std::max({half[0], half[1], half[2], 1e-6});
    const double eps = span * 1e-4;
    for (size_t v = 0; v < verts.size(); ++v) {
        const Vec3 base = {verts[v].co[0], verts[v].co[1], verts[v].co[2]};
        const Vec3 nv = normals[v];
        // The surface near the vertex as its tangent plane, then each cut.
        auto field = [&](const Vec3& p) {
            double d = Dot(p - base, nv);
            for (const Knock& k : knocks) {
                const double w = wobble > 0 ? wobble * ModifyNoise(p[0] / wobbleSize, p[1] / wobbleSize, p[2] / wobbleSize, 2, wobbleSeed) : 0;
                d = SmoothMax(d, Dot(p - k.at, k.n) + k.depth + w, k.k);
            }
            for (const Dent& dent : dentList) d = SmoothMax(d, dent.r - Length(p - dent.at), dent.k);
            return d;
        };
        Vec3 p = base;
        for (int step = 0; step < 6; ++step) {
            const double f = field(p);
            if (std::abs(f) < 1e-7) break;
            Vec3 g{0, 0, 0};
            for (int k = 0; k < 3; ++k) {
                Vec3 a = p, b = p;
                a[k] += eps;
                b[k] -= eps;
                g[k] = (field(a) - field(b)) / (2.0 * eps);
            }
            const double g2 = Dot(g, g);
            if (g2 < 1e-12) break;
            p = p - g * (f / g2);
        }
        if (lean > 0) {
            // The sides the vertex faces, weighted sharply toward the one it faces most.
            double sum = 0, push[3] = {0, 0, 0};
            double w[6];
            for (int s = 0; s < 6; ++s) {
                const double along = nv[s / 2] * (s % 2 ? -1.0 : 1.0);
                w[s] = along > 0 ? along * along * along * along : 0;
                sum += w[s];
            }
            for (int s = 0; sum > 0 && s < 6; ++s) {
                if (w[s] == 0) continue;
                const int a = s / 2, u = (a + 1) % 3, t = (a + 2) % 3;
                const double tilt = slope[s][0] * (base[u] - centre[u]) / std::max(half[u], 1e-6) +
                                    slope[s][1] * (base[t] - centre[t]) / std::max(half[t], 1e-6);
                push[a] += (w[s] / sum) * lean * tilt * (s % 2 ? -1.0 : 1.0);
            }
            for (int k = 0; k < 3; ++k) p[k] += push[k];
        }
        for (int k = 0; k < 3; ++k) verts[v].co[k] = static_cast<float>(p[k]);
    }
    m->SetOrigin(MeshOrigin{MeshOrigin::Kind::Edited, {}, {}});
    out.edit = true;
    out.geometry = true;
    out.label = "Damage";
    out.replacement = std::move(m);
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
    return true;
}

// A plane's quadric, the upper triangle of the 4x4: a2 ab ac ad b2 bc bd c2 cd d2.
using Quadric = std::array<double, 10>;

void AddPlane(Quadric& q, const Vec3& n, double d, double w) {
    const double a = n[0], b = n[1], c = n[2];
    const double v[10] = {a * a, a * b, a * c, a * d, b * b, b * c, b * d, c * c, c * d, d * d};
    for (int i = 0; i < 10; ++i) q[i] += v[i] * w;
}

double QuadricError(const Quadric& q, const Vec3& p) {
    const double x = p[0], y = p[1], z = p[2];
    return q[0] * x * x + 2 * q[1] * x * y + 2 * q[2] * x * z + 2 * q[3] * x + q[4] * y * y + 2 * q[5] * y * z +
           2 * q[6] * y + q[7] * z * z + 2 * q[8] * z + q[9];
}

// The point of least error, or false when the quadric is too flat to say.
bool QuadricBest(const Quadric& q, Vec3& p) {
    const double a = q[0], b = q[1], c = q[2], d = q[4], e = q[5], f = q[7];
    const double det = a * (d * f - e * e) - b * (b * f - e * c) + c * (b * e - d * c);
    const double scale = std::abs(a) + std::abs(d) + std::abs(f);
    if (std::abs(det) < 1e-10 * scale * scale * scale || scale == 0) return false;
    const double rx = -q[3], ry = -q[6], rz = -q[8];
    p[0] = (rx * (d * f - e * e) - b * (ry * f - e * rz) + c * (ry * e - d * rz)) / det;
    p[1] = (a * (ry * f - e * rz) - rx * (b * f - e * c) + c * (b * rz - ry * c)) / det;
    p[2] = (a * (d * rz - ry * e) - b * (b * rz - ry * c) + rx * (b * e - d * c)) / det;
    return true;
}

bool RunDecimate(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    const int target = static_cast<int>(std::floor(op.NumberOr("triangles", 0)));
    if (target < 4) {
        error = "decimate: triangles is 4 or more";
        return false;
    }
    std::vector<Vec3> p;
    for (const Vertex& v : mesh.Vertices()) p.push_back({v.co[0], v.co[1], v.co[2]});
    std::vector<std::array<int32_t, 3>> tris;
    std::vector<uint16_t> material;
    std::vector<uint32_t> corner;
    for (int32_t f = 0; f < static_cast<int32_t>(mesh.Faces().size()); ++f) {
        const auto vs = mesh.FaceVertices(f);
        corner.clear();
        FaceTriangles(mesh, f, corner);
        for (size_t i = 0; i + 2 < corner.size(); i += 3) {
            tris.push_back({vs[corner[i]], vs[corner[i + 1]], vs[corner[i + 2]]});
            material.push_back(mesh.Faces()[f].material);
        }
    }
    if (tris.empty()) {
        error = "decimate: the mesh has no faces";
        return false;
    }
    const size_t nv = p.size();
    std::vector<Quadric> q(nv, Quadric{});
    std::vector<std::vector<int32_t>> around(nv);
    auto triNormal = [&](const std::array<int32_t, 3>& t) { return Cross(p[t[1]] - p[t[0]], p[t[2]] - p[t[0]]); };
    std::unordered_map<uint64_t, int> edgeUse;
    for (size_t t = 0; t < tris.size(); ++t) {
        const Vec3 c = triNormal(tris[t]);
        const double area = Length(c) * 0.5;
        const Vec3 n = Unit(c);
        const double d = -Dot(n, p[tris[t][0]]);
        for (int k = 0; k < 3; ++k) {
            AddPlane(q[tris[t][k]], n, d, area);
            around[tris[t][k]].push_back(static_cast<int32_t>(t));
            edgeUse[PairKey(tris[t][k], tris[t][(k + 1) % 3])]++;
        }
    }
    // An open border holds its line: a steep plane through it.
    for (size_t t = 0; t < tris.size(); ++t) {
        const Vec3 n = Unit(triNormal(tris[t]));
        for (int k = 0; k < 3; ++k) {
            const int32_t a = tris[t][k], b = tris[t][(k + 1) % 3];
            if (edgeUse[PairKey(a, b)] != 1) continue;
            const Vec3 side = Unit(Cross(p[b] - p[a], n));
            const double len2 = Dot(p[b] - p[a], p[b] - p[a]);
            AddPlane(q[a], side, -Dot(side, p[a]), len2 * 100);
            AddPlane(q[b], side, -Dot(side, p[a]), len2 * 100);
        }
    }
    std::vector<char> deadTri(tris.size(), 0), deadVert(nv, 0);
    std::vector<uint32_t> version(nv, 0);
    struct Candidate {
        double cost;
        int32_t a, b;
        uint32_t va, vb;
        Vec3 at;
        bool operator>(const Candidate& o) const {
            if (cost != o.cost) return cost > o.cost;
            if (a != o.a) return a > o.a;
            return b > o.b;
        }
    };
    std::priority_queue<Candidate, std::vector<Candidate>, std::greater<Candidate>> heap;
    auto consider = [&](int32_t a, int32_t b) {
        if (a > b) std::swap(a, b);
        Quadric sum;
        for (int i = 0; i < 10; ++i) sum[i] = q[a][i] + q[b][i];
        Vec3 best;
        double cost;
        if (QuadricBest(sum, best)) {
            cost = QuadricError(sum, best);
        } else {
            const Vec3 mid = (p[a] + p[b]) * 0.5;
            best = p[a];
            cost = QuadricError(sum, p[a]);
            for (const Vec3& c : {p[b], mid}) {
                const double e = QuadricError(sum, c);
                if (e < cost) {
                    cost = e;
                    best = c;
                }
            }
        }
        heap.push({std::max(cost, 0.0), a, b, version[a], version[b], best});
    };
    // Edges in triangle order, so the heap fills the same way everywhere.
    {
        std::unordered_map<uint64_t, char> seen;
        for (const auto& t : tris) {
            for (int k = 0; k < 3; ++k) {
                const uint64_t key = PairKey(t[k], t[(k + 1) % 3]);
                if (seen.emplace(key, 1).second) consider(t[k], t[(k + 1) % 3]);
            }
        }
    }
    size_t live = tris.size();
    std::vector<int32_t> ringA, ringB;
    auto neighbours = [&](int32_t v, std::vector<int32_t>& ring) {
        ring.clear();
        for (int32_t t : around[v]) {
            if (deadTri[t]) continue;
            for (int32_t w : tris[t]) {
                if (w != v && std::find(ring.begin(), ring.end(), w) == ring.end()) ring.push_back(w);
            }
        }
    };
    while (live > static_cast<size_t>(target) && !heap.empty()) {
        const Candidate c = heap.top();
        heap.pop();
        if (deadVert[c.a] || deadVert[c.b] || version[c.a] != c.va || version[c.b] != c.vb) continue;
        // The link condition: an edge's two ends share exactly the corners
        // of the triangles on it, or the collapse pinches the surface.
        neighbours(c.a, ringA);
        neighbours(c.b, ringB);
        int shared = 0, onEdge = 0;
        for (int32_t w : ringA) {
            if (std::find(ringB.begin(), ringB.end(), w) != ringB.end()) shared++;
        }
        for (int32_t t : around[c.a]) {
            if (deadTri[t]) continue;
            const auto& tr = tris[t];
            if (tr[0] == c.b || tr[1] == c.b || tr[2] == c.b) onEdge++;
        }
        if (shared != onEdge || onEdge == 0) continue;
        // No face turned over, none squeezed to a sliver.
        bool flips = false;
        for (int32_t v : {c.a, c.b}) {
            for (int32_t t : around[v]) {
                if (deadTri[t] || flips) continue;
                const auto& tr = tris[t];
                if ((tr[0] == c.a || tr[1] == c.a || tr[2] == c.a) && (tr[0] == c.b || tr[1] == c.b || tr[2] == c.b)) continue;
                std::array<int32_t, 3> moved = tr;
                const Vec3 before = Unit(triNormal(tr));
                Vec3 after3[3];
                for (int k = 0; k < 3; ++k) after3[k] = (moved[k] == c.a || moved[k] == c.b) ? c.at : p[moved[k]];
                const Vec3 cr = Cross(after3[1] - after3[0], after3[2] - after3[0]);
                const double len = Length(cr);
                double longest = 0;
                for (int k = 0; k < 3; ++k) longest = std::max(longest, Dot(after3[(k + 1) % 3] - after3[k], after3[(k + 1) % 3] - after3[k]));
                if (len < 1e-14 || Dot(before, cr * (1.0 / len)) < 0.2 || len < 0.02 * longest) flips = true;
            }
        }
        if (flips) continue;
        // b into a, at the best place.
        p[c.a] = c.at;
        for (int i = 0; i < 10; ++i) q[c.a][i] += q[c.b][i];
        deadVert[c.b] = 1;
        for (int32_t t : around[c.b]) {
            if (deadTri[t]) continue;
            auto& tr = tris[t];
            const bool hasA = tr[0] == c.a || tr[1] == c.a || tr[2] == c.a;
            if (hasA) {
                deadTri[t] = 1;
                live--;
                continue;
            }
            for (int k = 0; k < 3; ++k) {
                if (tr[k] == c.b) tr[k] = c.a;
            }
            around[c.a].push_back(t);
        }
        around[c.b].clear();
        auto& mine = around[c.a];
        mine.erase(std::remove_if(mine.begin(), mine.end(), [&](int32_t t) { return deadTri[t] != 0; }), mine.end());
        // Only the edges at a changed: every other candidate keeps its cost.
        version[c.a]++;
        neighbours(c.a, ringA);
        for (int32_t w : ringA) consider(c.a, w);
    }
    Soup s;
    std::vector<int32_t> remap(nv, kNone);
    for (size_t t = 0; t < tris.size(); ++t) {
        if (deadTri[t]) continue;
        std::vector<int32_t> face;
        for (int32_t v : tris[t]) {
            if (remap[v] == kNone) {
                remap[v] = static_cast<int32_t>(s.p.size());
                s.p.push_back(p[v]);
            }
            face.push_back(remap[v]);
        }
        s.faces.push_back(std::move(face));
        s.uvs.push_back({});
        s.material.push_back(material[t]);
        s.faceFlags.push_back(kSmooth);
    }
    auto m = FromSoup(s, mesh);
    const size_t made = m->Faces().size();
    Land(std::move(m), "Decimate to " + std::to_string(made) + (made == 1 ? " triangle" : " triangles"), out);
    out.factsJson = "\"decimated\":{\"triangles\":" + std::to_string(made) + "}";
    return true;
}

} // namespace

double ModifyNoise(double x, double y, double z, int octaves, uint32_t seed) {
    double sum = 0, weights = 0, amp = 1, freq = 1;
    for (int o = 0; o < octaves; ++o) {
        sum += amp * ValueNoise(x * freq, y * freq, z * freq, seed + 17u * static_cast<uint32_t>(o));
        weights += amp;
        amp *= 0.5;
        freq *= 2.0;
    }
    return weights > 0 ? sum / weights : 0;
}

bool IsModifyOp(const std::string& name) {
    return name == "subdivideSurface" || name == "displace" || name == "damage" || name == "decimate";
}

bool RunModifyOp(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    const std::string name = op.StringOr("op", "");
    out.op = name;
    if (name == "subdivideSurface") return RunSubdivideSurface(op, mesh, out, error);
    if (name == "displace") return RunDisplace(op, mesh, out, error);
    if (name == "damage") return RunDamage(op, mesh, out, error);
    if (name == "decimate") return RunDecimate(op, mesh, out, error);
    error = "no modify op \"" + name + "\"";
    return false;
}

} // namespace magerie::mesh
