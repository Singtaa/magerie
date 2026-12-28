#include "mesh/MeshPack.h"

#include "json/Json.h"
#include "mesh/MeshStack.h"
#include "mesh/MeshSymmetry.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <numeric>

namespace magerie::mesh {

namespace {

struct Island {
    std::vector<int32_t> faces;
    int32_t firstFace = 0;
    double areaUV = 0, area3D = 0;
    // The corners' places after the island's own scale, from its low corner.
    double w = 0, h = 0, lo[2] = {0, 0};
    double k = 1;        // metres a UV unit: UVs times k are in metres
    // Where the packer put it.
    double x = 0, y = 0;
    bool turned = false;
};

int32_t Root(std::vector<int32_t>& parent, int32_t i) {
    while (parent[static_cast<size_t>(i)] != i) {
        parent[static_cast<size_t>(i)] = parent[static_cast<size_t>(parent[static_cast<size_t>(i)])];
        i = parent[static_cast<size_t>(i)];
    }
    return i;
}

// Whether the shading normal breaks across the edge two loops share (a's
// face and b's): a sharp edge does, two smooth faces never otherwise, and a
// flat face does where the two faces turn apart (coplanar flat faces, a quad
// cut in two, draw as one plane).
bool HardBetween(const MeshData& mesh, const Loop& a, const Loop& b) {
    if (mesh.Edges()[static_cast<size_t>(a.e)].flags & kSharp) return true;
    const auto& faces = mesh.Faces();
    if ((faces[static_cast<size_t>(a.f)].flags & kSmooth) && (faces[static_cast<size_t>(b.f)].flags & kSmooth)) return false;
    double na[3], nb[3];
    mesh.FaceNormal(a.f, na);
    mesh.FaceNormal(b.f, nb);
    // Newell's vectors, so their lengths divide out; a face with no area turns nowhere.
    const double la = std::sqrt(na[0] * na[0] + na[1] * na[1] + na[2] * na[2]);
    const double lb = std::sqrt(nb[0] * nb[0] + nb[1] * nb[1] + nb[2] * nb[2]);
    if (la <= 0 || lb <= 0) return false;
    return (na[0] * nb[0] + na[1] * nb[1] + na[2] * nb[2]) / (la * lb) < 0.9999;
}

// A face's area on the mesh: half the length of Newell's vector.
double FaceArea(const MeshData& m, int32_t f) {
    const std::vector<int32_t> vs = m.FaceVertices(f);
    double n[3] = {0, 0, 0};
    for (size_t i = 0; i < vs.size(); ++i) {
        const float* a = m.Vertices()[static_cast<size_t>(vs[i])].co;
        const float* b = m.Vertices()[static_cast<size_t>(vs[(i + 1) % vs.size()])].co;
        n[0] += (static_cast<double>(a[1]) - b[1]) * (static_cast<double>(a[2]) + b[2]);
        n[1] += (static_cast<double>(a[2]) - b[2]) * (static_cast<double>(a[0]) + b[0]);
        n[2] += (static_cast<double>(a[0]) - b[0]) * (static_cast<double>(a[1]) + b[1]);
    }
    return 0.5 * std::sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]);
}

// The skyline packer: boxes into a strip W wide and H high, each at the
// lowest place it fits, then the leftmost. False when one does not fit.
struct Skyline {
    struct Seg { double x, w, y; };
    std::vector<Seg> segs;
    double W, H;
    Skyline(double w, double h) : W(w), H(h) { segs.push_back({0, w, 0}); }

    // The height a box `bw` wide rests at when its left side is at segs[i].x.
    bool Rest(size_t i, double bw, double& y) const {
        const double x = segs[i].x;
        if (x + bw > W * (1 + 1e-12)) return false;
        y = 0;
        double left = bw;
        for (size_t j = i; j < segs.size() && left > 1e-15; ++j) {
            y = std::max(y, segs[j].y);
            left -= segs[j].w;
        }
        return true;
    }

    bool Find(double bw, double bh, size_t& at, double& top, double& x) const {
        bool found = false;
        for (size_t i = 0; i < segs.size(); ++i) {
            double y;
            if (!Rest(i, bw, y) || y + bh > H * (1 + 1e-12)) continue;
            if (!found || y + bh < top || (y + bh == top && segs[i].x < x)) {
                found = true;
                at = i;
                top = y + bh;
                x = segs[i].x;
            }
        }
        return found;
    }

