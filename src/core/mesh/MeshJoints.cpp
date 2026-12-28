// The joint edits (docs/design/3d-rigging-plan.md section 3): each one op and
// one undo step, the Skeleton editor's tools and a script alike.
//
//   { "op": "addJoint", "name"?, "parent"?: id, "at": [x, y, z], "mirror"?: true }
//   { "op": "moveJoints", "joints": [ids], "by": [x, y, z] | "to": [x, y, z],
//     "children"?: "follow" | "stay", "mirror"?: true }
//   { "op": "renameJoint", "joint": id, "name" }
//   { "op": "parentJoint", "joint": id, "parent": id | null }
//   { "op": "jointMotion", "joint": id, "motion": "ball" | "hinge", "axis"?: "x" | "y" | "z",
//     "min"?, "max"? }: a hinge's min and max are degrees on its axis, a
//     ball's [x, y, z]; each -180 to 180, min not past max, -180 and 180
//     when left out
//   { "op": "removeJoints", "joints": [ids], "mirror"?: true (twins too) }
//   { "op": "skeletonTemplate", "joints": [{ name, parent?, at, aim?, up?, orient?, rotateOrder? }],
//     "orient"?: { primary, secondary, up }, "rotateOrder"?, "name"?, "mirror"?: true,
//     "height"?: metres, "box"?: [x0, y0, z0, x1, y1, z1], "replace"?: true }
//   { "op": "controls", "controls"?: text, "settings"?: text }
//
// Joints are named by id. An edit that changes which joints there are or
// their order moves every weight and track of the mesh to the new list by id
// (WithRemappedRig): a removed joint's weight goes to its nearest ancestor
// still there. The mirror is across X: a character faces +Z, so its left is
// +X, and a joint off the middle is named .L there and .R across.

#include "mesh/MeshRig.h"
#include "mesh/MeshSides.h"

#include "json/Json.h"
#include "mesh/MeshData.h"
#include "mesh/MeshOps.h"
#include "mesh/anim/ClipEdit.h"
#include "mesh/anim/Keys.h"
#include "mesh/anim/Solve.h"
#include "mesh/controls/Controls.h"
#include "mesh/retarget/Conform.h"

#include <algorithm>
#include <array>
#include <cctype>
#include <cmath>
#include <cstdio>
#include <unordered_map>

