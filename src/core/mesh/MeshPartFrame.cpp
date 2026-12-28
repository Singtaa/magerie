#include "mesh/MeshPartFrame.h"
#include "json/Json.h"
#include "mesh/MeshData.h"
#include "mesh/MeshGltfRead.h"
#include "mesh/MeshOps.h"
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <memory>

namespace magerie::mesh {

namespace {

constexpr double kDeg = 3.14159265358979323846 / 180;
// Below this a size is no size: its frame could not be undone.
constexpr double kLeastSize = 1e-6;

/** The turn as a matrix, column-major: about Z of about Y of about X. */
void TurnMatrix(const double turn[3], double r[9]) {
    const double cx = std::cos(turn[0] * kDeg), sx = std::sin(turn[0] * kDeg);
    const double cy = std::cos(turn[1] * kDeg), sy = std::sin(turn[1] * kDeg);
    const double cz = std::cos(turn[2] * kDeg), sz = std::sin(turn[2] * kDeg);
    r[0] = cy * cz;
    r[1] = cy * sz;
    r[2] = -sy;
    r[3] = sx * sy * cz - cx * sz;
    r[4] = sx * sy * sz + cx * cz;
    r[5] = sx * cy;
    r[6] = cx * sy * cz + sx * sz;
    r[7] = cx * sy * sz - sx * cz;
    r[8] = cx * cy;
}

/** A turn matrix back to degrees about X, Y, Z (TurnMatrix's order). */
void TurnOf(const double r[9], double turn[3]) {
    const double sy = std::clamp(-r[2], -1.0, 1.0);
    turn[1] = std::asin(sy) / kDeg;
    if (std::fabs(sy) < 0.999999) {
        turn[0] = std::atan2(r[5], r[8]) / kDeg;
        turn[2] = std::atan2(r[1], r[0]) / kDeg;
    } else {
        // Y a quarter turn: X and Z turn about one line, so it is all X.
        turn[0] = std::atan2(-r[7], r[4]) / kDeg;
        turn[2] = 0;
    }
    // Float noise off, no -0, and a half turn is 180, never -180.
    for (int k = 0; k < 3; ++k) {
        const double near = std::round(turn[k] * 1e4) / 1e4;
        turn[k] = std::fabs(near) < 1e-9 ? 0 : near <= -180 ? near + 360 : near;
    }
}

/** The frame's turn then size, 9 numbers column-major. */
void FrameLinear(const PartFrame& frame, double out[9]) {
    double r[9];
    TurnMatrix(frame.turn, r);
    for (int c = 0; c < 3; ++c)
        for (int k = 0; k < 3; ++k) out[c * 3 + k] = r[c * 3 + k] * frame.size[c];
}

double Det3(const double m[9]) {
    return m[0] * (m[4] * m[8] - m[7] * m[5]) - m[3] * (m[1] * m[8] - m[7] * m[2]) + m[6] * (m[1] * m[5] - m[4] * m[2]);
}

bool Invert3(const double m[9], double out[9]) {
    const double det = Det3(m);
    if (std::fabs(det) < 1e-18) return false;
    const double k = 1 / det;
    out[0] = (m[4] * m[8] - m[7] * m[5]) * k;
    out[3] = (m[6] * m[5] - m[3] * m[8]) * k;
    out[6] = (m[3] * m[7] - m[6] * m[4]) * k;
    out[1] = (m[7] * m[2] - m[1] * m[8]) * k;
    out[4] = (m[0] * m[8] - m[6] * m[2]) * k;
    out[7] = (m[6] * m[1] - m[0] * m[7]) * k;
    out[2] = (m[1] * m[5] - m[4] * m[2]) * k;
    out[5] = (m[3] * m[2] - m[0] * m[5]) * k;
    out[8] = (m[0] * m[4] - m[3] * m[1]) * k;
    return true;
}

void Mul3(const double a[9], const double b[9], double out[9]) {
    for (int c = 0; c < 3; ++c)
        for (int r = 0; r < 3; ++r) out[c * 3 + r] = a[r] * b[c * 3] + a[3 + r] * b[c * 3 + 1] + a[6 + r] * b[c * 3 + 2];
}

/** Each faced part's box, one pass over the faces' corners. */
struct Box {
    double lo[3] = {1e300, 1e300, 1e300}, hi[3] = {-1e300, -1e300, -1e300};
    void Add(const float co[3]) {
        for (int k = 0; k < 3; ++k) {
            lo[k] = std::min(lo[k], static_cast<double>(co[k]));
            hi[k] = std::max(hi[k], static_cast<double>(co[k]));
        }
    }
};

/** Calls `visit(face, vertex index)` for each corner of each face. */
template <typename Visit>
void EachCorner(const MeshData& mesh, Visit visit) {
    const auto& loops = mesh.Loops();
    for (const Face& f : mesh.Faces()) {
        int32_t l = f.firstLoop;
        for (uint32_t c = 0; c < f.corners && l != kNone; ++c, l = loops[static_cast<size_t>(l)].next) visit(f, loops[static_cast<size_t>(l)].v);
    }
}

std::map<uint16_t, Box> Boxes(const MeshData& mesh, int32_t only = -1) {
    std::map<uint16_t, Box> boxes;
    const auto& verts = mesh.Vertices();
    EachCorner(mesh, [&](const Face& f, int32_t v) {
        if (only >= 0 && f.material != only) return;
        boxes[f.material].Add(verts[static_cast<size_t>(v)].co);
    });
    return boxes;
}

PartFrame FromBox(const Box& b) {
    PartFrame f;
    for (int k = 0; k < 3; ++k) f.origin[k] = (b.lo[k] + b.hi[k]) / 2;
    return f;
}

PartFrame Stored(const MeshPart& p) {
    PartFrame f;
    f.placed = true;
    for (int k = 0; k < 3; ++k) {
        f.origin[k] = p.origin[k];
        f.turn[k] = p.turn[k];
        f.size[k] = p.size[k];
    }
    return f;
}

void Store(MeshPart& p, const PartFrame& f) {
    p.placed = true;
    for (int k = 0; k < 3; ++k) {
        p.origin[k] = static_cast<float>(f.origin[k]);
        p.turn[k] = static_cast<float>(f.turn[k]);
        p.size[k] = static_cast<float>(f.size[k]);
    }
}

MeshPart& EntryFor(std::vector<MeshPart>& parts, uint16_t part) {
    auto it = std::find_if(parts.begin(), parts.end(), [&](const MeshPart& p) { return p.part == part; });
    if (it != parts.end()) return *it;
    parts.push_back(MeshPart{});
    parts.back().part = part;
    return parts.back();
}

std::string NameOf(const MeshData& mesh, uint16_t part) {
    const MeshPart* p = mesh.FindPart(part);
    return p && !p->name.empty() ? p->name : "Submesh " + std::to_string(part);
}

std::string Num(double v) {
    char b[32];
    std::snprintf(b, sizeof(b), "%.6g", std::fabs(v) < 1e-12 ? 0.0 : v);
    return b;
}

std::string Triple(const double v[3]) { return "[" + Num(v[0]) + "," + Num(v[1]) + "," + Num(v[2]) + "]"; }

bool Same(const double a[3], const double b[3], double hair) {
    for (int k = 0; k < 3; ++k)
        if (std::fabs(a[k] - b[k]) > hair) return false;
    return true;
}

bool PartNumber(const json::Value& v, uint16_t& out) {
    if (!v.IsNumber()) return false;
    const double n = v.AsNumber();
    if (n < 0 || n > 65535 || n != std::floor(n)) return false;
    out = static_cast<uint16_t>(n);
    return true;
}

/** The linear part of a 4x4 column-major matrix. */
void LinearOf(const double m[16], double lin[9]) {
    const double l[9] = {m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]};
    std::copy(l, l + 9, lin);
}

bool IsPureMove(const double lin[9]) {
    for (int c = 0; c < 3; ++c)
        for (int k = 0; k < 3; ++k)
            if (std::fabs(lin[c * 3 + k] - (c == k ? 1.0 : 0.0)) > 1e-9) return false;
    return true;
}

/** The parts `moving` holds whole (all faced parts when it is empty). */
std::vector<uint16_t> WholeParts(const MeshData& mesh, const std::vector<int32_t>& moving) {
    std::map<uint16_t, bool> whole;
    if (moving.empty()) {
        for (const Face& f : mesh.Faces()) whole[f.material] = true;
    } else {
        std::vector<char> in(mesh.Vertices().size(), 0);
        for (int32_t v : moving)
            if (v >= 0 && static_cast<size_t>(v) < in.size()) in[static_cast<size_t>(v)] = 1;
        EachCorner(mesh, [&](const Face& f, int32_t v) {
            auto [it, made] = whole.emplace(f.material, true);
            if (!in[static_cast<size_t>(v)]) it->second = false;
        });
    }
    std::vector<uint16_t> out;
    for (const auto& [part, yes] : whole)
        if (yes) out.push_back(part);
    return out;
}

} // namespace

