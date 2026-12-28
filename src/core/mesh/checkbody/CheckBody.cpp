#include "mesh/checkbody/CheckBody.h"
#include "mesh/checkbody/Kinds.h"
#include "json/Json.h"
#include "mesh/MeshData.h"
#include "mesh/MeshOps.h"
#include "mesh/MeshRig.h"
#include "mesh/MeshSymmetry.h"
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <set>

namespace magerie::mesh {
namespace checkbody {

const std::string& Context::PartOf(int32_t face) const {
    static const std::string kNoName;
    const uint16_t p = mesh.Faces()[static_cast<size_t>(face)].material;
    return p < partName.size() ? partName[p] : kNoName;
}

bool Context::FaceHidden(int32_t face) const { return (mesh.Faces()[static_cast<size_t>(face)].flags & kHidden) != 0; }

int32_t Context::Joint(const std::string& name) const {
    const Rig* r = rig();
    if (!r) return -1;
    for (size_t i = 0; i < r->joints.size(); ++i)
        if (r->joints[i].name == name) return static_cast<int32_t>(i);
    return -1;
}

std::vector<std::string> Context::Sided(const std::string& name) const {
    const auto ends = [](const std::string& s, const std::string& end) {
        return !end.empty() && s.size() > end.size() && s.compare(s.size() - end.size(), end.size(), end) == 0;
    };
    if (ends(name, left) || ends(name, right)) return {name};
    // A centre joint by that name is one joint; else both sides.
    if (Joint(name) >= 0 || !rig()) return {name};
    return {name + left, name + right};
}

std::vector<std::string> Context::JointNames(const json::Value* v) const {
    std::vector<std::string> out;
    for (const std::string& n : Strings(v))
        for (std::string& s : Sided(n)) out.push_back(std::move(s));
    return out;
}

V3 Context::At(int32_t joint) const {
    const float* a = rig()->joints[static_cast<size_t>(joint)].at;
    return {a[0], a[1], a[2]};
}

int32_t Context::Child(int32_t joint) const {
    const Rig* r = rig();
    for (size_t i = 0; i < r->joints.size(); ++i)
        if (r->joints[i].parent == joint) return static_cast<int32_t>(i);
    return -1;
}

std::vector<int32_t> Context::Heaviest() const {
    if (!mesh.HasWeights()) return {};
    std::vector<int32_t> out(mesh.Vertices().size(), -1);
    const auto& w = mesh.Weights();
    for (size_t v = 0; v < out.size() && v < w.size(); ++v) {
        float best = 0;
        for (int k = 0; k < 4; ++k)
            if (w[v].weight[k] > best) {
                best = w[v].weight[k];
                out[v] = w[v].joint[k];
            }
    }
    return out;
}

const json::Value* Context::Template(const json::Value& rule) const {
    std::string id = rule.StringOr("template", "");
    if (id.empty()) id = profile.StringOr("template", "");
    if (id.empty() || !templates || !templates->IsObject()) return nullptr;
    const json::Value* t = templates->Find(id);
    return t && t->IsObject() ? t : nullptr;
}

bool Number(const Context& c, const json::Value& rule, const char* key, double& out) {
    const json::Value* v = rule.Find(key);
    if (v && v->IsObject() && !c.body.empty()) v = v->Find(c.body);
    if (!v || !v->IsNumber()) return false;
    out = v->AsNumber();
    return true;
}

double NumberOr(const Context& c, const json::Value& rule, const char* key, double fallback) {
    double v = fallback;
    return Number(c, rule, key, v) ? v : fallback;
}

std::vector<std::string> Strings(const json::Value* v) {
    std::vector<std::string> out;
    if (!v) return out;
    if (v->IsString()) out.push_back(v->AsString());
    else if (v->IsArray())
        for (const json::Value& s : v->AsArray())
            if (s.IsString()) out.push_back(s.AsString());
    return out;
}

bool Matches(const std::string& pattern, const std::string& name) {
    size_t p = 0, n = 0, star = std::string::npos, mark = 0;
    while (n < name.size()) {
        if (p < pattern.size() && pattern[p] == '*') {
            star = p++;
            mark = n;
        } else if (p < pattern.size() && pattern[p] == name[n]) {
            ++p;
            ++n;
        } else if (star != std::string::npos) {
            p = star + 1;
            n = ++mark;
        } else {
            return false;
        }
    }
    while (p < pattern.size() && pattern[p] == '*') ++p;
    return p == pattern.size();
}

bool MatchesAny(const std::vector<std::string>& patterns, const std::string& name) {
    for (const std::string& p : patterns)
        if (Matches(p, name)) return true;
    return false;
}

std::vector<bool> CountedFaces(const Context& c, const json::Value& rule, bool shownDefault) {
    const std::vector<std::string> only = Strings(rule.Find("parts")), except = Strings(rule.Find("exceptParts"));
    const bool shown = !rule.BoolOr("hidden", !shownDefault);
    std::vector<bool> out(c.mesh.Faces().size(), false);
    for (size_t f = 0; f < out.size(); ++f) {
        const int32_t fi = static_cast<int32_t>(f);
        if (shown && c.FaceHidden(fi)) continue;
        const std::string& part = c.PartOf(fi);
        if (!only.empty() && !MatchesAny(only, part)) continue;
        if (MatchesAny(except, part)) continue;
        out[f] = true;
    }
    return out;
}

std::string Num(double v) {
    char buf[32];
    std::snprintf(buf, sizeof(buf), "%.6g", v);
    return buf;
}

const MeshHealth& Context::Health(int axis, bool hidden) const {
    const size_t slot = static_cast<size_t>(axis + 1) * 2 + (hidden ? 1 : 0);
    if (!_health[slot]) _health[slot] = std::make_unique<MeshHealth>(CheckMesh(mesh, CheckOptions{axis, hidden}));
    return *_health[slot];
}

void AtMost(Row& row, const json::Value& rule, uint64_t count, double fallbackMax) {
    const double max = rule.NumberOr("max", fallbackMax);
    row.count = count;
    row.Measured(static_cast<double>(count));
    row.line = max == 0 ? "none" : "at most " + Num(max);
    row.status = static_cast<double>(count) <= max ? Status::Pass : Status::Fail;
}

int AxisOf(const json::Value& rule) { return SymmetryAxisOf(rule.StringOr("axis", "x")); }

namespace {

constexpr size_t kListed = 64;

const char* StatusWord(Status s) { return s == Status::Pass ? "pass" : s == Status::Fail ? "fail" : "notChecked"; }

const char* KindWord(Offenders k) {
    switch (k) {
        case Offenders::Verts: return "verts";
        case Offenders::Edges: return "edges";
        case Offenders::Faces: return "faces";
        case Offenders::Parts: return "parts";
        case Offenders::Joints: return "joints";
        default: return "none";
    }
}

uint32_t IdOf(const MeshData& mesh, Offenders k, int32_t i) {
    const size_t u = static_cast<size_t>(i);
    if (k == Offenders::Verts) return mesh.Vertices()[u].id;
    if (k == Offenders::Edges) return mesh.Edges()[u].id;
    return mesh.Faces()[u].id;
}

struct Walked {
    std::string id, check, group, about;
    Row row;
};

// One rule measured. A kind this Magerie lacks is not checked, never a pass.
Row Measure(const Context& c, const json::Value& rule, const std::string& kind) {
    Row row;
    KindFn fn = ShapeKind(kind);
    if (!fn) fn = RigKind(kind);
    if (!fn) {
        row.NotChecked("this Magerie has no \"" + kind + "\" check yet");
        return row;
    }
    fn(c, rule, row);
    return row;
}

double ShownHeight(const MeshData& mesh) {
    double lo = 1e300, hi = -1e300;
    std::vector<bool> used(mesh.Vertices().size(), false);
    for (size_t f = 0; f < mesh.Faces().size(); ++f) {
        if (mesh.Faces()[f].flags & kHidden) continue;
        for (int32_t v : mesh.FaceVertices(static_cast<int32_t>(f))) used[static_cast<size_t>(v)] = true;
    }
    for (size_t v = 0; v < used.size(); ++v) {
        if (!used[v]) continue;
        lo = std::min(lo, static_cast<double>(mesh.Vertices()[v].co[1]));
        hi = std::max(hi, static_cast<double>(mesh.Vertices()[v].co[1]));
    }
    return hi > lo ? hi - lo : 0;
}

bool Walk(const MeshData& mesh, const json::Value& profile, const json::Value& options, std::vector<Walked>& out,
          std::vector<std::string>& groups, std::string& error) {
    if (!profile.IsObject()) {
        error = "checkBody: the profile is { profile, groups: [{ name, rules: [{ id, check, .. }] }] }";
        return false;
    }
    Context c(mesh, profile);
    c.templates = options.Find("templates");
    c.body = options.StringOr("body", "");
    if (const json::Value* s = profile.FindObject("sides")) {
        c.left = s->StringOr("left", c.left);
        c.right = s->StringOr("right", c.right);
    }
    for (const MeshPart& p : mesh.Parts()) {
        if (p.part >= c.partName.size()) {
            c.partName.resize(p.part + 1u);
            c.partHidden.resize(p.part + 1u, false);
        }
        c.partName[p.part] = p.name;
        c.partHidden[p.part] = !p.visible;
    }
    // The rules in order, grouped; a flat `rules` list is one unnamed group.
    struct Listed { const json::Value* rule; std::string group; };
    std::vector<Listed> listed;
    if (const json::Value* g = profile.FindArray("groups")) {
        for (const json::Value& group : g->AsArray()) {
            const json::Value* rules = group.IsObject() ? group.FindArray("rules") : nullptr;
            if (!rules) continue;
            groups.push_back(group.StringOr("name", ""));
            for (const json::Value& r : rules->AsArray()) listed.push_back({&r, groups.back()});
        }
    } else if (const json::Value* rules = profile.FindArray("rules")) {
        groups.push_back("");
        for (const json::Value& r : rules->AsArray()) listed.push_back({&r, ""});
    }
    if (listed.empty() || listed.size() > 1024) {
        error = "checkBody: the profile has no rules (groups: [{ name, rules: [{ id, check }] }]), or over 1024";
        return false;
    }
    std::set<std::string> ids;
    for (const Listed& l : listed) {
        const std::string id = l.rule->IsObject() ? l.rule->StringOr("id", "") : "";
        if (id.empty() || l.rule->StringOr("check", "").empty()) {
            error = "checkBody: every rule needs an id and a check";
            return false;
        }
        if (!ids.insert(id).second) {
            error = "checkBody: the rule id " + id + " is used twice";
            return false;
        }
    }
    // H: the first height rule's measure, else the shown parts' extent in y.
    c.height = ShownHeight(mesh);
    for (const Listed& l : listed) {
        if (l.rule->StringOr("check", "") != "height") continue;
        const Row h = Measure(c, *l.rule, "height");
        if (h.hasMeasured && h.measured > 0) c.height = h.measured;
        break;
    }
    for (const Listed& l : listed) {
        Walked w;
        w.id = l.rule->StringOr("id", "");
        w.check = l.rule->StringOr("check", "");
        w.group = l.group;
        w.about = l.rule->StringOr("note", "");
        w.row = Measure(c, *l.rule, w.check);
        out.push_back(std::move(w));
    }
    return true;
}

std::string TextLine(const Walked& w) {
    const Row& r = w.row;
    if (r.status == Status::NotChecked) return "NOT CHECKED " + w.id + " " + w.check + ": " + r.note;
    std::string s = std::string(r.status == Status::Pass ? "PASS " : "FAIL ") + w.id + " " + w.check + ": ";
    s += r.hasMeasured ? Num(r.measured) + (r.unit.empty() ? "" : " " + r.unit) : std::string("-");
    s += ", want " + r.line;
    if (r.status == Status::Fail && r.kind != Offenders::None) s += ", " + std::to_string(r.count) + " " + KindWord(r.kind);
    if (!r.note.empty()) s += ". " + r.note;
    return s;
}

std::string ReportJson(const MeshData& mesh, const json::Value& profile, const std::vector<Walked>& rows, const std::vector<std::string>& groups) {
    size_t passed = 0, failed = 0, unchecked = 0;
    for (const Walked& w : rows) {
        if (w.row.status == Status::Pass) ++passed;
        else if (w.row.status == Status::Fail) ++failed;
        else ++unchecked;
    }
    std::string s = "{\"profile\":" + json::Quote(profile.StringOr("profile", "")) + ",\"version\":" + Num(profile.NumberOr("version", 0)) +
                    ",\"passed\":" + std::to_string(passed) + ",\"failed\":" + std::to_string(failed) +
                    ",\"notChecked\":" + std::to_string(unchecked) + ",\"groups\":[";
    std::string text = "Check Body: " + profile.StringOr("profile", "a profile") + ". " + std::to_string(passed) + " pass, " +
                       std::to_string(failed) + " fail, " + std::to_string(unchecked) + " not checked.\n";
    for (size_t g = 0; g < groups.size(); ++g) {
        s += std::string(g ? "," : "") + "{\"name\":" + json::Quote(groups[g]) + ",\"rows\":[";
        if (!groups[g].empty()) text += "\n" + groups[g] + "\n";
        bool first = true;
        for (const Walked& w : rows) {
            if (w.group != groups[g]) continue;
            const Row& r = w.row;
            s += std::string(first ? "" : ",") + "{\"id\":" + json::Quote(w.id) + ",\"check\":" + json::Quote(w.check) +
                 ",\"status\":\"" + StatusWord(r.status) + "\"";
            first = false;
            if (r.hasMeasured) s += ",\"measured\":" + Num(r.measured) + ",\"unit\":" + json::Quote(r.unit);
            s += ",\"line\":" + json::Quote(r.line) + ",\"count\":" + std::to_string(r.count) + ",\"kind\":\"" + KindWord(r.kind) + "\"";
            s += ",\"offenders\":[";
            const bool named = r.kind == Offenders::Parts || r.kind == Offenders::Joints;
            const size_t n = named ? std::min(r.names.size(), kListed) : std::min(r.elements.size(), kListed);
            for (size_t i = 0; i < n; ++i) {
                if (i) s += ",";
                s += named ? json::Quote(r.names[i]) : std::to_string(IdOf(mesh, r.kind, r.elements[i]));
            }
            s += "]";
            if (!r.note.empty()) s += ",\"note\":" + json::Quote(r.note);
            if (!w.about.empty()) s += ",\"about\":" + json::Quote(w.about);
            s += "}";
            text += TextLine(w) + "\n";
        }
        s += "]}";
    }
    s += "],\"text\":" + json::Quote(text) + "}";
    return s;
}

} // namespace
} // namespace checkbody

std::string CheckBodyJson(const MeshData& mesh, const json::Value& profile, const json::Value& options, std::string& error) {
    std::vector<checkbody::Walked> rows;
    std::vector<std::string> groups;
    if (!checkbody::Walk(mesh, profile, options, rows, groups, error)) return {};
    return checkbody::ReportJson(mesh, profile, rows, groups);
}

bool IsCheckBodyOp(const std::string& name) { return name == "checkBody"; }

bool RunCheckBodyOp(const json::Value& op, MeshData& mesh, OpOutcome& out, std::string& error) {
    using namespace checkbody;
    out.edit = false;
    out.geometry = false;
    out.label = "Check Body";
    const json::Value* profile = op.FindObject("profile");
    if (!profile) {
        error = "checkBody: needs profile, the standard as { profile, groups: [{ name, rules }] } (the mesh tool also takes profileFile)";
        return false;
    }
    std::vector<Walked> rows;
    std::vector<std::string> groups;
    if (!Walk(mesh, *profile, op, rows, groups, error)) return false;
    out.factsJson = "\"checkBody\":" + ReportJson(mesh, *profile, rows, groups);
    const std::string pick = op.StringOr("select", "");
    if (pick.empty()) return true;
    const Walked* hit = nullptr;
    for (const Walked& w : rows)
        if (w.id == pick) hit = &w;
    if (!hit) {
        error = "checkBody: the profile has no rule " + pick;
        return false;
    }
    // The selection becomes the rule's offenders, in the kind they are.
    const Row& r = hit->row;
    for (Vertex& v : mesh.MutableVertices()) v.flags &= static_cast<uint8_t>(~kSelected);
    for (Edge& e : mesh.MutableEdges()) e.flags &= static_cast<uint8_t>(~kSelected);
    for (Face& f : mesh.MutableFaces()) f.flags &= static_cast<uint8_t>(~kSelected);
    std::string kind = "none";
    size_t picked = 0;
    const auto selectVert = [&](size_t v) {
        if (mesh.Vertices()[v].flags & kHidden) return;
        mesh.MutableVertices()[v].flags |= kSelected;
        ++picked;
    };
    const auto selectFace = [&](size_t f) {
        if (mesh.Faces()[f].flags & kHidden) return;
        mesh.MutableFaces()[f].flags |= kSelected;
        ++picked;
    };
    if (r.kind == Offenders::Verts) {
        kind = "verts";
        for (int32_t v : r.elements) selectVert(static_cast<size_t>(v));
    } else if (r.kind == Offenders::Edges) {
        kind = "edges";
        for (int32_t e : r.elements) {
            if (mesh.Edges()[static_cast<size_t>(e)].flags & kHidden) continue;
            mesh.MutableEdges()[static_cast<size_t>(e)].flags |= kSelected;
            ++picked;
        }
    } else if (r.kind == Offenders::Faces) {
        kind = "faces";
        for (int32_t f : r.elements) selectFace(static_cast<size_t>(f));
    } else if (r.kind == Offenders::Parts) {
        // A part's faces.
        kind = "faces";
        Context c(mesh, *profile);
        for (const MeshPart& p : mesh.Parts()) {
            if (p.part >= c.partName.size()) c.partName.resize(p.part + 1u);
            c.partName[p.part] = p.name;
        }
        for (size_t f = 0; f < mesh.Faces().size(); ++f)
            if (std::find(r.names.begin(), r.names.end(), c.PartOf(static_cast<int32_t>(f))) != r.names.end()) selectFace(f);
    } else if (r.kind == Offenders::Joints) {
        // The vertices a joint leads (its heaviest weight).
        kind = "verts";
        Context c(mesh, *profile);
        const std::vector<int32_t> heaviest = c.Heaviest();
        std::vector<bool> named(mesh.GetRig() ? mesh.GetRig()->joints.size() : 0, false);
        for (const std::string& n : r.names) {
            const int32_t j = c.Joint(n);
            if (j >= 0) named[static_cast<size_t>(j)] = true;
        }
        for (size_t v = 0; v < heaviest.size(); ++v)
            if (heaviest[v] >= 0 && static_cast<size_t>(heaviest[v]) < named.size() && named[static_cast<size_t>(heaviest[v])]) selectVert(v);
    }
    out.factsJson += ",\"selected\":{\"rule\":" + json::Quote(pick) + ",\"kind\":\"" + kind + "\",\"count\":" + std::to_string(picked) + "}";
    return true;
}

} // namespace magerie::mesh
