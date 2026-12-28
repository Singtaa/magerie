// Check Body's skeleton and weight kinds: rest angles, bend zones, joints,
// sockets, weights, the pose check and clips. Each reads the rule's numbers
// and writes one row (Kinds.h).

#include "mesh/checkbody/Kinds.h"
#include "mesh/MeshRig.h"
#include "mesh/MeshSides.h"
#include "mesh/MeshSymmetry.h"
#include "mesh/retarget/Conform.h"
#include <algorithm>
#include <cmath>
#include <map>
#include <set>

namespace magerie::mesh::checkbody {
namespace {

constexpr double kDeg = 57.29577951308232;

V3 Sub(const V3& a, const V3& b) { return {a[0] - b[0], a[1] - b[1], a[2] - b[2]}; }
double Dot(const V3& a, const V3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
double Len(const V3& a) { return std::sqrt(Dot(a, a)); }
double Angle(const V3& a, const V3& b) {
    const double l = Len(a) * Len(b);
    return l > 0 ? std::acos(std::clamp(Dot(a, b) / l, -1.0, 1.0)) * kDeg : 0;
}

bool NeedsRig(const Context& c, Row& row) {
    if (c.rig() && !c.rig()->joints.empty()) return true;
    row.NotChecked("the mesh has no skeleton");
    return false;
}

bool NeedsWeights(const Context& c, Row& row) {
    if (!NeedsRig(c, row)) return false;
    if (c.mesh.HasWeights()) return true;
    row.NotChecked("the mesh has no weights");
    return false;
}

std::string JointName(const Context& c, int32_t j) { return c.rig()->joints[static_cast<size_t>(j)].name; }

// A joint's bone: from its joint toward `to`, or its own direction (to its
// first child, else from its parent).
bool Bone(const Context& c, int32_t from, int32_t to, V3& d) {
    if (to >= 0) d = Sub(c.At(to), c.At(from));
    else if (const int32_t ch = c.Child(from); ch >= 0) d = Sub(c.At(ch), c.At(from));
    else if (const int32_t p = c.rig()->joints[static_cast<size_t>(from)].parent; p >= 0) d = Sub(c.At(from), c.At(p));
    else return false;
    return Len(d) > 0;
}

// The joints of a side-expanded name list that are missing, for the note.
std::string Missing(const std::vector<std::string>& names) {
    std::string s;
    for (size_t i = 0; i < names.size() && i < 8; ++i) s += (i ? ", " : "") + names[i];
    return s;
}

// Each side's angle against target +- tol, and the sides within sidesWithin.
void Angles(const Context& c, const json::Value& rule, Row& row, const std::vector<std::string>& at, const std::vector<double>& angles) {
    const double target = NumberOr(c, rule, "target", 0), tol = NumberOr(c, rule, "tol", 0);
    double worst = 0, worstAngle = angles.empty() ? 0 : angles[0];
    row.kind = Offenders::Joints;
    std::string note;
    for (size_t i = 0; i < angles.size(); ++i) {
        const double off = std::fabs(angles[i] - target);
        if (off > worst) {
            worst = off;
            worstAngle = angles[i];
        }
        if (off > tol + 1e-9) row.names.push_back(at[i]);
        note += (i ? ", " : "") + at[i] + " " + Num(std::round(angles[i] * 100) / 100);
    }
    row.line = Num(target) + " +- " + Num(tol) + " deg";
    if (const json::Value* w = rule.Find("sidesWithin"); w && w->IsNumber() && angles.size() == 2) {
        row.line += ", the sides within " + Num(w->AsNumber());
        if (std::fabs(angles[0] - angles[1]) > w->AsNumber() + 1e-9) row.names.push_back("sides differ by " + Num(std::fabs(angles[0] - angles[1])));
    }
    row.Measured(worstAngle, "deg");
    row.note = note;
    row.count = row.names.size();
    row.status = row.names.empty() ? Status::Pass : Status::Fail;
}

void SegmentAngle(const Context& c, const json::Value& rule, Row& row) {
    if (!NeedsRig(c, row)) return;
    const std::vector<std::string> from = c.Sided(rule.StringOr("from", "")), to = c.Sided(rule.StringOr("to", ""));
    const std::string measure = rule.StringOr("measure", "");
    if (measure != "belowHorizontal" && measure != "offVertical" && measure != "offFront")
        return row.NotChecked("measure is belowHorizontal, offVertical or offFront");
    std::vector<std::string> at, missing;
    std::vector<double> angles;
    for (size_t i = 0; i < from.size(); ++i) {
        const int32_t a = c.Joint(from[i]);
        const int32_t b = rule.StringOr("to", "").empty() ? -1 : c.Joint(to[std::min(i, to.size() - 1)]);
        if (a < 0) missing.push_back(from[i]);
        if (!rule.StringOr("to", "").empty() && b < 0) missing.push_back(to[std::min(i, to.size() - 1)]);
        V3 d;
        if (a < 0 || (b < 0 && !rule.StringOr("to", "").empty()) || !Bone(c, a, b, d)) continue;
        double angle = 0;
        if (measure == "belowHorizontal") angle = std::atan2(-d[1], std::hypot(d[0], d[2])) * kDeg;
        else if (measure == "offVertical") angle = Angle(d, {0, -1, 0});
        else angle = Angle(d, {0, 0, 1});
        at.push_back(from[i]);
        angles.push_back(angle);
    }
    if (!missing.empty()) return row.NotChecked("no joint " + Missing(missing));
    Angles(c, rule, row, at, angles);
}

// The bend at a joint: between its parent's bone and its own (0 straight).
void BendAngle(const Context& c, const json::Value& rule, Row& row) {
    if (!NeedsRig(c, row)) return;
    std::vector<std::string> at, missing;
    std::vector<double> angles;
    for (const std::string& n : c.Sided(rule.StringOr("joint", ""))) {
        const int32_t j = c.Joint(n);
        const int32_t p = j >= 0 ? c.rig()->joints[static_cast<size_t>(j)].parent : -1;
        const int32_t ch = j >= 0 ? c.Child(j) : -1;
        if (j < 0 || p < 0 || ch < 0) {
            missing.push_back(j < 0 ? n : n + "'s parent or child");
            continue;
        }
        at.push_back(n);
        angles.push_back(Angle(Sub(c.At(j), c.At(p)), Sub(c.At(ch), c.At(j))));
    }
    if (!missing.empty()) return row.NotChecked("no joint " + Missing(missing));
    Angles(c, rule, row, at, angles);
}

// Bend zones: the vertices a listed joint or its parent leads (or their
// other children: a twist joint) within zone x the parent bone's length
// either side of the joint, along that bone.
bool BendZones(const Context& c, const json::Value& rule, Row& row, std::vector<bool>& in) {
    if (!NeedsWeights(c, row)) return false;
    const double zone = NumberOr(c, rule, "zone", 0);
    if (zone <= 0) {
        row.NotChecked("the rule has no zone");
        return false;
    }
    const std::vector<int32_t> heaviest = c.Heaviest();
    const auto& joints = c.rig()->joints;
    in.assign(c.mesh.Vertices().size(), false);
    std::vector<std::string> missing;
    for (const std::string& n : c.JointNames(rule.Find("joints"))) {
        const int32_t j = c.Joint(n);
        const int32_t p = j >= 0 ? joints[static_cast<size_t>(j)].parent : -1;
        if (j < 0 || p < 0) {
            missing.push_back(n);
            continue;
        }
        std::vector<bool> lead(joints.size(), false);
        lead[static_cast<size_t>(j)] = lead[static_cast<size_t>(p)] = true;
        for (size_t k = 0; k < joints.size(); ++k)
            if (joints[k].parent == j || joints[k].parent == p) lead[k] = true;
        const V3 axis = Sub(c.At(j), c.At(p));
        const double len = Len(axis);
        if (len <= 0) continue;
        const V3 u = {axis[0] / len, axis[1] / len, axis[2] / len};
        const V3 o = c.At(j);
        for (size_t v = 0; v < in.size(); ++v) {
            if (heaviest[v] < 0 || !lead[static_cast<size_t>(heaviest[v])]) continue;
            const float* co = c.mesh.Vertices()[v].co;
            if (std::fabs(Dot(Sub({co[0], co[1], co[2]}, o), u)) <= zone * len) in[v] = true;
        }
    }
    if (!missing.empty()) row.note = "no joint (or no parent) " + Missing(missing);
    return true;
}

void BendTriangles(const Context& c, const json::Value& rule, Row& row) {
    std::vector<bool> in;
    if (!BendZones(c, rule, row, in)) return;
    const std::vector<bool> counted = CountedFaces(c, rule);
    row.kind = Offenders::Faces;
    for (size_t f = 0; f < counted.size(); ++f) {
        if (!counted[f] || c.mesh.Faces()[f].corners != 3) continue;
        for (int32_t v : c.mesh.FaceVertices(static_cast<int32_t>(f)))
            if (in[static_cast<size_t>(v)]) {
                row.elements.push_back(static_cast<int32_t>(f));
                break;
            }
    }
    AtMost(row, rule, row.elements.size());
}

// Points of valence other than 4 in a bend zone; a border point is exempt.
void BendPoles(const Context& c, const json::Value& rule, Row& row) {
    std::vector<bool> in;
    if (!BendZones(c, rule, row, in)) return;
    row.kind = Offenders::Verts;
    for (size_t v = 0; v < in.size(); ++v) {
        if (!in[v] || (c.mesh.Vertices()[v].flags & kHidden)) continue;
        const std::vector<int32_t> edges = c.mesh.VertexEdges(static_cast<int32_t>(v));
        bool border = false;
        for (int32_t e : edges) border = border || c.mesh.EdgeFaces(e).size() < 2;
        if (!border && edges.size() != 4) row.elements.push_back(static_cast<int32_t>(v));
    }
    AtMost(row, rule, row.elements.size());
}

// Twins whose weights differ on a joint pair: a joint's weight against the
// twin's on its twin joint (MeshSides' PairJoints: by name, then by mirrored
// rest place; a centre joint against itself).
void WeightTwins(const Context& c, const json::Value& rule, Row& row) {
    if (!NeedsWeights(c, row)) return;
    const int axis = AxisOf(rule);
    if (axis < 0) return row.NotChecked("axis is x, y or z");
    const double within = NumberOr(c, rule, "within", 0);
    const JointPairs pairs = PairJoints(*c.rig(), axis);
    const std::vector<int32_t> twin = mesh::Twins(c.mesh, axis, NumberOr(c, rule, "pairWithin", -1), true);
    const auto& weights = c.mesh.Weights();
    const size_t joints = pairs.twin.size();
    const auto byJoint = [&](size_t v) {
        std::map<uint16_t, float> out;
        if (v >= weights.size()) return out;
        for (int k = 0; k < 4; ++k)
            if (weights[v].weight[k] > 0 && weights[v].joint[k] < joints) out[weights[v].joint[k]] += weights[v].weight[k];
        return out;
    };
    std::set<int32_t> hit;
    double worst = 0;
    for (size_t v = 0; v < twin.size(); ++v) {
        const int32_t t = twin[v];
        if (t < static_cast<int32_t>(v)) continue;  // each pair once; none is -1
        const std::map<uint16_t, float> a = byJoint(v), b = byJoint(static_cast<size_t>(t));
        double diff = 0;
        for (const auto& [j, w] : a) {
            const auto it = b.find(pairs.twin[j]);
            diff = std::max(diff, static_cast<double>(std::fabs(w - (it == b.end() ? 0.0f : it->second))));
        }
        for (const auto& [j, w] : b)
            if (!a.count(pairs.twin[j])) diff = std::max(diff, static_cast<double>(w));
        worst = std::max(worst, diff);
        if (diff > within) {
            hit.insert(static_cast<int32_t>(v));
            hit.insert(t);
        }
    }
    row.kind = Offenders::Verts;
    row.elements.assign(hit.begin(), hit.end());
    AtMost(row, rule, hit.size());
    row.note = "largest difference " + Num(worst) + "; joints paired " + std::to_string(pairs.byName) + " by name, " +
               std::to_string(pairs.byPosition) + " by place";
    if (pairs.unpaired > 0) row.note += ", " + std::to_string(pairs.unpaired) + " unpaired (read as their own twin)";
}

// Each region's share of the shown triangles, by each triangle's heaviest
// joint (its corners' weights summed).
void RegionShare(const Context& c, const json::Value& rule, Row& row) {
    if (!NeedsWeights(c, row)) return;
    const json::Value* regions = rule.FindObject("regions");
    if (!regions) regions = c.profile.FindObject("regions");
    const json::Value* shares = rule.FindObject("shares");
    if (!regions || !shares) return row.NotChecked("needs regions { name: [joints] } and shares { name: share }");
    const auto& joints = c.rig()->joints;
    std::vector<std::string> regionOf(joints.size());
    for (const auto& [name, list] : regions->AsObject())
        for (const std::string& j : c.JointNames(&list)) {
            const int32_t i = c.Joint(j);
            if (i >= 0) regionOf[static_cast<size_t>(i)] = name;
        }
    const std::vector<bool> counted = CountedFaces(c, rule);
    std::map<std::string, double> tris;
    double all = 0;
    for (size_t f = 0; f < counted.size(); ++f) {
        if (!counted[f]) continue;
        std::map<uint16_t, float> sum;
        for (int32_t v : c.mesh.FaceVertices(static_cast<int32_t>(f))) {
            const VertexWeights& w = c.mesh.Weights()[static_cast<size_t>(v)];
            for (int k = 0; k < 4; ++k)
                if (w.weight[k] > 0) sum[w.joint[k]] += w.weight[k];
        }
        uint16_t best = 0;
        float most = -1;
        for (const auto& [j, w] : sum)
            if (w > most) {
                most = w;
                best = j;
            }
        const double n = c.mesh.Faces()[f].corners >= 3 ? c.mesh.Faces()[f].corners - 2.0 : 0.0;
        tris[most < 0 || best >= regionOf.size() || regionOf[best].empty() ? std::string("(no region)") : regionOf[best]] += n;
        all += n;
    }
    if (all <= 0) return row.NotChecked("no shown faces to measure");
    const double tol = NumberOr(c, rule, "tol", 0);
    double worst = 0;
    std::string note;
    for (const auto& [name, share] : shares->AsObject()) {
        if (!share.IsNumber()) continue;
        const double got = tris[name] / all;
        worst = std::max(worst, std::fabs(got - share.AsNumber()));
        if (std::fabs(got - share.AsNumber()) > tol + 1e-9) row.names.push_back(name);
        note += (note.empty() ? "" : ", ") + name + " " + Num(std::round(got * 1000) / 1000) + " (" + Num(share.AsNumber()) + ")";
    }
    if (tris.count("(no region)")) note += ", no region " + Num(std::round(tris["(no region)"] / all * 1000) / 1000);
    row.Measured(worst);
    row.line = "each share within " + Num(tol) + " of the profile's";
    row.note = note;
    row.count = row.names.size();
    row.status = row.names.empty() ? Status::Pass : Status::Fail;
}

// A template's joints with each left one's mirror, and their parents.
std::vector<std::pair<std::string, std::string>> TemplateJoints(const Context& c, const json::Value& tpl) {
    std::vector<std::pair<std::string, std::string>> out;
    const json::Value* list = tpl.FindArray("joints");
    if (!list) return out;
    const auto ends = [&](const std::string& s) { return s.size() > c.left.size() && s.compare(s.size() - c.left.size(), c.left.size(), c.left) == 0; };
    const auto mirror = [&](const std::string& s) { return ends(s) ? s.substr(0, s.size() - c.left.size()) + c.right : s; };
    for (const json::Value& j : list->AsArray()) {
        const std::string name = j.StringOr("name", ""), parent = j.StringOr("parent", "");
        if (name.empty()) continue;
        out.emplace_back(name, parent);
        if (ends(name)) out.emplace_back(mirror(name), mirror(parent));
    }
    return out;
}

void Joints(const Context& c, const json::Value& rule, Row& row) {
    if (!NeedsRig(c, row)) return;
    std::vector<std::pair<std::string, std::string>> want;
    if (const json::Value* tpl = c.Template(rule)) want = TemplateJoints(c, *tpl);
    else if (rule.Find("template") || c.profile.Find("template")) return row.NotChecked("the template " + rule.StringOr("template", c.profile.StringOr("template", "")) + " was not given");
    else for (const std::string& n : c.JointNames(rule.Find("joints"))) want.emplace_back(n, std::string());
    if (want.empty()) return row.NotChecked("the rule names no joints");
    size_t missing = 0, moved = 0;
    row.kind = Offenders::Joints;
    for (const auto& [name, parent] : want) {
        const int32_t j = c.Joint(name);
        if (j < 0) {
            ++missing;
            row.names.push_back(name);
            continue;
        }
        const int32_t p = c.rig()->joints[static_cast<size_t>(j)].parent;
        if (!parent.empty() && (p < 0 || JointName(c, p) != parent)) {
            ++moved;
            row.names.push_back(name);
        }
    }
    row.count = row.names.size();
    row.Measured(static_cast<double>(want.size() - row.names.size()));
    row.line = "all " + std::to_string(want.size()) + " present, parents as listed";
    row.note = std::to_string(missing) + " missing, " + std::to_string(moved) + " under another parent";
    row.status = row.names.empty() ? Status::Pass : Status::Fail;
}

void Sockets(const Context& c, const json::Value& rule, Row& row) {
    if (!NeedsRig(c, row)) return;
    const json::Value* list = rule.FindArray("sockets");
    if (!list) return row.NotChecked("the rule lists no sockets");
    const double tolH = NumberOr(c, rule, "tolH", 0);
    if (c.height <= 0) return row.NotChecked("no height to measure against");
    row.kind = Offenders::Joints;
    std::string note;
    for (const json::Value& s : list->AsArray()) {
        const std::string name = s.StringOr("name", ""), parent = s.StringOr("parent", "");
        const int32_t j = c.Joint(name);
        if (j < 0) {
            row.names.push_back(name);
            note += (note.empty() ? "" : ", ") + name + " missing";
            continue;
        }
        const int32_t p = c.rig()->joints[static_cast<size_t>(j)].parent;
        if (!parent.empty() && (p < 0 || JointName(c, p) != parent)) {
            row.names.push_back(name);
            note += (note.empty() ? "" : ", ") + name + " not on " + parent;
            continue;
        }
        double atH = 0;
        if (Number(c, s, "atH", atH)) {
            const double got = c.At(j)[1] / c.height;
            if (std::fabs(got - atH) > tolH + 1e-9) {
                row.names.push_back(name);
                note += (note.empty() ? "" : ", ") + name + " at " + Num(std::round(got * 1000) / 1000) + " H";
            }
        }
    }
    row.count = row.names.size();
    row.line = "each on its parent, within " + Num(tolH) + " H of its height";
    row.note = note;
    row.status = row.names.empty() ? Status::Pass : Status::Fail;
}

void MaxInfluences(const Context& c, const json::Value& rule, Row& row) {
    if (!NeedsWeights(c, row)) return;
    const double max = NumberOr(c, rule, "max", 4);
    if (max >= 4) return row.NotChecked("Magerie keeps a vertex's heaviest four weights as it reads a file, so a fifth is never seen here");
    row.kind = Offenders::Verts;
    for (size_t v = 0; v < c.mesh.Weights().size(); ++v) {
        int n = 0;
        for (float w : c.mesh.Weights()[v].weight) n += w > 0;
        if (n > max) row.elements.push_back(static_cast<int32_t>(v));
    }
    AtMost(row, rule, row.elements.size());
    row.line = "0 over " + Num(max);
}

// The joints matching the rule's patterns (exact names, sided, or '*').
std::vector<bool> MatchedJoints(const Context& c, const json::Value& rule) {
    const auto& joints = c.rig()->joints;
    const std::vector<std::string> patterns = c.JointNames(rule.Find("joints"));
    std::vector<bool> out(joints.size(), false);
    for (size_t j = 0; j < joints.size(); ++j) out[j] = MatchesAny(patterns, joints[j].name);
    return out;
}

void NoWeightOn(const Context& c, const json::Value& rule, Row& row) {
    if (!NeedsWeights(c, row)) return;
    const std::vector<bool> on = MatchedJoints(c, rule);
    row.kind = Offenders::Verts;
    for (size_t v = 0; v < c.mesh.Weights().size(); ++v) {
        const VertexWeights& w = c.mesh.Weights()[v];
        for (int k = 0; k < 4; ++k)
            if (w.weight[k] > 0 && w.joint[k] < on.size() && on[w.joint[k]]) {
                row.elements.push_back(static_cast<int32_t>(v));
                break;
            }
    }
    AtMost(row, rule, row.elements.size());
}

void LeafJoints(const Context& c, const json::Value& rule, Row& row) {
    if (!NeedsRig(c, row)) return;
    const std::vector<bool> on = MatchedJoints(c, rule);
    row.kind = Offenders::Joints;
    for (size_t j = 0; j < on.size(); ++j)
        if (on[j] && c.Child(static_cast<int32_t>(j)) >= 0) row.names.push_back(c.rig()->joints[j].name);
    AtMost(row, rule, row.names.size());
}

void ExtraJoints(const Context& c, const json::Value& rule, Row& row) {
    if (!NeedsRig(c, row)) return;
    const json::Value* tpl = c.Template(rule);
    if (!tpl) return row.NotChecked("the template " + rule.StringOr("template", c.profile.StringOr("template", "")) + " was not given");
    std::set<std::string> known;
    for (const auto& [name, parent] : TemplateJoints(c, *tpl)) known.insert(name);
    const std::vector<std::string> allowed = Strings(rule.Find("allowed"));
    row.kind = Offenders::Joints;
    for (const Joint& j : c.rig()->joints)
        if (!known.count(j.name) && !MatchesAny(allowed, j.name)) row.names.push_back(j.name);
    const size_t total = c.rig()->joints.size();
    const double max = NumberOr(c, rule, "max", 1e9);
    row.count = row.names.size() + (static_cast<double>(total) > max ? 1 : 0);
    row.Measured(static_cast<double>(total));
    row.line = "0 outside the template" + std::string(max < 1e9 ? ", at most " + Num(max) + " joints" : "");
    row.note = std::to_string(row.names.size()) + " outside the template, " + std::to_string(total) + " joints";
    row.status = row.count == 0 ? Status::Pass : Status::Fail;
}

void WeightsNormalised(const Context& c, const json::Value& rule, Row& row) {
    if (!NeedsWeights(c, row)) return;
    const double within = NumberOr(c, rule, "within", 0.001);
    const std::vector<bool> used = [&] {
        std::vector<bool> u(c.mesh.Vertices().size(), false);
        for (size_t f = 0; f < c.mesh.Faces().size(); ++f)
            for (int32_t v : c.mesh.FaceVertices(static_cast<int32_t>(f))) u[static_cast<size_t>(v)] = true;
        return u;
    }();
    size_t none = 0, off = 0;
    row.kind = Offenders::Verts;
    for (size_t v = 0; v < c.mesh.Weights().size() && v < used.size(); ++v) {
        if (!used[v]) continue;
        double sum = 0;
        for (float w : c.mesh.Weights()[v].weight) sum += w;
        if (sum <= 0) ++none;
        else if (std::fabs(sum - 1) > within) ++off;
        else continue;
        row.elements.push_back(static_cast<int32_t>(v));
    }
    AtMost(row, rule, row.elements.size());
    row.note = std::to_string(none) + " unweighted, " + std::to_string(off) + " off 1; Magerie scales a file's weights to sum 1 as it reads it, so the sum is Magerie's";
}

void TinyWeights(const Context& c, const json::Value& rule, Row& row) {
    if (!NeedsWeights(c, row)) return;
    const double below = NumberOr(c, rule, "below", 0);
    row.kind = Offenders::Verts;
    for (size_t v = 0; v < c.mesh.Weights().size(); ++v)
        for (float w : c.mesh.Weights()[v].weight)
            if (w > 0 && w < below) {
                row.elements.push_back(static_cast<int32_t>(v));
                break;
            }
    AtMost(row, rule, row.elements.size());
    row.note = "weights in (0, " + Num(below) + ")";
}

// The largest weight on the named joints, against max.
void MaxWeight(const Context& c, const json::Value& rule, Row& row) {
    if (!NeedsWeights(c, row)) return;
    const std::vector<bool> on = MatchedJoints(c, rule);
    const double max = NumberOr(c, rule, "max", 1);
    double largest = 0;
    row.kind = Offenders::Verts;
    for (size_t v = 0; v < c.mesh.Weights().size(); ++v) {
        const VertexWeights& w = c.mesh.Weights()[v];
        for (int k = 0; k < 4; ++k) {
            if (w.weight[k] <= 0 || w.joint[k] >= on.size() || !on[w.joint[k]]) continue;
            largest = std::max(largest, static_cast<double>(w.weight[k]));
            if (w.weight[k] > max + 1e-9) {
                row.elements.push_back(static_cast<int32_t>(v));
                break;
            }
        }
    }
    row.Measured(largest);
    row.count = row.elements.size();
    row.line = "at most " + Num(max);
    row.status = row.elements.empty() ? Status::Pass : Status::Fail;
}

// Pose Check with the template's stock poses: every fault.
void PoseCheck(const Context& c, const json::Value& rule, Row& row) {
    if (!NeedsWeights(c, row)) return;
    const json::Value* tpl = c.Template(rule);
    const json::Value* poses = tpl ? tpl->FindArray("poses") : nullptr;
    if (!poses) return row.NotChecked(tpl ? "the template has no poses" : "the template " + rule.StringOr("template", c.profile.StringOr("template", "")) + " was not given");
    // Every part counted, hidden ones too: the body is measured, not the view.
    json::Value options;
    std::string error;
    if (!json::Parse("{\"hidden\":true}", options)) return row.NotChecked("Pose Check could not run: its options");
    const std::string result = PoseCheckJson(c.mesh, *poses, &options, nullptr, error);
    json::Value read;
    if (result.empty() || !json::Parse(result, read)) return row.NotChecked("Pose Check could not run: " + error);
    std::set<int32_t> hit;
    const auto take = [&](const json::Value* sample) {
        if (sample && sample->IsArray())
            for (const json::Value& v : sample->AsArray())
                if (v.IsNumber()) hit.insert(static_cast<int32_t>(v.AsNumber()));
    };
    std::string note;
    if (const json::Value* rest = read.FindObject("rest")) {
        take(rest->Find("sample"));
        note = "rest: " + Num(rest->NumberOr("unweighted", 0)) + " unweighted, " + Num(rest->NumberOr("underWeighted", 0)) + " under, " +
               Num(rest->NumberOr("crossSide", 0)) + " cross-side, " + Num(rest->NumberOr("far", 0)) + " past the bone";
    }
    if (const json::Value* list = read.FindArray("poses"))
        for (const json::Value& p : list->AsArray()) {
            take(p.Find("sample"));
            const double n = p.NumberOr("flipped", 0) + p.NumberOr("stretched", 0) + p.NumberOr("crushed", 0) + p.NumberOr("spikes", 0);
            if (n > 0) note += "; " + p.StringOr("name", "") + " " + Num(n);
        }
    row.kind = Offenders::Verts;
    row.elements.assign(hit.begin(), hit.end());
    row.elements.erase(std::remove_if(row.elements.begin(), row.elements.end(),
                                      [&](int32_t v) { return v < 0 || static_cast<size_t>(v) >= c.mesh.Vertices().size(); }),
                       row.elements.end());
    AtMost(row, rule, static_cast<uint64_t>(read.NumberOr("faults", 0)));
    row.note = note + " (the first of each kind are the offenders)";
}

void Clips(const Context& c, const json::Value& rule, Row& row) {
    if (!NeedsRig(c, row)) return;
    const std::vector<std::string> want = Strings(rule.Find("names"));
    if (want.empty()) return row.NotChecked("the rule lists no clip names");
    std::set<std::string> have;
    for (const auto& clip : c.rig()->clips)
        if (clip) have.insert(clip->name);
    std::vector<std::string> missing, extra;
    for (const std::string& n : want)
        if (!have.count(n)) missing.push_back(n);
    for (const std::string& n : have)
        if (std::find(want.begin(), want.end(), n) == want.end()) extra.push_back(n);
    row.count = missing.size() + extra.size();
    row.Measured(static_cast<double>(have.size()));
    row.line = "the " + std::to_string(want.size()) + " listed, no others";
    row.note = std::to_string(missing.size()) + " missing" + (missing.empty() ? "" : " (" + Missing(missing) + ")") + ", " +
               std::to_string(extra.size()) + " not listed" + (extra.empty() ? "" : " (" + Missing(extra) + ")");
    row.status = row.count == 0 ? Status::Pass : Status::Fail;
}

struct Named { const char* name; KindFn fn; };
constexpr Named kKinds[] = {
    {"segmentAngle", SegmentAngle}, {"bendAngle", BendAngle}, {"bendTriangles", BendTriangles}, {"bendPoles", BendPoles},
    {"weightTwins", WeightTwins}, {"regionShare", RegionShare}, {"joints", Joints}, {"sockets", Sockets},
    {"maxInfluences", MaxInfluences}, {"noWeightOn", NoWeightOn}, {"leafJoints", LeafJoints}, {"extraJoints", ExtraJoints},
    {"weightsNormalised", WeightsNormalised}, {"tinyWeights", TinyWeights}, {"maxWeight", MaxWeight},
    {"poseCheck", PoseCheck}, {"clips", Clips},
};

} // namespace

KindFn RigKind(const std::string& kind) {
    for (const Named& k : kKinds)
        if (kind == k.name) return k.fn;
    return nullptr;
}

} // namespace magerie::mesh::checkbody
