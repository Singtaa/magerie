#include "mesh/retarget/Conform.h"

#include "json/Json.h"
#include "mesh/MeshData.h"
#include "mesh/MeshOps.h"
#include "mesh/MeshRig.h"
#include "mesh/MeshSides.h"
#include "mesh/MeshSymmetry.h"
#include "mesh/retarget/Digits.h"
#include "mesh/retarget/MatchRest.h"
#include "mesh/retarget/Retarget.h"
#include "mesh/retarget/RetargetText.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <map>

namespace magerie::mesh {

namespace {

using retarget::MapEntry;
using retarget::Q4;
using retarget::SourceJoint;
using retarget::TemplateJoint;
using retarget::Turn;
using retarget::TurnOf;
using retarget::V3;
using retarget::text::IntList;
using retarget::text::Num;
using retarget::text::Quoted;
using retarget::text::RestOf;
using retarget::text::Vec3Of;
using retarget::text::WeightsOf;

int AxisOf(const std::string& s) {
    static const char* const kAxes[] = {"+X", "-X", "+Y", "-Y", "+Z", "-Z"};
    for (int i = 0; i < 6; ++i) if (s == kAxes[i]) return i;
    return -1;
}

int RotateOrderOf(const std::string& s) {
    static const char* const kOrders[] = {"XYZ", "YZX", "ZXY", "XZY", "YXZ", "ZYX"};
    for (int i = 0; i < 6; ++i) if (s == kOrders[i]) return i;
    return -1;
}

// A body joint's name with its side swapped by the one side rule
// (MeshSides.h): "hand.L" -> "hand.R", "LeftArm" -> "RightArm",
// "EXP_L1_Brow" -> "EXP_R1_Brow"; empty for a name with no side.
std::string SwapSide(const std::string& name) {
    return TwinName(name);
}

struct Template {
    std::string name;
    std::vector<std::string> names;
    std::vector<TemplateJoint> joints;
    uint8_t rotateOrder = 0;
    // A joint's own frame and turn order, when the file gives them; a right
    // twin's frame is its left's mirrored.
    std::vector<bool> hasOrient;
    std::vector<Q4> orient;
    std::vector<int> order;  // -1: the template's
    bool anyOrientData = false;
    // A twist joint's driver (-1: not one) and share; a joint's group
    // ("face", "twist" or empty), for the report.
    std::vector<int32_t> twistFrom;
    std::vector<double> twistShare;
    std::vector<std::string> group;
};

bool ReadTemplate(const json::Value* t, Template& out, std::string& error, bool mirror = true) {
    const json::Value* list = t && t->IsObject() ? t->Find("joints") : nullptr;
    if (!list || !list->IsArray() || list->AsArray().empty() || list->AsArray().size() > 2048) {
        error = "template: a skeleton template is { joints: [{ name, parent?, at }] }";
        return false;
    }
    out.name = t->StringOr("name", "");
    retarget::OrientRule base;
    if (const json::Value* o = t->FindObject("orient")) {
        out.anyOrientData = true;
        base.primary = AxisOf(o->StringOr("primary", "+Y"));
        base.secondary = AxisOf(o->StringOr("secondary", "+Z"));
        if (o->Find("up") && !Vec3Of(o->Find("up"), base.up)) base.primary = -1;
        if (base.primary < 0 || base.secondary < 0 || base.primary / 2 == base.secondary / 2) {
            error = "template orient is { primary, secondary: two different axes of +X -X +Y -Y +Z -Z, up?: [x, y, z] }";
            return false;
        }
    }
    const int order = RotateOrderOf(t->StringOr("rotateOrder", "XYZ"));
    if (order < 0) {
        error = "template rotateOrder is one of XYZ YZX ZXY XZY YXZ ZYX";
        return false;
    }
    out.rotateOrder = static_cast<uint8_t>(order);
    struct Listed {
        std::string name, parent, aimName, twistName, group;
        double twistShare = 0.5;
        bool aimNone = false, hasAimDir = false, hasUp = false, hasOrient = false;
        V3 aimDir{}, up{}, at{};
        Q4 orient{0, 0, 0, 1};
        int order = -1;
    };
    std::vector<Listed> listed;
    const auto index = [&](const std::string& n) -> int32_t {
        for (size_t i = 0; i < out.names.size(); ++i) if (out.names[i] == n) return static_cast<int32_t>(i);
        return -1;
    };
    const auto add = [&](const Listed& l, const std::string& name, const std::string& parent, int side) -> bool {
        if (!IsLayerName(name) || index(name) != -1) {
            error = "template joint " + name + " is badly named or named twice";
            return false;
        }
        TemplateJoint j;
        j.parent = parent.empty() ? -1 : index(parent);
        if (!parent.empty() && j.parent == -1) {
            error = "template joint " + name + "'s parent " + parent + " is not listed before it";
            return false;
        }
        j.at = l.at;
        if (side < 0) j.at[0] = -j.at[0];
        j.side = side;
        j.orient = base;
        if (l.hasUp) j.orient.up = l.up;
        j.orient.hasAimDir = l.hasAimDir;
        j.orient.aimDir = l.aimDir;
        out.names.push_back(name);
        out.joints.push_back(j);
        out.hasOrient.push_back(l.hasOrient);
        out.orient.push_back(side < 0 ? retarget::MirrorX(l.orient) : l.orient);
        out.order.push_back(l.order);
        out.twistFrom.push_back(-1);
        out.twistShare.push_back(l.twistShare);
        out.group.push_back(!l.twistName.empty() ? "twist" : l.group);
        out.joints.back().twist = !l.twistName.empty();
        return true;
    };
    for (const json::Value& v : list->AsArray()) {
        Listed l;
        if (!v.IsObject() || !Vec3Of(v.Find("at"), l.at)) {
            error = "template: each joint is { name, parent?, at: [x, y, z] }";
            return false;
        }
        l.name = v.StringOr("name", "");
        l.parent = v.StringOr("parent", "");
        if (const json::Value* aim = v.Find("aim")) {
            if (aim->IsString()) l.aimName = aim->AsString();
            else if (aim->IsNull()) l.aimNone = true;
            else if (!(l.hasAimDir = Vec3Of(aim, l.aimDir))) {
                error = "template joint " + l.name + "'s aim is a joint's name, a direction [x, y, z] or null";
                return false;
            }
        }
        if (v.Find("up") && !(l.hasUp = Vec3Of(v.Find("up"), l.up))) {
            error = "template joint " + l.name + "'s up is a direction [x, y, z]";
            return false;
        }
        if (const json::Value* o = v.Find("orient")) {
            const auto& c = o->IsArray() ? o->AsArray() : std::vector<json::Value>{};
            double q2 = 0;
            for (size_t k = 0; k < c.size() && k < 4; ++k) {
                l.orient[k] = c[k].IsNumber() ? c[k].AsNumber() : NAN;
                q2 += l.orient[k] * l.orient[k];
            }
            if (c.size() != 4 || !(std::fabs(q2 - 1) < 1e-3)) {
                error = "template joint " + l.name + "'s orient is a unit quaternion [x, y, z, w]";
                return false;
            }
            l.hasOrient = true;
        }
        if (v.Find("rotateOrder") && (l.order = RotateOrderOf(v.StringOr("rotateOrder", ""))) < 0) {
            error = "template joint " + l.name + "'s rotateOrder is one of XYZ YZX ZXY XZY YXZ ZYX";
            return false;
        }
        if (const json::Value* twist = v.Find("twist")) {
            l.twistName = twist->IsObject() ? twist->StringOr("from", "") : "";
            l.twistShare = twist->IsObject() ? twist->NumberOr("share", 0.5) : NAN;
            if (l.twistName.empty() || !std::isfinite(l.twistShare) || std::fabs(l.twistShare) > 4 || l.parent.empty()) {
                error = "template joint " + l.name + "'s twist is { from: a joint, share: -4..4 }, on a joint with a parent";
                return false;
            }
        }
        l.group = v.StringOr("group", "");
        out.anyOrientData = out.anyOrientData || v.Find("aim") || l.hasUp || l.hasOrient;
        const int side = SideOf(l.name) == Side::Left ? 1 : SideOf(l.name) == Side::Right ? -1 : 0;
        if (!add(l, l.name, l.parent, side)) return false;
        listed.push_back(std::move(l));
    }
    // Each left joint's right twin, as the skeletonTemplate op makes them.
    const size_t written = listed.size();
    for (size_t i = 0; i < written; ++i) {
        const Listed& l = listed[i];
        if (!mirror || SideOf(l.name) != Side::Left) continue;
        const std::string parent = l.parent.empty() || SideOf(l.parent) != Side::Left ? l.parent : TwinName(l.parent);
        if (!add(l, TwinName(l.name), parent, -1)) return false;
        out.joints[i].twin = static_cast<int32_t>(out.joints.size() - 1);
        out.joints.back().twin = static_cast<int32_t>(i);
        listed.push_back(l);
        listed.back().name = TwinName(l.name);
        if (!l.aimName.empty() && SideOf(l.aimName) == Side::Left) listed.back().aimName = TwinName(l.aimName);
        if (!l.twistName.empty() && SideOf(l.twistName) == Side::Left) listed.back().twistName = TwinName(l.twistName);
    }
    for (size_t j = 0; j < out.joints.size(); ++j) {
        if (listed[j].twistName.empty()) continue;
        out.twistFrom[j] = index(listed[j].twistName);
        if (out.twistFrom[j] < 0 || out.twistFrom[j] == static_cast<int32_t>(j)) {
            error = "template joint " + listed[j].name + " twists from " + listed[j].twistName + ", which the template does not list";
            return false;
        }
    }
    // Aims: a named joint, else the first child listed; none for a leaf.
    for (size_t j = 0; j < out.joints.size(); ++j) {
        const Listed& l = listed[j];
        retarget::OrientRule& rule = out.joints[j].orient;
        if (l.aimNone || l.hasAimDir) continue;
        if (!l.aimName.empty()) {
            rule.aimJoint = index(l.aimName);
            if (rule.aimJoint < 0) {
                error = "template joint " + l.name + " aims at " + l.aimName + ", which the template does not list";
                return false;
            }
            continue;
        }
        for (size_t c = j + 1; c < out.joints.size(); ++c) {
            if (out.joints[c].parent == static_cast<int32_t>(j)) {
                rule.aimJoint = static_cast<int32_t>(c);
                break;
            }
        }
    }
    return true;
}

// The map's entries, one a template joint, against the body's joints.
bool ReadMap(const json::Value* m, const Template& tpl, const Rig& rig, std::vector<MapEntry>& out, std::vector<std::string>& missing,
             std::string& error) {
    const json::Value* joints = m && m->IsObject() ? m->FindObject("joints") : nullptr;
    if (!joints) {
        error = "conformSkeleton: map is { prefix?, joints: { template joint: body joint, .. } }";
        return false;
    }
    const std::string prefix = m->StringOr("prefix", "");
    const auto find = [&](const std::string& n) -> int32_t {
        const int32_t i = rig.JointIndex(prefix + n);
        return i != -1 || prefix.empty() ? i : rig.JointIndex(n);
    };
    for (const auto& [key, value] : joints->AsObject()) {
        bool known = false;
        for (const std::string& n : tpl.names) known = known || n == key;
        if (!known) {
            error = "conformSkeleton: the map names " + key + ", which the template does not list";
            return false;
        }
        (void)value;
    }
    out.assign(tpl.joints.size(), MapEntry{});
    // One entry read; `swap` swaps every body name's side (a right joint
    // taking its left twin's entry), and then a missing name is no entry.
    const auto read = [&](const std::string& key, const json::Value& v, bool swap, MapEntry& e) -> bool {
        // A centre name (a spine joint a collarbone hangs from) stays as it is.
        const auto name = [&](const std::string& n) {
            if (!swap) return n;
            const std::string twin = SwapSide(n);
            return twin.empty() ? n : twin;
        };
        const auto look = [&](const std::string& given, int32_t& at) -> bool {
            const std::string n = name(given);
            at = n.empty() ? -1 : find(n);
            // A name this body lacks leaves the joint to the proportions; a
            // map serves bodies with and without, say, eye joints.
            if (at == -1 && !swap && std::find(missing.begin(), missing.end(), given) == missing.end()) missing.push_back(given);
            return true;
        };
        if (v.IsNull()) return true;
        if (v.IsString()) {
            if (!look(v.AsString(), e.a)) return false;
            e.weightsFrom = e.a;
            return true;
        }
        if (!v.IsObject()) {
            error = "conformSkeleton: the map's " + key + " is a body joint's name, { at }, { between: [a, b], t? } or null";
            return false;
        }
        if (const json::Value* between = v.FindArray("between")) {
            if (between->AsArray().size() != 2 || !between->AsArray()[0].IsString() || !between->AsArray()[1].IsString()) {
                error = "conformSkeleton: the map's " + key + " between is two body joints' names";
                return false;
            }
            if (!look(between->AsArray()[0].AsString(), e.a) || !look(between->AsArray()[1].AsString(), e.b)) return false;
            e.t = v.NumberOr("t", 0.5);
            if (!std::isfinite(e.t)) e.t = 0.5;
            if (e.a == -1 || e.b == -1) e.a = e.b = -1;
            e.weightsFrom = e.t <= 0.5 ? e.a : e.b;
        } else if (const json::Value* at = v.Find("at"); at && at->IsString()) {
            if (!look(at->AsString(), e.a)) return false;
            e.weightsFrom = e.a;
        } else if (!v.Find("weights")) {
            error = "conformSkeleton: the map's " + key + " is { at: body joint }, { between: [a, b] } or { weights: body joint }";
            return false;
        }
        if (const json::Value* w = v.Find("weights")) {
            if (w->IsNull()) e.weightsFrom = -1;
            else if (w->IsString()) {
                if (!look(w->AsString(), e.weightsFrom)) return false;
            } else if (w->IsArray() && !w->AsArray().empty() &&
                       std::all_of(w->AsArray().begin(), w->AsArray().end(), [](const json::Value& n) { return n.IsString(); })) {
                // Several body joints' weight onto this one: the first leads
                // (a split's nearness, the heir), the rest are summed in.
                e.weightsFrom = -1;
                for (const json::Value& n : w->AsArray()) {
                    int32_t at = -1;
                    if (!look(n.AsString(), at)) return false;
                    if (at < 0) continue;
                    if (e.weightsFrom < 0) e.weightsFrom = at;
                    else if (at != e.weightsFrom) e.alsoWeights.push_back(at);
                }
            } else {
                error = "conformSkeleton: the map's " + key + " weights is a body joint's name, a list of them, or null";
                return false;
            }
        }
        return true;
    };
    for (size_t j = 0; j < tpl.joints.size(); ++j) {
        if (const json::Value* v = joints->Find(tpl.names[j])) {
            if (!read(tpl.names[j], *v, false, out[j])) return false;
        }
    }
    for (size_t j = 0; j < tpl.joints.size(); ++j) {
        const int32_t twin = tpl.joints[j].twin;
        if (tpl.joints[j].side >= 0 || twin < 0 || joints->Find(tpl.names[j])) continue;
        if (const json::Value* v = joints->Find(tpl.names[static_cast<size_t>(twin)])) {
            if (!read(tpl.names[j], *v, true, out[j])) return false;
        }
    }
    return true;
}

std::string NameList(const std::vector<int32_t>& idx, const std::vector<std::string>& names) {
    std::string s = "[";
    for (size_t i = 0; i < idx.size(); ++i) s += (i ? ",\"" : "\"") + names[static_cast<size_t>(idx[i])] + "\"";
    return s + "]";
}

// Each joint's frame at its place: the file's own where it gives one, else
// by the rules.
std::vector<Q4> FramesOf(const Template& tpl, const std::vector<V3>& places) {
    std::vector<Q4> frames = retarget::Orients(tpl.joints, places);
    for (size_t j = 0; j < frames.size(); ++j) if (tpl.hasOrient[j]) frames[j] = tpl.orient[j];
    return frames;
}

struct Carried {
    std::vector<std::shared_ptr<const Clip>> clips;
    uint32_t tracks = 0;               // tracks on the new joints
    // Body joints with motion and no one-to-one heir: composed into the new
    // joints their motion reaches (a joint below them stands on a body
    // joint), or lost (nothing below them does), translations among those
    // counted apart.
    std::vector<int32_t> composedFrom, lostFrom;
    uint32_t lostTranslations = 0;
};

// A point fixed to a body joint, posed: `world` the joint's matrix, `rest`
// its rest place, `at` the point at rest.
V3 Carry(const double* world, const float* rest, const V3& at) {
    const double x = at[0] - rest[0], y = at[1] - rest[1], z = at[2] - rest[2];
    return {world[0] * x + world[4] * y + world[8] * z + world[12], world[1] * x + world[5] * y + world[9] * z + world[13],
            world[2] * x + world[6] * y + world[10] * z + world[14]};
}

// The point at rest that rides new joint `j`'s anchor `a` in a clip: the
// joint's own place, or for one placed on the body (`placed`) the anchor's,
// since the body's clips carry that joint itself to where it belongs (a
// socket a file keeps at its origin, keyed into the hand).
V3 RidingPoint(const Rig& old, const Rig& made, size_t j, size_t a, const std::vector<bool>& placed) {
    if (j < placed.size() && placed[j]) return V3{old.joints[a].at[0], old.joints[a].at[1], old.joints[a].at[2]};
    const Joint& joint = made.joints[j];
    return V3{joint.at[0], joint.at[1], joint.at[2]};
}

// The body joint each new joint stands on: the one it is placed at (a
// `between`'s weights joint, else its first), -1 for one placed by the
// template's proportions.
std::vector<int32_t> AnchorsOf(const std::vector<MapEntry>& map, size_t nn) {
    std::vector<int32_t> anchor(nn, -1);
    for (size_t j = 0; j < nn && j < map.size(); ++j) {
        const MapEntry& e = map[j];
        if (e.a < 0) continue;
        anchor[j] = e.b < 0 || e.weightsFrom < 0 ? e.a : e.weightsFrom;
    }
    return anchor;
}

std::vector<bool> MovingJoints(const Rig& rig);

// A JSON value written back as text (numbers to the full double).
void WriteJson(const json::Value& v, std::string& out) {
    switch (v.type()) {
        case json::Type::Null: out += "null"; break;
        case json::Type::Bool: out += v.AsBool() ? "true" : "false"; break;
        case json::Type::Number: {
            char buf[32];
            std::snprintf(buf, sizeof buf, "%.17g", std::isfinite(v.AsNumber()) ? v.AsNumber() : 0.0);
            out += buf;
            break;
        }
        case json::Type::String: out += json::Quote(v.AsString()); break;
        case json::Type::Array:
            out += "[";
            for (size_t i = 0; i < v.AsArray().size(); ++i) {
                if (i) out += ",";
                WriteJson(v.AsArray()[i], out);
            }
            out += "]";
            break;
        case json::Type::Object:
            out += "{";
            for (size_t i = 0; i < v.AsObject().size(); ++i) {
                if (i) out += ",";
                out += json::Quote(v.AsObject()[i].first) + ":";
                WriteJson(v.AsObject()[i].second, out);
            }
            out += "}";
            break;
    }
}

// The op's template as the skeleton carries it: an `id` (its own, else its
// name) so Pose Check and ?poses&template= name it.
std::string TemplateJson(const json::Value& t) {
    std::string out;
    WriteJson(t, out);
    if (!t.Find("id")) {
        const std::string id = json::Quote(t.StringOr("name", "template"));
        out = out.size() > 2 ? "{\"id\":" + id + "," + out.substr(1) : "{\"id\":" + id + "}";
    }
    return out;
}

// The body's clips onto the new joints, by the world: at each frame a new
// joint that maps one to one (an entry placed at one body joint that no
// other entry is placed at alone) takes that joint's world turn, any other
// its parent's; and every new joint standing on a body joint goes where
// that joint carries it, so motion on body joints with no heir (a root's
// walk, a second spine's turn) reaches the joints below them. A joint whose
// parent's pose does not put it there gets a translation track. Nothing is
// retimed.
Carried CarryClips(const Rig& old, const Rig& made, const std::vector<MapEntry>& map, const std::vector<bool>& placed) {
    Carried out;
    const size_t no = old.joints.size(), nn = made.joints.size();
    std::vector<int32_t> from(nn, -1);
    std::vector<int> uses(no, 0);
    for (const MapEntry& e : map) if (e.a >= 0 && e.b < 0) ++uses[static_cast<size_t>(e.a)];
    std::vector<bool> heir(no, false);
    for (size_t j = 0; j < nn && j < map.size(); ++j) {
        const MapEntry& e = map[j];
        if (e.a >= 0 && e.b < 0 && uses[static_cast<size_t>(e.a)] == 1) {
            from[j] = e.a;
            heir[static_cast<size_t>(e.a)] = true;
        }
    }
    const std::vector<int32_t> anchor = AnchorsOf(map, nn);
    // A body joint some new joint stands on, at or below it: its motion
    // reaches the new skeleton.
    std::vector<bool> reaches(no, false);
    for (size_t j = 0; j < nn; ++j) {
        for (int32_t b = anchor[j]; b >= 0 && !reaches[static_cast<size_t>(b)]; b = old.joints[static_cast<size_t>(b)].parent) reaches[static_cast<size_t>(b)] = true;
    }
    std::vector<bool> moved(no, false), slid(no, false);
    const auto restLocal = [](const Rig& rig, size_t j) {
        const Joint& jt = rig.joints[j];
        V3 at{jt.at[0], jt.at[1], jt.at[2]};
        if (jt.parent >= 0) {
            const Joint& p = rig.joints[static_cast<size_t>(jt.parent)];
            for (size_t k = 0; k < 3; ++k) at[k] -= p.at[k];
        }
        return at;
    };
    for (const auto& src : old.clips) {
        const Clip& clip = *src;
        const uint32_t frames = std::max<uint32_t>(clip.frames, 1);
        for (const Track& t : clip.rotations) if (t.joint >= 0 && static_cast<size_t>(t.joint) < no) moved[static_cast<size_t>(t.joint)] = true;
        for (const Track& t : clip.translations) {
            if (t.joint < 0 || static_cast<size_t>(t.joint) >= no) continue;
            moved[static_cast<size_t>(t.joint)] = true;
            slid[static_cast<size_t>(t.joint)] = true;
        }
        auto made_clip = std::make_shared<Clip>();
        made_clip->name = clip.name;
        made_clip->fps = clip.fps;
        made_clip->frames = clip.frames;
        made_clip->loop = clip.loop;
        made_clip->markers = clip.markers;
        std::vector<Track> rotations(nn), translations(nn);
        std::vector<bool> turns(nn, false), moves(nn, false);
        std::vector<std::vector<float>> places(nn);
        std::vector<Q4> world(nn);
        std::vector<V3> at(nn);
        for (uint32_t f = 0; f < frames; ++f) {
            const std::vector<double> body = PoseFrame(old, &clip, f);
            for (size_t j = 0; j < nn; ++j) {
                const Joint& joint = made.joints[j];
                const int32_t p = joint.parent;
                const Q4 parentWorld = p >= 0 ? world[static_cast<size_t>(p)] : Q4{0, 0, 0, 1};
                const V3 parentAt = p >= 0 ? at[static_cast<size_t>(p)] : V3{0, 0, 0};
                world[j] = from[j] >= 0 ? TurnOf(&body[static_cast<size_t>(from[j]) * 16]) : parentWorld;
                const Q4 key = retarget::Mul(retarget::Conj(parentWorld), world[j]);
                for (double c : key) rotations[j].keys.push_back(static_cast<float>(c));
                if (std::abs(key[3]) < 0.999999) turns[j] = true;
                // Where the parent's pose puts it, and where the body takes it.
                const V3 rest = restLocal(made, j);
                const V3 turned = Turn(parentWorld, rest);
                V3 fk{parentAt[0] + turned[0], parentAt[1] + turned[1], parentAt[2] + turned[2]};
                if (p < 0) fk = rest;
                at[j] = fk;
                if (anchor[j] >= 0) {
                    const size_t a = static_cast<size_t>(anchor[j]);
                    at[j] = Carry(&body[a * 16], old.joints[a].at, RidingPoint(old, made, j, a, placed));
                }
                const V3 local = p >= 0 ? Turn(retarget::Conj(parentWorld), V3{at[j][0] - parentAt[0], at[j][1] - parentAt[1], at[j][2] - parentAt[2]}) : at[j];
                for (size_t k = 0; k < 3; ++k) places[j].push_back(static_cast<float>(local[k]));
                if (std::abs(at[j][0] - fk[0]) + std::abs(at[j][1] - fk[1]) + std::abs(at[j][2] - fk[2]) > 1e-6) moves[j] = true;
            }
        }
        for (size_t j = 0; j < nn; ++j) {
            if (turns[j]) {
                rotations[j].joint = static_cast<int32_t>(j);
                made_clip->rotations.push_back(std::move(rotations[j]));
                ++out.tracks;
            }
            if (moves[j]) {
                translations[j].joint = static_cast<int32_t>(j);
                translations[j].keys = std::move(places[j]);
                made_clip->translations.push_back(std::move(translations[j]));
                ++out.tracks;
            }
        }
        out.clips.push_back(std::move(made_clip));
    }
    // A track that never leaves rest is no motion to lose.
    const std::vector<bool> moving = MovingJoints(old);
    for (size_t j = 0; j < no; ++j) {
        if (!moved[j] || !moving[j] || heir[j]) continue;
        if (reaches[j]) {
            out.composedFrom.push_back(static_cast<int32_t>(j));
        } else {
            out.lostFrom.push_back(static_cast<int32_t>(j));
            if (slid[j]) ++out.lostTranslations;
        }
    }
    return out;
}

// After the carry: each clip, a frame at a time, posed on the body and on
// the new skeleton; the farthest any new joint standing on a body joint is
// from where that joint carries it.
struct Drift {
    double worst = 0;
    int32_t joint = -1;
    std::string clip;
    uint32_t frame = 0;
};

Drift DriftOf(const Rig& old, const Rig& made, const std::vector<MapEntry>& map, const std::vector<bool>& placed) {
    Drift d;
    const std::vector<int32_t> anchor = AnchorsOf(map, made.joints.size());
    for (size_t c = 0; c < old.clips.size() && c < made.clips.size(); ++c) {
        const Clip& before = *old.clips[c];
        const Clip& after = *made.clips[c];
        for (uint32_t f = 0; f < std::max<uint32_t>(before.frames, 1); ++f) {
            const std::vector<double> body = PoseFrame(old, &before, f), now = PoseFrame(made, &after, f);
            for (size_t j = 0; j < made.joints.size(); ++j) {
                if (anchor[j] < 0) continue;
                const size_t a = static_cast<size_t>(anchor[j]);
                const V3 want = Carry(&body[a * 16], old.joints[a].at, RidingPoint(old, made, j, a, placed));
                const double off = std::sqrt(std::pow(now[j * 16 + 12] - want[0], 2) + std::pow(now[j * 16 + 13] - want[1], 2) + std::pow(now[j * 16 + 14] - want[2], 2));
                if (off > d.worst) d = Drift{off, static_cast<int32_t>(j), before.name, f};
            }
        }
    }
    return d;
}

// Body joints that move on their own in some clip: a turn from rest, or a
// place off their rest offset.
std::vector<bool> MovingJoints(const Rig& rig) {
    std::vector<bool> out(rig.joints.size(), false);
    for (const auto& clip : rig.clips) {
        for (const Track& t : clip->rotations) {
            if (t.joint < 0 || static_cast<size_t>(t.joint) >= out.size()) continue;
            for (size_t k = 0; k + 3 < t.keys.size(); k += 4)
                if (std::fabs(t.keys[k]) + std::fabs(t.keys[k + 1]) + std::fabs(t.keys[k + 2]) > 1e-6) out[static_cast<size_t>(t.joint)] = true;
        }
        for (const Track& t : clip->translations) {
            if (t.joint < 0 || static_cast<size_t>(t.joint) >= out.size()) continue;
            const Joint& j = rig.joints[static_cast<size_t>(t.joint)];
            float rest[3] = {j.at[0], j.at[1], j.at[2]};
            if (j.parent >= 0) for (int c = 0; c < 3; ++c) rest[c] -= rig.joints[static_cast<size_t>(j.parent)].at[c];
            for (size_t k = 0; k + 2 < t.keys.size(); k += 3)
                if (std::fabs(t.keys[k] - rest[0]) + std::fabs(t.keys[k + 1] - rest[1]) + std::fabs(t.keys[k + 2] - rest[2]) > 1e-6) out[static_cast<size_t>(t.joint)] = true;
        }
    }
    return out;
}

// Each twist joint's own track made so that, with the share ApplyTwists
// adds first (from its driver's key that frame), it turns as carried: own =
// share^-1 * carried. The tracks changed.
uint32_t UnshareTwists(const Rig& rig, Clip& clip, const std::vector<bool>& fed) {
    uint32_t changed = 0;
    const auto trackOf = [&](int32_t j) -> const Track* {
        for (const Track& t : clip.rotations) if (t.joint == j) return &t;
        return nullptr;
    };
    // A fed twist joint with no turn of its own in this clip (the body's
    // twist bone held still while the limb turned): it still has its pose,
    // its parent's, so it gets a track at rest for the share to come off.
    std::vector<Track> still;
    for (size_t j = 0; j < rig.joints.size() && j < fed.size(); ++j) {
        const Joint& joint = rig.joints[j];
        if (!fed[j] || joint.twistFrom == 0 || !(joint.twistShare != 0) || trackOf(static_cast<int32_t>(j))) continue;
        const int32_t d = rig.IndexOfJoint(joint.twistFrom);
        const Track* driver = d >= 0 ? trackOf(d) : nullptr;
        if (!driver) continue;
        Track t;
        t.joint = static_cast<int32_t>(j);
        for (size_t f = 0; f < driver->keys.size() / 4; ++f) t.keys.insert(t.keys.end(), {0.0f, 0.0f, 0.0f, 1.0f});
        still.push_back(std::move(t));
    }
    for (Track& t : still) clip.rotations.push_back(std::move(t));
    // A clip's tracks run in joint order (the .mmesh reader holds them so).
    std::sort(clip.rotations.begin(), clip.rotations.end(), [](const Track& a, const Track& b) { return a.joint < b.joint; });
    for (Track& t : clip.rotations) {
        if (t.joint < 0 || static_cast<size_t>(t.joint) >= rig.joints.size()) continue;
        const Joint& joint = rig.joints[static_cast<size_t>(t.joint)];
        if (joint.twistFrom == 0 || joint.parent < 0 || !(joint.twistShare != 0)) continue;
        const int32_t d = rig.IndexOfJoint(joint.twistFrom);
        const Track* driver = d >= 0 ? trackOf(d) : nullptr;
        if (!driver) continue;
        const size_t frames = std::min(t.keys.size(), driver->keys.size()) / 4;
        for (size_t f = 0; f < frames; ++f) {
            const double q[4] = {driver->keys[f * 4], driver->keys[f * 4 + 1], driver->keys[f * 4 + 2], driver->keys[f * 4 + 3]};
            Q4 share{0, 0, 0, 1};
            DrivenShare(rig, joint, q, share.data());
            const Q4 carried{t.keys[f * 4], t.keys[f * 4 + 1], t.keys[f * 4 + 2], t.keys[f * 4 + 3]};
            const Q4 own = retarget::Mul(retarget::Conj(share), carried);
            for (size_t k = 0; k < 4; ++k) t.keys[f * 4 + k] = static_cast<float>(own[k]);
        }
        ++changed;
    }
    return changed;
}

// The animation's survival, by the skin: each clip, every frame, the shown
// vertices posed on the body before and on the conformed one after; the
// farthest one is from where it was, with the body joint weighting it most
// and its part.
struct SkinDrift {
    double worst = 0;
    int32_t vertex = -1;
    std::string joint, part, clip;
    uint32_t frame = 0;
    size_t vertices = 0, frames = 0;
};

SkinDrift SkinDriftOf(const MeshData& before, const MeshData& after) {
    SkinDrift d;
    const Rig* a = before.GetRig();
    const Rig* b = after.GetRig();
    if (!a || !b || !before.HasWeights()) return d;
    const auto& verts = before.Vertices();
    std::vector<size_t> shown;
    for (size_t v = 0; v < verts.size(); ++v) if (!(verts[v].flags & kHidden)) shown.push_back(v);
    d.vertices = shown.size();
    for (size_t c = 0; c < a->clips.size() && c < b->clips.size(); ++c) {
        const Clip& ca = *a->clips[c];
        const Clip& cb = *b->clips[c];
        const uint32_t frames = std::max<uint32_t>(ca.frames, 1);
        const double fps = ca.fps > 0 ? ca.fps : 30;
        for (uint32_t f = 0; f < frames; ++f) {
            // The middle of the frame's span lands on its key exactly.
            const double time = (static_cast<double>(f) + 1e-6) / fps;
            const std::vector<float> pa = PosedPositions(before, &ca, time, false), pb = PosedPositions(after, &cb, time, false);
            ++d.frames;
            for (size_t v : shown) {
                if (v * 3 + 2 >= pa.size() || v * 3 + 2 >= pb.size()) continue;
                const double off = std::sqrt(std::pow(pa[v * 3] - pb[v * 3], 2) + std::pow(pa[v * 3 + 1] - pb[v * 3 + 1], 2) + std::pow(pa[v * 3 + 2] - pb[v * 3 + 2], 2));
                if (off <= d.worst) continue;
                d.worst = off;
                d.vertex = static_cast<int32_t>(v);
                d.clip = ca.name;
                d.frame = f;
            }
        }
    }
    if (d.vertex < 0) return d;
    const VertexWeights& w = before.Weights()[static_cast<size_t>(d.vertex)];
    int best = 0;
    for (int k = 1; k < 4; ++k) if (w.weight[k] > w.weight[best]) best = k;
    if (w.joint[best] < a->joints.size()) d.joint = a->joints[w.joint[best]].name;
    // Its part: a face's that uses it.
    for (size_t f = 0; f < before.Faces().size() && d.part.empty(); ++f) {
        for (int32_t li : before.FaceLoops(static_cast<int32_t>(f))) {
            if (before.Loops()[static_cast<size_t>(li)].v != d.vertex) continue;
            const uint16_t part = before.Faces()[f].material;
            const MeshPart* named = before.FindPart(part);
            d.part = named && !named->name.empty() ? named->name : "part " + std::to_string(part);
            break;
        }
    }
    return d;
}

// A name against a pattern whose '*' stands for any run of characters.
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

// The map's `keep`: body joints kept as extra joints, each with its unmapped
// descendants (a tail, a braid, a cloth flap, the face). An entry is a body
// joint's name or a pattern with '*' (the map's prefix tried first), or
// { under: body joint }, every joint below that one. Each matched joint is
// a chain's root. `exact`: the joints named outright (no '*'), kept even
// with no weight or track of their own (a socket a parent's clip moves).
bool ReadKeep(const json::Value* m, const Rig& rig, std::vector<bool>& root, std::vector<bool>& exact, std::string& error) {
    root.assign(rig.joints.size(), false);
    exact.assign(rig.joints.size(), false);
    const json::Value* keep = m && m->IsObject() ? m->Find("keep") : nullptr;
    if (!keep) return true;
    const char* shape = "conformSkeleton: the map's keep is a list of body joints' names, patterns with *, or { under: body joint }";
    if (!keep->IsArray() || keep->AsArray().size() > 256) {
        error = shape;
        return false;
    }
    const std::string prefix = m->StringOr("prefix", "");
    for (const json::Value& v : keep->AsArray()) {
        if (v.IsString()) {
            const std::string& pattern = v.AsString();
            for (size_t i = 0; i < rig.joints.size(); ++i) {
                const std::string& n = rig.joints[i].name;
                if (Matches(prefix + pattern, n) || Matches(pattern, n)) {
                    root[i] = true;
                    if (pattern.find('*') == std::string::npos) exact[i] = true;
                }
            }
        } else if (const json::Value* under = v.IsObject() ? v.Find("under") : nullptr; under && under->IsString()) {
            int32_t at = rig.JointIndex(prefix + under->AsString());
            if (at == -1) at = rig.JointIndex(under->AsString());
            // Every joint below it, also below a joint the map names (a lip
            // under the jaw), parents first.
            std::vector<bool> below(rig.joints.size(), false);
            for (size_t i = 0; at != -1 && i < rig.joints.size(); ++i) {
                const int32_t p = rig.joints[i].parent;
                below[i] = p == at || (p >= 0 && below[static_cast<size_t>(p)]);
                if (below[i]) root[i] = true;
            }
        } else {
            error = shape;
            return false;
        }
    }
    return true;
}

// A kept joint's name: the body's, the map's prefix dropped, made a valid
// layer name, and unique beside the template's.
std::string KeptName(const std::string& body, const std::string& prefix, const std::vector<std::string>& taken) {
    std::string n = !prefix.empty() && body.rfind(prefix, 0) == 0 && body.size() > prefix.size() ? body.substr(prefix.size()) : body;
    for (char& ch : n) {
        const bool ok = (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || ch == '_' || ch == '-' || ch == '.';
        if (!ok) ch = '_';
    }
    if (n.size() > 56) n.resize(56);
    if (n.empty()) n = "kept";
    std::string out = n;
    for (int k = 2; std::find(taken.begin(), taken.end(), out) != taken.end(); ++k) out = n + "_" + std::to_string(k);
    return out;
}

// Names, at most `cap` of them, as a JSON list.
std::string CappedNames(const std::vector<int32_t>& idx, const std::vector<std::string>& names, size_t cap = 16) {
    std::string s = "[";
    for (size_t i = 0; i < idx.size() && i < cap; ++i) s += (i ? "," : "") + Quoted(names[static_cast<size_t>(idx[i])]);
    return s + "]";
}

// Counts by name as a JSON object, the largest first.
std::string CountsJson(const std::map<std::string, uint32_t>& counts) {
    std::vector<std::pair<std::string, uint32_t>> v(counts.begin(), counts.end());
    std::stable_sort(v.begin(), v.end(), [](const auto& a, const auto& b) { return a.second > b.second; });
    std::string s = "{";
    for (size_t i = 0; i < v.size(); ++i) s += (i ? "," : "") + Quoted(v[i].first) + ":" + std::to_string(v[i].second);
    return s + "}";
}

} // namespace

bool ReadConformMap(const json::Value& templ, const json::Value& map, const Rig& rig,
                    std::vector<std::string>& names, std::vector<retarget::TemplateJoint>& joints,
                    std::vector<MapEntry>& entries, std::vector<std::string>& missing, std::string& error) {
    Template parsed;
    if (!ReadTemplate(&templ, parsed, error) || !ReadMap(&map, parsed, rig, entries, missing, error)) return false;
    names = std::move(parsed.names);
    joints = std::move(parsed.joints);
    return true;
}

bool TemplateFrames(const json::Value& op, bool mirror, const std::vector<std::array<double, 3>>& places,
                    std::vector<std::array<double, 4>>& orients, std::vector<uint8_t>& orders, std::string& error,
                    std::vector<std::pair<int32_t, double>>* twists) {
    Template tpl;
    orients.clear();
    orders.clear();
    if (!ReadTemplate(&op, tpl, error, mirror)) return false;
    if (tpl.joints.size() != places.size()) {
        error = "skeletonTemplate: the template's joints and the skeleton made from them differ";
        return false;
    }
    if (tpl.anyOrientData) orients = FramesOf(tpl, places);
    for (size_t j = 0; j < tpl.joints.size(); ++j) orders.push_back(static_cast<uint8_t>(tpl.order[j] >= 0 ? tpl.order[j] : tpl.rotateOrder));
    if (twists) {
        twists->clear();
        for (size_t j = 0; j < tpl.joints.size(); ++j) twists->emplace_back(tpl.twistFrom[j], tpl.twistShare[j]);
    }
    return true;
}

bool IsConformOp(const std::string& name) { return name == "conformSkeleton"; }

namespace {

// Whether nearly every vertex (99%) has a twin across x = 0, by the mesh
// tools' own pairing rule.
// The skin mirrors about x = 0 when 99% of its shown vertices have a twin
// there (the mesh tools' rule: hidden one-sided gear does not count).
struct MirrorTest {
    bool plane = false;
    size_t paired = 0, shown = 0;
};

MirrorTest MirrorsAtZero(const MeshData& mesh) {
    MirrorTest m;
    const std::vector<int32_t> twins = Twins(mesh, 0, -1, true);
    const auto& verts = mesh.Vertices();
    for (size_t v = 0; v < verts.size() && v < twins.size(); ++v) {
        if (verts[v].flags & kHidden) continue;
        ++m.shown;
        if (twins[v] != kNone) ++m.paired;
    }
    m.plane = m.shown > 0 && m.paired * 100 >= m.shown * 99;
    return m;
}

// Every joint made exact about x = 0 by the one pairing rule (MeshSides.h):
// a pair each at the mean of itself and its twin's mirror, a joint on the
// plane on it exactly. Template joints are exact already; this reaches the
// kept chains (eyelids, cloth), which come at the body's own places. The
// count of joints it moved, and the farthest.
struct Snapped {
    uint32_t joints = 0;
    double worst = 0;
};

Snapped SnapToPlane(Rig& rig) {
    Snapped out;
    const JointPairs pairs = PairJoints(rig, 0);
    for (size_t j = 0; j < rig.joints.size(); ++j) {
        float* at = rig.joints[j].at;
        const size_t t = pairs.twin[j];
        if (t == j) {
            if (at[0] == 0 || std::fabs(at[0]) > pairs.tolerance) continue;
            out.worst = std::max(out.worst, static_cast<double>(std::fabs(at[0])));
            at[0] = 0;
            ++out.joints;
            continue;
        }
        if (t < j) continue;
        float* other = rig.joints[t].at;
        const double mean[3] = {(at[0] - other[0]) / 2.0, (at[1] + other[1]) / 2.0, (at[2] + other[2]) / 2.0};
        const double off = std::sqrt(std::pow(at[0] + other[0], 2) + std::pow(at[1] - other[1], 2) + std::pow(at[2] - other[2], 2)) / 2;
        if (off == 0) continue;
        out.worst = std::max(out.worst, off);
        at[0] = static_cast<float>(mean[0]);
        other[0] = -at[0];
        at[1] = other[1] = static_cast<float>(mean[1]);
        at[2] = other[2] = static_cast<float>(mean[2]);
        out.joints += 2;
    }
    return out;
}

} // namespace

bool RunConformOp(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    const Rig* old = mesh.GetRig();
    if (!old || old->joints.empty()) {
        error = "conformSkeleton: this mesh has no skeleton of its own to conform from";
        return false;
    }
    if (const json::Value* settings = op.Find("settings"); settings && !settings->IsString()) {
        error = "conformSkeleton: settings is a text";
        return false;
    }
    Template tpl;
    if (!ReadTemplate(op.Find("template"), tpl, error)) {
        error = "conformSkeleton: " + error;
        return false;
    }
    // A rest match bakes the skin into the template's rest. A clip keyed on
    // the old rest cannot follow a blended skin there exactly (measured 9.6
    // and 23.6 mm on real bodies), so the body's clips are dropped, and only
    // when asked (option C of the rest-vs-bind page).
    const bool matchRest = op.BoolOr("matchRest", false);
    const bool dropClips = matchRest && op.BoolOr("dropClips", false);
    if (matchRest && !old->clips.empty() && !dropClips) {
        error = "conformSkeleton: matchRest bakes the skin into the template's rest pose, and this body's " + std::to_string(old->clips.size()) +
                (old->clips.size() == 1 ? " clip" : " clips") + " cannot follow it exactly. Pass dropClips: true to drop them, or conform without matchRest to keep them";
        return false;
    }
    std::vector<MapEntry> map;
    std::vector<std::string> missing;
    if (!ReadMap(op.Find("map"), tpl, *old, map, missing, error)) return false;
    std::vector<SourceJoint> source(old->joints.size());
    for (size_t i = 0; i < source.size(); ++i) {
        source[i].parent = old->joints[i].parent;
        for (size_t k = 0; k < 3; ++k) source[i].at[k] = old->joints[i].at[k];
    }
    retarget::FitOptions options;
    options.symmetric = op.BoolOr("symmetric", true);
    // A body whose skin mirrors across x = 0 has its middle there: the
    // skeleton is made symmetric about the plane the mesh tools mirror on,
    // not about the mean of joints an exporter left a millimetre off it.
    const MirrorTest mirror = MirrorsAtZero(mesh);
    const bool meshPlane = mirror.plane;
    if (meshPlane) options.middle = 0;
    std::vector<V3> places;
    retarget::FitReport fit;
    if (!retarget::Fit(tpl.joints, source, map, options, places, fit, error)) return false;
    // Template joints the map feeds from a body joint, before the twist rule.
    std::vector<bool> fed(tpl.joints.size(), false);
    for (size_t j = 0; j < tpl.joints.size(); ++j) fed[j] = map[j].a >= 0 || map[j].weightsFrom >= 0;
    // A twist joint the map does not place sits on its limb where the
    // template has it, and with no feed of its own shares the limb's weight
    // (Transfer gives it the half of the limb nearer it).
    for (size_t j = 0; j < tpl.joints.size(); ++j) {
        const int32_t p = tpl.joints[j].parent;
        const int32_t e = p >= 0 ? tpl.joints[static_cast<size_t>(p)].orient.aimJoint : -1;
        if (tpl.twistFrom[j] < 0 || map[j].a >= 0 || e < 0) continue;
        const V3& tp = tpl.joints[static_cast<size_t>(p)].at;
        const V3& te = tpl.joints[static_cast<size_t>(e)].at;
        const V3& tj = tpl.joints[j].at;
        double along = 0, length2 = 0;
        for (size_t k = 0; k < 3; ++k) {
            along += (tj[k] - tp[k]) * (te[k] - tp[k]);
            length2 += (te[k] - tp[k]) * (te[k] - tp[k]);
        }
        const double f = length2 > 1e-18 ? along / length2 : 0.5;
        for (size_t k = 0; k < 3; ++k) places[j][k] = places[static_cast<size_t>(p)][k] + f * (places[static_cast<size_t>(e)][k] - places[static_cast<size_t>(p)][k]);
        if (map[j].weightsFrom < 0) map[j].weightsFrom = map[static_cast<size_t>(p)].weightsFrom;
    }
    std::vector<Q4> orients = FramesOf(tpl, places);
    const std::vector<float> rest = RestOf(mesh);
    const std::vector<retarget::Weights4> before = WeightsOf(mesh);
    const size_t ns = old->joints.size(), nt = tpl.joints.size();

    // What each body joint carries: weight on some vertex, a clip track.
    std::vector<bool> weighted(ns, false), tracked(ns, false), named(ns, false);
    for (const retarget::Weights4& w : before) for (int k = 0; k < 4; ++k) if (w.weight[k] > 0 && w.joint[k] < ns) weighted[w.joint[k]] = true;

    // A joint with no weight resting far from its parent: an attachment
    // point a file keeps at its origin and only a clip carries to the hand
    // (a prop hung on it would rest at the feet). A template
    // joint fed from one is placed where the template puts it on this body;
    // a kept one at its new parent (below). Far: past a quarter of the
    // template's height on the body. `shift` is how far each body joint's
    // place moved, so a kept joint under it moves with it.
    const double farFromParent = 0.25 * fit.scale;
    std::vector<V3> shift(ns, V3{0, 0, 0});
    std::vector<std::string> placedAtBody;
    std::vector<bool> placedJoint(nt, false);
    auto distance = [](const V3& a, const V3& b) { return std::sqrt((a[0] - b[0]) * (a[0] - b[0]) + (a[1] - b[1]) * (a[1] - b[1]) + (a[2] - b[2]) * (a[2] - b[2])); };
    for (size_t j = 0; j < nt; ++j) {
        const int32_t p = tpl.joints[j].parent;
        const int32_t a = map[j].a;
        // Unfed too: a symmetric fit may have mirrored a far twin onto it.
        if (p < 0 || map[j].b >= 0 || (a >= 0 && weighted[static_cast<size_t>(a)])) continue;
        if (!(farFromParent > 0) || distance(places[j], places[static_cast<size_t>(p)]) <= farFromParent) continue;
        const V3& tj = tpl.joints[j].at;
        const V3& tp = tpl.joints[static_cast<size_t>(p)].at;
        V3 to;
        for (size_t k = 0; k < 3; ++k) to[k] = places[static_cast<size_t>(p)][k] + (tj[k] - tp[k]) * fit.scale;
        if (a >= 0) for (size_t k = 0; k < 3; ++k) shift[static_cast<size_t>(a)][k] = to[k] - places[j][k];
        places[j] = to;
        placedAtBody.push_back(tpl.names[j]);
        placedJoint[j] = true;
    }
    if (!placedAtBody.empty()) orients = FramesOf(tpl, places);
    for (const auto& clip : old->clips) {
        for (const Track& t : clip->rotations) if (t.joint >= 0 && static_cast<size_t>(t.joint) < ns) tracked[static_cast<size_t>(t.joint)] = true;
        for (const Track& t : clip->translations) if (t.joint >= 0 && static_cast<size_t>(t.joint) < ns) tracked[static_cast<size_t>(t.joint)] = true;
    }
    for (const MapEntry& e : map) {
        for (int32_t o : {e.a, e.b, e.weightsFrom}) if (o >= 0 && static_cast<size_t>(o) < ns) named[static_cast<size_t>(o)] = true;
        for (int32_t o : e.alsoWeights) if (o >= 0 && static_cast<size_t>(o) < ns) named[static_cast<size_t>(o)] = true;
    }

    // Kept chains (the map's keep): a matched joint the map does not name and
    // its unnamed descendants, those with weight or motion at or below them,
    // and a joint the keep names outright (a socket a parent's clip moves).
    std::vector<bool> root, exact;
    if (!ReadKeep(op.Find("map"), *old, root, exact, error)) return false;
    // A bone the map does not name that carries weight and moves on its own
    // in a clip (a second spine bone, a shin helper) is kept: folded, its
    // weight would sit on a joint its motion never reaches.
    const std::vector<bool> moving = MovingJoints(*old);
    uint32_t keptForMotion = 0;
    for (size_t o = 0; o < ns; ++o) {
        if (named[o] || root[o] || !weighted[o] || !moving[o]) continue;
        // Under a chain the map keeps already (a kept joint's unnamed child).
        bool under = false;
        for (int32_t p = old->joints[o].parent; p >= 0 && !under && !named[static_cast<size_t>(p)]; p = old->joints[static_cast<size_t>(p)].parent) under = root[static_cast<size_t>(p)];
        if (under) continue;
        root[o] = true;
        ++keptForMotion;
    }
    std::vector<bool> kept(ns, false), needed(ns, false);
    for (size_t o = 0; o < ns; ++o) {
        const int32_t p = old->joints[o].parent;
        kept[o] = !named[o] && (root[o] || (p >= 0 && kept[static_cast<size_t>(p)]));
    }
    for (size_t o = ns; o-- > 0;) {
        if (kept[o] && (weighted[o] || tracked[o] || exact[o])) needed[o] = true;
        const int32_t p = old->joints[o].parent;
        if (needed[o] && p >= 0 && kept[static_cast<size_t>(p)]) needed[static_cast<size_t>(p)] = true;
    }
    for (size_t o = 0; o < ns; ++o) kept[o] = kept[o] && needed[o];
    // A body joint's heir among the new joints: the one placed at it alone,
    // else the first weighted from it.
    std::vector<int32_t> heirOf(ns, -1);
    for (size_t j = 0; j < nt; ++j) {
        const MapEntry& e = map[j];
        if (e.a >= 0 && e.b < 0 && heirOf[static_cast<size_t>(e.a)] < 0) heirOf[static_cast<size_t>(e.a)] = static_cast<int32_t>(j);
    }
    for (size_t j = 0; j < nt; ++j) {
        const int32_t w = map[j].weightsFrom;
        if (w >= 0 && heirOf[static_cast<size_t>(w)] < 0) heirOf[static_cast<size_t>(w)] = static_cast<int32_t>(j);
        for (int32_t also : map[j].alsoWeights) if (heirOf[static_cast<size_t>(also)] < 0) heirOf[static_cast<size_t>(also)] = static_cast<int32_t>(j);
    }
    const std::string prefix = op.Find("map") && op.Find("map")->IsObject() ? op.Find("map")->StringOr("prefix", "") : "";
    std::vector<TemplateJoint> joints = tpl.joints;
    std::vector<std::string> names = tpl.names;
    std::vector<int> orders;
    for (size_t j = 0; j < nt; ++j) orders.push_back(tpl.order[j] >= 0 ? tpl.order[j] : tpl.rotateOrder);
    std::map<std::string, uint32_t> keptUnder;
    uint32_t keptCount = 0;
    for (size_t o = 0; o < ns; ++o) {
        if (!kept[o]) continue;
        const Joint& b = old->joints[o];
        int32_t up = b.parent;
        while (up >= 0 && heirOf[static_cast<size_t>(up)] < 0) up = old->joints[static_cast<size_t>(up)].parent;
        TemplateJoint t;
        t.parent = up >= 0 ? heirOf[static_cast<size_t>(up)] : 0;
        t.orient.aimJoint = -1;
        t.side = SideOf(b.name) == Side::Left ? 1 : SideOf(b.name) == Side::Right ? -1 : 0;
        const int32_t self = static_cast<int32_t>(joints.size());
        heirOf[o] = self;
        joints.push_back(t);
        names.push_back(KeptName(b.name, prefix, names));
        // Moved with the body joint above it that moved, else placed at its
        // new parent when it rests far from it with no weight.
        for (int32_t q = b.parent; q >= 0; q = old->joints[static_cast<size_t>(q)].parent) {
            const V3& d = shift[static_cast<size_t>(q)];
            if (d[0] != 0 || d[1] != 0 || d[2] != 0) {
                shift[o] = d;
                break;
            }
        }
        V3 at{b.at[0] + shift[o][0], b.at[1] + shift[o][1], b.at[2] + shift[o][2]};
        const V3& parentAt = places[static_cast<size_t>(t.parent)];
        if (!weighted[o] && farFromParent > 0 && distance(at, parentAt) > farFromParent) {
            for (size_t k = 0; k < 3; ++k) shift[o][k] = parentAt[k] - b.at[k];
            at = parentAt;
            placedAtBody.push_back(names.back());
        }
        // Moved at all (placed, or under one that was): its clips ride from the old place.
        placedJoint.push_back(shift[o][0] != 0 || shift[o][1] != 0 || shift[o][2] != 0);
        places.push_back(at);
        orients.push_back(Q4{b.orient[0], b.orient[1], b.orient[2], b.orient[3]});
        orders.push_back(static_cast<int>(b.rotateOrder));
        MapEntry e;
        e.a = e.weightsFrom = static_cast<int32_t>(o);
        map.push_back(e);
        ++keptCount;
        // Counted under the template joint the chain hangs from.
        int32_t top = self;
        while (top >= static_cast<int32_t>(nt)) top = joints[static_cast<size_t>(top)].parent;
        ++keptUnder[names[static_cast<size_t>(std::max(top, 0))]];
    }

    retarget::TransferReport moved;
    std::vector<retarget::Weights4> weights = retarget::Transfer(rest, before, source, joints, places, map, moved);

    // The fingers fitted to their own skin (a body's
    // rig can keep its finger joints off its fingers, and a joint placed by
    // proportion stops short of the tip). Found by the weights just moved;
    // then the frames and the weights again on the new places (a split goes
    // by nearness to the bones).
    retarget::DigitFit digits;
    if (op.BoolOr("fitDigits", true)) {
        std::vector<int32_t> parents;
        std::vector<bool> eligible;
        for (size_t j = 0; j < joints.size(); ++j) {
            parents.push_back(joints[j].parent);
            eligible.push_back(j < nt && tpl.twistFrom[j] < 0 && tpl.group[j] != "face" && tpl.names[j].rfind("socket", 0) != 0);
        }
        // A joint whose weight comes from a body joint no other joint takes
        // weight from: a finger of the body's own.
        std::vector<int> takers(ns, 0);
        for (const MapEntry& e : map) {
            if (e.weightsFrom >= 0 && static_cast<size_t>(e.weightsFrom) < ns) ++takers[static_cast<size_t>(e.weightsFrom)];
            for (int32_t o : e.alsoWeights) if (o >= 0 && static_cast<size_t>(o) < ns) ++takers[static_cast<size_t>(o)];
        }
        std::vector<bool> ownSkin(joints.size(), false);
        for (size_t j = 0; j < joints.size() && j < map.size(); ++j) {
            const int32_t w = map[j].weightsFrom;
            ownSkin[j] = w >= 0 && static_cast<size_t>(w) < ns && takers[static_cast<size_t>(w)] == 1 && map[j].alsoWeights.empty();
        }
        std::vector<bool> shown(mesh.Vertices().size());
        for (size_t v = 0; v < shown.size(); ++v) shown[v] = !(mesh.Vertices()[v].flags & kHidden);
        std::vector<std::array<int32_t, 2>> edges;
        edges.reserve(mesh.Edges().size());
        for (const Edge& e : mesh.Edges()) edges.push_back({e.v[0], e.v[1]});
        digits = retarget::FitDigits(parents, eligible, ownSkin, rest, shown, edges, weights, places);
        if (digits.moved > 0) {
            const std::vector<Q4> frames = FramesOf(tpl, places);
            for (size_t j = 0; j < nt && j < frames.size(); ++j) orients[j] = frames[j];
            retarget::TransferReport again;
            weights = retarget::Transfer(rest, before, source, joints, places, map, again);
            moved = std::move(again);
        }
    }

    auto rig = std::make_shared<Rig>();
    rig->nextJointId = old->nextJointId;
    // The template, embedded so a board keeps it without the file.
    if (const json::Value* settings = op.Find("settings")) rig->settings = settings->AsString();
    // Driven by op alone (a script, the CLI): the template it was given, as
    // the editor writes it, so Pose Check and ?poses find it carried.
    else if (const json::Value* given = op.FindObject("template")) rig->settings = "{\"template\":" + TemplateJson(*given) + "}";
    std::vector<uint32_t> ids;
    for (size_t j = 0; j < joints.size(); ++j) {
        Joint joint;
        joint.id = rig->nextJointId++;
        joint.name = names[j];
        joint.parent = joints[j].parent;
        for (size_t k = 0; k < 3; ++k) joint.at[k] = static_cast<float>(places[j][k]);
        for (size_t k = 0; k < 4; ++k) joint.orient[k] = static_cast<float>(orients[j][k]);
        joint.rotateOrder = static_cast<RotateOrder>(orders[j]);
        rig->joints.push_back(std::move(joint));
        ids.push_back(rig->joints.back().id);
    }
    // Symmetric about the mesh's plane: exact, kept joints too.
    const Snapped snapped = options.symmetric && meshPlane ? SnapToPlane(*rig) : Snapped{};
    // How far each mapped joint ended up from the body joint it came from:
    // symmetric puts centre joints on the middle and splits each pair's
    // difference, so a body a little off true moves them (the card says).
    double restWorst = 0;
    int32_t restJoint = -1;
    uint32_t restMoved = 0;
    // A centre joint fed from one bone of a mirrored pair (the body's
    // Head.18 with its twin Head.23 for lip.upper): put on the middle, it
    // lands half the pair's width from its bone. The map wants the pair's
    // midpoint, { between: [a, b] }.
    std::string centreFromPair;
    uint32_t centreFromPairs = 0;
    if (options.symmetric) {
        const JointPairs bodyPairs = PairJoints(*old, 0);
        for (size_t j = 0; j < nt; ++j) {
            const MapEntry& e = map[j];
            if (e.a < 0 || e.b >= 0 || tpl.joints[j].side != 0) continue;
            const size_t a = static_cast<size_t>(e.a);
            // One side of a pair: off the middle by more than the pairing's
            // tolerance (a bone on it pairs with itself, or a neighbour).
            if (a >= bodyPairs.twin.size() || bodyPairs.twin[a] == a || std::fabs(old->joints[a].at[0] - fit.middle) <= bodyPairs.tolerance) continue;
            if (centreFromPairs++ < 8)
                centreFromPair += std::string(centreFromPair.empty() ? "" : ",") + "{\"joint\":" + Quoted(tpl.names[j]) + ",\"bone\":" + Quoted(old->joints[a].name) +
                                  ",\"twin\":" + Quoted(old->joints[bodyPairs.twin[a]].name) + "}";
        }
    }
    for (size_t j = 0; j < nt; ++j) {
        const MapEntry& e = map[j];
        // A digit fitted to its skin is reported as that (fit.digits).
        if (e.a < 0 || (j < digits.joint.size() && digits.joint[j])) continue;
        const float* a = old->joints[static_cast<size_t>(e.a)].at;
        const float* b = e.b >= 0 ? old->joints[static_cast<size_t>(e.b)].at : a;
        double d2 = 0;
        for (size_t k = 0; k < 3; ++k) {
            const double body = a[k] + e.t * (b[k] - a[k]);
            d2 += (rig->joints[j].at[k] - body) * (rig->joints[j].at[k] - body);
        }
        const double d = std::sqrt(d2);
        if (d > 1e-4 * std::max(fit.scale, 1e-9)) ++restMoved;
        if (d > restWorst) {
            restWorst = d;
            restJoint = static_cast<int32_t>(j);
        }
    }
    // Twist joints follow their driver by the template's share.
    for (size_t j = 0; j < nt; ++j) {
        if (tpl.twistFrom[j] < 0) continue;
        rig->joints[j].twistFrom = ids[static_cast<size_t>(tpl.twistFrom[j])];
        rig->joints[j].twistShare = static_cast<float>(tpl.twistShare[j]);
    }
    Carried carried = dropClips ? Carried{} : CarryClips(*old, *rig, map, placedJoint);
    // A twist joint carried from a body's twist bone keeps that motion: the
    // engine adds its driver's share first, so its key is the carried turn
    // with that share taken back out, frame by frame (counted).
    uint32_t twistTracks = 0;
    std::vector<bool> fedTwist(nt, false);
    for (size_t j = 0; j < nt; ++j) fedTwist[j] = tpl.twistFrom[j] >= 0 && map[j].a >= 0;
    for (auto& clip : carried.clips) {
        twistTracks += static_cast<uint32_t>(std::count_if(clip->rotations.begin(), clip->rotations.end(), [&](const Track& t) {
            return t.joint >= 0 && static_cast<size_t>(t.joint) < nt && tpl.twistFrom[static_cast<size_t>(t.joint)] >= 0;
        }));
        auto own = std::make_shared<Clip>(*clip);
        if (UnshareTwists(*rig, *own, fedTwist) > 0) clip = std::move(own);
    }
    rig->clips = carried.clips;
    const Drift drift = DriftOf(*old, *rig, map, placedJoint);
    // Asked for, the template's rest pose (gap 5): each limb bone
    // of the template's swung to point the template's way, the skin baked
    // there (no clips: dropped above); then the template's frames on the
    // new places (a thumb's curl axis is the template's again).
    RestMatch matched;
    std::vector<V3> skinned;
    if (matchRest) {
        std::vector<RestTarget> targets(nt);
        for (size_t j = 0; j < nt; ++j) {
            const TemplateJoint& t = tpl.joints[j];
            const int32_t aim = t.orient.aimJoint;
            if (t.side == 0 || aim < 0 || static_cast<size_t>(aim) >= nt || tpl.twistFrom[j] >= 0 || tpl.group[j] == "face") continue;
            const V3& to = tpl.joints[static_cast<size_t>(aim)].at;
            targets[j].aim = aim;
            targets[j].direction = V3{to[0] - t.at[0], to[1] - t.at[1], to[2] - t.at[2]};
        }
        skinned.resize(rest.size() / 3);
        for (size_t v = 0; v < skinned.size(); ++v) skinned[v] = V3{rest[v * 3], rest[v * 3 + 1], rest[v * 3 + 2]};
        matched = MatchRest(*rig, targets, weights, skinned);
        if (matched.joints > 0) {
            std::vector<V3> now(nt);
            for (size_t j = 0; j < nt; ++j) now[j] = V3{rig->joints[j].at[0], rig->joints[j].at[1], rig->joints[j].at[2]};
            const std::vector<Q4> frames = FramesOf(tpl, now);
            for (size_t j = 0; j < nt; ++j) for (size_t k = 0; k < 4; ++k) rig->joints[j].orient[k] = static_cast<float>(frames[j][k]);
        }
    }
    auto m = std::make_shared<MeshData>(mesh);
    m->SetRig(rig);
    if (matched.joints > 0) {
        auto& verts = m->MutableVertices();
        for (size_t v = 0; v < verts.size() && v < skinned.size(); ++v) for (size_t k = 0; k < 3; ++k) verts[v].co[k] = static_cast<float>(skinned[v][k]);
    }
    if (mesh.HasWeights()) {
        for (size_t v = 0; v < weights.size(); ++v) {
            VertexWeights w;
            for (int k = 0; k < 4; ++k) {
                w.joint[k] = weights[v].joint[k];
                w.weight[k] = weights[v].weight[k];
            }
            m->SetWeights(static_cast<int32_t>(v), w);
        }
    }
    m->SetOrigin(MeshOrigin{MeshOrigin::Kind::Edited, {}, {}});
    const SkinDrift skin = SkinDriftOf(mesh, *m);
    out.edit = true;
    out.geometry = true;
    out.label = "Conform to the " + (tpl.name.empty() ? std::string("template's") : tpl.name) + " skeleton";
    out.replacement = std::move(m);
    out.inverse.kind = InverseRecord::Kind::WholeMesh;

    // Body joints with no heir, by where their weight went: folded into the
    // joint their nearest named ancestor became (twist and helper bones into
    // their limb), or, carrying nothing, dropped.
    std::map<std::string, uint32_t> foldedInto;
    uint32_t folded = 0, helpers = 0;
    for (int32_t o : moved.viaAncestor) {
        const size_t i = static_cast<size_t>(o);
        if (!weighted[i]) continue;
        int32_t up = old->joints[i].parent;
        while (up >= 0 && heirOf[static_cast<size_t>(up)] < 0) up = old->joints[static_cast<size_t>(up)].parent;
        if (up < 0) continue;
        ++folded;
        ++foldedInto[names[static_cast<size_t>(heirOf[static_cast<size_t>(up)])]];
    }
    for (size_t o = 0; o < ns; ++o) if (!named[o] && !kept[o] && !weighted[o] && !tracked[o]) ++helpers;

    // Template joints the map sends a body joint's weight to that took none:
    // the body's weight sat on another bone (kept, or folded), so turning
    // them moves nothing. A root is left out: it carries no skin by design.
    std::vector<int32_t> emptyFed;
    for (int32_t j : moved.empty) {
        const size_t i = static_cast<size_t>(j);
        if (i < nt && tpl.joints[i].parent >= 0 && map[i].weightsFrom >= 0 && fed[i]) emptyFed.push_back(j);
    }
    std::vector<std::string> oldNames;
    for (const Joint& j : old->joints) oldNames.push_back(j.name);
    std::string s = "\"joints\":[";
    for (size_t i = 0; i < ids.size(); ++i) s += (i ? "," : "") + std::to_string(ids[i]);
    s += "],\"conform\":{\"fit\":{\"mapped\":" + std::to_string(fit.mapped) + ",\"proportional\":" + std::to_string(fit.proportional) +
         ",\"extrapolated\":" + std::to_string(fit.extrapolated) + ",\"pairs\":" + std::to_string(fit.pairs) + ",\"middle\":" + Num(fit.middle) +
         ",\"worstAsymmetry\":" + Num(fit.worstAsymmetry) + ",\"worstPair\":" +
         (fit.worstPair >= 0 ? "\"" + tpl.names[static_cast<size_t>(fit.worstPair)] + "\"" : std::string("null")) + ",\"scale\":" + Num(fit.scale) +
         ",\"plane\":\"" + (meshPlane ? "mesh" : "joints") + "\",\"mirrored\":" + std::to_string(mirror.paired) + ",\"shown\":" + std::to_string(mirror.shown) + ",\"snapped\":" + std::to_string(snapped.joints) + ",\"worstSnap\":" + Num(snapped.worst) +
         ",\"restMove\":{\"worst\":" + Num(restWorst) + ",\"joint\":" + (restJoint >= 0 ? json::Quote(tpl.names[static_cast<size_t>(restJoint)]) : std::string("null")) +
         ",\"why\":\"" + (restJoint < 0 || !options.symmetric ? "" : tpl.joints[static_cast<size_t>(restJoint)].side == 0 ? "middle" : "pair") +
         "\",\"moved\":" + std::to_string(restMoved) + "},\"centreFromPair\":[" + centreFromPair + "],\"centreFromPairs\":" + std::to_string(centreFromPairs) +
         ",\"matchRest\":{\"joints\":" + std::to_string(matched.joints) + ",\"worstTurn\":" + Num(matched.worstTurn) + ",\"joint\":" +
         (matched.worstJoint >= 0 ? json::Quote(names[static_cast<size_t>(matched.worstJoint)]) : std::string("null")) + ",\"stayed\":" + std::to_string(matched.stayed) + "}" +
         ",\"digits\":{\"chains\":" + std::to_string(digits.chains) + ",\"fitted\":" + std::to_string(digits.fitted) + ",\"tips\":" + std::to_string(digits.tips) +
         ",\"moved\":" + std::to_string(digits.moved) + ",\"worst\":" + Num(digits.worst) + ",\"joint\":" +
         (digits.worstJoint >= 0 ? json::Quote(names[static_cast<size_t>(digits.worstJoint)]) : std::string("null")) + ",\"skipped\":" + NameList(digits.skipped, names) + "}}";
    std::vector<int32_t> unmapped;
    for (size_t j = 0; j < nt; ++j) if (map[j].a < 0) unmapped.push_back(static_cast<int32_t>(j));
    // Each template joint fed from a body joint, and that joint: Pose Check
    // poses the body as it was through it.
    s += ",\"from\":{";
    bool firstFrom = true;
    for (size_t j = 0; j < nt; ++j) {
        if (map[j].a < 0) continue;
        s += std::string(firstFrom ? "" : ",") + Quoted(tpl.names[j]) + ":" + Quoted(old->joints[static_cast<size_t>(map[j].a)].name);
        firstFrom = false;
    }
    s += "}";
    s += ",\"unmapped\":" + NameList(unmapped, tpl.names) + ",\"missing\":[";
    for (size_t i = 0; i < missing.size(); ++i) s += (i ? "," : "") + Quoted(missing[i]);
    s += "]";
    s += ",\"placedOnBody\":[";
    for (size_t i = 0; i < placedAtBody.size(); ++i) s += (i ? "," : "") + Quoted(placedAtBody[i]);
    s += "]";
    s += ",\"kept\":{\"joints\":" + std::to_string(keptCount) + ",\"forMotion\":" + std::to_string(keptForMotion) + ",\"under\":" + CountsJson(keptUnder) + "}";
    // The template's twist and face joints: fed from a body joint the map
    // names, or placed (a twist on its limb sharing its weight, a face joint
    // by proportion with no weight).
    for (const char* group : {"twist", "face"}) {
        uint32_t all = 0, fromBody = 0;
        for (size_t j = 0; j < nt; ++j) {
            if (tpl.group[j] != group) continue;
            ++all;
            if (fed[j]) ++fromBody;
        }
        s += std::string(",\"") + group + "\":{\"joints\":" + std::to_string(all) + ",\"fed\":" + std::to_string(fromBody) +
             ",\"placed\":" + std::to_string(all - fromBody) + "}";
    }
    s += ",\"weights\":{\"vertices\":" + std::to_string(moved.vertices) + ",\"underWeightedBefore\":" + std::to_string(moved.underWeightedBefore) +
         ",\"lost\":" + std::to_string(moved.lost) + ",\"unweighted\":" + std::to_string(moved.unweighted) + ",\"split\":" + std::to_string(moved.split) +
         ",\"merged\":" + std::to_string(moved.merged) + ",\"folded\":" + std::to_string(folded) + ",\"foldedInto\":" + CountsJson(foldedInto) +
         ",\"helpers\":" + std::to_string(helpers) + ",\"viaAncestor\":" + CappedNames(moved.viaAncestor, oldNames) +
         ",\"viaAncestorCount\":" + std::to_string(moved.viaAncestor.size()) +
         ",\"orphaned\":" + CappedNames(moved.orphaned, oldNames) + ",\"empty\":" + NameList(moved.empty, names) +
         ",\"emptyFed\":" + NameList(emptyFed, names) +
         ",\"lostVertices\":" + IntList(moved.lostVertices) + "}";
    s += ",\"clips\":{\"carried\":" + std::to_string(carried.clips.size()) + ",\"tracks\":" + std::to_string(carried.tracks) +
         ",\"composed\":" + std::to_string(carried.composedFrom.size()) + ",\"composedFrom\":" + CappedNames(carried.composedFrom, oldNames) +
         ",\"lost\":" + std::to_string(carried.lostFrom.size()) + ",\"lostFrom\":" + CappedNames(carried.lostFrom, oldNames) +
         ",\"lostTranslations\":" + std::to_string(carried.lostTranslations) + ",\"twistTracks\":" + std::to_string(twistTracks) +
         ",\"drift\":{\"worst\":" + Num(drift.worst) + ",\"joint\":" +
         (drift.joint >= 0 ? Quoted(names[static_cast<size_t>(drift.joint)]) : std::string("null")) + ",\"clip\":" +
         (drift.joint >= 0 ? Quoted(drift.clip) : std::string("null")) + ",\"frame\":" + std::to_string(drift.frame) + "}" +
         ",\"skinDrift\":{\"worst\":" + Num(skin.worst) + ",\"vertex\":" + std::to_string(skin.vertex) + ",\"joint\":" +
         (skin.vertex >= 0 ? Quoted(skin.joint) : std::string("null")) + ",\"part\":" + (skin.vertex >= 0 ? Quoted(skin.part) : std::string("null")) +
         ",\"clip\":" + (skin.vertex >= 0 ? Quoted(skin.clip) : std::string("null")) + ",\"frame\":" + std::to_string(skin.frame) +
         ",\"vertices\":" + std::to_string(skin.vertices) + ",\"frames\":" + std::to_string(skin.frames) + "}}";
    // Body joints that became no joint of their own (no entry placed at or
    // weighted from them, not kept): folded, helpers and the like.
    const size_t droppedJoints = static_cast<size_t>(std::count(heirOf.begin(), heirOf.end(), -1));
    s += ",\"dropped\":{\"joints\":" + std::to_string(droppedJoints) + ",\"clips\":" + std::to_string(dropClips ? old->clips.size() : 0) +
         ",\"controls\":" + (old->controls.empty() && old->settings.empty() ? "false" : "true") + "}}";
    out.factsJson = std::move(s);
    return true;
}

} // namespace magerie::mesh
