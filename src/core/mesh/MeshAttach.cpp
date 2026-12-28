#include "mesh/MeshAttach.h"

#include "json/Json.h"
#include "mesh/MeshData.h"
#include "mesh/MeshLoops.h"
#include "mesh/MeshNormals.h"
#include "mesh/MeshOps.h"
#include "mesh/MeshParts.h"
#include "mesh/MeshRig.h"
#include "mesh/MeshSockets.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <unordered_map>
#include <utility>
#include <vector>

namespace magerie::mesh {

namespace {

thread_local const PartSource* tSource = nullptr;

const char* kUsage = "attachPart: { from: the part's mesh (a Mesh node, an editable mesh or a snapshot handle), socket: this mesh's socket, mirror?: true | false }";

constexpr double kPi = 3.14159265358979323846;

struct P3 {
    double x = 0, y = 0, z = 0;
};
P3 Add(const P3& a, const P3& b) { return {a.x + b.x, a.y + b.y, a.z + b.z}; }
P3 Sub(const P3& a, const P3& b) { return {a.x - b.x, a.y - b.y, a.z - b.z}; }
P3 Mul(const P3& a, double s) { return {a.x * s, a.y * s, a.z * s}; }
double Dot(const P3& a, const P3& b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
P3 Cross(const P3& a, const P3& b) { return {a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x}; }
double Length(const P3& a) { return std::sqrt(Dot(a, a)); }

P3 Co(const MeshData& m, int32_t v) {
    const float* c = m.Vertices()[static_cast<size_t>(v)].co;
    return {c[0], c[1], c[2]};
}

double Wrap(double d) {
    d = std::fmod(d, 360.0);
    return d < 0 ? d + 360 : d;
}

// A rim's frame: its centre, its Newell normal (the loop runs counter-
// clockwise about it), u toward its first point, v = n x u.
struct Frame {
    P3 c, u, v, n;
};

bool RimFrame(const std::vector<P3>& pts, Frame& f) {
    const size_t n = pts.size();
    for (const P3& p : pts) f.c = Add(f.c, p);
    f.c = Mul(f.c, 1.0 / static_cast<double>(n));
    P3 normal;
    for (size_t i = 0; i < n; ++i) {
        const P3& a = pts[i];
        const P3& b = pts[(i + 1) % n];
        normal.x += (a.y - b.y) * (a.z + b.z);
        normal.y += (a.z - b.z) * (a.x + b.x);
        normal.z += (a.x - b.x) * (a.y + b.y);
    }
    const double nl = Length(normal);
    if (!(nl > 1e-12)) return false;
    f.n = Mul(normal, 1 / nl);
    const P3 out = Sub(pts[0], f.c);
    const P3 u = Sub(out, Mul(f.n, Dot(out, f.n)));
    const double ul = Length(u);
    if (!(ul > 1e-12)) return false;
    f.u = Mul(u, 1 / ul);
    f.v = Cross(f.n, f.u);
    return true;
}

// The point's turn about the frame's normal, degrees from u toward v.
double Turn(const Frame& f, const P3& p) {
    const P3 d = Sub(p, f.c);
    return Wrap(std::atan2(Dot(d, f.v), Dot(d, f.u)) * 180 / kPi);
}

// Where turn `t` falls round a rim whose points turn `phi` (rising from the
// first, once round): between points i and j, `share` of the way to j. A rim
// that does not rise gives its nearest point.
void Bracket(const std::vector<double>& phi, double t, size_t& i, size_t& j, double& share) {
    const size_t n = phi.size();
    const double rel = Wrap(t - phi[0]);
    for (size_t k = 0; k < n; ++k) {
        const double lo = Wrap(phi[k] - phi[0]), hi = k + 1 < n ? Wrap(phi[k + 1] - phi[0]) : 360.0;
        if (hi > lo && rel >= lo && rel < hi) {
            i = k;
            j = (k + 1) % n;
            share = (rel - lo) / (hi - lo);
            return;
        }
    }
    double best = 1e9;
    for (size_t k = 0; k < n; ++k) {
        const double off = std::fabs(Wrap(phi[k] - t + 180) - 180);
        if (off < best) {
            best = off;
            i = j = k;
        }
    }
    share = 0;
}

// How the gap's part along the frame's normal climbs across the rim plane:
// the least-squares tilt (tu, tv), per unit of u and v, of the gaps `gap`
// at the plug's rim points `plug` (a plane through them, its height left
// out).
void GapTilt(const Frame& f, const std::vector<P3>& plug, const std::vector<P3>& gap, double& tu, double& tv) {
    const size_t n = plug.size();
    double mu = 0, mv = 0, mg = 0;
    for (size_t k = 0; k < n; ++k) {
        const P3 d = Sub(plug[k], f.c);
        mu += Dot(d, f.u) / static_cast<double>(n);
        mv += Dot(d, f.v) / static_cast<double>(n);
        mg += Dot(gap[k], f.n) / static_cast<double>(n);
    }
    double uu = 0, uv = 0, vv = 0, ug = 0, vg = 0;
    for (size_t k = 0; k < n; ++k) {
        const P3 d = Sub(plug[k], f.c);
        const double du = Dot(d, f.u) - mu, dv = Dot(d, f.v) - mv, dg = Dot(gap[k], f.n) - mg;
        uu += du * du;
        uv += du * dv;
        vv += dv * dv;
        ug += du * dg;
        vg += dv * dg;
    }
    const double det = uu * vv - uv * uv;
    tu = tv = 0;
    if (std::abs(det) > 1e-18) {
        tu = (ug * vv - vg * uv) / det;
        tv = (vg * uu - ug * uv) / det;
    }
}

// A seam quad's corners turned once round when its 1-3 diagonal is the
// shorter: a face draws, poses and exports as a fan from its first corner,
// and a band welded from two rims had its cut from neither (the part cut
// its own rim). Along the long one the throat's quad between his notch and
// the side of his neck turned over on the head's turn 60 at the dials'
// ends: the notch (none of the head's turn) and the throat (0.7 of it) were
// a long diagonal's two ends.
bool CutsAcross13(const MeshData& m, const std::vector<int32_t>& verts) {
    if (verts.size() != 4) return false;
    auto d2 = [&](int32_t a, int32_t b) {
        double s = 0;
        for (int k = 0; k < 3; ++k) {
            const double d = static_cast<double>(m.Vertices()[static_cast<size_t>(b)].co[k]) - m.Vertices()[static_cast<size_t>(a)].co[k];
            s += d * d;
        }
        return s;
    };
    return d2(verts[1], verts[3]) < d2(verts[0], verts[2]);
}

double Falloff(double s, double band) {
    if (s <= 0) return 1;
    if (s >= band) return 0;
    const double t = s / band;
    return 1 - t * t * (3 - 2 * t);
}

// +1 when the rim edge a -> b's one face runs a to b, -1 when b to a.
int Runs(const MeshData& m, int32_t a, int32_t b) {
    const int32_t e = m.FindEdge(a, b);
    const int32_t l = m.Edges()[static_cast<size_t>(e)].loop;
    return m.Loops()[static_cast<size_t>(l)].v == a ? 1 : -1;
}

bool OpenEdge(const MeshData& m, int32_t a, int32_t b) {
    const int32_t e = m.FindEdge(a, b);
    if (e == kNone) return false;
    const int32_t l = m.Edges()[static_cast<size_t>(e)].loop;
    return l != kNone && m.Loops()[static_cast<size_t>(l)].radialNext == l;
}

// The UV of a rim vertex's corner in its one face along the rim edge to `next`.
void RimUV(const MeshData& m, int32_t v, int32_t next, float uv[2]) {
    const int32_t e = m.FindEdge(v, next);
    int32_t l = m.Edges()[static_cast<size_t>(e)].loop;
    if (m.Loops()[static_cast<size_t>(l)].v != v) l = m.Loops()[static_cast<size_t>(l)].next;
    uv[0] = m.Loops()[static_cast<size_t>(l)].uv[0];
    uv[1] = m.Loops()[static_cast<size_t>(l)].uv[1];
}

using Pairs = std::vector<std::pair<uint16_t, double>>;

Pairs PairsOf(const VertexWeights& w) {
    Pairs p;
    for (int k = 0; k < 4; ++k)
        if (w.weight[k] > 0) p.emplace_back(w.joint[k], w.weight[k]);
    return p;
}

Pairs Mix(const Pairs& a, double sa, const Pairs& b, double sb) {
    Pairs out;
    for (const auto& p : a) if (sa > 0) out.emplace_back(p.first, p.second * sa);
    for (const auto& p : b) if (sb > 0) out.emplace_back(p.first, p.second * sb);
    return out;
}

// The part's places: mirrored when asked, then aligned onto the socket.
struct Placing {
    bool mirrored = false;
    double r[9] = {1, 0, 0, 0, 1, 0, 0, 0, 1};  // row-major
    double q[4] = {0, 0, 0, 1};                 // r as a turn, x y z w
    P3 from, to;                                // the plug's centre, the socket's

    P3 Mirror(const P3& p) const { return mirrored ? P3{-p.x, p.y, p.z} : p; }
    P3 Point(const P3& p) const {
        const P3 d = Sub(Mirror(p), from);
        return Add(to, {r[0] * d.x + r[1] * d.y + r[2] * d.z, r[3] * d.x + r[4] * d.y + r[5] * d.z, r[6] * d.x + r[7] * d.y + r[8] * d.z});
    }
    void Place(const float in[3], float out[3]) const {
        const P3 p = Point({in[0], in[1], in[2]});
        out[0] = static_cast<float>(p.x);
        out[1] = static_cast<float>(p.y);
        out[2] = static_cast<float>(p.z);
    }
    // A frame turned as the part is: mirrored across x (x, -y, -z, w), then q.
    void Orient(const float in[4], float out[4]) const {
        const double b[4] = {in[0], mirrored ? -in[1] : in[1], mirrored ? -in[2] : in[2], in[3]};
        const double o[4] = {q[3] * b[0] + q[0] * b[3] + q[1] * b[2] - q[2] * b[1],
                             q[3] * b[1] - q[0] * b[2] + q[1] * b[3] + q[2] * b[0],
                             q[3] * b[2] + q[0] * b[1] - q[1] * b[0] + q[2] * b[3],
                             q[3] * b[3] - q[0] * b[0] - q[1] * b[1] - q[2] * b[2]};
        for (int k = 0; k < 4; ++k) out[k] = static_cast<float>(o[k]);
    }
};

void TurnOfMatrix(const double r[9], double q[4]) {
    const double trace = r[0] + r[4] + r[8];
    if (trace > 0) {
        const double s = std::sqrt(trace + 1) * 2;
        q[3] = s / 4;
        q[0] = (r[7] - r[5]) / s;
        q[1] = (r[2] - r[6]) / s;
        q[2] = (r[3] - r[1]) / s;
    } else if (r[0] > r[4] && r[0] > r[8]) {
        const double s = std::sqrt(1 + r[0] - r[4] - r[8]) * 2;
        q[3] = (r[7] - r[5]) / s;
        q[0] = s / 4;
        q[1] = (r[1] + r[3]) / s;
        q[2] = (r[2] + r[6]) / s;
    } else if (r[4] > r[8]) {
        const double s = std::sqrt(1 + r[4] - r[0] - r[8]) * 2;
        q[3] = (r[2] - r[6]) / s;
        q[0] = (r[1] + r[3]) / s;
        q[1] = s / 4;
        q[2] = (r[5] + r[7]) / s;
    } else {
        const double s = std::sqrt(1 + r[8] - r[0] - r[4]) * 2;
        q[3] = (r[3] - r[1]) / s;
        q[0] = (r[2] + r[6]) / s;
        q[1] = (r[5] + r[7]) / s;
        q[2] = s / 4;
    }
}

// The turn (x, y, z, w) that best carries points a onto points b, each about
// its own centre, by least squares (Horn's quaternion form of Kabsch: always
// a proper turn, no reflection to undo). False when nothing decides it.
bool FitTurn(const std::vector<P3>& a, const std::vector<P3>& b, double q[4]) {
    P3 ca, cb;
    for (size_t i = 0; i < a.size(); ++i) {
        ca = Add(ca, Mul(a[i], 1.0 / static_cast<double>(a.size())));
        cb = Add(cb, Mul(b[i], 1.0 / static_cast<double>(b.size())));
    }
    double s[3][3] = {};
    for (size_t i = 0; i < a.size(); ++i) {
        const P3 p = Sub(a[i], ca), t = Sub(b[i], cb);
        const double pv[3] = {p.x, p.y, p.z}, tv[3] = {t.x, t.y, t.z};
        for (int r = 0; r < 3; ++r)
            for (int c = 0; c < 3; ++c) s[r][c] += pv[r] * tv[c];
    }
    double n[4][4] = {
        {s[0][0] + s[1][1] + s[2][2], s[1][2] - s[2][1], s[2][0] - s[0][2], s[0][1] - s[1][0]},
        {s[1][2] - s[2][1], s[0][0] - s[1][1] - s[2][2], s[0][1] + s[1][0], s[2][0] + s[0][2]},
        {s[2][0] - s[0][2], s[0][1] + s[1][0], -s[0][0] + s[1][1] - s[2][2], s[1][2] + s[2][1]},
        {s[0][1] - s[1][0], s[2][0] + s[0][2], s[1][2] + s[2][1], -s[0][0] - s[1][1] + s[2][2]}};
    // Its largest eigenvector, by Jacobi turns (n is symmetric).
    double v[4][4] = {{1, 0, 0, 0}, {0, 1, 0, 0}, {0, 0, 1, 0}, {0, 0, 0, 1}};
    for (int sweep = 0; sweep < 64; ++sweep) {
        double off = 0;
        for (int p = 0; p < 4; ++p)
            for (int r = p + 1; r < 4; ++r) off += std::fabs(n[p][r]);
        if (off < 1e-14) break;
        for (int p = 0; p < 4; ++p) {
            for (int r = p + 1; r < 4; ++r) {
                if (std::fabs(n[p][r]) < 1e-300) continue;
                const double theta = (n[r][r] - n[p][p]) / (2 * n[p][r]);
                const double t = (theta >= 0 ? 1 : -1) / (std::fabs(theta) + std::sqrt(theta * theta + 1));
                const double c = 1 / std::sqrt(t * t + 1), sn = t * c;
                for (int k = 0; k < 4; ++k) {
                    const double kp = n[k][p], kr = n[k][r];
                    n[k][p] = c * kp - sn * kr;
                    n[k][r] = sn * kp + c * kr;
                }
                for (int k = 0; k < 4; ++k) {
                    const double pk = n[p][k], rk = n[r][k];
                    n[p][k] = c * pk - sn * rk;
                    n[r][k] = sn * pk + c * rk;
                }
                for (int k = 0; k < 4; ++k) {
                    const double kp = v[k][p], kr = v[k][r];
                    v[k][p] = c * kp - sn * kr;
                    v[k][r] = sn * kp + c * kr;
                }
            }
        }
    }
    int best = 0;
    for (int k = 1; k < 4; ++k)
        if (n[k][k] > n[best][best]) best = k;
    const double w = v[0][best], x = v[1][best], y = v[2][best], z = v[3][best];
    const double len = std::sqrt(w * w + x * x + y * y + z * z);
    if (!(len > 1e-9) || !std::isfinite(len)) return false;
    q[0] = x / len;
    q[1] = y / len;
    q[2] = z / len;
    q[3] = w / len;
    return true;
}

void MatrixOfTurn(const double q[4], double r[9]) {
    const double x = q[0], y = q[1], z = q[2], w = q[3];
    const double m[9] = {1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
                         2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
                         2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)};
    for (int k = 0; k < 9; ++k) r[k] = m[k];
}

std::string Twinned(const std::string& name, bool mirrored) {
    if (!mirrored) return name;
    const std::string twin = TwinName(name);
    return twin.empty() ? name : twin;
}

// A free name for a joint whose own is taken: _2, _3, .. before its side.
std::string FreeName(const Rig& rig, const std::string& name) {
    const Side side = SideOf(name);
    const std::string base = side == Side::Centre ? name : WithSide(name, Side::Centre);
    for (int k = 2;; ++k) {
        const std::string candidate = side == Side::Centre ? base + "_" + std::to_string(k) : WithSide(base + "_" + std::to_string(k), side);
        if (rig.JointIndex(candidate) == -1) return candidate;
    }
}

// The part's skeleton in the parent's: `stub` (the part's, -1 none) becomes
// `target` (the parent's, -1 none: then the stub is added like the rest).
struct Merged {
    std::shared_ptr<Rig> rig;
    std::vector<int32_t> index;                    // part joint -> merged
    std::unordered_map<uint32_t, uint32_t> idOf;   // part joint id -> merged
    std::vector<std::pair<std::string, std::string>> renamed;
};

bool MergeRig(const Rig* base, int32_t target, const Rig& part, int32_t stub, const Placing& place, Merged& out, std::string& error) {
    out.rig = base ? std::make_shared<Rig>(*base) : std::make_shared<Rig>();
    Rig& r = *out.rig;
    r.AssignMissingIds();
    if (r.joints.size() + part.joints.size() > 4096) {
        error = "attachPart: the skeleton would pass 4096 joints";
        return false;
    }
    const size_t first = r.joints.size();
    out.index.assign(part.joints.size(), -1);
    for (size_t j = 0; j < part.joints.size(); ++j) {
        const Joint& pj = part.joints[j];
        if (static_cast<int32_t>(j) == stub && target >= 0) {
            out.index[j] = target;
            out.idOf[pj.id] = r.joints[static_cast<size_t>(target)].id;
            continue;
        }
        Joint nj = pj;
        nj.id = r.nextJointId++;
        std::string name = Twinned(pj.name, place.mirrored);
        if (r.JointIndex(name) != -1) {
            const std::string free = FreeName(r, name);
            out.renamed.emplace_back(name, free);
            name = free;
        }
        nj.name = name;
        // A root of the part hangs from the socket's joint.
        nj.parent = pj.parent >= 0 && pj.parent < static_cast<int32_t>(j) ? out.index[static_cast<size_t>(pj.parent)] : target;
        place.Place(pj.at, nj.at);
        place.Orient(pj.orient, nj.orient);
        place.Place(pj.fitAt, nj.fitAt);
        place.Orient(pj.fitOrient, nj.fitOrient);
        out.index[j] = static_cast<int32_t>(r.joints.size());
        out.idOf[pj.id] = nj.id;
        r.joints.push_back(std::move(nj));
    }
    for (size_t j = first; j < r.joints.size(); ++j) {
        Joint& nj = r.joints[j];
        if (nj.twistFrom == 0) continue;
        auto it = out.idOf.find(nj.twistFrom);
        nj.twistFrom = it == out.idOf.end() ? 0 : it->second;
        if (nj.twistFrom == 0) nj.twistShare = 0;
    }
    return true;
}

std::string Quoted(const std::vector<std::pair<std::string, std::string>>& pairs) {
    std::string s = "[";
    for (size_t i = 0; i < pairs.size(); ++i) s += std::string(i ? "," : "") + "{\"from\":" + json::Quote(pairs[i].first) + ",\"to\":" + json::Quote(pairs[i].second) + "}";
    return s + "]";
}

std::string Number(double v) {
    char buf[32];
    std::snprintf(buf, sizeof buf, "%.6g", v);
    return buf;
}

} // namespace

ScopedPartSource::ScopedPartSource(PartSource source) : _source(std::move(source)), _before(tSource) {
    tSource = &_source;
}

ScopedPartSource::~ScopedPartSource() {
    tSource = _before;
}

std::shared_ptr<const MeshData> FindPartSource(const std::string& from) {
    return tSource && *tSource ? (*tSource)(from) : nullptr;
}

bool RunAttachPart(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    const json::Value* from = op.Find("from");
    const json::Value* socket = op.Find("socket");
    if (!from || !from->IsString() || from->AsString().empty() || !socket || !socket->IsString() || socket->AsString().empty()) {
        error = kUsage;
        return false;
    }
    int mirror = -1;
    if (const json::Value* m = op.Find("mirror")) {
        if (!m->IsBool()) {
            error = "attachPart: mirror is true or false (absent: by the sides)";
            return false;
        }
        mirror = m->AsBool() ? 1 : 0;
    }
    const std::shared_ptr<const MeshData> part = FindPartSource(from->AsString());
    if (!part) {
        error = "attachPart: from (" + from->AsString() + ") names no mesh: a Mesh node, an editable mesh or a snapshot handle";
        return false;
    }
    return AttachPart(mesh, *part, socket->AsString(), mirror, out, error);
}

bool AttachPart(const MeshData& parent, const MeshData& part, const std::string& socketName, int mirror, OpOutcome& out, std::string& error) {
    // The socket, its rim still open.
    const MeshSocket* socketRow = parent.FindSocket(socketName);
    if (!socketRow || socketRow->kind != SocketKind::Socket) {
        std::string names;
        for (const MeshSocket& s : parent.Sockets())
            if (s.kind == SocketKind::Socket) names += (names.empty() ? "" : ", ") + s.name;
        error = "attachPart: this mesh has no socket \"" + socketName + "\"" + (names.empty() ? " (it has none: markSocket makes one)" : " (its sockets: " + names + ")");
        return false;
    }
    const MeshSocket sRow = *socketRow;
    std::vector<int32_t> rimS;
    if (!SocketRim(parent, socketName, rimS)) {
        error = "attachPart: the socket " + socketName + "'s rim is broken (markSocket it again)";
        return false;
    }
    for (size_t i = 0; i < rimS.size(); ++i) {
        if (!OpenEdge(parent, rimS[i], rimS[(i + 1) % rimS.size()])) {
            error = "attachPart: the socket " + socketName + "'s rim is not an open loop now";
            return false;
        }
    }
    // The plug: named as the socket, else as its twin, else the only one.
    const MeshSocket* plugRow = nullptr;
    int plugs = 0;
    const std::string twin = TwinName(socketName);
    for (const MeshSocket& s : part.Sockets()) {
        if (s.kind != SocketKind::Plug) continue;
        ++plugs;
        if (s.name == socketName) plugRow = &s;
    }
    for (const MeshSocket& s : part.Sockets())
        if (!plugRow && s.kind == SocketKind::Plug && !twin.empty() && s.name == twin) plugRow = &s;
    for (const MeshSocket& s : part.Sockets())
        if (!plugRow && plugs == 1 && s.kind == SocketKind::Plug) plugRow = &s;
    if (!plugRow) {
        error = plugs == 0 ? "attachPart: the part has no plug: a part node's output, or a Mesh node with Mark Socket (kind plug)"
                           : "attachPart: the part has " + std::to_string(plugs) + " plugs, none named " + socketName + (twin.empty() ? "" : " or " + twin);
        return false;
    }
    // The only plug, named for another socket this mesh has (an arm's
    // shoulder.L wired at hip.L): it belongs there, so it is refused, not
    // attached in the wrong place.
    if (plugRow->name != socketName && plugRow->name != twin) {
        const MeshSocket* own = parent.FindSocket(plugRow->name);
        const std::string plugTwin = TwinName(plugRow->name);
        if (!own && !plugTwin.empty()) own = parent.FindSocket(plugTwin);
        if (own && own->kind == SocketKind::Socket) {
            error = "attachPart: the part's plug " + plugRow->name + " fits " + own->name + ", not " + socketName +
                    (own->takes.empty() ? std::string() : " (it is " + std::string(own->takes == "arm" ? "an " : "a ") + own->takes + "'s plug)");
            return false;
        }
    }
    const MeshSocket pRow = *plugRow;
    std::vector<int32_t> rimP;
    if (!SocketRim(part, pRow.name, rimP)) {
        error = "attachPart: the part's plug " + pRow.name + " has a broken rim (markSocket it again)";
        return false;
    }
    for (size_t i = 0; i < rimP.size(); ++i) {
        if (!OpenEdge(part, rimP[i], rimP[(i + 1) % rimP.size()])) {
            error = "attachPart: the part's plug " + pRow.name + " is not an open loop";
            return false;
        }
    }
    const Rig* partRig = part.GetRig();
    if (!partRig || partRig->joints.empty()) {
        error = "attachPart: the part has no skeleton: a part node's output, or a Mesh node with a skeleton and Mark Socket";
        return false;
    }
    // 1. Side.
    Placing place;
    place.mirrored = mirror >= 0 ? mirror == 1 : ((sRow.side == 2 && pRow.side == 1) || (sRow.side == 1 && pRow.side == 2));

    // The plug walked so its faces run each rim edge against the socket's
    // own: the weld (and the bridge) then joins one surface.
    const int socketRuns = Runs(parent, rimS[0], rimS[1]);
    const int plugRuns = Runs(part, rimP[0], rimP[1]) * (place.mirrored ? -1 : 1);
    std::vector<int32_t> q = rimP;
    if (plugRuns == socketRuns)
        for (size_t k = 1; k < rimP.size(); ++k) q[k] = rimP[rimP.size() - k];

    // 2. Rigid align. A weld: the least-squares turn of the plug's points onto
    // the socket's, index for index, so a rim that grows or shifts moves the
    // part and turns it only as much as the rims disagree. A bridge (no
    // pairs): frame onto frame.
    std::vector<P3> pS, pP;
    for (int32_t v : rimS) pS.push_back(Co(parent, v));
    for (int32_t v : q) pP.push_back(place.Mirror(Co(part, v)));
    Frame fs, fp;
    if (!RimFrame(pS, fs)) {
        error = "attachPart: the socket " + socketName + "'s rim has no area";
        return false;
    }
    if (!RimFrame(pP, fp)) {
        error = "attachPart: the plug " + pRow.name + "'s rim has no area";
        return false;
    }
    // r = [u v n]_socket [u v n]_plug^T.
    const P3 su[3] = {fs.u, fs.v, fs.n}, pu[3] = {fp.u, fp.v, fp.n};
    auto comp = [](const P3& p, int k) { return k == 0 ? p.x : k == 1 ? p.y : p.z; };
    for (int r = 0; r < 3; ++r)
        for (int c = 0; c < 3; ++c)
            place.r[r * 3 + c] = comp(su[0], r) * comp(pu[0], c) + comp(su[1], r) * comp(pu[1], c) + comp(su[2], r) * comp(pu[2], c);
    TurnOfMatrix(place.r, place.q);
    if (rimS.size() == q.size() && FitTurn(pP, pS, place.q)) MatrixOfTurn(place.q, place.r);
    // A part grown upward stands as it was made: a head on another body's
    // neck rim (his slopes 40 degrees from the throat's front up to the
    // skull's base, hers 14) took the rims' difference as a 20 degree nod.
    // Only the turn about the vertical stays (its twist about y); the
    // weld's fit (step 4) takes up the rest. Upward is the part's own
    // shape: its points' mean within 45 degrees of straight up from its plug
    // rim's middle (an arm reaches out, a hip's leg hangs under its rim), on
    // a socket rim facing within 75 degrees of up. The socket rim's lean
    // alone does not tell it: his Torso's neck rim leans 41 degrees from
    // level, 59 at Torso Neck 0.5 and 64 with Weight 0 there, and a 45-degree
    // bar on it nods a head chin down 17 degrees (his) to 42 (hers) on them.
    P3 rise{0, 0, 0};
    for (size_t i = 0; i < part.Vertices().size(); ++i) rise = Add(rise, Sub(place.Mirror(Co(part, static_cast<int32_t>(i))), fp.c));
    const bool upright = std::abs(fs.n.y) > std::cos(5 * 3.14159265358979323846 / 12) && rise.y > std::hypot(rise.x, rise.z);
    if (upright) {
        const double len = std::sqrt(place.q[1] * place.q[1] + place.q[3] * place.q[3]);
        const double twist[4] = {0, len > 1e-12 ? place.q[1] / len : 0, 0, len > 1e-12 ? place.q[3] / len : 1};
        for (int k = 0; k < 4; ++k) place.q[k] = twist[k];
        MatrixOfTurn(place.q, place.r);
    }
    place.from = fp.c;
    place.to = fs.c;

    const size_t partVerts = part.Vertices().size();
    std::vector<P3> pos(partVerts);
    for (size_t i = 0; i < partVerts; ++i) pos[i] = place.Point(Co(part, static_cast<int32_t>(i)));
    std::vector<int> rimPlace(partVerts, -1);
    for (size_t k = 0; k < q.size(); ++k) rimPlace[static_cast<size_t>(q[k])] = static_cast<int>(k);

    const size_t ns = rimS.size(), np = q.size();
    const bool weld = ns == np;
    std::vector<double> phiS(ns), phiP(np);
    for (size_t i = 0; i < ns; ++i) phiS[i] = Turn(fs, pS[i]);
    for (size_t k = 0; k < np; ++k) phiP[k] = Turn(fs, pos[static_cast<size_t>(q[k])]);

    // s: a part vertex's distance from the rim along the normal, on the
    // part's side.
    double side = 0;
    for (size_t i = 0; i < partVerts; ++i)
        if (rimPlace[i] < 0) side += Dot(Sub(pos[i], fs.c), fs.n);
    const double sign = side < 0 ? -1 : 1;
    std::vector<double> s(partVerts, 0);
    for (size_t i = 0; i < partVerts; ++i) s[i] = std::max(0.0, sign * Dot(Sub(pos[i], fs.c), fs.n));

    double rs = 0, rp = 0;
    for (const P3& p : pS) rs += Length(Sub(p, fs.c)) / static_cast<double>(ns);
    for (size_t k = 0; k < np; ++k) rp += Length(Sub(pos[static_cast<size_t>(q[k])], fs.c)) / static_cast<double>(np);
    const double fallback = 1.5 * std::max(rs, rp);
    double band = pRow.blend > 0 ? pRow.blend : fallback;
    // At most half the way to the nearest part joint past the rim by more
    // than its radius (an elbow, a knee, a finger root): the limb's root at
    // the rim does not count.
    for (const Joint& j : partRig->joints) {
        const double out = sign * Dot(Sub(place.Point({j.at[0], j.at[1], j.at[2]}), fs.c), fs.n);
        if (out > rp) band = std::min(band, out / 2);
    }
    const int32_t stub = pRow.joint != 0 ? partRig->IndexOfJoint(pRow.joint) : -1;
    band = std::max(band, 1e-6);
    std::vector<double> fall(partVerts, 0);
    for (size_t i = 0; i < partVerts; ++i) fall[i] = rimPlace[i] >= 0 ? 1 : Falloff(s[i], band);

    // 4. Fit: each part vertex in the band takes the rim's gap at its turn.
    // An upright part (step 2) leaves out the collar's tilt there, the tilt
    // step 2 kept off the part: a head's band keeps its own slope (his
    // 44-degree points stood under his 99s; her collar, flatter than his
    // plug rim, lifted them over and that band folded on the chain's turn
    // and tilt). Only on the collar's uphill side, eased
    // in toward it (its throat on a neck), does the band still take the
    // tilt: there it must clear the collar's rise (left out, his band
    // under the throat folded on her chain's nod).
    std::vector<double> turnOf(partVerts, 0);
    for (size_t i = 0; i < partVerts; ++i) turnOf[i] = Turn(fs, pos[i]);
    if (weld) {
        std::vector<P3> gap(np), plugAt(np);
        for (size_t k = 0; k < np; ++k) {
            plugAt[k] = pos[static_cast<size_t>(q[k])];
            gap[k] = Sub(pS[k], plugAt[k]);
        }
        double tu = 0, tv = 0;
        if (upright) GapTilt(fs, plugAt, gap, tu, tv);
        const double tilt = std::sqrt(tu * tu + tv * tv);
        for (size_t i = 0; i < partVerts; ++i) {
            if (rimPlace[i] >= 0) {
                pos[i] = pS[static_cast<size_t>(rimPlace[i])];
                continue;
            }
            if (!(fall[i] > 0)) continue;
            size_t a = 0, b = 0;
            double t = 0;
            Bracket(phiP, turnOf[i], a, b, t);
            P3 g = Add(Mul(gap[a], 1 - t), Mul(gap[b], t));
            if (tilt > 1e-12) {
                const P3 d = Sub(pos[i], fs.c);
                const double du = Dot(d, fs.u), dv = Dot(d, fs.v), r = std::sqrt(du * du + dv * dv);
                const double uphill = r > 1e-12 ? std::max(0.0, (du * tu + dv * tv) / (r * tilt)) : 0;
                g = Sub(g, Mul(fs.n, (1 - uphill * uphill) * (tu * du + tv * dv)));
            }
            pos[i] = Add(pos[i], Mul(g, fall[i]));
        }
    }

    // 5. Skeleton.
    const Rig* parentRig = parent.GetRig();
    if (parentRig && parentRig->joints.empty()) parentRig = nullptr;
    const int32_t target = parentRig && sRow.joint != 0 ? parentRig->IndexOfJoint(sRow.joint) : -1;
    Merged merged;
    if (!MergeRig(parentRig, target, *partRig, stub, place, merged, error)) return false;
    std::shared_ptr<Rig> built;
    if (part.BuiltRig() || parent.BuiltRig()) {
        const Rig* base = parent.BuiltRig() ? parent.BuiltRig() : parentRig;
        const Rig* from = part.BuiltRig() ? part.BuiltRig() : partRig;
        const int32_t baseTarget = base && target >= 0 ? base->JointIndex(parentRig->joints[static_cast<size_t>(target)].name) : -1;
        const int32_t fromStub = stub >= 0 ? from->JointIndex(partRig->joints[static_cast<size_t>(stub)].name) : -1;
        Merged b;
        if (!MergeRig(base, baseTarget, *from, fromStub, place, b, error)) return false;
        built = b.rig;
    }

    // 6. Weights: each side's own, then the rim's mean eased over both bands.
    const int32_t firstPartJoint = stub >= 0 ? merged.index[static_cast<size_t>(stub)] : merged.index[0];
    // The joint that bends the seam: a plug rim rides its stub only to hang
    // the part, so when the ring next to it rides another joint mostly (a
    // thigh, an upper arm, a head), the part's half of the rim's mean is
    // that joint's, and the bend spreads over both bands instead of one row
    // of faces (as a grown limb's was).
    int32_t seamJoint = -1;
    if (stub >= 0 && part.HasWeights()) {
        std::vector<double> onRing(partRig->joints.size(), 0);
        double ring = 0;
        for (const Edge& e : part.Edges()) {
            for (int end = 0; end < 2; ++end) {
                const int32_t a = e.v[end], b = e.v[1 - end];
                if (rimPlace[static_cast<size_t>(a)] < 0 || rimPlace[static_cast<size_t>(b)] >= 0) continue;
                for (const auto& [joint, w] : PairsOf(part.Weights()[static_cast<size_t>(b)])) {
                    if (joint < onRing.size()) onRing[joint] += w;
                    ring += w;
                }
            }
        }
        int32_t best = -1;
        for (size_t j = 0; j < onRing.size(); ++j)
            if (static_cast<int32_t>(j) != stub && (best < 0 || onRing[j] > onRing[static_cast<size_t>(best)])) best = static_cast<int32_t>(j);
        if (best >= 0 && ring > 0 && onRing[static_cast<size_t>(stub)] < 0.5 * ring && merged.index[static_cast<size_t>(best)] >= 0) seamJoint = best;
    }
    auto partPairs = [&](size_t i) {
        Pairs p;
        if (part.HasWeights())
            for (const auto& [joint, w] : PairsOf(part.Weights()[i]))
                if (joint < merged.index.size() && merged.index[joint] >= 0) p.emplace_back(static_cast<uint16_t>(merged.index[joint]), w);
        if (p.empty()) p.emplace_back(static_cast<uint16_t>(firstPartJoint), 1.0);
        return p;
    };
    // A plug rim vertex's side of the mean: its stub's share the seam joint's.
    auto rimPartPairs = [&](size_t i) {
        Pairs p = partPairs(i);
        if (seamJoint < 0) return p;
        for (auto& [joint, w] : p)
            if (static_cast<int32_t>(joint) == firstPartJoint) joint = static_cast<uint16_t>(merged.index[static_cast<size_t>(seamJoint)]);
        return p;
    };
    auto parentPairs = [&](int32_t v) {
        Pairs p = parent.HasWeights() ? PairsOf(parent.Weights()[static_cast<size_t>(v)]) : Pairs{};
        if (p.empty() && target >= 0) p.emplace_back(static_cast<uint16_t>(target), 1.0);
        return p;
    };
    std::vector<Pairs> rimSW(ns), rimPW(np), rimSTarget(ns), rimPTarget(np);
    for (size_t i = 0; i < ns; ++i) rimSW[i] = parentPairs(rimS[i]);
    for (size_t k = 0; k < np; ++k) rimPW[k] = rimPartPairs(static_cast<size_t>(q[k]));
    auto at = [](const std::vector<Pairs>& w, const std::vector<double>& phi, double t) {
        size_t a = 0, b = 0;
        double share = 0;
        Bracket(phi, t, a, b, share);
        return Mix(w[a], 1 - share, w[b], share);
    };
    // The part's share of the rim's mean: half, less where the rim stands
    // short of the seam joint along the plug normal (a neck rim under the
    // head's pivot: a share of the head's turn there folds the Torso's face
    // beside it), 0.15 less a rim radius short. A rim past the joint (a hip,
    // his shoulder) keeps the half; more than half folded the hips.
    double rimShare = 0.5;
    if (seamJoint >= 0) {
        const Joint& sj = merged.rig->joints[static_cast<size_t>(merged.index[static_cast<size_t>(seamJoint)])];
        const double depth = Dot(Sub(fs.c, P3{sj.at[0], sj.at[1], sj.at[2]}), Mul(fs.n, sign)) / std::max(rs, 1e-9);
        rimShare = 0.5 + 0.15 * std::clamp(depth, -1.0, 0.0);
    }
    // A painted skin on the socket (MeshSockets.h SocketSkinLayer) says the
    // part's share itself: at each rim vertex, and on the parent's side in
    // place of the band.
    // Painted when the layer is there, 0s and all: a neck painted 0 gives
    // the head none of the torso (the Torso's reference skin, TorsoSkin.inc).
    const FloatLayer* skin = parent.FindFloatLayer(SocketSkinLayer(sRow.name));
    const bool painted = skin != nullptr;
    // The plug's own painted skin, likewise: at each part vertex past the
    // rim, its share of the rim's mean in place of the band (a Head's, all
    // 0: its throat ring and skull keep the head's).
    const FloatLayer* plugSkin = part.FindFloatLayer(SocketSkinLayer(pRow.name));
    auto skinAt = [&](int32_t v) { return std::clamp(static_cast<double>(skin->values[static_cast<size_t>(v)]), 0.0, 1.0); };
    // A painted socket that takes an arm owns the seam's shape, so it seats
    // the part's seam joint by the rim's own shape too (a neck's head is
    // seated upright, its own step): across (x) and front to back (z) at
    // the same share of the rim's extent, up (y) by as many mean radii over
    // its middle. A joint placed by that rule on the part's rim (Limb.h
    // pivotOnRim) then stands by it on this one; carried rigidly, his
    // shoulder joint stood 0.69 of a heavy torso's rim in, not 0.74.
    if (painted && sRow.takes == "arm" && weld && seamJoint >= 0 && rp > 0) {
        P3 lo = pS[0], hi = pS[0], plo, phi;
        for (const P3& p : pS) {
            lo = {std::min(lo.x, p.x), lo.y, std::min(lo.z, p.z)};
            hi = {std::max(hi.x, p.x), hi.y, std::max(hi.z, p.z)};
        }
        P3 pc;
        double prs = 0;
        std::vector<P3> pp;
        // In the part's own space (mirrored as placed): the placing's turn
        // would tilt the rim's extent across.
        for (int32_t v : q) pp.push_back(place.Mirror(Co(part, v)));
        plo = phi = pp[0];
        for (const P3& p : pp) {
            plo = {std::min(plo.x, p.x), plo.y, std::min(plo.z, p.z)};
            phi = {std::max(phi.x, p.x), phi.y, std::max(phi.z, p.z)};
            pc = Add(pc, Mul(p, 1.0 / static_cast<double>(pp.size())));
        }
        for (const P3& p : pp) prs += Length(Sub(p, pc)) / static_cast<double>(pp.size());
        auto across = [](double v, double a0, double a1, double b0, double b1) { return a1 - a0 > 1e-9 ? b0 + (v - a0) / (a1 - a0) * (b1 - b0) : v - a0 + b0; };
        Joint& sj = merged.rig->joints[static_cast<size_t>(merged.index[static_cast<size_t>(seamJoint)])];
        const float* own = partRig->joints[static_cast<size_t>(seamJoint)].at;
        const P3 j = place.Mirror({own[0], own[1], own[2]});
        const P3 to{across(j.x, plo.x, phi.x, lo.x, hi.x), fs.c.y + (j.y - pc.y) * (prs > 0 ? rs / prs : 1), across(j.z, plo.z, phi.z, lo.z, hi.z)};
        const float d[3] = {static_cast<float>(to.x - sj.at[0]), static_cast<float>(to.y - sj.at[1]), static_cast<float>(to.z - sj.at[2])};
        auto shift = [&](Joint& jt) {
            for (int k = 0; k < 3; ++k) jt.at[k] += d[k];
            if (jt.fitted)
                for (int k = 0; k < 3; ++k) jt.fitAt[k] += d[k];
        };
        shift(sj);
        if (built) {
            const int32_t bi = built->JointIndex(sj.name);
            if (bi >= 0) shift(built->joints[static_cast<size_t>(bi)]);
        }
    }
    std::vector<double> shareS(ns, rimShare), shareP(np, rimShare);
    if (painted) {
        for (size_t i = 0; i < ns; ++i) shareS[i] = skinAt(rimS[i]);
        for (size_t k = 0; k < np; ++k) {
            size_t a = 0, b = 0;
            double t = 0;
            Bracket(phiS, phiP[k], a, b, t);
            shareP[k] = weld ? shareS[k] : (1 - t) * shareS[a] + t * shareS[b];
        }
    }
    for (size_t i = 0; i < ns; ++i) rimSTarget[i] = Mix(rimSW[i], 1 - shareS[i], weld ? rimPW[i] : at(rimPW, phiP, phiS[i]), shareS[i]);
    for (size_t k = 0; k < np; ++k) rimPTarget[k] = weld ? rimSTarget[k] : Mix(rimPW[k], shareP[k], at(rimSW, phiS, phiP[k]), 1 - shareP[k]);

    // The mesh: the parent, then the part's vertices beside it.
    auto m = std::make_shared<MeshData>(parent);
    m->SetRig(merged.rig);
    if (built) m->SetBuiltRig(built);
    const std::string usedLayer = SocketRimLayer(sRow.name), plugLayer = SocketRimLayer(pRow.name);
    // The part's other sockets, twinned on a mirror.
    std::vector<MeshSocket> sockets;
    for (const MeshSocket& row : parent.Sockets())
        if (row.name != sRow.name) sockets.push_back(row);
    std::unordered_map<std::string, std::string> layerName;  // the part's rim layer -> its name here
    for (const MeshSocket& row : part.Sockets()) {
        if (row.name == pRow.name) continue;
        MeshSocket moved = row;
        moved.name = Twinned(row.name, place.mirrored);
        if (place.mirrored) {
            moved.twin = Twinned(row.twin, true);
            moved.side = row.side == 1 ? 2 : row.side == 2 ? 1 : 0;
        }
        auto it = merged.idOf.find(row.joint);
        moved.joint = row.joint != 0 && it != merged.idOf.end() ? it->second : 0;
        for (const MeshSocket& there : sockets) {
            if (there.name == moved.name) {
                error = "attachPart: the part's socket " + moved.name + " is one this mesh has already";
                return false;
            }
        }
        // Its rim and its painted skin follow its name (a mirrored arm's
        // wrist.L paint is its wrist.R's, not the left hand's).
        layerName[SocketRimLayer(row.name)] = SocketRimLayer(moved.name);
        layerName[SocketSkinLayer(row.name)] = SocketSkinLayer(moved.name);
        sockets.push_back(std::move(moved));
    }
    for (const std::string& gone : {usedLayer, SocketSkinLayer(sRow.name)}) {
        if (const FloatLayer* used = m->FindFloatLayer(gone)) {
            const std::vector<float> values = used->values;
            for (size_t v = 0; v < values.size(); ++v)
                if (values[v] != 0) m->SetFloat(gone, static_cast<int32_t>(v), 0);
        }
    }
    m->SetSockets(std::move(sockets));
    // The part's named submeshes and their material slots come with it.
    std::unordered_map<uint16_t, uint16_t> partOf;
    if (!CarryParts(part, *m, partOf, "attachPart", error)) return false;

    std::vector<int32_t> indexOf(partVerts, kNone);
    for (size_t i = 0; i < partVerts; ++i) {
        if (weld && rimPlace[i] >= 0) {
            indexOf[i] = rimS[static_cast<size_t>(rimPlace[i])];
            continue;
        }
        const int32_t made = m->AddVertex(pos[i].x, pos[i].y, pos[i].z);
        indexOf[i] = made;
        out.made.verts.push_back(m->Vertices()[static_cast<size_t>(made)].id);
        for (const FloatLayer& layer : part.FloatLayers()) {
            if (layer.name == plugLayer || layer.name == SocketSkinLayer(pRow.name)) continue;
            auto renamed = layerName.find(layer.name);
            m->SetFloat(renamed == layerName.end() ? layer.name : renamed->second, made, layer.values[i]);
        }
    }

    // The part's faces, rewound on a mirror, their UVs and corner layers kept
    // (a normal mirrored and turned as the part is).
    for (size_t fi = 0; fi < part.Faces().size(); ++fi) {
        const Face& f = part.Faces()[fi];
        std::vector<int32_t> loops = part.FaceLoops(static_cast<int32_t>(fi));
        if (place.mirrored) std::reverse(loops.begin() + 1, loops.end());
        std::vector<int32_t> verts;
        for (int32_t l : loops) verts.push_back(indexOf[static_cast<size_t>(part.Loops()[static_cast<size_t>(l)].v)]);
        // A quad on the weld: cut along its shorter diagonal (CutsAcross13).
        bool onWeld = false;
        for (int32_t l : loops) onWeld = onWeld || (weld && rimPlace[static_cast<size_t>(part.Loops()[static_cast<size_t>(l)].v)] >= 0);
        if (onWeld && CutsAcross13(*m, verts)) {
            std::rotate(loops.begin(), loops.begin() + 1, loops.end());
            std::rotate(verts.begin(), verts.begin() + 1, verts.end());
        }
        std::vector<float> uvs;
        for (int32_t l : loops) {
            uvs.push_back(part.Loops()[static_cast<size_t>(l)].uv[0]);
            uvs.push_back(part.Loops()[static_cast<size_t>(l)].uv[1]);
        }
        const int32_t made = m->AddFace(verts, static_cast<uint8_t>(f.flags & ~kSelected), uvs.data());
        if (made == kNone) {
            error = "attachPart: the part has a face this mesh cannot hold";
            return false;
        }
        const auto renumbered = partOf.find(f.material);
        m->MutableFaces()[static_cast<size_t>(made)].material = renumbered == partOf.end() ? f.material : renumbered->second;
        out.made.faces.push_back(m->Faces()[static_cast<size_t>(made)].id);
        const std::vector<int32_t> madeLoops = m->FaceLoops(made);
        for (const CornerLayer& layer : part.CornerLayers()) {
            const size_t comps = static_cast<size_t>(CornerComponents(layer.kind));
            CornerLayer& into = m->EnsureCorners(layer.kind);
            for (size_t k = 0; k < loops.size() && k < madeLoops.size(); ++k) {
                float* dst = &into.values[static_cast<size_t>(madeLoops[k]) * comps];
                for (size_t c = 0; c < comps; ++c) dst[c] = layer.values[static_cast<size_t>(loops[k]) * comps + c];
                if (layer.kind == CornerKind::Normal) {
                    if (place.mirrored) dst[0] = -dst[0];
                    RotateNormal(place.r, dst);
                }
            }
        }
    }
    for (const Edge& e : part.Edges()) {
        const int32_t a = indexOf[static_cast<size_t>(e.v[0])], b = indexOf[static_cast<size_t>(e.v[1])];
        // A welded rim edge is the socket's: its marks stay.
        if (weld && rimPlace[static_cast<size_t>(e.v[0])] >= 0 && rimPlace[static_cast<size_t>(e.v[1])] >= 0) continue;
        const int32_t made = m->EnsureEdge(a, b);
        Edge& edge = m->MutableEdges()[static_cast<size_t>(made)];
        edge.flags = static_cast<uint8_t>(e.flags & ~kSelected);
        edge.crease = e.crease;
        out.made.edges.push_back(edge.id);
    }

    // 3. The rims: a weld is done (the part's faces close the socket's
    // edges); else one band of faces between them.
    std::vector<int32_t> rimPHere(np);
    for (size_t k = 0; k < np; ++k) rimPHere[k] = indexOf[static_cast<size_t>(q[k])];
    if (!weld) {
        std::vector<float> uvS(ns * 2), uvP(np * 2);
        for (size_t i = 0; i < ns; ++i) RimUV(*m, rimS[i], rimS[(i + 1) % ns], &uvS[i * 2]);
        for (size_t k = 0; k < np; ++k) RimUV(*m, rimPHere[k], rimPHere[(k + 1) % np], &uvP[k * 2]);
        std::unordered_map<int32_t, const float*> uvOf;
        for (size_t i = 0; i < ns; ++i) uvOf[rimS[i]] = &uvS[i * 2];
        for (size_t k = 0; k < np; ++k) uvOf[rimPHere[k]] = &uvP[k * 2];
        const int32_t socketFace = m->Loops()[static_cast<size_t>(m->Edges()[static_cast<size_t>(m->FindEdge(rimS[0], rimS[1]))].loop)].f;
        const uint16_t material = m->Faces()[static_cast<size_t>(socketFace)].material;
        std::vector<std::vector<int32_t>> band = ZipLoops(PartLoop{rimS, phiS}, PartLoop{rimPHere, phiP});
        for (auto& face : band) {
            // ZipLoops runs the socket's rim forward: against its own face.
            if (socketRuns == 1) std::reverse(face.begin() + 1, face.end());
            if (CutsAcross13(*m, face)) std::rotate(face.begin(), face.begin() + 1, face.end());
            std::vector<float> uvs;
            for (int32_t v : face) {
                uvs.push_back(uvOf[v][0]);
                uvs.push_back(uvOf[v][1]);
            }
            const int32_t made = m->AddFace(face, 0, uvs.data());
            if (made == kNone) {
                error = "attachPart: the band between the rims crosses itself";
                return false;
            }
            m->MutableFaces()[static_cast<size_t>(made)].material = material;
            out.made.faces.push_back(m->Faces()[static_cast<size_t>(made)].id);
        }
    } else {
        // A weld edge whose two faces cut the UVs there is a seam.
        for (size_t i = 0; i < ns; ++i) {
            const int32_t a = rimS[i], b = rimS[(i + 1) % ns];
            const int32_t e = m->FindEdge(a, b);
            const int32_t l0 = m->Edges()[static_cast<size_t>(e)].loop, l1 = m->Loops()[static_cast<size_t>(l0)].radialNext;
            if (l1 == l0) continue;
            float u0[2], u1[2], w0[2], w1[2];
            auto cornerUV = [&](int32_t l, int32_t v, float uv[2]) {
                const Loop& lp = m->Loops()[static_cast<size_t>(l)];
                const Loop& use = lp.v == v ? lp : m->Loops()[static_cast<size_t>(lp.next)];
                uv[0] = use.uv[0];
                uv[1] = use.uv[1];
            };
            cornerUV(l0, a, u0);
            cornerUV(l1, a, u1);
            cornerUV(l0, b, w0);
            cornerUV(l1, b, w1);
            if (u0[0] != u1[0] || u0[1] != u1[1] || w0[0] != w1[0] || w0[1] != w1[1]) m->MutableEdges()[static_cast<size_t>(e)].flags |= kSeam;
        }
    }

    // Weights: the part's, eased to the rim; the rim's mean; the parent's
    // band eased to it.
    for (size_t i = 0; i < partVerts; ++i) {
        if (weld && rimPlace[i] >= 0) continue;
        Pairs w;
        if (rimPlace[i] >= 0) {
            w = rimPTarget[static_cast<size_t>(rimPlace[i])];
        } else {
            const Pairs own = partPairs(i);
            const double share = plugSkin ? std::clamp(static_cast<double>(plugSkin->values[i]), 0.0, 1.0) : fall[i];
            w = share > 0 ? Mix(own, 1 - share, at(rimPTarget, phiP, turnOf[i]), share) : own;
        }
        m->SetWeights(indexOf[i], NormalisedWeights(std::move(w)));
    }
    for (size_t i = 0; i < ns; ++i) m->SetWeights(rimS[i], NormalisedWeights(rimSTarget[i]));
    std::vector<char> onRim(parent.Vertices().size(), 0);
    for (int32_t v : rimS) onRim[static_cast<size_t>(v)] = 1;
    if (painted) {
        const uint16_t bend = static_cast<uint16_t>(seamJoint >= 0 ? merged.index[static_cast<size_t>(seamJoint)] : firstPartJoint);
        for (size_t v = 0; v < parent.Vertices().size() && v < skin->values.size(); ++v) {
            const double share = skinAt(static_cast<int32_t>(v));
            if (onRim[v] || !(share > 0)) continue;
            m->SetWeights(static_cast<int32_t>(v), NormalisedWeights(Mix(parentPairs(static_cast<int32_t>(v)), 1 - share, Pairs{{bend, 1.0}}, share)));
        }
    }
    const double parentBand = sRow.blend > 0 ? sRow.blend : fallback;
    double reach = 0;
    for (const P3& p : pS) reach = std::max(reach, Length(Sub(p, fs.c)));
    reach += parentBand;
    // The band: the parent points within it of the rim that reach the rim
    // over its own edges without leaving it. Near in space is not enough: a
    // part attached before (a hand hanging by the thigh) is no part of the
    // hip, and its points took the thigh's skin, so the raised arm pulled
    // them back to the hip (his thumb stretched 2.7 times at raise 90).
    const size_t nv = parent.Vertices().size();
    std::vector<double> dist(painted ? 0 : nv, -1);
    for (size_t v = 0; v < dist.size(); ++v) {
        if (onRim[v]) continue;
        const P3 p = Co(parent, static_cast<int32_t>(v));
        if (Length(Sub(p, fs.c)) > reach) continue;
        // Its distance from the rim, edge by edge.
        double d = 1e30;
        for (size_t i = 0; i < ns; ++i) {
            const P3 a = pS[i], e = Sub(pS[(i + 1) % ns], a);
            const double ee = Dot(e, e);
            const double t = ee > 0 ? std::clamp(Dot(Sub(p, a), e) / ee, 0.0, 1.0) : 0;
            d = std::min(d, Length(Sub(p, Add(a, Mul(e, t)))));
        }
        if (d < parentBand && Falloff(d, std::max(parentBand, 1e-6)) > 0) dist[v] = d;
    }
    if (!painted) {
        std::vector<std::vector<int32_t>> next(nv);
        for (const Edge& e : parent.Edges()) {
            if (e.v[0] == kNone || e.v[1] == kNone) continue;
            next[static_cast<size_t>(e.v[0])].push_back(e.v[1]);
            next[static_cast<size_t>(e.v[1])].push_back(e.v[0]);
        }
        std::vector<char> seen(nv, 0);
        std::vector<int32_t> todo(rimS.begin(), rimS.end());
        for (int32_t v : rimS) seen[static_cast<size_t>(v)] = 1;
        while (!todo.empty()) {
            const int32_t v = todo.back();
            todo.pop_back();
            for (int32_t u : next[static_cast<size_t>(v)]) {
                if (seen[static_cast<size_t>(u)] || dist[static_cast<size_t>(u)] < 0) continue;
                seen[static_cast<size_t>(u)] = 1;
                todo.push_back(u);
                const P3 p = Co(parent, u);
                const double f = Falloff(dist[static_cast<size_t>(u)], std::max(parentBand, 1e-6));
                m->SetWeights(u, NormalisedWeights(Mix(parentPairs(u), 1 - f, at(rimSTarget, phiS, Turn(fs, p)), f)));
            }
        }
    }

    // Normals across the weld: the rim's corners take the computed one.
    if (m->Corners(CornerKind::Normal)) {
        std::vector<char> rimHere(m->Vertices().size(), 0);
        for (int32_t v : rimS) rimHere[static_cast<size_t>(v)] = 1;
        for (int32_t v : rimPHere) rimHere[static_cast<size_t>(v)] = 1;
        CornerLayer& normals = m->EnsureCorners(CornerKind::Normal);
        for (size_t l = 0; l < m->Loops().size(); ++l) {
            const int32_t v = m->Loops()[l].v;
            if (v == kNone || !rimHere[static_cast<size_t>(v)]) continue;
            float* n = &normals.values[l * 3];
            n[0] = n[1] = n[2] = 0;
        }
    }

    m->SetOrigin(MeshOrigin{MeshOrigin::Kind::Edited, {}, {}});
    out.edit = true;
    out.geometry = true;
    out.label = "Attach " + (sRow.takes.empty() ? std::string("part") : sRow.takes) + " at " + sRow.name;
    out.factsJson = "\"socket\":" + json::Quote(sRow.name) + ",\"plug\":" + json::Quote(pRow.name) + ",\"mirrored\":" + (place.mirrored ? "true" : "false") +
                    ",\"rim\":\"" + (weld ? "weld" : "bridge") + "\",\"band\":" + Number(band) + ",\"renamed\":" + Quoted(merged.renamed);
    out.replacement = std::move(m);
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
    return true;
}

} // namespace magerie::mesh