    void Place(size_t at, double bw, double top) {
        const double x = segs[at].x, end = x + bw;
        std::vector<Seg> next(segs.begin(), segs.begin() + static_cast<std::ptrdiff_t>(at));
        next.push_back({x, bw, top});
        for (size_t j = at; j < segs.size(); ++j) {
            const double sEnd = segs[j].x + segs[j].w;
            if (sEnd <= end) continue;
            const double from = std::max(segs[j].x, end);
            next.push_back({from, sEnd - from, segs[j].y});
        }
        segs = std::move(next);
    }
};

// Places every island at scale `s` (picture units a metre) with `gap`
// round each; false when one does not fit.
bool Fit(std::vector<Island>& islands, const std::vector<size_t>& order, double s, double gap, double W, double H, bool rotate) {
    Skyline sky(W, H);
    for (size_t i : order) {
        Island& is = islands[i];
        const double bw = is.w * s + gap, bh = is.h * s + gap;
        size_t at = 0, atT = 0;
        double top = 0, x = 0, topT = 0, xT = 0;
        const bool plain = sky.Find(bw, bh, at, top, x);
        const bool turned = rotate && sky.Find(bh, bw, atT, topT, xT);
        if (!plain && !turned) return false;
        // The lower top wins, then the leftmost; as it lies when equal.
        const bool useTurned = turned && (!plain || topT < top || (topT == top && xT < x));
        is.turned = useTurned;
        is.x = useTurned ? xT : x;
        if (useTurned) {
            is.y = topT - bw;
            sky.Place(atT, bh, topT);
        } else {
            is.y = top - bh;
            sky.Place(at, bw, top);
        }
    }
    return true;
}

std::string Num(double v) {
    char buf[40];
    std::snprintf(buf, sizeof buf, "%.9g", v);
    return buf;
}

} // namespace

std::vector<int32_t> UVIslands(const MeshData& mesh, const std::vector<uint8_t>* named, int32_t& count,
                               bool partAtHardEdges) {
    const size_t faceCount = mesh.Faces().size();
    auto in = [&](int32_t f) { return !named || (*named)[static_cast<size_t>(f)] != 0; };
    const auto& loops = mesh.Loops();
    std::vector<int32_t> parent(faceCount);
    std::iota(parent.begin(), parent.end(), 0);
    auto uvAt = [&](int32_t l, int32_t vert) -> const float* {
        const Loop& a = loops[static_cast<size_t>(l)];
        return a.v == vert ? a.uv : loops[static_cast<size_t>(a.next)].uv;
    };
    // Each face's winding in the picture: a face turned over beside its
    // neighbour (a mirrored half meeting its source along the middle) is a
    // fold, not one flat island, so the two are islands of their own.
    std::vector<int8_t> winding(faceCount, 0);
    for (int32_t f = 0; f < static_cast<int32_t>(faceCount); ++f) {
        if (!in(f)) continue;
        const std::vector<int32_t> ls = mesh.FaceLoops(f);
        double a = 0;
        for (size_t i = 0; i < ls.size(); ++i) {
            const float* p = loops[static_cast<size_t>(ls[i])].uv;
            const float* q = loops[static_cast<size_t>(ls[(i + 1) % ls.size()])].uv;
            a += static_cast<double>(p[0]) * q[1] - static_cast<double>(q[0]) * p[1];
        }
        winding[static_cast<size_t>(f)] = a > 1e-14 ? 1 : a < -1e-14 ? -1 : 0;
    }
    for (int32_t l = 0; l < static_cast<int32_t>(loops.size()); ++l) {
        const Loop& a = loops[static_cast<size_t>(l)];
        if (a.f == kNone || !in(a.f)) continue;
        const int32_t v0 = a.v, v1 = loops[static_cast<size_t>(a.next)].v;
        int guard = 0;
        for (int32_t r = a.radialNext; r != l && r != kNone && guard < 4096; r = loops[static_cast<size_t>(r)].radialNext, ++guard) {
            const Loop& b = loops[static_cast<size_t>(r)];
            if (r < l || b.f == a.f || !in(b.f)) continue;
            const float* a0 = uvAt(l, v0);
            const float* a1 = uvAt(l, v1);
            const float* b0 = uvAt(r, v0);
            const float* b1 = uvAt(r, v1);
            if (a0[0] != b0[0] || a0[1] != b0[1] || a1[0] != b1[0] || a1[1] != b1[1]) continue;
            if (winding[static_cast<size_t>(a.f)] * winding[static_cast<size_t>(b.f)] < 0) continue;
            if (partAtHardEdges && HardBetween(mesh, a, b)) continue;
            const int32_t ra = Root(parent, a.f), rb = Root(parent, b.f);
            if (ra != rb) parent[static_cast<size_t>(std::max(ra, rb))] = std::min(ra, rb);
        }
    }
    std::vector<int32_t> numberOf(faceCount, -1), out(faceCount, -1);
    count = 0;
    for (int32_t f = 0; f < static_cast<int32_t>(faceCount); ++f) {
        if (!in(f)) continue;
        const int32_t root = Root(parent, f);
        if (numberOf[static_cast<size_t>(root)] < 0) numberOf[static_cast<size_t>(root)] = count++;
        out[static_cast<size_t>(f)] = numberOf[static_cast<size_t>(root)];
    }
    return out;
}

