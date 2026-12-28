// A map proposed from a body's joint names, chains and places
// (ProposeMap.h). Read only: the mesh is not touched.

#include "mesh/retarget/ProposeMap.h"

#include "json/Json.h"
#include "mesh/MeshData.h"
#include "mesh/MeshRig.h"
#include "mesh/retarget/RetargetText.h"

#include <algorithm>
#include <cctype>
#include <cmath>
#include <map>
#include <string>
#include <vector>

namespace magerie::mesh {

namespace {

using retarget::text::Num;
using retarget::text::Quoted;

// A body joint as the proposal reads it.
struct BodyJoint {
    std::string name;
    std::string key;     // the name without prefix and side, small letters and digits only
    int number = -1;     // a number ending the key (Spine2, thumb_01), -1 for none
    Side side = Side::Centre;
    int depth = 0;
    bool weighted = false;
    bool end = false;    // a tip joint (HeadTop_End, a finger's _end, a nub)
    double place[3] = {0, 0, 0};  // a share of the height: x from the middle, y from the feet
};

struct TemplateJoint {
    std::string name;
    std::string parent;
    double at[3] = {0, 0, 0};
    bool face = false;
    bool socket = false;
    bool twist = false;
};

bool Has(const std::string& s, const char* word) { return s.find(word) != std::string::npos; }

// The longest start every joint name shares, ending at : _ or |; empty when
// the names share none or one joint is only that.
std::string SharedPrefix(const Rig& rig) {
    if (rig.joints.size() < 2) return "";
    std::string prefix = rig.joints[0].name;
    for (const Joint& j : rig.joints) {
        size_t i = 0;
        while (i < prefix.size() && i < j.name.size() && prefix[i] == j.name[i]) ++i;
        prefix.resize(i);
    }
    while (!prefix.empty() && prefix.back() != ':' && prefix.back() != '_' && prefix.back() != '|') prefix.pop_back();
    for (const Joint& j : rig.joints)
        if (j.name.size() <= prefix.size()) return "";
    return prefix;
}

// The role a key names: a template joint's name with no side, or a chain
// ("spine", "neck", a finger), or empty. Order matters: forearm before arm,
// upleg before leg, a finger before hand, eyelid and eyebrow before eye.
std::string RoleOf(const std::string& k) {
    // A socket goes by its own name only (socket_chest is no chest).
    if (k.rfind("socket", 0) == 0) return "";
    if (Has(k, "metacarpal") || (Has(k, "ik") && k.size() <= 6) || Has(k, "pole") || Has(k, "target")) return "";
    if (Has(k, "twist") || Has(k, "roll")) {
        // A limb's bones by number too: Arm1Twist the upper arm's, Arm2Twist the forearm's, Leg1Twist the thigh's.
        if (Has(k, "forearm") || Has(k, "lowerarm") || Has(k, "arm2")) return "forearm.twist";
        if (Has(k, "arm")) return "arm.twist";
        if (Has(k, "thigh") || Has(k, "upleg") || Has(k, "upperleg") || Has(k, "leg1")) return "thigh.twist";
        return "";
    }
    if (Has(k, "thumb")) return "thumb";
    if (Has(k, "index")) return "index";
    if (Has(k, "middle")) return "middle";
    if (Has(k, "ring")) return "ring";
    if (Has(k, "pinky") || Has(k, "little")) return "pinky";
    if (Has(k, "forearm") || Has(k, "lowerarm") || Has(k, "elbow")) return "forearm";
    if (k == "arm" || Has(k, "upperarm") || Has(k, "uparm")) return "arm";
    if (Has(k, "clavicle") || Has(k, "collar") || Has(k, "shoulder")) return "shoulder";
    if (Has(k, "hand") || Has(k, "wrist")) return "hand";
    if (Has(k, "upleg") || Has(k, "thigh") || Has(k, "upperleg")) return "thigh";
    if (Has(k, "toe") || k == "ball") return "toe";
    if (Has(k, "foot") || Has(k, "ankle")) return "foot";
    if (Has(k, "calf") || Has(k, "shin") || Has(k, "lowerleg") || Has(k, "knee") || k == "leg") return "shin";
    if (Has(k, "hips") || Has(k, "pelvis") || k == "hip") return "pelvis";
    if (Has(k, "spine") || Has(k, "chest") || Has(k, "torso") || Has(k, "abdomen")) return "spine";
    if (Has(k, "neck")) return "neck";
    if (Has(k, "jaw")) return "jaw";
    if (Has(k, "lid")) return "lid";
    if (Has(k, "brow")) return "brow";
    if (Has(k, "eye")) return "eye";
    if (Has(k, "nose")) return "nose";
    if (Has(k, "cheek")) return "cheek";
    if (Has(k, "lip") || Has(k, "mouth")) {
        if (Has(k, "corner")) return "lipCorner";
        if (Has(k, "upper") || Has(k, "top")) return "lip.upper";
        if (Has(k, "lower") || Has(k, "bottom") || Has(k, "bot")) return "lip.lower";
        return "";
    }
    if (k == "head") return "head";
    if (k == "root") return "root";
    return "";
}

// A template joint's role: its name with no side, a finger's without its number.
std::string TemplateRole(const std::string& name, int& number) {
    std::string base = WithSide(name, Side::Centre);
    number = -1;
    if (!base.empty() && std::isdigit(static_cast<unsigned char>(base.back()))) {
        number = base.back() - '0';
        base.pop_back();
    }
    return base;
}

} // namespace

std::string ProposeMapJson(const MeshData& mesh, const json::Value& templ, std::string& error) {
    const Rig* rig = mesh.GetRig();
    if (!rig || rig->joints.empty()) {
        error = "proposeMap: the mesh has no skeleton";
        return "";
    }
    const json::Value* tjoints = templ.FindArray("joints");
    if (!tjoints || tjoints->AsArray().empty()) {
        error = "proposeMap: the template has no joints";
        return "";
    }

    // The body's size: its vertices (else its joints).
    double lo[3] = {1e30, 1e30, 1e30}, hi[3] = {-1e30, -1e30, -1e30};
    const auto grow = [&](const float* p) {
        for (int k = 0; k < 3; ++k) { lo[k] = std::min(lo[k], double(p[k])); hi[k] = std::max(hi[k], double(p[k])); }
    };
    for (const auto& v : mesh.Vertices()) grow(v.co);
    if (mesh.Vertices().empty()) for (const Joint& j : rig->joints) grow(j.at);
    const double height = std::max(hi[1] - lo[1], 1e-6);
    const double middleX = (lo[0] + hi[0]) / 2, middleZ = (lo[2] + hi[2]) / 2;

    // The body's joints, read.
    const size_t n = rig->joints.size();
    const std::string prefix = SharedPrefix(*rig);
    std::vector<BodyJoint> body(n);
    std::vector<bool> weighted(n, false);
    for (const VertexWeights& w : mesh.Weights())
        for (int k = 0; k < 4; ++k)
            if (w.weight[k] > 0 && w.joint[k] < n) weighted[w.joint[k]] = true;
    for (size_t j = 0; j < n; ++j) {
        const Joint& joint = rig->joints[j];
        BodyJoint& b = body[j];
        b.name = joint.name;
        const std::string bare = joint.name.substr(prefix.size());
        b.side = SideOf(bare);
        for (char ch : WithSide(bare, Side::Centre))
            if (std::isalnum(static_cast<unsigned char>(ch))) b.key += static_cast<char>(std::tolower(static_cast<unsigned char>(ch)));
        size_t digits = b.key.size();
        while (digits > 0 && std::isdigit(static_cast<unsigned char>(b.key[digits - 1]))) --digits;
        if (digits < b.key.size() && digits > 0) {
            b.number = std::atoi(b.key.c_str() + digits);
            b.key.resize(digits);
        }
        // A tip that carries weight is a finger's last joint (ThumbTip), not a nub.
        b.end = (b.key.size() > 3 && b.key.compare(b.key.size() - 3, 3, "end") == 0) || Has(b.key, "nub") || (Has(b.key, "tip") && !weighted[j]);
        b.depth = joint.parent >= 0 ? body[static_cast<size_t>(joint.parent)].depth + 1 : 0;
        b.weighted = weighted[j];
        b.place[0] = (joint.at[0] - middleX) / height;
        b.place[1] = (joint.at[1] - lo[1]) / height;
        b.place[2] = (joint.at[2] - middleZ) / height;
    }
    const auto under = [&](size_t j, size_t ancestor) {
        for (int32_t p = rig->joints[j].parent; p >= 0; p = rig->joints[static_cast<size_t>(p)].parent)
            if (static_cast<size_t>(p) == ancestor) return true;
        return false;
    };

    // The template's centre and left joints.
    std::vector<TemplateJoint> tmpl;
    for (const json::Value& v : tjoints->AsArray()) {
        if (!v.IsObject()) continue;
        TemplateJoint t;
        t.name = v.StringOr("name", "");
        t.parent = v.StringOr("parent", "");
        retarget::V3 at{};
        if (retarget::text::Vec3Of(v.Find("at"), at)) for (int k = 0; k < 3; ++k) t.at[k] = at[k];
        t.face = v.StringOr("group", "") == "face";
        t.socket = t.name.rfind("socket.", 0) == 0;
        t.twist = v.FindObject("twist") != nullptr;
        if (!t.name.empty() && SideOf(t.name) != Side::Right) tmpl.push_back(t);
    }

    // By name: each role's candidates on the centre or the left.
    std::map<std::string, std::vector<size_t>> byRole;
    for (size_t j = 0; j < n; ++j) {
        const BodyJoint& b = body[j];
        if (b.end) continue;
        const std::string role = RoleOf(b.key);
        if (!role.empty() && b.side != Side::Right) byRole[role].push_back(j);
    }
    // Joints by depth, then by number, then by place in the skeleton.
    for (auto& [role, list] : byRole)
        std::stable_sort(list.begin(), list.end(), [&](size_t a, size_t b) {
            return body[a].depth != body[b].depth ? body[a].depth < body[b].depth : body[a].number < body[b].number;
        });

    std::map<std::string, size_t> chosen;           // template joint -> body joint
    std::map<std::string, std::string> how;         // template joint -> by
    std::vector<bool> used(n, false);
    std::string alternatives;
    const auto take = [&](const std::string& t, size_t j, const char* by) {
        chosen[t] = j;
        how[t] = by;
        used[j] = true;
    };
    for (const TemplateJoint& t : tmpl) {
        if (t.socket) continue;
        int number = -1;
        const std::string role = TemplateRole(t.name, number);
        const bool left = SideOf(t.name) == Side::Left;
        std::vector<size_t> list;
        auto it = byRole.find(role == "chest" ? "spine" : role);
        if (it != byRole.end())
            for (size_t j : it->second)
                if (!used[j] && (left ? body[j].side == Side::Left : body[j].side == Side::Centre)) list.push_back(j);
        if (list.empty()) continue;
        if (role == "spine") {
            take(t.name, list.front(), list.size() > 1 ? "chain" : "name");
        } else if (role == "chest") {
            // The last spine joint on the way to the neck: a helper chain off
            // the chest (Chest.01 to Chest.12) is no chest.
            size_t pick = list.back();
            const auto necks = byRole.find("neck");
            if (necks != byRole.end() && !necks->second.empty()) {
                for (auto k = list.rbegin(); k != list.rend(); ++k)
                    if (under(necks->second.front(), *k)) { pick = *k; break; }
            }
            take(t.name, pick, "chain");
        } else if (number >= 1) {
            // A finger: the next of its joints by depth (the list's order), under the hand when it is mapped.
            const auto hand = chosen.find(WithSide("hand", Side::Left));
            std::vector<size_t> chain;
            for (size_t j : list)
                if (hand == chosen.end() || under(j, hand->second)) chain.push_back(j);
            if (chain.empty()) continue;
            take(t.name, chain.front(), number == 1 ? "name" : "chain");
        } else {
            take(t.name, list.front(), "name");
            if (list.size() > 1 && role != "spine") {
                std::string others;
                for (size_t k = 1; k < list.size() && k < 5; ++k) others += std::string(others.empty() ? "" : ",") + Quoted(body[list[k]].name);
                alternatives += std::string(alternatives.empty() ? "" : ",") + "{\"template\":" + Quoted(t.name) + ",\"chosen\":" + Quoted(body[list.front()].name) +
                                ",\"others\":[" + others + "]}";
            }
        }
    }

    // Sockets by name alone: a body joint whose key is the socket's own
    // (socket_hand_l for socket.hand.L), on its side; a socket rests where
    // the body puts it, so never by place.
    for (const TemplateJoint& t : tmpl) {
        if (!t.socket) continue;
        std::string key;
        for (char ch : WithSide(t.name, Side::Centre))
            if (std::isalnum(static_cast<unsigned char>(ch))) key += static_cast<char>(std::tolower(static_cast<unsigned char>(ch)));
        const bool left = SideOf(t.name) == Side::Left;
        for (size_t j = 0; j < n; ++j) {
            const BodyJoint& b = body[j];
            std::string full = b.key;
            if (b.number >= 0) full += std::to_string(b.number);
            if (used[j] || full != key || (left ? b.side != Side::Left : b.side != Side::Centre)) continue;
            take(t.name, j, "name");
            break;
        }
    }

    // The body's left: the side its left-named joints sit on.
    double leftX = 0;
    for (const auto& [t, j] : chosen) if (SideOf(t) == Side::Left) leftX += body[j].place[0];
    const double flip = leftX < 0 ? -1 : 1;
    const auto distance = [&](const TemplateJoint& t, size_t j) {
        const double dx = body[j].place[0] * flip - t.at[0], dy = body[j].place[1] - t.at[1], dz = (body[j].place[2] - t.at[2]) * 0.5;
        return std::sqrt(dx * dx + dy * dy + dz * dz);
    };

    // By position: an unmapped template joint takes the nearest unused
    // joint below its nearest mapped template ancestor's body joint (the
    // whole body when none is mapped), within 8% of the height.
    std::map<std::string, const TemplateJoint*> byName;
    for (const TemplateJoint& t : tmpl) byName[t.name] = &t;
    for (const TemplateJoint& t : tmpl) {
        if (chosen.count(t.name) || t.face || t.socket || t.twist || t.name == "root") continue;
        size_t above = n;
        for (auto a = byName.find(t.parent); a != byName.end(); a = byName.find(a->second->parent)) {
            const auto c = chosen.find(a->first);
            if (c != chosen.end()) { above = c->second; break; }
        }
        const bool left = SideOf(t.name) == Side::Left;
        double best = 0.08;
        size_t pick = n;
        for (size_t j = 0; j < n; ++j) {
            if (used[j] || body[j].end || (above < n && !under(j, above))) continue;
            // On its side: a left joint past 1% of the height on the body's left, a centre one within 2% of the middle.
            if (left ? body[j].place[0] * flip <= 0.01 : std::fabs(body[j].place[0]) >= 0.02) continue;
            const double d = distance(t, j);
            if (d < best) { best = d; pick = j; }
        }
        if (pick < n) take(t.name, pick, "position");
    }

    // A left entry whose body joint names no side cannot be mirrored by
    // name: its right twin is the unused joint nearest its mirrored place,
    // within 2% of the height, given as an entry of its own.
    std::vector<std::pair<std::string, size_t>> twins;
    for (const TemplateJoint& t : tmpl) {
        const auto c = chosen.find(t.name);
        if (c == chosen.end() || SideOf(t.name) != Side::Left || body[c->second].side != Side::Centre) continue;
        const BodyJoint& b = body[c->second];
        double best = 0.02;
        size_t pick = n;
        for (size_t j = 0; j < n; ++j) {
            if (used[j] || body[j].end) continue;
            const double dx = body[j].place[0] + b.place[0], dy = body[j].place[1] - b.place[1], dz = body[j].place[2] - b.place[2];
            const double d = std::sqrt(dx * dx + dy * dy + dz * dz);
            if (d < best) { best = d; pick = j; }
        }
        if (pick < n) {
            used[pick] = true;
            twins.emplace_back(TwinName(t.name), pick);
        }
    }

    // The answer, in the template's order.
    std::string joints, matched, unplaced;
    for (const TemplateJoint& t : tmpl) {
        const auto c = chosen.find(t.name);
        if (c == chosen.end()) {
            // A socket left out sits by the template's proportions, as ever: not a gap.
            if (t.socket) continue;
            unplaced += std::string(unplaced.empty() ? "" : ",") + Quoted(t.name);
            continue;
        }
        const BodyJoint& b = body[c->second];
        const std::string entry = b.weighted ? Quoted(b.name) : "{\"at\":" + Quoted(b.name) + ",\"weights\":null}";
        joints += std::string(joints.empty() ? "" : ",") + Quoted(t.name) + ":" + entry;
        matched += std::string(matched.empty() ? "" : ",") + "{\"template\":" + Quoted(t.name) + ",\"body\":" + Quoted(b.name) +
                   ",\"by\":\"" + how[t.name] + "\",\"distance\":" + Num(distance(t, c->second)) + ",\"weighted\":" + (b.weighted ? "true" : "false") + "}";
    }
    for (const auto& [name, j] : twins) {
        const BodyJoint& b = body[j];
        joints += "," + Quoted(name) + ":" + (b.weighted ? Quoted(b.name) : "{\"at\":" + Quoted(b.name) + ",\"weights\":null}");
        matched += ",{\"template\":" + Quoted(name) + ",\"body\":" + Quoted(b.name) + ",\"by\":\"mirror\",\"distance\":0,\"weighted\":" + (b.weighted ? "true" : "false") + "}";
    }
    // Body joints the map leaves out: each with its nearest mapped ancestor
    // (where a weighted one's weight goes, folded, unless kept).
    std::vector<int32_t> heirOf(n, -1);
    for (const auto& [t, j] : chosen) heirOf[j] = static_cast<int32_t>(j);
    std::string unused;
    bool faceKept = false;
    const auto head = chosen.find("head");
    for (size_t j = 0; j < n; ++j) {
        if (used[j]) continue;
        // A right joint whose left twin is mapped is mapped by the mirror.
        if (body[j].side == Side::Right) {
            const std::string twin = TwinName(body[j].name);
            const int32_t t = twin.empty() ? -1 : rig->JointIndex(twin);
            if (t >= 0 && used[static_cast<size_t>(t)]) continue;
        }
        int32_t a = rig->joints[j].parent;
        while (a >= 0 && !used[static_cast<size_t>(a)]) a = rig->joints[static_cast<size_t>(a)].parent;
        if (head != chosen.end() && body[j].weighted && under(j, head->second)) faceKept = true;
        unused += std::string(unused.empty() ? "" : ",") + "{\"joint\":" + Quoted(body[j].name) + ",\"weighted\":" + (body[j].weighted ? "true" : "false") +
                  ",\"under\":" + (a >= 0 ? Quoted(body[static_cast<size_t>(a)].name) : std::string("null")) + "}";
    }
    std::string out = "{\"joints\":{" + joints + "}";
    if (faceKept) out += ",\"keep\":[{\"under\":" + Quoted(body[head->second].name) + "}]";
    out += ",\"prefix\":" + Quoted(prefix) + ",\"left\":\"" + (flip > 0 ? "+x" : "-x") + "\",\"matched\":[" + matched + "],\"unplaced\":[" + unplaced +
           "],\"unused\":[" + unused + "],\"alternatives\":[" + alternatives + "]}";
    return out;
}

} // namespace magerie::mesh