namespace magerie::mesh {

int32_t Rig::IndexOfJoint(uint32_t id) const {
    if (id == 0) return -1;
    for (size_t i = 0; i < joints.size(); ++i) if (joints[i].id == id) return static_cast<int32_t>(i);
    return -1;
}

void Rig::AssignMissingIds() {
    for (const Joint& j : joints) nextJointId = std::max(nextJointId, j.id + 1);
    for (Joint& j : joints) if (j.id == 0) j.id = nextJointId++;
}

void Rig::PrunePose() {
    pose.erase(std::remove_if(pose.begin(), pose.end(), [&](const JointPose& p) { return IndexOfJoint(p.joint) == -1; }), pose.end());
    hold.erase(std::remove_if(hold.begin(), hold.end(), [&](const HeldJoint& h) { return IndexOfJoint(h.joint) == -1; }), hold.end());
}

namespace {

// A side marker: the letter or word, and whether it was a suffix.
struct SideMark {
    Side side = Side::Centre;
    size_t at = 0, length = 0;  // the marker's span in the name, separator included
};

bool IsSep(char c) { return c == '.' || c == '_' || c == '-'; }

SideMark FindSide(const std::string& n) {
    SideMark m;
    const auto word = [&](const std::string& w, Side side, bool suffix) {
        const size_t L = w.size();
        if (n.size() <= L + 1) return false;
        if (suffix) {
            const size_t at = n.size() - L;
            if (!IsSep(n[at - 1])) return false;
            for (size_t i = 0; i < L; ++i) if (std::tolower(static_cast<unsigned char>(n[at + i])) != std::tolower(static_cast<unsigned char>(w[i]))) return false;
            m = {side, at - 1, L + 1};
            return true;
        }
        if (!IsSep(n[L])) return false;
        for (size_t i = 0; i < L; ++i) if (std::tolower(static_cast<unsigned char>(n[i])) != std::tolower(static_cast<unsigned char>(w[i]))) return false;
        m = {side, 0, L + 1};
        return true;
    };
    for (bool suffix : {true, false}) {
        if (word("left", Side::Left, suffix) || word("right", Side::Right, suffix) || word("l", Side::Left, suffix) || word("r", Side::Right, suffix)) return m;
    }
    return SideMark{};
}

std::string Num(double v) {
    char buf[32];
    std::snprintf(buf, sizeof(buf), "%.9g", v);
    return buf;
}

bool Numbers(const json::Value* v, size_t n, double* out) {
    if (!v || !v->IsArray() || v->AsArray().size() != n) return false;
    for (size_t i = 0; i < n; ++i) {
        const json::Value& c = v->AsArray()[i];
        if (!c.IsNumber() || !std::isfinite(c.AsNumber())) return false;
        out[i] = c.AsNumber();
    }
    return true;
}

// One id named by `key`: a positive whole number.
bool OneId(const json::Value& op, const char* key, uint32_t& id) {
    const json::Value* v = op.Find(key);
    if (!v || !v->IsNumber()) return false;
    const double d = v->AsNumber();
    if (!(d >= 1) || d > 4294967295.0 || std::floor(d) != d) return false;
    id = static_cast<uint32_t>(d);
    return true;
}

std::shared_ptr<Rig> EditableRig(const MeshData& mesh) {
    const Rig* old = mesh.GetRig();
    return old ? std::make_shared<Rig>(*old) : std::make_shared<Rig>();
}

// Parents before children, the list's order kept otherwise; parent indices
// rewritten. False when the parents loop.
bool PutParentsFirst(Rig& rig) {
    const size_t n = rig.joints.size();
    std::vector<int32_t> newIndex(n, -1);
    std::vector<Joint> ordered;
    ordered.reserve(n);
    for (size_t pass = 0; ordered.size() < n; ++pass) {
        if (pass > n) return false;
        for (size_t i = 0; i < n; ++i) {
            if (newIndex[i] != -1) continue;
            const int32_t p = rig.joints[i].parent;
            if (p != -1 && newIndex[static_cast<size_t>(p)] == -1) continue;
            newIndex[i] = static_cast<int32_t>(ordered.size());
            ordered.push_back(rig.joints[i]);
            ordered.back().parent = p == -1 ? -1 : newIndex[static_cast<size_t>(p)];
        }
    }
    rig.joints = std::move(ordered);
    return true;
}

void Install(const MeshData& mesh, std::shared_ptr<Rig> rig, const std::string& label, OpOutcome& out) {
    const Rig* old = mesh.GetRig();
    std::shared_ptr<MeshData> m = old ? WithRemappedRig(mesh, std::move(rig), *old) : std::make_shared<MeshData>(mesh);
    if (!old) {
        const bool any = !rig->joints.empty();
        m->SetRig(any ? std::shared_ptr<const Rig>(std::move(rig)) : nullptr);
    }
    m->SetOrigin(MeshOrigin{MeshOrigin::Kind::Edited, {}, {}});
    out.edit = true;
    out.geometry = true;
    out.label = label;
    out.replacement = std::move(m);
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
}

std::string IdList(const std::vector<uint32_t>& ids) {
    std::string s = "\"joints\":[";
    for (size_t i = 0; i < ids.size(); ++i) s += (i ? "," : "") + std::to_string(ids[i]);
    return s + "]";
}

// The joint's twin across X: by name, else none.
int32_t TwinOf(const Rig& rig, int32_t joint) {
    const std::string twin = TwinName(rig.joints[static_cast<size_t>(joint)].name);
    return twin.empty() ? -1 : rig.JointIndex(twin);
}

bool RunAddJoint(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    double at[3];
    if (!Numbers(op.Find("at"), 3, at)) {
        error = "addJoint: at is [x, y, z], the joint's rest place";
        return false;
    }
    auto rig = EditableRig(mesh);
    rig->AssignMissingIds();
    int32_t parent = -1;
    if (const json::Value* p = op.Find("parent"); p && !p->IsNull()) {
        uint32_t id = 0;
        if (!OneId(op, "parent", id) || (parent = rig->IndexOfJoint(id)) == -1) {
            error = "addJoint: parent is the id of a joint of this skeleton";
            return false;
        }
    }
    const bool mirror = op.BoolOr("mirror", false) && std::fabs(at[0]) > 1e-5;
    std::string name = op.StringOr("name", "");
    if (name.empty()) name = "joint" + std::to_string(rig->nextJointId);
    if (mirror && SideOf(name) == Side::Centre) name = WithSide(name, at[0] > 0 ? Side::Left : Side::Right);
    if (!IsJointName(name)) {
        error = "addJoint: a name is 1 to 64 printable characters, no \" or \\";
        return false;
    }
    const std::string twinName = mirror ? TwinName(name) : std::string();
    for (const std::string& n : {name, twinName}) {
        if (!n.empty() && rig->JointIndex(n) != -1) {
            error = "addJoint: there is a joint named " + n + " already";
            return false;
        }
    }
    if (rig->joints.size() + (mirror ? 2 : 1) > 4096) {
        error = "addJoint: more than 4096 joints";
        return false;
    }
    std::vector<uint32_t> made;
    Joint j;
    j.id = rig->nextJointId++;
    j.name = name;
    j.parent = parent;
    for (int k = 0; k < 3; ++k) j.at[k] = static_cast<float>(at[k]);
    rig->joints.push_back(j);
    made.push_back(j.id);
    if (mirror) {
        const int32_t parentTwin = parent == -1 ? -1 : TwinOf(*rig, parent);
        Joint t = j;
        t.id = rig->nextJointId++;
        t.name = twinName;
        t.parent = parentTwin != -1 ? parentTwin : parent;
        t.at[0] = -t.at[0];
        rig->joints.push_back(t);
        made.push_back(t.id);
    }
    out.factsJson = IdList(made);
    Install(mesh, rig, mirror ? "Add joints " + name + " and " + twinName : "Add joint " + name, out);
    return true;
}

bool RunMoveJoints(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    const Rig* old = mesh.GetRig();
    std::vector<uint32_t> ids;
    bool present = false;
    if (!OpIds(op, "joints", ids, present) || ids.empty() || !old) {
        error = "moveJoints: joints is an array of joint ids";
        return false;
    }
    auto rig = EditableRig(mesh);
    double by[3] = {0, 0, 0}, to[3];
    const bool hasTo = Numbers(op.Find("to"), 3, to);
    if (hasTo && ids.size() != 1) {
        error = "moveJoints: to is for one joint; give by for several";
        return false;
    }
    if (!hasTo && !Numbers(op.Find("by"), 3, by)) {
        error = "moveJoints: give by: [x, y, z] (or to: [x, y, z] for one joint)";
        return false;
    }
    const std::string children = op.StringOr("children", "follow");
    if (children != "follow" && children != "stay") {
        error = "moveJoints: children is \"follow\" or \"stay\"";
        return false;
    }
    const size_t n = rig->joints.size();
    std::vector<int> own(n, 0);  // 1: moved by `by`, 2: by the mirrored move
    for (uint32_t id : ids) {
        const int32_t i = rig->IndexOfJoint(id);
        if (i == -1) {
            error = "moveJoints: no joint " + std::to_string(id);
            return false;
        }
        own[static_cast<size_t>(i)] = 1;
        if (hasTo) for (int k = 0; k < 3; ++k) by[k] = to[k] - rig->joints[static_cast<size_t>(i)].at[k];
    }
    if (op.BoolOr("mirror", false)) {
        for (size_t i = 0; i < n; ++i) {
            if (own[i] != 1) continue;
            const int32_t t = TwinOf(*rig, static_cast<int32_t>(i));
            if (t != -1 && own[static_cast<size_t>(t)] == 0) own[static_cast<size_t>(t)] = 2;
        }
    }
    // Parents come first, so a child reads its parent's move already set.
    std::vector<int> moved(n, 0);
    for (size_t i = 0; i < n; ++i) {
        const int32_t p = rig->joints[i].parent;
        moved[i] = own[i] ? own[i] : (children == "follow" && p != -1 ? moved[static_cast<size_t>(p)] : 0);
        if (!moved[i]) continue;
        const double sx = moved[i] == 2 ? -1 : 1;
        rig->joints[i].at[0] += static_cast<float>(by[0] * sx);
        rig->joints[i].at[1] += static_cast<float>(by[1]);
        rig->joints[i].at[2] += static_cast<float>(by[2]);
    }
    const size_t count = static_cast<size_t>(std::count_if(own.begin(), own.end(), [](int v) { return v != 0; }));
    Install(mesh, rig, count == 1 ? "Move joint " + rig->joints[static_cast<size_t>(rig->IndexOfJoint(ids[0]))].name : "Move " + std::to_string(count) + " joints", out);
    return true;
}

bool RunRenameJoint(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    uint32_t id = 0;
    const Rig* old = mesh.GetRig();
    const int32_t i = old && OneId(op, "joint", id) ? old->IndexOfJoint(id) : -1;
    if (i == -1) {
        error = "renameJoint: joint is the id of a joint of this skeleton";
        return false;
    }
    const std::string name = op.StringOr("name", "");
    if (!IsJointName(name)) {
        error = "renameJoint: a name is 1 to 64 printable characters, no \" or \\";
        return false;
    }
    auto rig = EditableRig(mesh);
    const std::string was = rig->joints[static_cast<size_t>(i)].name;
    if (name == was) {
        error = "renameJoint: the joint is named " + name + " already";
        return false;
    }
    if (rig->JointIndex(name) != -1) {
        error = "renameJoint: there is a joint named " + name + " already";
        return false;
    }
    // A pair stays a pair: the twin takes the new name's other side.
    const int32_t twin = TwinOf(*rig, i);
    rig->joints[static_cast<size_t>(i)].name = name;
    std::string label = "Rename joint " + was + " to " + name;
    if (twin != -1 && SideOf(name) != Side::Centre) {
        const std::string twinName = TwinName(name);
        if (rig->JointIndex(twinName) == -1) {
            rig->joints[static_cast<size_t>(twin)].name = twinName;
            label += " and its twin";
        }
    }
    Install(mesh, rig, label, out);
    return true;
}

// How a joint may turn (MeshRig.h JointMotion): a hinge about one axis or
// a ball, each within its degrees. The kept pose's turn of the joint is held
// in the new motion in the same step, so undo brings both back.
bool RunJointMotion(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    uint32_t id = 0;
    const Rig* old = mesh.GetRig();
    const int32_t i = old && OneId(op, "joint", id) ? old->IndexOfJoint(id) : -1;
    if (i == -1) {
        error = "jointMotion: joint is the id of a joint of this skeleton";
        return false;
    }
    const std::string kind = op.StringOr("motion", "");
    if (kind != "ball" && kind != "hinge") {
        error = "jointMotion: motion is \"ball\" or \"hinge\"";
        return false;
    }
    JointMotion m;
    const bool hinge = kind == "hinge";
    m.kind = hinge ? MotionKind::Hinge : MotionKind::Ball;
    if (hinge) {
        const std::string axis = op.StringOr("axis", "x");
        if (axis != "x" && axis != "y" && axis != "z") {
            error = "jointMotion: axis is \"x\", \"y\" or \"z\"";
            return false;
        }
        m.axis = static_cast<uint8_t>(axis[0] - 'x');
    }
    // A hinge's limits are one number each, on its axis; a ball's three.
    const auto limit = [&](const char* key, float* to) {
        const json::Value* v = op.Find(key);
        if (!v) return true;
        double d[3];
        if (hinge) {
            if (!v->IsNumber() || !std::isfinite(v->AsNumber())) return false;
            d[0] = v->AsNumber();
            if (d[0] < -180 || d[0] > 180) return false;
            to[m.axis] = static_cast<float>(d[0]);
            return true;
        }
        if (!Numbers(v, 3, d)) return false;
        for (size_t k = 0; k < 3; ++k) {
            if (d[k] < -180 || d[k] > 180) return false;
            to[k] = static_cast<float>(d[k]);
        }
        return true;
    };
    if (!limit("min", m.min) || !limit("max", m.max)) {
        error = hinge ? "jointMotion: a hinge's min and max are degrees from -180 to 180" : "jointMotion: a ball's min and max are [x, y, z] in degrees from -180 to 180";
        return false;
    }
    for (size_t k = 0; k < 3; ++k) {
        if (m.min[k] > m.max[k]) {
            error = "jointMotion: min is past max";
            return false;
        }
    }
    auto rig = EditableRig(mesh);
    Joint& joint = rig->joints[static_cast<size_t>(i)];
    const JointMotion& was = joint.motion;
    if (was.kind == m.kind && (!hinge || was.axis == m.axis) && std::equal(m.min, m.min + 3, was.min) && std::equal(m.max, m.max + 3, was.max)) {
        error = "jointMotion: " + joint.name + " moves so already";
        return false;
    }
    joint.motion = m;
    anim::JointLimits limits;
    if (anim::LimitsOf(joint, limits)) {
        for (JointPose& p : rig->pose) {
            if (p.joint != joint.id) continue;
            const anim::Quat held = anim::Held(joint, limits, {p.turn[0], p.turn[1], p.turn[2], p.turn[3]});
            const double sign = held[3] < 0 ? -1.0 : 1.0;
            for (size_t k = 0; k < 4; ++k) p.turn[k] = static_cast<float>(held[k] * sign);
        }
    }
    Install(mesh, rig, (hinge ? "Hinge " : "Ball joint ") + joint.name, out);
    return true;
}

bool RunParentJoint(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    uint32_t id = 0;
    const Rig* old = mesh.GetRig();
    const int32_t i = old && OneId(op, "joint", id) ? old->IndexOfJoint(id) : -1;
    if (i == -1) {
        error = "parentJoint: joint is the id of a joint of this skeleton";
        return false;
    }
    auto rig = EditableRig(mesh);
    int32_t parent = -1;
    if (const json::Value* p = op.Find("parent"); !p || !p->IsNull()) {
        uint32_t pid = 0;
        if (!OneId(op, "parent", pid) || (parent = rig->IndexOfJoint(pid)) == -1) {
            error = "parentJoint: parent is the id of a joint of this skeleton, or null for none";
            return false;
        }
    }
    for (int32_t a = parent; a != -1; a = rig->joints[static_cast<size_t>(a)].parent) {
        if (a == i) {
            error = "parentJoint: a joint cannot hang under itself or a joint below it";
            return false;
        }
    }
    rig->joints[static_cast<size_t>(i)].parent = parent;
    if (!PutParentsFirst(*rig)) {
        error = "parentJoint: the parents would loop";
        return false;
    }
    const std::string name = rig->joints[static_cast<size_t>(rig->IndexOfJoint(id))].name;
    Install(mesh, rig, parent == -1 ? "Unparent joint " + name : "Parent joint " + name + " to " + old->joints[static_cast<size_t>(old->IndexOfJoint(rig->joints[static_cast<size_t>(rig->joints[static_cast<size_t>(rig->IndexOfJoint(id))].parent)].id))].name, out);
    return true;
}

bool RunRemoveJoints(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    const Rig* old = mesh.GetRig();
    std::vector<uint32_t> ids;
    bool present = false;
    if (!OpIds(op, "joints", ids, present) || ids.empty() || !old) {
        error = "removeJoints: joints is an array of joint ids";
        return false;
    }
    const size_t n = old->joints.size();
    std::vector<bool> gone(n, false);
    for (uint32_t id : ids) {
        const int32_t i = old->IndexOfJoint(id);
        if (i == -1) {
            error = "removeJoints: no joint " + std::to_string(id);
            return false;
        }
        gone[static_cast<size_t>(i)] = true;
    }
    // mirror: each one's twin by name goes too (an Edit's Mirror).
    if (op.BoolOr("mirror", false)) {
        for (size_t i = 0; i < n; ++i) {
            if (!gone[i]) continue;
            const std::string twin = TwinName(old->joints[i].name);
            const int32_t t = twin.empty() ? -1 : old->JointIndex(twin);
            if (t != -1 && !gone[static_cast<size_t>(t)]) {
                gone[static_cast<size_t>(t)] = true;
                ids.push_back(old->joints[static_cast<size_t>(t)].id);
            }
        }
    }
    auto rig = std::make_shared<Rig>(*old);
    rig->joints.clear();
    std::vector<int32_t> newIndex(n, -1);
    for (size_t i = 0; i < n; ++i) {
        if (gone[i]) continue;
        Joint j = old->joints[i];
        int32_t p = j.parent;
        while (p != -1 && gone[static_cast<size_t>(p)]) p = old->joints[static_cast<size_t>(p)].parent;
        j.parent = p == -1 ? -1 : newIndex[static_cast<size_t>(p)];
        newIndex[i] = static_cast<int32_t>(rig->joints.size());
        rig->joints.push_back(std::move(j));
    }
    Install(mesh, rig, ids.size() == 1 ? "Delete joint " + old->joints[static_cast<size_t>(old->IndexOfJoint(ids[0]))].name : "Delete " + std::to_string(ids.size()) + " joints", out);
    return true;
}

// A skeleton from a template (assets/skeleton-templates/*.json, or any the
// caller gives): joints with places as fractions of the height, feet at 0,
// facing +Z. The template is data; nothing here knows a body plan. With
// `mirror` (default true) each left joint gets its right twin, its parent's
// twin as its parent, after the joints the template lists.
bool RunTemplate(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    const Rig* old = mesh.GetRig();
    if (old && !old->joints.empty() && !op.BoolOr("replace", false)) {
        error = "skeletonTemplate: this skeleton has " + std::to_string(old->joints.size()) + " joints already; give replace: true to put the template in their place";
        return false;
    }
    const json::Value* list = op.Find("joints");
    if (!list || !list->IsArray() || list->AsArray().empty() || list->AsArray().size() > 4096) {
        error = "skeletonTemplate: joints is a list of { name, parent?, at: [x, y, z] }, places as fractions of the height";
        return false;
    }
    double box[6];
    const bool fit = Numbers(op.Find("box"), 6, box);
    if (fit && !(box[4] - box[1] > 1e-4)) {
        error = "skeletonTemplate: box is [x0, y0, z0, x1, y1, z1] with some height";
        return false;
    }
    const double height = fit ? box[4] - box[1] : op.NumberOr("height", 1.8);
    if (!std::isfinite(height) || height <= 0 || height > 1e5) {
        error = "skeletonTemplate: height is metres, above 0 (default 1.8)";
        return false;
    }
    const double cx = fit ? (box[0] + box[3]) / 2 : 0, cz = fit ? (box[2] + box[5]) / 2 : 0, y0 = fit ? box[1] : 0;
    auto rig = std::make_shared<Rig>();
    if (old) {
        rig->nextJointId = old->nextJointId;
        rig->controls = old->controls;
        rig->settings = old->settings;
    }
    // The template itself, embedded so a board keeps it without the file.
    if (const json::Value* s = op.Find("settings")) {
        if (!s->IsString()) {
            error = "skeletonTemplate: settings is a text";
            return false;
        }
        rig->settings = s->AsString();
    }
    std::vector<uint32_t> made;
    const auto add = [&](const std::string& name, const std::string& parent, const double* at, double sx) -> bool {
        if (!IsJointName(name) || rig->JointIndex(name) != -1) {
            error = "skeletonTemplate: joint " + name + " is badly named or named twice";
            return false;
        }
        Joint j;
        j.id = rig->nextJointId++;
        j.name = name;
        j.parent = parent.empty() ? -1 : rig->JointIndex(parent);
        if (!parent.empty() && j.parent == -1) {
            error = "skeletonTemplate: joint " + name + "'s parent " + parent + " is not listed before it";
            return false;
        }
        j.at[0] = static_cast<float>(cx + at[0] * sx * height);
        j.at[1] = static_cast<float>(y0 + at[1] * height);
        j.at[2] = static_cast<float>(cz + at[2] * height);
        rig->joints.push_back(j);
        made.push_back(j.id);
        return true;
    };
    struct Entry { std::string name, parent; double at[3]; };
    std::vector<Entry> entries;
    for (const json::Value& v : list->AsArray()) {
        Entry e;
        if (!v.IsObject() || !Numbers(v.Find("at"), 3, e.at)) {
            error = "skeletonTemplate: each joint is { name, parent?, at: [x, y, z] }";
            return false;
        }
        e.name = v.StringOr("name", "");
        e.parent = v.StringOr("parent", "");
        if (!add(e.name, e.parent, e.at, 1)) return false;
        entries.push_back(std::move(e));
    }
    if (op.BoolOr("mirror", true)) {
        for (const Entry& e : entries) {
            if (SideOf(e.name) != Side::Left) continue;
            const std::string twinParent = e.parent.empty() || SideOf(e.parent) != Side::Left ? e.parent : TwinName(e.parent);
            if (!add(TwinName(e.name), twinParent, e.at, -1)) return false;
        }
    }
    // The template's frames and turn orders, when it gives them (per joint
    // `aim`, `up`, `orient`, `rotateOrder`; retarget/Conform.h).
    std::vector<std::array<double, 3>> places;
    for (const Joint& j : rig->joints) places.push_back({j.at[0], j.at[1], j.at[2]});
    std::vector<std::array<double, 4>> frames;
    std::vector<uint8_t> orders;
    std::vector<std::pair<int32_t, double>> twists;
    if (!TemplateFrames(op, op.BoolOr("mirror", true), places, frames, orders, error, &twists)) {
        error = "skeletonTemplate: " + error;
        return false;
    }
    for (size_t j = 0; j < rig->joints.size(); ++j) {
        for (size_t k = 0; k < 4 && !frames.empty(); ++k) rig->joints[j].orient[k] = static_cast<float>(frames[j][k]);
        rig->joints[j].rotateOrder = static_cast<RotateOrder>(orders[j]);
        if (twists[j].first >= 0) {
            rig->joints[j].twistFrom = rig->joints[static_cast<size_t>(twists[j].first)].id;
            rig->joints[j].twistShare = static_cast<float>(twists[j].second);
        }
    }
    // The template's controls, made on its joints in the same step.
    if (const json::Value* spec = op.Find("controls")) {
        std::vector<controls::Control> list;
        if (!controls::FromSpec(*rig, *spec, list, error)) {
            error = "skeletonTemplate: " + error;
            return false;
        }
        rig->controls = controls::StoredText(std::move(list));
    }
    out.factsJson = IdList(made);
    const std::string name = op.StringOr("name", "");
    Install(mesh, rig, name.empty() ? "Add a skeleton of " + std::to_string(made.size()) + " joints" : "Add a " + name + " skeleton", out);
    return true;
}

bool RunControls(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    const Rig* old = mesh.GetRig();
    if (!old || old->joints.empty()) {
        error = "controls: this skeleton has no joints yet";
        return false;
    }
    const json::Value* c = op.Find("controls");
    const json::Value* s = op.Find("settings");
    const json::Value* spec = op.Find("template");
    const json::Value* fk = op.Find("fk");
    if ((c && !c->IsString()) || (s && !s->IsString()) || (fk && !(fk->IsString() && fk->AsString() == "all")) || (!c && !s && !spec && !fk) ||
        (c ? 1 : 0) + (spec ? 1 : 0) + (fk ? 1 : 0) > 1) {
        error = "controls: give controls (a text), template (a template's controls) or fk: \"all\", and settings (a text) if you like";
        return false;
    }
    auto rig = EditableRig(mesh);
    std::string label = "Edit the rig controls";
    if (c) rig->controls = c->AsString();
    if (spec || fk) {
        std::vector<controls::Control> made;
        if (spec && !controls::FromSpec(*rig, *spec, made, error)) return false;
        if (fk) made = controls::AllFk(*rig);
        rig->controls = controls::StoredText(std::move(made));
        label = "Add the rig controls";
    }
    if (s) rig->settings = s->AsString();
    Install(mesh, rig, label, out);
    return true;
}

} // namespace

// One side rule (MeshSides.h, shared with mirror and symmetrize): a name
// has a side when MirrorName changes it, the side its first changed letter
// names (Left and Right begin with theirs).
Side SideOf(const std::string& name) {
    const std::string other = MirrorName(name);
    if (other == name) return Side::Centre;
    size_t i = 0;
    while (i < name.size() && name[i] == other[i]) ++i;
    return i < name.size() && (name[i] == 'L' || name[i] == 'l') ? Side::Left : Side::Right;
}

std::string TwinName(const std::string& name) {
    const std::string other = MirrorName(name);
    return other == name ? std::string() : other;
}

std::string WithSide(const std::string& name, Side side) {
    const SideMark m = FindSide(name);
    std::string base = m.side == Side::Centre ? name : name.substr(0, m.at) + name.substr(m.at + m.length);
    if (side == Side::Centre) return base;
    return base + (side == Side::Left ? ".L" : ".R");
}

std::shared_ptr<MeshData> WithRemappedRig(const MeshData& mesh, std::shared_ptr<Rig> rig, const Rig& old) {
    rig->AssignMissingIds();
    // Each old joint's index in the new rig: its own, else its nearest
    // ancestor's still there, else none.
    const size_t n = old.joints.size();
    std::vector<int32_t> own(n, -1), heir(n, -1);
    for (size_t i = 0; i < n; ++i) {
        own[i] = rig->IndexOfJoint(old.joints[i].id);
        heir[i] = own[i];
        for (int32_t p = old.joints[i].parent; heir[i] == -1 && p != -1; p = old.joints[static_cast<size_t>(p)].parent) heir[i] = rig->IndexOfJoint(old.joints[static_cast<size_t>(p)].id);
    }
    bool same = rig->joints.size() == n;
    for (size_t i = 0; same && i < n; ++i) same = own[i] == static_cast<int32_t>(i);
    auto m = std::make_shared<MeshData>(mesh);
    if (!same && mesh.HasWeights()) {
        const auto& weights = mesh.Weights();
        for (size_t v = 0; v < weights.size(); ++v) {
            std::vector<std::pair<uint16_t, double>> pairs;
            for (int k = 0; k < 4; ++k) {
                const VertexWeights& w = weights[v];
                if (!(w.weight[k] > 0) || w.joint[k] >= n) continue;
                const int32_t to = heir[w.joint[k]];
                if (to != -1) pairs.emplace_back(static_cast<uint16_t>(to), w.weight[k]);
            }
            m->SetWeights(static_cast<int32_t>(v), NormalisedWeights(std::move(pairs)));
        }
    }
    if (!same) {
        const auto remapped = [&](const Clip& from) {
            auto clip = std::make_shared<Clip>(from);
            for (std::vector<Track>* tracks : {&clip->rotations, &clip->translations}) {
                std::vector<Track> kept;
                for (Track& t : *tracks) {
                    if (t.joint < 0 || static_cast<size_t>(t.joint) >= n || own[static_cast<size_t>(t.joint)] == -1) continue;
                    t.joint = own[static_cast<size_t>(t.joint)];
                    kept.push_back(std::move(t));
                }
                std::sort(kept.begin(), kept.end(), [](const Track& a, const Track& b) { return a.joint < b.joint; });
                *tracks = std::move(kept);
            }
            return clip;
        };
        for (auto& clipPtr : rig->clips) {
            auto clip = remapped(*clipPtr);
            // An edited clip's source moves to the new joints too; its bake
            // is made again below (anim/ClipEdit.h ReapplyEdits).
            if (clipPtr->source) clip->source = remapped(*clipPtr->source);
            clipPtr = std::move(clip);
        }
    }
    rig->PrunePose();
    // Keyed clips keep their keys by joint id; each bake is made again on
    // the new joints (anim/Keys.h).
    anim::RebakeKeyed(*rig);
    anim::ReapplyEdits(*rig);
    const bool any = !rig->joints.empty();
    m->SetRig(any ? std::shared_ptr<const Rig>(std::move(rig)) : nullptr);
    return m;
}

bool IsJointOp(const std::string& name) {
    return name == "addJoint" || name == "moveJoints" || name == "renameJoint" || name == "parentJoint" || name == "jointMotion" || name == "removeJoints" ||
           name == "skeletonTemplate" || name == "controls";
}

bool RunJointOp(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    const std::string name = op.StringOr("op", "");
    if (name == "addJoint") return RunAddJoint(op, mesh, out, error);
    if (name == "moveJoints") return RunMoveJoints(op, mesh, out, error);
    if (name == "renameJoint") return RunRenameJoint(op, mesh, out, error);
    if (name == "parentJoint") return RunParentJoint(op, mesh, out, error);
    if (name == "jointMotion") return RunJointMotion(op, mesh, out, error);
    if (name == "removeJoints") return RunRemoveJoints(op, mesh, out, error);
    if (name == "skeletonTemplate") return RunTemplate(op, mesh, out, error);
    return RunControls(op, mesh, out, error);
}

} // namespace magerie::mesh