PartFrame FrameOf(const MeshData& mesh, uint16_t part) {
    if (const MeshPart* p = mesh.FindPart(part); p && p->placed) return Stored(*p);
    const auto boxes = Boxes(mesh, part);
    const auto it = boxes.find(part);
    return it == boxes.end() ? PartFrame{} : FromBox(it->second);
}

std::map<uint16_t, PartFrame> FramesOf(const MeshData& mesh) {
    std::map<uint16_t, PartFrame> out;
    for (const auto& [part, box] : Boxes(mesh)) {
        const MeshPart* p = mesh.FindPart(part);
        out[part] = p && p->placed ? Stored(*p) : FromBox(box);
    }
    return out;
}

bool RunPartFrameOp(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    uint16_t p = 0;
    const json::Value* part = op.Find("part");
    if (!part || !PartNumber(*part, p)) {
        error = "partFrame: part is a submesh number";
        return false;
    }
    bool faced = false;
    for (const Face& f : mesh.Faces()) {
        if (f.material != p) continue;
        faced = true;
        if (f.flags & kUntouchable) {
            error = "partFrame: " + NameOf(mesh, p) + " is hidden or locked; show and unlock it first";
            return false;
        }
    }
    if (!faced) {
        error = "partFrame: no faces in submesh " + std::to_string(p);
        return false;
    }
    const PartFrame was = FrameOf(mesh, p);
    PartFrame now = was;
    const char* keys[3] = {"origin", "turn", "size"};
    double* into[3] = {now.origin, now.turn, now.size};
    bool named = false;
    for (int i = 0; i < 3; ++i) {
        const json::Value* v = op.Find(keys[i]);
        if (!v) continue;
        double d[3];
        if (!gltf::Numbers(v, 3, d) || !std::isfinite(d[0]) || !std::isfinite(d[1]) || !std::isfinite(d[2])) {
            error = std::string("partFrame: ") + keys[i] + " is [x, y, z]";
            return false;
        }
        std::copy(d, d + 3, into[i]);
        named = true;
    }
    if (!named) {
        error = "partFrame: give origin, turn or size";
        return false;
    }
    for (int k = 0; k < 3; ++k) {
        if (std::fabs(now.size[k]) < kLeastSize) {
            error = "partFrame: a size of 0 would flatten " + NameOf(mesh, p) + " for good";
            return false;
        }
    }
    const bool moved = !Same(was.origin, now.origin, 1e-9), turned = !Same(was.turn, now.turn, 1e-9), sized = !Same(was.size, now.size, 1e-12);
    if (!moved && !turned && !sized) {
        error = "partFrame: " + NameOf(mesh, p) + " is there already";
        return false;
    }
    double before[9], inverse[9], after[9], step[9];
    FrameLinear(was, before);
    if (!Invert3(before, inverse)) {
        error = "partFrame: " + NameOf(mesh, p) + " has no size to start from";
        return false;
    }
    FrameLinear(now, after);
    Mul3(after, inverse, step);
    auto m = std::make_shared<MeshData>(mesh);
    {
        // Each vertex once, though faces share it.
        auto& verts = m->MutableVertices();
        std::vector<char> done(verts.size(), 0);
        EachCorner(mesh, [&](const Face& f, int32_t v) {
            if (f.material != p || done[static_cast<size_t>(v)]) return;
            done[static_cast<size_t>(v)] = 1;
            float* co = verts[static_cast<size_t>(v)].co;
            const double x = co[0] - was.origin[0], y = co[1] - was.origin[1], z = co[2] - was.origin[2];
            for (int k = 0; k < 3; ++k) co[k] = static_cast<float>(now.origin[k] + step[k] * x + step[3 + k] * y + step[6 + k] * z);
        });
    }
    std::vector<MeshPart> parts = m->Parts();
    Store(EntryFor(parts, p), now);
    m->SetParts(std::move(parts));
    m->SetOrigin(MeshOrigin{MeshOrigin::Kind::Edited, {}, {}});
    const int changes = (moved ? 1 : 0) + (turned ? 1 : 0) + (sized ? 1 : 0);
    const char* verb = changes > 1 ? "Transform " : moved ? "Move " : turned ? "Rotate " : "Scale ";
    now.placed = true;
    out.edit = true;
    out.geometry = true;
    out.label = verb + NameOf(mesh, p);
    out.replacement = std::move(m);
    out.inverse = InverseRecord{};
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
    out.factsJson = "\"partFrame\":" + FrameJson(now);
    return true;
}