bool RunPack(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    const json::Value* hardValue = op.Find("hard");
    if (hardValue && !hardValue->IsBool()) {
        error = "pack: hard is true or false (true parts islands at hard edges too)";
        return false;
    }
    std::vector<uint32_t> ids;
    bool present = false;
    if (!OpIds(op, "faces", ids, present)) {
        error = "pack: faces is an array of face ids";
        return false;
    }
    const size_t faceCount = mesh.Faces().size();
    std::vector<uint8_t> named(faceCount, present ? 0 : 1);
    for (uint32_t id : ids) {
        const int32_t f = mesh.IndexOfFace(id);
        if (f == kNone) {
            error = "pack: no face " + std::to_string(id);
            return false;
        }
        named[static_cast<size_t>(f)] = 1;
    }
    if (std::find(named.begin(), named.end(), 1) == named.end()) {
        error = present ? "pack: faces names no face" : "pack: the mesh has no faces";
        return false;
    }
    int32_t islandCount = 0;
    const std::vector<int32_t> islandOf = UVIslands(mesh, &named, islandCount, hardValue && hardValue->AsBool());
    return PackIslands(op, mesh, islandOf, islandCount, out, error);
}

bool PackIslands(const json::Value& op, const MeshData& mesh, const std::vector<int32_t>& islandOf, int32_t islandCount,
                 OpOutcome& out, std::string& error, bool turnByDefault) {
    const size_t faceCount = mesh.Faces().size();
    double rect[4] = {0, 0, 1, 1};
    if (const json::Value* r = op.Find("rect")) {
        bool ok = r->IsArray() && r->AsArray().size() == 4;
        for (size_t i = 0; ok && i < 4; ++i) {
            const json::Value& e = r->AsArray()[i];
            ok = e.IsNumber() && std::isfinite(e.AsNumber());
            if (ok) rect[i] = e.AsNumber();
        }
        if (!ok || !(rect[2] > rect[0]) || !(rect[3] > rect[1])) {
            error = "pack: rect is [u0, v0, u1, v1], the part of the picture the islands fill, u1 above u0 and v1 above v0";
            return false;
        }
    }
    const double W = rect[2] - rect[0], H = rect[3] - rect[1];
    const double margin = op.NumberOr("margin", 0.01);
    if (!std::isfinite(margin) || margin < 0 || margin >= std::min(W, H)) {
        error = "pack: margin is the gap between islands as a part of the picture, 0 or more and under the rect's size";
        return false;
    }
    const json::Value* rotateValue = op.Find("rotate");
    if (rotateValue && !rotateValue->IsBool()) {
        error = "pack: rotate is true or false";
        return false;
    }
    const bool rotate = rotateValue ? rotateValue->AsBool() : turnByDefault;
    // Stacked islands stay stacked (MeshStack.h) unless stack is false;
    // unstack's faces take their islands out of their stacks.
    const json::Value* stackValue = op.Find("stack");
    if (stackValue && !stackValue->IsBool()) {
        error = "pack: stack is true or false";
        return false;
    }
    const bool stack = stackValue ? stackValue->AsBool() : true;
    std::vector<uint32_t> unstackIds;
    bool unstackPresent = false;
    if (!OpIds(op, "unstack", unstackIds, unstackPresent)) {
        error = "pack: unstack is an array of face ids";
        return false;
    }
    std::vector<uint8_t> apart;
    if (unstackPresent) {
        apart.assign(faceCount, 0);
        for (uint32_t id : unstackIds) {
            const int32_t f = mesh.IndexOfFace(id);
            if (f == kNone) {
                error = "pack: no face " + std::to_string(id);
                return false;
            }
            apart[static_cast<size_t>(f)] = 1;
        }
    }
    const json::Value* densityValue = op.Find("density");
    double density = 0;
    if (densityValue) {
        density = densityValue->IsNumber() ? densityValue->AsNumber() : 0;
        if (!std::isfinite(density) || density <= 0) {
            error = "pack: density is the part of the picture's width one metre spans, above 0";
            return false;
        }
    }

    // scales: [{ "faces": [ids], "scale": s }]: an island holding one of
    // those faces at s times the common size (s times the texels a metre).
    // A face named twice keeps its first scale; an island takes the scale
    // of its first face that has one.
    std::vector<double> faceScale(faceCount, 0);
    if (const json::Value* scales = op.Find("scales")) {
        const char* const kScalesError = "pack: scales is a list of { faces: [face ids], scale: above 0 }, an island holding those faces that many times the common size";
        if (!scales->IsArray()) {
            error = kScalesError;
            return false;
        }
        for (const json::Value& entry : scales->AsArray()) {
            std::vector<uint32_t> ids;
            bool facesPresent = false;
            const json::Value* by = entry.IsObject() ? entry.Find("scale") : nullptr;
            const double scale = by && by->IsNumber() ? by->AsNumber() : 0;
            if (!entry.IsObject() || !OpIds(entry, "faces", ids, facesPresent) || !facesPresent || !std::isfinite(scale) || !(scale > 0)) {
                error = kScalesError;
                return false;
            }
            for (uint32_t id : ids) {
                const int32_t f = mesh.IndexOfFace(id);
                if (f == kNone) {
                    error = "pack: scales names no face " + std::to_string(id);
                    return false;
                }
                if (faceScale[static_cast<size_t>(f)] == 0) faceScale[static_cast<size_t>(f)] = scale;
            }
        }
    }

    const auto& loops = mesh.Loops();
    std::vector<Island> islands(static_cast<size_t>(islandCount));
    for (int32_t f = 0; f < static_cast<int32_t>(faceCount); ++f) {
        const int32_t i = islandOf[static_cast<size_t>(f)];
        if (i < 0) continue;
        if (islands[static_cast<size_t>(i)].faces.empty()) islands[static_cast<size_t>(i)].firstFace = f;
        islands[static_cast<size_t>(i)].faces.push_back(f);
    }

    // An island with no area in the picture (faces never laid out, a loft's
    // caps) has no shape to place: it stays where it is, and is counted.
    size_t flatFaces = 0;
    double usedArea = 0;
    std::vector<Island> all = std::move(islands);
    islands.clear();
    for (Island& is : all) {
        double lo[2] = {0, 0}, hi[2] = {0, 0};
        bool first = true;
        for (int32_t f : is.faces) {
            const std::vector<int32_t> ls = mesh.FaceLoops(f);
            double a = 0;
            for (size_t i = 0; i < ls.size(); ++i) {
                const float* p = loops[static_cast<size_t>(ls[i])].uv;
                const float* q = loops[static_cast<size_t>(ls[(i + 1) % ls.size()])].uv;
                a += static_cast<double>(p[0]) * q[1] - static_cast<double>(q[0]) * p[1];
                for (int k = 0; k < 2; ++k) {
                    if (first || p[k] < lo[k]) lo[k] = p[k];
                    if (first || p[k] > hi[k]) hi[k] = p[k];
                }
                first = false;
            }
            is.areaUV += std::fabs(a) * 0.5;
            is.area3D += FaceArea(mesh, f);
        }
        if (!(is.areaUV > 1e-12) || !(is.area3D > 1e-12) || !std::isfinite(is.areaUV)) {
            flatFaces += is.faces.size();
            continue;
        }
        // The island's own scale: its first face (in the mesh's order) that
        // scales names; 1 when none.
        double scale = 0;
        for (int32_t f : is.faces) {
            if (scale == 0) scale = faceScale[static_cast<size_t>(f)];
        }
        if (scale == 0) scale = 1;
        is.k = std::sqrt(is.area3D / is.areaUV) * scale;
        is.lo[0] = lo[0];
        is.lo[1] = lo[1];
        is.w = (hi[0] - lo[0]) * is.k;
        is.h = (hi[1] - lo[1]) * is.k;
        // Its share of the picture grows with the square of its scale.
        is.area3D *= scale * scale;
        usedArea += is.area3D;
        islands.push_back(std::move(is));
    }
    if (islands.empty()) {
        error = "pack: no face named has any area in the picture: lay them out first, { op: \"uv\", projection: \"box\" }";
        return false;
    }

    // An island on another takes that one's place; only the first of a
    // stack is placed, and only its area is used.
    std::vector<size_t> stackOf(islands.size());
    std::iota(stackOf.begin(), stackOf.end(), size_t{0});
    if (stack) {
        std::vector<std::vector<int32_t>> faces(islands.size());
        for (size_t i = 0; i < islands.size(); ++i) faces[i] = islands[i].faces;
        int axis = -1;
        if (!OpSymmetry(op, axis, error)) {
            error = "pack: " + error;
            return false;
        }
        stackOf = StackOf(mesh, axis < 0 ? 0 : axis, faces, apart);
    }
    size_t stackedCount = 0;
    for (size_t i = 0; i < islands.size(); ++i) {
        if (stackOf[i] == i) continue;
        ++stackedCount;
        usedArea -= islands[i].area3D;
    }

    // The largest first (by the longer side), then as the mesh lists them.
    std::vector<size_t> order;
    for (size_t i = 0; i < islands.size(); ++i)
        if (stackOf[i] == i) order.push_back(i);
    std::stable_sort(order.begin(), order.end(), [&](size_t a, size_t b) {
        return std::max(islands[a].w, islands[a].h) > std::max(islands[b].w, islands[b].h);
    });

    double s = density;
    if (densityValue) {
        if (!Fit(islands, order, s, margin, W, H, rotate)) {
            // Say what would fit.
            double lo = 0, hi = s;
            for (int i = 0; i < 40; ++i) {
                const double mid = 0.5 * (lo + hi);
                if (Fit(islands, order, mid, margin, W, H, rotate)) lo = mid;
                else hi = mid;
            }
            error = "pack: " + std::to_string(islands.size()) + (islands.size() == 1 ? " island does" : " islands do") + " not fit the rect at density " + Num(s) +
                    (lo > 0 ? "; the most that fits is " + Num(lo) : "; the margin leaves them no room");
            return false;
        }
    } else {
        // No scale beats the one where the islands' own area is the rect's.
        double lo = 0, hi = std::sqrt(W * H / usedArea) * 1.0001;
        for (int i = 0; i < 48; ++i) {
            const double mid = 0.5 * (lo + hi);
            if (Fit(islands, order, mid, margin, W, H, rotate)) lo = mid;
            else hi = mid;
        }
        if (!(lo > 0) || !Fit(islands, order, lo, margin, W, H, rotate)) {
            error = "pack: the margin leaves " + std::to_string(islands.size()) + (islands.size() == 1 ? " island" : " islands") + " no room in the rect";
            return false;
        }
        s = lo;
    }

    auto m = std::make_shared<MeshData>(mesh);
    for (size_t i = 0; i < islands.size(); ++i) {
        // A stacked island's corners lie on its stack's first island's, so
        // that one's scale and place carry them onto it.
        const Island& is = islands[stackOf[i]];
        const double ox = rect[0] + is.x + margin * 0.5, oy = rect[1] + is.y + margin * 0.5;
        for (int32_t f : islands[i].faces) {
            for (int32_t l : mesh.FaceLoops(f)) {
                const float* p = loops[static_cast<size_t>(l)].uv;
                const double lx = (p[0] - is.lo[0]) * is.k * s, ly = (p[1] - is.lo[1]) * is.k * s;
                // A quarter turn counter-clockwise, back into the box.
                const double u = is.turned ? ox + (is.h * s - ly) : ox + lx;
                const double v = is.turned ? oy + lx : oy + ly;
                m->SetLoopUV(l, static_cast<float>(u), static_cast<float>(v));
            }
        }
    }
    m->SetOrigin(MeshOrigin{MeshOrigin::Kind::Edited, {}, {}});
    out.edit = true;
    out.geometry = true;
    out.label = "Pack " + std::to_string(islands.size()) + (islands.size() == 1 ? " UV island" : " UV islands") +
                (stackedCount ? ", " + std::to_string(stackedCount) + " kept stacked" : std::string());
    out.factsJson = "\"packed\":{\"islands\":" + std::to_string(islands.size()) + ",\"density\":" + Num(s) + ",\"fill\":" + Num(usedArea * s * s / (W * H)) +
                    ",\"skipped\":" + std::to_string(flatFaces) + ",\"stacked\":" + std::to_string(stackedCount) + "}";
    out.replacement = std::move(m);
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
    return true;
}

} // namespace magerie::mesh