bool RunApplyFrameOp(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    const json::Value* list = op.Find("parts");
    if (!list || !list->IsArray() || list->AsArray().empty()) {
        error = "applyFrame: parts is a list of submesh numbers";
        return false;
    }
    std::map<uint16_t, bool> faced;
    for (const Face& f : mesh.Faces()) faced[f.material] = true;
    std::vector<uint16_t> chosen;
    for (const json::Value& v : list->AsArray()) {
        uint16_t p = 0;
        if (!PartNumber(v, p)) {
            error = "applyFrame: parts is a list of submesh numbers";
            return false;
        }
        if (!faced.count(p)) {
            error = "applyFrame: no faces in submesh " + std::to_string(p);
            return false;
        }
        for (const Face& f : mesh.Faces()) {
            if (f.material == p && (f.flags & kUntouchable)) {
                error = "applyFrame: " + NameOf(mesh, p) + " is hidden or locked; show and unlock it first";
                return false;
            }
        }
        chosen.push_back(p);
    }
    bool location = op.BoolOr("location", false), rotation = op.BoolOr("rotation", false), scale = op.BoolOr("scale", false);
    if (!location && !rotation && !scale) location = rotation = scale = true;
    std::vector<MeshPart> parts = mesh.Parts();
    bool changed = false;
    for (uint16_t p : chosen) {
        const PartFrame was = FrameOf(mesh, p);
        PartFrame f = was;
        if (location) std::fill(f.origin, f.origin + 3, 0.0);
        if (rotation) std::fill(f.turn, f.turn + 3, 0.0);
        if (scale) std::fill(f.size, f.size + 3, 1.0);
        if (was.placed && Same(was.origin, f.origin, 0) && Same(was.turn, f.turn, 0) && Same(was.size, f.size, 0)) continue;
        Store(EntryFor(parts, p), f);
        changed = true;
    }
    if (!changed) {
        error = "applyFrame: nothing to apply";
        return false;
    }
    auto m = std::make_shared<MeshData>(mesh);
    m->SetParts(std::move(parts));
    const std::string what = location && rotation && scale ? "All Transforms"
                             : rotation && scale && !location ? "Rotation & Scale"
                             : location && !rotation && !scale ? "Location"
                             : rotation && !location && !scale ? "Rotation"
                             : scale && !location && !rotation ? "Scale"
                                                              : "Transforms";
    out.edit = true;
    out.geometry = true;  // what is saved changes, though no point moves
    out.label = "Apply " + what + (chosen.size() == 1 ? " to " + NameOf(mesh, chosen[0]) : "");
    out.replacement = std::move(m);
    out.inverse = InverseRecord{};
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
    return true;
}

bool FramesMove(const MeshData& mesh, const std::vector<int32_t>& moving, const double m[16]) {
    double lin[9];
    LinearOf(m, lin);
    const bool pure = IsPureMove(lin);
    // A plain move of parts never placed changes nothing kept.
    if (pure && std::none_of(mesh.Parts().begin(), mesh.Parts().end(), [](const MeshPart& p) { return p.placed; })) return false;
    for (uint16_t part : WholeParts(mesh, moving)) {
        const MeshPart* p = mesh.FindPart(part);
        if (!pure || (p && p->placed)) return true;
    }
    return false;
}

void CarryFrames(MeshData& mesh, const std::vector<int32_t>& moving, const double m[16], const double pivot[3]) {
    double lin[9];
    LinearOf(m, lin);
    const bool pure = IsPureMove(lin);
    const std::vector<uint16_t> whole = WholeParts(mesh, moving);
    if (whole.empty()) return;
    const auto boxes = Boxes(mesh);
    std::vector<MeshPart> parts = mesh.Parts();
    bool changed = false;
    for (uint16_t part : whole) {
        const MeshPart* entry = mesh.FindPart(part);
        const bool placed = entry && entry->placed;
        if (!placed && pure) continue;
        const auto box = boxes.find(part);
        if (!placed && box == boxes.end()) continue;
        const PartFrame f = placed ? Stored(*entry) : FromBox(box->second);
        PartFrame next = f;
        const double d[3] = {f.origin[0] - pivot[0], f.origin[1] - pivot[1], f.origin[2] - pivot[2]};
        for (int k = 0; k < 3; ++k) next.origin[k] = lin[k] * d[0] + lin[3 + k] * d[1] + lin[6 + k] * d[2] + m[12 + k] + pivot[k];
        double frame[9], n[9];
        FrameLinear(f, frame);
        Mul3(lin, frame, n);
        // Columns at right angles: a turn and a size. Else a shear, which no
        // frame holds.
        double len[3];
        for (int c = 0; c < 3; ++c) len[c] = std::sqrt(n[c * 3] * n[c * 3] + n[c * 3 + 1] * n[c * 3 + 1] + n[c * 3 + 2] * n[c * 3 + 2]);
        bool square = len[0] > kLeastSize && len[1] > kLeastSize && len[2] > kLeastSize;
        for (int a = 0; a < 3 && square; ++a)
            for (int b = a + 1; b < 3 && square; ++b)
                square = std::fabs((n[a * 3] * n[b * 3] + n[a * 3 + 1] * n[b * 3 + 1] + n[a * 3 + 2] * n[b * 3 + 2]) / (len[a] * len[b])) < 1e-4;
        if (square) {
            // Each size keeps its sign; a mirror flips the X size.
            double r[9];
            for (int c = 0; c < 3; ++c) {
                next.size[c] = len[c] * (f.size[c] < 0 ? -1 : 1);
                for (int k = 0; k < 3; ++k) r[c * 3 + k] = n[c * 3 + k] / next.size[c];
            }
            if (Det3(r) < 0) {
                next.size[0] = -next.size[0];
                for (int k = 0; k < 3; ++k) r[k] = -r[k];
            }
            TurnOf(r, next.turn);
            // Float noise off a size, as off a turn.
            for (double& s : next.size) s = std::round(s * 1e6) / 1e6;
        } else {
            std::fill(next.turn, next.turn + 3, 0.0);
            std::fill(next.size, next.size + 3, 1.0);
        }
        Store(EntryFor(parts, part), next);
        changed = true;
    }
    if (changed) mesh.SetParts(std::move(parts));
}

std::string FrameJson(const PartFrame& frame) {
    return "{\"origin\":" + Triple(frame.origin) + ",\"turn\":" + Triple(frame.turn) + ",\"size\":" + Triple(frame.size) +
           ",\"placed\":" + (frame.placed ? "true" : "false") + "}";
}

} // namespace magerie::mesh
