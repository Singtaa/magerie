// The .glb import (MeshGltf.h): ReadGlb, ReadGlbPicture, ReadGlbPictures and ReadGlbGlows.
// The writer is MeshGltf.cpp.

#include "mesh/MeshGltf.h"
#include "mesh/MeshGltfRead.h"

#include "json/Json.h"
#include "mesh/MeshDraw.h"
#include "mesh/MeshRig.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <map>
#include <optional>
#include <unordered_map>

namespace magerie::mesh {

using namespace gltf;

namespace {

struct Placed {
    double mesh = -1;
    double skin = -1;
    Mat4 world{};
    double node = -1;
    bool visible = true;
    std::string folder;   // the grouping nodes above it (named mesh-less nodes, not joints), "Body/Arms"; "" for none
};

// A name the mesh can keep: the file's, with what a layer name may not hold
// turned to _, and a number after it when another has it already.
std::string KeptName(const std::string& given, const char* fallback, size_t index, std::vector<std::string>& taken, bool joint = false) {
    std::string name;
    for (char ch : given) {
        // A joint keeps any printable character but " and \ (IsJointName).
        const bool ok = joint ? ch >= ' ' && ch <= '~' && ch != '"' && ch != '\\'
                              : (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || ch == '_' || ch == '-' || ch == '.';
        if (name.size() < 56) name += ok ? ch : '_';
    }
    if (name.empty()) name = fallback + std::to_string(index);
    std::string unique = name;
    for (int n = 2; std::find(taken.begin(), taken.end(), unique) != taken.end(); ++n) unique = name + "." + std::to_string(n);
    taken.push_back(unique);
    return unique;
}

// One animated value of a node: a sampler's times and keys.
struct Channel {
    GlbReader::View in, out;
    int mode = 0;  // 0 linear, 1 step, 2 cubic spline (read as its keys, linear between)
    bool Sample(double time, size_t width, double* value) const {
        if (in.count == 0) return false;
        const auto key = [&](size_t i, double* to) {
            const size_t at = mode == 2 ? i * 3 + 1 : i;
            for (size_t k = 0; k < width; ++k) to[k] = GlbReader::Component(out, at, static_cast<int>(k));
        };
        size_t lo = 0, hi = in.count - 1;
        if (time <= GlbReader::Component(in, 0, 0)) hi = 0;
        else if (time >= GlbReader::Component(in, hi, 0)) lo = hi;
        else {
            while (hi - lo > 1) {
                const size_t mid = (lo + hi) / 2;
                (GlbReader::Component(in, mid, 0) <= time ? lo : hi) = mid;
            }
        }
        double a[4], b[4];
        key(lo, a);
        if (lo == hi || mode == 1) {
            for (size_t k = 0; k < width; ++k) value[k] = a[k];
            return true;
        }
        key(hi, b);
        const double t0 = GlbReader::Component(in, lo, 0), t1 = GlbReader::Component(in, hi, 0);
        const double t = t1 > t0 ? (time - t0) / (t1 - t0) : 0;
        if (width == 4) {
            double dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
            if (dot < 0) {
                for (double& c : b) c = -c;
                dot = -dot;
            }
            const double angle = std::acos(std::min(1.0, dot)), s = std::sin(angle);
            const double wa = s > 1e-6 ? std::sin((1 - t) * angle) / s : 1 - t, wb = s > 1e-6 ? std::sin(t * angle) / s : t;
            for (size_t k = 0; k < 4; ++k) value[k] = wa * a[k] + wb * b[k];
        } else {
            for (size_t k = 0; k < width; ++k) value[k] = a[k] + (b[k] - a[k]) * t;
        }
        return true;
    }
};

struct NodeChannels {
    const Channel* turn = nullptr;
    const Channel* place = nullptr;
    const Channel* scale = nullptr;
};

// The file's first skin as a rig, and what its vertices need to be read
// through it. Joints rest unturned in a rig, so the file's rest rotations
// are folded into the vertices' rest places and each clip's keys.
struct SkinRead {
    std::shared_ptr<Rig> rig;
    std::vector<int32_t> nodeOf;      // a rig joint's node
    std::vector<int32_t> jointOfSlot; // the skin's joint list -> the rig's
    std::vector<Mat4> restSkin;       // a slot's rest world matrix times its inverse bind
    std::vector<int32_t> parentNode;  // every node's parent, -1 for a root
    std::vector<Mat4> restWorld;      // a rig joint's rest world matrix
};

Mat4 WorldOf(const GlbReader& r, const std::vector<int32_t>& parentNode, int32_t node, const std::map<int32_t, NodeChannels>* moving, double time, int depth = 0) {
    const json::Value* n = r.At("nodes", node);
    Mat4 local = {1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1};
    if (n && n->IsObject()) {
        const auto found = moving ? moving->find(node) : std::map<int32_t, NodeChannels>::const_iterator();
        if (moving && found != moving->end()) {
            double t[3] = {0, 0, 0}, q[4] = {0, 0, 0, 1}, s[3] = {1, 1, 1};
            Numbers(n->Find("translation"), 3, t);
            Numbers(n->Find("rotation"), 4, q);
            Numbers(n->Find("scale"), 3, s);
            if (found->second.place) found->second.place->Sample(time, 3, t);
            if (found->second.turn) found->second.turn->Sample(time, 4, q);
            if (found->second.scale) found->second.scale->Sample(time, 3, s);
            const double length = std::sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
            for (int k = 0; k < 4; ++k) q[k] = length > 1e-12 ? q[k] / length : (k == 3 ? 1.0 : 0.0);
            local = FromTrs(t, q, s);
        } else {
            local = Local(*n);
        }
    }
    const int32_t parent = node >= 0 && node < static_cast<int32_t>(parentNode.size()) ? parentNode[static_cast<size_t>(node)] : -1;
    return parent < 0 || depth > 64 ? local : Mul(WorldOf(r, parentNode, parent, moving, time, depth + 1), local);
}

bool ReadSkin(GlbReader& r, double skinIndex, SkinRead& out) {
    const json::Value* skin = r.At("skins", skinIndex);
    const json::Value* joints = skin && skin->IsObject() ? skin->FindArray("joints") : nullptr;
    const json::Value* nodes = r.root->FindArray("nodes");
    if (!joints || !nodes || joints->AsArray().empty()) return true;  // no skin to read: a plain mesh
    const size_t slots = joints->AsArray().size(), nodeCount = nodes->AsArray().size();
    if (slots > 4096) return r.Fail("the file's skin has more than 4096 joints");
    out.parentNode.assign(nodeCount, -1);
    for (size_t n = 0; n < nodeCount; ++n) {
        const json::Value* kids = nodes->AsArray()[n].IsObject() ? nodes->AsArray()[n].FindArray("children") : nullptr;
        if (!kids) continue;
        for (const json::Value& k : kids->AsArray()) {
            if (k.IsNumber() && k.AsNumber() >= 0 && k.AsNumber() < static_cast<double>(nodeCount)) out.parentNode[static_cast<size_t>(k.AsNumber())] = static_cast<int32_t>(n);
        }
    }
    std::vector<int32_t> slotOfNode(nodeCount, -1), nodeOfSlot(slots, -1);
    for (size_t s = 0; s < slots; ++s) {
        const json::Value& j = joints->AsArray()[s];
        if (!j.IsNumber() || !(j.AsNumber() >= 0) || j.AsNumber() >= static_cast<double>(nodeCount)) return r.Fail("the file's skin names a joint that is not one of its nodes");
        nodeOfSlot[s] = static_cast<int32_t>(j.AsNumber());
        if (slotOfNode[static_cast<size_t>(nodeOfSlot[s])] == -1) slotOfNode[static_cast<size_t>(nodeOfSlot[s])] = static_cast<int32_t>(s);
    }
    GlbReader::View binds;
    const json::Value* bindIndex = skin->Find("inverseBindMatrices");
    const bool hasBinds = bindIndex && bindIndex->IsNumber();
    if (hasBinds) {
        if (!r.Accessor(bindIndex->AsNumber(), "inverse bind matrices", binds)) return false;
        if (binds.componentType != 5126 || binds.components != 16 || binds.count < slots) return r.Fail("the file's inverse bind matrices do not match its joints");
    }
    // A slot's nearest ancestor that is a joint too.
    const auto parentSlot = [&](size_t s) {
        int32_t node = out.parentNode[static_cast<size_t>(nodeOfSlot[s])];
        for (int depth = 0; node >= 0 && depth < 64; ++depth) {
            if (slotOfNode[static_cast<size_t>(node)] != -1) return slotOfNode[static_cast<size_t>(node)];
            node = out.parentNode[static_cast<size_t>(node)];
        }
        return -1;
    };
    // The rig's order: the file's, but a parent always before its children.
    out.rig = std::make_shared<Rig>();
    out.jointOfSlot.assign(slots, -1);
    out.restSkin.resize(slots);
    std::vector<std::string> taken;
    for (size_t placed = 0, pass = 0; placed < slots && pass <= slots; ++pass) {
        for (size_t s = 0; s < slots; ++s) {
            if (out.jointOfSlot[s] != -1) continue;
            // A node listed twice is one joint.
            const int32_t first = slotOfNode[static_cast<size_t>(nodeOfSlot[s])];
            if (first != static_cast<int32_t>(s)) {
                if (out.jointOfSlot[static_cast<size_t>(first)] == -1) continue;
                out.jointOfSlot[s] = out.jointOfSlot[static_cast<size_t>(first)];
                ++placed;
                continue;
            }
            const int32_t parent = parentSlot(s);
            if (parent != -1 && out.jointOfSlot[static_cast<size_t>(parent)] == -1) continue;
            const Mat4 world = WorldOf(r, out.parentNode, nodeOfSlot[s], nullptr, 0);
            Joint joint;
            const json::Value& node = nodes->AsArray()[static_cast<size_t>(nodeOfSlot[s])];
            joint.name = KeptName(node.IsObject() ? node.StringOr("name", "") : "", "joint", out.rig->joints.size(), taken, true);
            joint.parent = parent == -1 ? -1 : out.jointOfSlot[static_cast<size_t>(parent)];
            for (int k = 0; k < 3; ++k) joint.at[k] = static_cast<float>(world[static_cast<size_t>(12 + k)]);
            if (!std::isfinite(joint.at[0]) || !std::isfinite(joint.at[1]) || !std::isfinite(joint.at[2])) return r.Fail("the file's skin has a joint whose place is not a number");
            out.jointOfSlot[s] = static_cast<int32_t>(out.rig->joints.size());
            out.rig->joints.push_back(std::move(joint));
            out.nodeOf.push_back(nodeOfSlot[s]);
            out.restWorld.push_back(world);
            ++placed;
        }
    }
    for (size_t s = 0; s < slots; ++s) {
        if (out.jointOfSlot[s] == -1) return r.Fail("the file's skin has joints that are each other's parents");
    }
    // A node under a joint that is in no skin's list and carries nothing
    // (a socket: socket_back, a weapon point) is a joint too, unweighted, so
    // a part or a prop can sit on it; parents before children.
    std::vector<int32_t> jointOfNode(nodeCount, -1);
    for (size_t j = 0; j < out.nodeOf.size(); ++j) jointOfNode[static_cast<size_t>(out.nodeOf[j])] = static_cast<int32_t>(j);
    for (bool grew = true; grew && out.rig->joints.size() < 4096;) {
        grew = false;
        for (size_t n = 0; n < nodeCount; ++n) {
            const json::Value& node = nodes->AsArray()[n];
            const int32_t parent = out.parentNode[n];
            if (jointOfNode[n] != -1 || parent < 0 || jointOfNode[static_cast<size_t>(parent)] == -1 || !node.IsObject()) continue;
            if (node.Find("mesh") || node.Find("camera") || node.Find("skin")) continue;
            const Mat4 world = WorldOf(r, out.parentNode, static_cast<int32_t>(n), nullptr, 0);
            Joint joint;
            joint.name = KeptName(node.StringOr("name", ""), "joint", out.rig->joints.size(), taken, true);
            joint.parent = jointOfNode[static_cast<size_t>(parent)];
            for (int k = 0; k < 3; ++k) joint.at[k] = static_cast<float>(world[static_cast<size_t>(12 + k)]);
            if (!std::isfinite(joint.at[0]) || !std::isfinite(joint.at[1]) || !std::isfinite(joint.at[2])) return r.Fail("the file has a joint whose place is not a number");
            jointOfNode[n] = static_cast<int32_t>(out.rig->joints.size());
            out.rig->joints.push_back(std::move(joint));
            out.nodeOf.push_back(static_cast<int32_t>(n));
            out.restWorld.push_back(world);
            grew = true;
        }
    }
    for (size_t s = 0; s < slots; ++s) {
        Mat4 bind = {1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1};
        if (hasBinds) {
            for (int k = 0; k < 16; ++k) bind[static_cast<size_t>(k)] = GlbReader::Component(binds, s, k);
            out.restSkin[s] = Mul(out.restWorld[static_cast<size_t>(out.jointOfSlot[s])], bind);
        } else {
            out.restSkin[s] = out.restWorld[static_cast<size_t>(out.jointOfSlot[s])];
        }
    }
    return true;
}

// The file's animations as the rig's clips: each sampled a frame, and every
// joint's turn and place worked out against its unturned rest.
bool ReadClips(GlbReader& r, SkinRead& skin, uint32_t& keys) {
    const json::Value* animations = r.root->FindArray("animations");
    if (!animations) return true;
    Rig& rig = *skin.rig;
    const size_t joints = rig.joints.size();
    std::vector<std::array<double, 4>> restTurn(joints);
    for (size_t j = 0; j < joints; ++j) TurnOf(skin.restWorld[j], restTurn[j].data());
    std::vector<std::string> taken;
    for (size_t ai = 0; ai < animations->AsArray().size() && rig.clips.size() < 4096; ++ai) {
        const json::Value& animation = animations->AsArray()[ai];
        const json::Value* channels = animation.IsObject() ? animation.FindArray("channels") : nullptr;
        const json::Value* samplers = animation.IsObject() ? animation.FindArray("samplers") : nullptr;
        if (!channels || !samplers) continue;
        std::vector<Channel> read;
        read.reserve(channels->AsArray().size());
        std::map<int32_t, NodeChannels> moving;
        double length = 0;
        for (const json::Value& ch : channels->AsArray()) {
            const json::Value* target = ch.IsObject() ? ch.FindObject("target") : nullptr;
            const double samplerIndex = ch.IsObject() ? ch.NumberOr("sampler", -1) : -1;
            if (!target || !target->Find("node") || !target->Find("node")->IsNumber() || !(samplerIndex >= 0) || samplerIndex >= static_cast<double>(samplers->AsArray().size())) continue;
            const std::string path = target->StringOr("path", "");
            const size_t width = path == "rotation" ? 4 : path == "translation" || path == "scale" ? 3 : 0;
            if (width == 0) continue;
            const json::Value& sampler = samplers->AsArray()[static_cast<size_t>(samplerIndex)];
            if (!sampler.IsObject()) continue;
            Channel c;
            const std::string mode = sampler.StringOr("interpolation", "LINEAR");
            c.mode = mode == "STEP" ? 1 : mode == "CUBICSPLINE" ? 2 : 0;
            if (!r.Accessor(sampler.NumberOr("input", -1), "animation times", c.in) || !r.Accessor(sampler.NumberOr("output", -1), "animation keys", c.out)) return false;
            if (c.in.components != 1 || c.in.componentType != 5126 || c.out.components != static_cast<int>(width) || c.out.count < c.in.count * (c.mode == 2 ? 3 : 1)) {
                return r.Fail("the file's animation has keys that do not match their times");
            }
            if (c.in.count == 0) continue;
            const double last = GlbReader::Component(c.in, c.in.count - 1, 0);
            if (!std::isfinite(last)) return r.Fail("the file's animation has a time that is not a number");
            length = std::max(length, last);
            read.push_back(c);
            NodeChannels& node = moving[static_cast<int32_t>(target->Find("node")->AsNumber())];
            (width == 4 ? node.turn : path == "translation" ? node.place : node.scale) = &read.back();
        }
        if (read.empty()) continue;
        auto clip = std::make_shared<Clip>();
        const json::Value* extras = animation.FindObject("extras");
        // A file Magerie wrote says its rate; any other is read at 30 a second.
        const double fps = extras ? extras->NumberOr("fps", 30) : 30;
        clip->fps = static_cast<float>(std::isfinite(fps) && fps > 0 && fps <= 1000 ? fps : 30);
        const double frames = std::floor(length * clip->fps + 0.5) + 1;
        if (frames > 100000 || (frames * static_cast<double>(joints) * 7 + keys) > 20000000) return r.Fail("the file's animations are longer than this reader takes");
        clip->frames = static_cast<uint32_t>(frames);
        clip->name = KeptName(animation.StringOr("name", ""), "clip", ai, taken);
        clip->loop = extras && extras->BoolOr("loop", false);
        if (const json::Value* markers = extras ? extras->FindObject("markers") : nullptr) {
            std::vector<std::string> names;
            for (const auto& [name, when] : markers->AsObject()) {
                if (!when.IsNumber() || !std::isfinite(when.AsNumber()) || when.AsNumber() < 0 || when.AsNumber() > clip->Length() + 1e-6) continue;
                clip->markers.emplace_back(KeptName(name, "marker", names.size(), names), static_cast<float>(when.AsNumber()));
            }
            std::sort(clip->markers.begin(), clip->markers.end());
        }
        std::vector<Track> turns(joints), places(joints);
        std::vector<uint8_t> turned(joints, 0), moved(joints, 0);
        std::vector<std::array<double, 4>> worldTurn(joints);
        std::vector<std::array<double, 3>> worldPlace(joints);
        for (uint32_t f = 0; f < clip->frames; ++f) {
            const double time = f / static_cast<double>(clip->fps);
            for (size_t j = 0; j < joints; ++j) {
                const Mat4 world = WorldOf(r, skin.parentNode, skin.nodeOf[j], &moving, time);
                double now[4];
                TurnOf(world, now);
                const double back[4] = {-restTurn[j][0], -restTurn[j][1], -restTurn[j][2], restTurn[j][3]};
                TurnTimes(now, back, worldTurn[j].data());
                for (int k = 0; k < 3; ++k) worldPlace[j][static_cast<size_t>(k)] = world[static_cast<size_t>(12 + k)];
                // Against the parent: its turn undone.
                double turn[4], place[3];
                const int32_t parent = rig.joints[j].parent;
                float rest[3];
                if (parent == -1) {
                    for (int k = 0; k < 4; ++k) turn[k] = worldTurn[j][static_cast<size_t>(k)];
                    for (int k = 0; k < 3; ++k) {
                        place[k] = worldPlace[j][static_cast<size_t>(k)];
                        rest[k] = rig.joints[j].at[k];
                    }
                } else {
                    const std::array<double, 4>& up = worldTurn[static_cast<size_t>(parent)];
                    const double undo[4] = {-up[0], -up[1], -up[2], up[3]};
                    TurnTimes(undo, worldTurn[j].data(), turn);
                    double step[3];
                    for (int k = 0; k < 3; ++k) {
                        step[k] = worldPlace[j][static_cast<size_t>(k)] - worldPlace[static_cast<size_t>(parent)][static_cast<size_t>(k)];
                        rest[k] = rig.joints[j].at[k] - rig.joints[static_cast<size_t>(parent)].at[k];
                    }
                    TurnPoint(undo, step, place);
                }
                if (turn[3] < 0) for (double& c : turn) c = -c;
                if (f > 0) {
                    const float* prev = &turns[j].keys[static_cast<size_t>(f - 1) * 4];
                    if (prev[0] * turn[0] + prev[1] * turn[1] + prev[2] * turn[2] + prev[3] * turn[3] < 0) for (double& c : turn) c = -c;
                }
                for (int k = 0; k < 4; ++k) {
                    if (!std::isfinite(turn[k])) return r.Fail("the file's animation has a key that is not a number");
                    turns[j].keys.push_back(static_cast<float>(turn[k]));
                }
                if (std::fabs(turn[0]) > 1e-6 || std::fabs(turn[1]) > 1e-6 || std::fabs(turn[2]) > 1e-6) turned[j] = 1;
                for (int k = 0; k < 3; ++k) {
                    if (!std::isfinite(place[k])) return r.Fail("the file's animation has a key that is not a number");
                    places[j].keys.push_back(static_cast<float>(place[k]));
                    if (std::fabs(place[k] - rest[k]) > 1e-6) moved[j] = 1;
                }
            }
        }
        // Only the joints the clip moves have tracks; a clip that moves none holds the first joint still.
        bool any = false;
        for (size_t j = 0; j < joints; ++j) any = any || turned[j] || moved[j];
        if (!any) turned[0] = 1;
        for (size_t j = 0; j < joints; ++j) {
            turns[j].joint = places[j].joint = static_cast<int32_t>(j);
            if (turned[j]) clip->rotations.push_back(std::move(turns[j]));
            if (moved[j]) clip->translations.push_back(std::move(places[j]));
        }
        keys += static_cast<uint32_t>((clip->rotations.size() + clip->translations.size()) * clip->frames);
        rig.clips.push_back(std::move(clip));
    }
    return true;
}

// Whether a node is a joint of any skin (a joint groups nothing).
bool IsJoint(const GlbReader& r, double index) {
    const json::Value* skins = r.root ? r.root->FindArray("skins") : nullptr;
    if (!skins) return false;
    for (const json::Value& skin : skins->AsArray()) {
        const json::Value* joints = skin.IsObject() ? skin.FindArray("joints") : nullptr;
        if (!joints) continue;
        for (const json::Value& j : joints->AsArray()) if (j.IsNumber() && j.AsNumber() == index) return true;
    }
    return false;
}

void Walk(const GlbReader& r, double index, const Mat4& parent, bool shown, int depth, size_t& budget, std::vector<Placed>& out,
          const std::string& folder = {}) {
    if (depth > 64 || budget == 0) return;
    --budget;
    const json::Value* node = r.At("nodes", index);
    if (!node || !node->IsObject()) return;
    const Mat4 world = Mul(parent, Local(*node));
    shown = shown && NodeVisible(*node);
    const json::Value* m = node->Find("mesh");
    const bool hasMesh = m && m->IsNumber();
    if (hasMesh) out.push_back({m->AsNumber(), node->NumberOr("skin", -1), world, index, shown, folder});
    // A named mesh-less node is a folder over the meshes under it ("Hair" over
    // its styles), inside the folders above it.
    const std::string name = node->StringOr("name", "");
    const std::string below = !hasMesh && !name.empty() && !IsJoint(r, index) ? FolderPath(folder + "/" + name) : folder;
    if (const json::Value* kids = node->FindArray("children")) {
        for (const json::Value& k : kids->AsArray()) if (k.IsNumber()) Walk(r, k.AsNumber(), world, shown, depth + 1, budget, out, below);
    }
}

} // namespace

namespace {

// The file's materials as the mesh's slots (docs/design/3d-material-slots.md
// section 4). Up to kKeepUnused materials are a slot each, in the file's
// order; past that, the ones a primitive uses (an input on the node each), and
// a used one past kMaxSlots draws with slot 0. Our own file from
// before slots (its primitives carry magerie faces, its material no magerie
// extras) keeps the single default slot.
constexpr size_t kKeepUnused = 8;
struct SlotsRead {
    std::vector<MaterialSlot> slots;     // empty: the single default
    std::vector<uint8_t> slotOf;         // a file material's slot
    std::vector<int32_t> materialOf;     // a slot's file material
    std::vector<std::string> folded;     // used materials past the slots, drawing with slot 0
};

// A white material is given white: glTF's own default, so a file that leaves
// the colour out says white too. One with a picture draws that. Our own file
// says which white slots were given it.
bool GivenWhite(const json::Value& material) {
    const json::Value* extras = material.IsObject() ? material.FindObject("extras") : nullptr;
    if (const json::Value* mine = extras ? extras->FindObject("magerie") : nullptr) return mine->BoolOr("white", false);
    const json::Value* pbr = material.IsObject() ? material.FindObject("pbrMetallicRoughness") : nullptr;
    return !(pbr && pbr->FindObject("baseColorTexture"));
}

// Whether a material's glow picture lies by UVs the mesh does not take as its
// first (the file's first set as it is; a glow that follows the base
// picture's own rule goes where the base goes).
bool GlowOnSecondUVs(const json::Value* material) {
    const json::Value* info = GlowTexture(material);
    if (!info) return false;
    const UvRule rule = UvRuleOf(info);
    const json::Value* base = BaseTexture(material);
    return !(rule == UvRule{}) && !(base && UvRuleOf(base) == rule);
}

SlotsRead ReadSlots(const GlbReader& r) {
    const json::Value& root = *r.root;
    SlotsRead out;
    const json::Value* materials = root.FindArray("materials");
    const size_t count = materials ? materials->AsArray().size() : 0;
    out.slotOf.assign(count, 0);
    if (count == 0) return out;
    // Which materials a primitive uses, and whether this is our own file.
    std::vector<bool> used(count, false);
    bool ownFaces = false;
    if (const json::Value* meshes = root.FindArray("meshes")) {
        for (const json::Value& mesh : meshes->AsArray()) {
            const json::Value* prims = mesh.IsObject() ? mesh.FindArray("primitives") : nullptr;
            if (!prims) continue;
            for (const json::Value& prim : prims->AsArray()) {
                if (!prim.IsObject()) continue;
                const double m = prim.NumberOr("material", -1);
                if (m >= 0 && m < static_cast<double>(count)) used[static_cast<size_t>(m)] = true;
                const json::Value* extras = prim.FindObject("extras");
                ownFaces = ownFaces || (extras && extras->FindObject("magerie"));
            }
        }
    }
    bool slotted = false;
    for (const json::Value& m : materials->AsArray()) {
        const json::Value* extras = m.IsObject() ? m.FindObject("extras") : nullptr;
        slotted = slotted || (extras && extras->FindObject("magerie"));
    }
    if (ownFaces && !slotted) return out;
    for (size_t i = 0; i < count && out.slots.size() < kMaxSlots; ++i) {
        if (count > kKeepUnused && !used[i]) continue;
        const json::Value& m = materials->AsArray()[i];
        out.slotOf[i] = static_cast<uint8_t>(out.slots.size());
        out.materialOf.push_back(static_cast<int32_t>(i));
        MaterialSlot slot = m.IsObject() ? SlotFromMaterial(m, out.slots.size()) : MaterialSlot{};
        // To the millionth, so a colour our own export wrote comes back itself.
        for (int k = 0; k < 3; ++k) slot.color[k] = std::round(EncodedFromLinear(slot.color[k]) * 1e6f) / 1e6f;
        slot.white = GivenWhite(m) && slot.color[0] == 1 && slot.color[1] == 1 && slot.color[2] == 1;
        out.slots.push_back(std::move(slot));
    }
    for (size_t i = 0; i < count; ++i) {
        if (!used[i] || std::find(out.materialOf.begin(), out.materialOf.end(), static_cast<int32_t>(i)) != out.materialOf.end()) continue;
        const json::Value& m = materials->AsArray()[i];
        const json::Value* name = m.IsObject() ? m.Find("name") : nullptr;
        out.folded.push_back(name && name->IsString() && !name->AsString().empty() ? name->AsString() : "material " + std::to_string(i + 1));
    }
    // Each glow on second UVs is a slot more in the draw, while there is one.
    size_t room = kMaxSlots - out.slots.size();
    for (size_t s = 0; s < out.slots.size() && room > 0; ++s) {
        const json::Value* material = r.At("materials", out.materialOf[s]);
        float factor[3];
        GlbPicture picture;
        if (!GlowOnSecondUVs(material) || !GlowFactor(material, factor) || !PictureOf(r, GlowTexture(material), picture)) continue;
        out.slots[s].glowSecondUVs = true;
        --room;
    }
    if (out.slots.empty() || IsDefaultSlots(out.slots)) out.slots.clear();
    return out;
}

// The base colour picture of a material, when the file holds it.
bool MaterialPicture(const GlbReader& r, const json::Value* material, GlbPicture& out) {
    return PictureOf(r, BaseTexture(material), out);
}

// The first part's material `wanted` says yes to, or null.
template <typename Wanted>
const json::Value* FirstMaterial(const GlbReader& r, Wanted wanted) {
    const json::Value* meshes = r.root->FindArray("meshes");
    if (!meshes) return nullptr;
    for (const json::Value& mesh : meshes->AsArray()) {
        const json::Value* prims = mesh.IsObject() ? mesh.FindArray("primitives") : nullptr;
        if (!prims) continue;
        for (const json::Value& prim : prims->AsArray()) {
            const json::Value* material = prim.IsObject() ? r.At("materials", prim.NumberOr("material", -1)) : nullptr;
            if (material && wanted(material)) return material;
        }
    }
    return nullptr;
}

// A node's extras that the mesh does not model, as JSON text ("" for none):
// written back as they came.
std::string KeptExtras(const json::Value& node) {
    const json::Value* extras = node.FindObject("extras");
    if (!extras) return {};
    std::vector<std::pair<std::string, json::Value>> rest;
    for (const auto& [key, value] : extras->AsObject()) {
        if (key == "group" || key == "variant" || key == "locked" || key == "visible_by_default" || key == "visible" || key == "hidden") continue;
        rest.emplace_back(key, value);
    }
    if (rest.empty()) return {};
    std::string text = json::Stringify(json::Value::MakeObject(std::move(rest)));
    return text.size() <= 65536 ? text : std::string();
}

// A primitive's corners by its glow picture's UVs, for a slot on the second set.
struct GlowCorners {
    GlbReader::View view;
    UvRule rule;
    bool ok = false;
    GlowCorners(GlbReader& r, const json::Value* material, const json::Value& attributes, size_t vertices) : rule(UvRuleOf(GlowTexture(material))) {
        const json::Value* index = attributes.Find("TEXCOORD_" + std::to_string(rule.set));
        if (!index || !index->IsNumber()) return;
        // UVs the reader cannot take leave the glow out, never fail the file.
        const std::string before = r.error;
        ok = r.Accessor(index->AsNumber(), "UVs", view) && view.components == 2 && view.count >= vertices;
        r.error = before;
    }
    // Onto a new face's corners, the file's vertices `at` in its corner order.
    void Lay(MeshData& m, int32_t face, const size_t* at) const {
        if (!ok) return;
        CornerLayer& layer = m.EnsureCorners(CornerKind::GlowUV);
        const std::vector<int32_t> loops = m.FaceLoops(face);
        for (size_t k = 0; k < loops.size(); ++k) {
            const double u0 = GlbReader::Component(view, at[k], 0), v0 = GlbReader::Component(view, at[k], 1);
            const double* t = rule.m;
            const float u = static_cast<float>(t[0] * u0 + t[1] * v0 + t[2]), v = static_cast<float>(1.0 - (t[3] * u0 + t[4] * v0 + t[5]));
            if (!std::isfinite(u) || !std::isfinite(v)) continue;
            layer.values[static_cast<size_t>(loops[k]) * 2] = u;
            layer.values[static_cast<size_t>(loops[k]) * 2 + 1] = v;
        }
    }
};

} // namespace

std::vector<std::string> GlbFoldedMaterials(const uint8_t* bytes, size_t size) {
    json::Value root;
    GlbReader r;
    if (!OpenGlb(bytes, size, root, r, nullptr)) return {};
    return ReadSlots(r).folded;
}

bool ReadGlbPictures(const uint8_t* bytes, size_t size, std::vector<GlbPicture>& out) {
    json::Value root;
    GlbReader r;
    out.clear();
    if (!OpenGlb(bytes, size, root, r, nullptr) || !r.bin) return false;
    const SlotsRead read = ReadSlots(r);
    if (read.slots.empty()) {
        GlbPicture one;
        if (!ReadGlbPicture(bytes, size, one)) return false;
        out.push_back(std::move(one));
        return true;
    }
    bool any = false;
    out.resize(read.slots.size());
    for (size_t s = 0; s < read.slots.size(); ++s) {
        if (!MaterialPicture(r, r.At("materials", read.materialOf[s]), out[s])) continue;
        any = true;
        for (size_t k = 0; k < s; ++k) {
            if (out[k].bytes.empty() || out[k].bytes != out[s].bytes) continue;
            out[s].sameAs = static_cast<int32_t>(k);
            out[s].bytes = {};
            break;
        }
    }
    return any;
}

bool ReadGlbGlows(const uint8_t* bytes, size_t size, const std::vector<GlbPicture>& base, std::vector<GlbGlow>& out) {
    json::Value root;
    GlbReader r;
    out.clear();
    if (!OpenGlb(bytes, size, root, r, nullptr)) return false;
    const SlotsRead read = ReadSlots(r);
    std::vector<const json::Value*> materials;
    float factor[3];
    if (read.slots.empty()) materials.push_back(FirstMaterial(r, [&](const json::Value* m) { return GlowFactor(m, factor); }));
    else for (int32_t m : read.materialOf) materials.push_back(r.At("materials", m));
    bool any = false;
    out.resize(materials.size());
    for (size_t s = 0; s < materials.size(); ++s) {
        if (!GlowFactor(materials[s], factor)) continue;
        GlbGlow& glow = out[s];
        if (const json::Value* info = GlowTexture(materials[s])) {
            // Without its picture the factor would light the whole surface.
            if (!PictureOf(r, info, glow.picture)) continue;
            glow.secondUVs = GlowOnSecondUVs(materials[s]);
            glow.noRoom = glow.secondUVs && !(s < read.slots.size() && read.slots[s].glowSecondUVs);
            for (size_t k = 0; k < base.size() && glow.sameAsBase < 0; ++k)
                if (!base[k].bytes.empty() && base[k].bytes == glow.picture.bytes) glow.sameAsBase = static_cast<int32_t>(k);
            for (size_t k = 0; k < s && glow.sameAsBase < 0 && glow.picture.sameAs < 0; ++k)
                if (!out[k].picture.bytes.empty() && out[k].picture.bytes == glow.picture.bytes) glow.picture.sameAs = static_cast<int32_t>(k);
            if (glow.sameAsBase >= 0 || glow.picture.sameAs >= 0) glow.picture.bytes = {};
        }
        for (int k = 0; k < 3; ++k) glow.color[k] = EncodedFromLinear(factor[k]);
        any = true;
    }
    return any;
}

namespace {

// The skin's root node that is no joint (Blender's "Armature"): the one
// parent every root joint shares, its name and world transform.
void ReadArmature(const GlbReader& r, const SkinRead& skin) {
    if (!skin.rig) return;
    int32_t armature = -2;
    for (size_t j = 0; j < skin.rig->joints.size(); ++j) {
        if (skin.rig->joints[j].parent != -1) continue;
        const int32_t parent = skin.parentNode[static_cast<size_t>(skin.nodeOf[j])];
        if (armature == -2) armature = parent;
        else if (armature != parent) armature = -1;
    }
    if (armature < 0 || std::find(skin.nodeOf.begin(), skin.nodeOf.end(), armature) != skin.nodeOf.end()) return;
    const json::Value* node = r.At("nodes", armature);
    if (!node || !node->IsObject() || node->Find("mesh")) return;
    Rig::Armature& a = skin.rig->armature;
    std::vector<std::string> taken;
    a.name = KeptName(node->StringOr("name", ""), "Armature", 0, taken, true);
    if (a.name == "Armature0") a.name = "Armature";
    double t[3] = {0, 0, 0}, q[4] = {0, 0, 0, 1}, sc[3] = {1, 1, 1};
    if (skin.parentNode[static_cast<size_t>(armature)] < 0 && !node->Find("matrix")) {
        // A root node's own numbers, as written (ours always is one).
        Numbers(node->Find("translation"), 3, t);
        Numbers(node->Find("rotation"), 4, q);
        Numbers(node->Find("scale"), 3, sc);
    } else {
        const Mat4 world = WorldOf(r, skin.parentNode, armature, nullptr, 0);
        TurnOf(world, q);
        for (int k = 0; k < 3; ++k) {
            t[k] = world[static_cast<size_t>(12 + k)];
            const size_t c = static_cast<size_t>(k * 4);
            sc[k] = std::sqrt(world[c] * world[c] + world[c + 1] * world[c + 1] + world[c + 2] * world[c + 2]);
        }
    }
    for (int k = 0; k < 3; ++k) {
        a.t[k] = static_cast<float>(t[k]);
        a.s[k] = static_cast<float>(sc[k]);
    }
    for (int k = 0; k < 4; ++k) a.r[k] = static_cast<float>(q[k]);
    bool finite = true;
    for (float c : a.t) finite = finite && std::isfinite(c);
    for (float c : a.s) finite = finite && std::isfinite(c) && c > 0;
    for (float c : a.r) finite = finite && std::isfinite(c);
    if (!finite) a = Rig::Armature{};
}

} // namespace

bool ReadGlbPicture(const uint8_t* bytes, size_t size, GlbPicture& out) {
    json::Value root;
    GlbReader r;
    if (!OpenGlb(bytes, size, root, r, nullptr) || !r.bin) return false;
    return FirstMaterial(r, [&](const json::Value* material) { return MaterialPicture(r, material, out); }) != nullptr;
}

bool ReadGlb(const uint8_t* bytes, size_t size, const MeshData& counters, MeshData& out, GlbFacts* facts, std::string* why) {
    const auto fail = [&](const std::string& s) {
        if (why) *why = s;
        return false;
    };
    json::Value root;
    GlbReader r;
    if (!OpenGlb(bytes, size, root, r, why)) return false;

    // The scene's nodes, each mesh where its node puts it. A file with no
    // scene gives every mesh once, where it is.
    std::vector<Placed> placed;
    const Mat4 identity = {1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1};
    if (const json::Value* scene = r.At("scenes", root.NumberOr("scene", 0)); scene && scene->IsObject()) {
        size_t budget = 100000;
        if (const json::Value* roots = scene->FindArray("nodes")) {
            for (const json::Value& n : roots->AsArray()) if (n.IsNumber()) Walk(r, n.AsNumber(), identity, true, 0, budget, placed);
        }
        // Folders over every mesh (the model's own, "Armature") group nothing.
        size_t common = placed.empty() ? 0 : placed[0].folder.size();
        for (const Placed& p : placed) {
            size_t k = 0;
            while (k < common && k < p.folder.size() && p.folder[k] == placed[0].folder[k]) ++k;
            common = k;
        }
        // Back to a whole folder name: the shared part ends at a "/" or an end.
        auto whole = [&](const std::string& f) { return common == f.size() || (common < f.size() && f[common] == '/'); };
        while (common > 0 && !std::all_of(placed.begin(), placed.end(), [&](const Placed& p) { return whole(p.folder); })) --common;
        if (common > 0)
            for (Placed& p : placed) p.folder = p.folder.size() > common ? p.folder.substr(common + 1) : "";
    } else if (const json::Value* meshes = root.FindArray("meshes")) {
        for (size_t i = 0; i < meshes->AsArray().size(); ++i) placed.push_back({static_cast<double>(i), -1, identity, -1, true, {}});
    }

    // The first skin a mesh of the scene wears is the rig; a mesh on another
    // skin is read where its node puts it, unweighted.
    SkinRead skin;
    double skinIndex = -1;
    for (const Placed& p : placed) {
        if (p.skin >= 0 && skinIndex < 0) skinIndex = p.skin;
    }
    if (skinIndex >= 0 && !ReadSkin(r, skinIndex, skin)) return fail(r.error);
    ReadArmature(r, skin);
    const SlotsRead slotsRead = ReadSlots(r);
    // A primitive's slot: its material's.
    const auto slotOfPrim = [&](const json::Value& prim) -> uint8_t {
        const double m = prim.IsObject() ? prim.NumberOr("material", -1) : -1;
        return m >= 0 && m < static_cast<double>(slotsRead.slotOf.size()) ? slotsRead.slotOf[static_cast<size_t>(m)] : uint8_t{0};
    };
    // Each placed node's slots, in its primitives' order: a node on two
    // materials is a part a slot.
    std::vector<std::vector<uint8_t>> nodeSlots(placed.size());
    bool slotted = false;
    for (size_t pi = 0; pi < placed.size(); ++pi) {
        const json::Value* mesh = r.At("meshes", placed[pi].mesh);
        const json::Value* prims = mesh ? mesh->FindArray("primitives") : nullptr;
        if (!prims) continue;
        for (const json::Value& prim : prims->AsArray()) {
            const uint8_t slot = slotOfPrim(prim);
            if (std::find(nodeSlots[pi].begin(), nodeSlots[pi].end(), slot) == nodeSlots[pi].end()) nodeSlots[pi].push_back(slot);
            slotted = slotted || slot != 0 || nodeSlots[pi].size() > 1;
        }
    }

    MeshData m;
    m.SetNextIds(counters.NextVertexId(), counters.NextEdgeId(), counters.NextFaceId());
    // A place, its part and, when skinned, its joints and weights: two
    // vertices at one place on different joints, or in two parts, stay two.
    std::map<std::array<uint32_t, 12>, int32_t> weld;
    // Our own file's vertices, by the mesh vertex each was (its primitives'
    // extras "vertex"): welded exactly as they were, across parts too.
    std::unordered_map<uint32_t, int32_t> ownVertex;
    uint32_t triangles = 0, skipped = 0;
    // Each node with a mesh is a part, named for the node (else its mesh),
    // with the node's extras group and variant and whether it is shown. A
    // file of one shown node is one plain mesh with no parts table.
    std::vector<MeshPart> parts;
    const bool parted = placed.size() > 1 || (placed.size() == 1 && !placed[0].visible) || slotted;
    // A node's first slot is its part (numbered by the node); a further slot
    // is a part of its own, numbered after every node's.
    size_t nextExtraPart = placed.size();
    for (size_t pi = 0; pi < placed.size() && pi < 65536; ++pi) {
        const Placed& p = placed[pi];
        const json::Value* mesh = r.At("meshes", p.mesh);
        const json::Value* prims = mesh ? mesh->FindArray("primitives") : nullptr;
        if (!prims) continue;
        std::vector<uint16_t> partOfSlot(nodeSlots[pi].size(), 0);
        if (parted) {
            MeshPart entry;
            entry.part = static_cast<uint16_t>(pi);
            entry.visible = p.visible;
            const json::Value* node = r.At("nodes", p.node);
            if (node && node->IsObject()) {
                entry.name = node->StringOr("name", "");
                if (const json::Value* extras = node->FindObject("extras")) {
                    entry.group = extras->StringOr("group", "");
                    entry.variant = extras->StringOr("variant", "");
                    if (const json::Value* locked = extras->Find("locked"); locked && locked->IsBool()) entry.locked = locked->AsBool();
                }
            }
            entry.group = FolderPath(entry.group.empty() ? p.folder : entry.group);
            entry.shownByDefault = entry.visible;
            if (node && node->IsObject()) entry.extras = KeptExtras(*node);
            if (entry.name.empty() && mesh->IsObject()) entry.name = mesh->StringOr("name", "");
            for (std::string* s : {&entry.name, &entry.group, &entry.variant}) if (s->size() > 256) s->resize(256);
            for (size_t k = 0; k < nodeSlots[pi].size(); ++k) {
                MeshPart one = entry;
                one.slot = nodeSlots[pi][k];
                if (k > 0) {
                    if (nextExtraPart >= 65536) break;
                    one.part = static_cast<uint16_t>(nextExtraPart++);
                    const size_t slot = one.slot;
                    one.name += " " + (slot < slotsRead.slots.size() ? slotsRead.slots[slot].name : std::string("Material"));
                }
                partOfSlot[k] = one.part;
                parts.push_back(std::move(one));
            }
        }
        const bool onSkin = skin.rig && p.skin == skinIndex;
        const Mat4& w = p.world;
        const double det = onSkin ? 1 : w[0] * (w[5] * w[10] - w[9] * w[6]) - w[4] * (w[1] * w[10] - w[9] * w[2]) + w[8] * (w[1] * w[6] - w[5] * w[2]);
        for (const json::Value& prim : prims->AsArray()) {
            if (!prim.IsObject()) continue;
            const size_t slotAt = static_cast<size_t>(std::find(nodeSlots[pi].begin(), nodeSlots[pi].end(), slotOfPrim(prim)) - nodeSlots[pi].begin());
            const uint16_t part = slotAt < partOfSlot.size() ? partOfSlot[slotAt] : uint16_t{0};
            if (prim.NumberOr("mode", 4) != 4) {
                ++skipped;
                continue;
            }
            const json::Value* attrs = prim.FindObject("attributes");
            const json::Value* posIndex = attrs ? attrs->Find("POSITION") : nullptr;
            if (!posIndex || !posIndex->IsNumber()) continue;
            GlbReader::View pos, uv, nor, idx;
            if (!r.Accessor(posIndex->AsNumber(), "positions", pos)) return fail(r.error);
            if (pos.componentType != 5126 || pos.components != 3) return fail("the file's positions are not three floats each");
            const json::Value* uvIndex = attrs->Find("TEXCOORD_0");
            const bool hasUV = uvIndex && uvIndex->IsNumber();
            if (hasUV) {
                if (!r.Accessor(uvIndex->AsNumber(), "UVs", uv)) return fail(r.error);
                if (uv.components != 2 || uv.count < pos.count) return fail("the file's UVs do not match its positions");
            }
            const json::Value* norIndex = attrs->Find("NORMAL");
            bool hasNormal = norIndex && norIndex->IsNumber();
            if (hasNormal) {
                if (!r.Accessor(norIndex->AsNumber(), "normals", nor)) return fail(r.error);
                if (nor.componentType != 5126 || nor.components != 3 || nor.count < pos.count) hasNormal = false;
            }
            const GlbColours colours(r, *attrs, pos.count);
            const uint8_t primSlot = slotOfPrim(prim);
            std::optional<GlowCorners> second;
            if (primSlot < slotsRead.slots.size() && slotsRead.slots[primSlot].glowSecondUVs)
                second.emplace(r, r.At("materials", slotsRead.materialOf[primSlot]), *attrs, pos.count);
            // A skinned part: each vertex's joints and weights, and its
            // rest place worked out through them (a skinned mesh's own node
            // does not place it).
            GlbReader::View jointsView, weightsView;
            const json::Value* jointsIndex = onSkin ? attrs->Find("JOINTS_0") : nullptr;
            const json::Value* weightsIndex = onSkin ? attrs->Find("WEIGHTS_0") : nullptr;
            const bool skinned = jointsIndex && jointsIndex->IsNumber() && weightsIndex && weightsIndex->IsNumber();
            if (skinned) {
                if (!r.Accessor(jointsIndex->AsNumber(), "joints", jointsView) || !r.Accessor(weightsIndex->AsNumber(), "weights", weightsView)) return fail(r.error);
                if (jointsView.components != 4 || weightsView.components != 4 || jointsView.count < pos.count || weightsView.count < pos.count ||
                    (jointsView.componentType != 5121 && jointsView.componentType != 5123)) {
                    return fail("the file's joints and weights do not match its positions");
                }
            }
            const json::Value* indices = prim.Find("indices");
            const bool indexed = indices && indices->IsNumber();
            if (indexed) {
                if (!r.Accessor(indices->AsNumber(), "indices", idx)) return fail(r.error);
                if (idx.components != 1 || (idx.componentType != 5121 && idx.componentType != 5123 && idx.componentType != 5125)) {
                    return fail("the file's indices are not whole numbers");
                }
            }
            const size_t corners = indexed ? idx.count : pos.count;
            // Our own export's faces and welds (WriteGlb's "magerie" extras),
            // read only when both accessors fit this primitive.
            GlbReader::View ownFaces;
            bool own = false;
            if (const json::Value* extras = prim.FindObject("extras")) {
                if (const json::Value* mine = extras->FindObject("magerie")) {
                    const json::Value* fa = mine->Find("faces");
                    own = fa && fa->IsNumber() && r.Accessor(fa->AsNumber(), "faces", ownFaces) && ownFaces.componentType == 5125 && ownFaces.components == 1;
                    r.error.clear();
                }
            }
            // Corners at one place become one vertex: the file splits a
            // vertex wherever its normal or UV changes.
            std::vector<int32_t> vertOf(pos.count, kNone);
            // `was`: the mesh vertex our own file says the corner is (own only).
            const auto vert = [&](size_t i, uint32_t was = 0) {
                if (!own && vertOf[i] != kNone) return vertOf[i];
                const double x = GlbReader::Component(pos, i, 0), y = GlbReader::Component(pos, i, 1), z = GlbReader::Component(pos, i, 2);
                VertexWeights weights;
                double at[3] = {0, 0, 0};
                bool weighted = false;
                if (skinned) {
                    std::vector<std::pair<uint16_t, double>> pairs;
                    double total = 0;
                    for (int k = 0; k < 4; ++k) {
                        const double weight = GlbReader::Component(weightsView, i, k);
                        const double slot = GlbReader::Component(jointsView, i, k);
                        if (!(weight > 0) || !std::isfinite(weight) || slot >= static_cast<double>(skin.jointOfSlot.size())) continue;
                        const Mat4& s = skin.restSkin[static_cast<size_t>(slot)];
                        for (size_t row = 0; row < 3; ++row) at[row] += weight * (s[row] * x + s[4 + row] * y + s[8 + row] * z + s[12 + row]);
                        total += weight;
                        pairs.emplace_back(static_cast<uint16_t>(skin.jointOfSlot[static_cast<size_t>(slot)]), weight);
                    }
                    if (total > 0) {
                        for (double& c : at) c /= total;
                        weights = NormalisedWeights(std::move(pairs));
                        weighted = true;
                    }
                }
                float co[3];
                for (int k = 0; k < 3; ++k) {
                    const size_t row = static_cast<size_t>(k);
                    co[k] = static_cast<float>(weighted ? at[row] : w[row] * x + w[4 + row] * y + w[8 + row] * z + w[12 + row]);
                    if (std::fabs(co[k]) < 1e-7f) co[k] = 0.0f;
                }
                if (!std::isfinite(co[0]) || !std::isfinite(co[1]) || !std::isfinite(co[2])) return kNone;
                if (own) {
                    auto found = ownVertex.find(was);
                    if (found == ownVertex.end()) {
                        found = ownVertex.emplace(was, m.AddVertex(co[0], co[1], co[2])).first;
                        if (weighted) m.SetWeights(found->second, weights);
                    }
                    return found->second;
                }
                std::array<uint32_t, 12> key{};
                std::memcpy(key.data(), co, 12);
                key[11] = part;
                if (weighted) {
                    for (size_t k = 0; k < 4; ++k) key[3 + k] = weights.joint[k];
                    std::memcpy(key.data() + 7, weights.weight, 16);
                }
                auto found = weld.find(key);
                if (found == weld.end()) {
                    found = weld.emplace(key, m.AddVertex(co[0], co[1], co[2])).first;
                    if (weighted) m.SetWeights(found->second, weights);
                }
                return vertOf[i] = found->second;
            };
            // Our own faces, whole: a quad comes back a quad.
            for (size_t c = 0; own && c < ownFaces.count;) {
                const size_t n = static_cast<size_t>(GlbReader::Component(ownFaces, c, 0));
                if (n < 3 || n > 4096 || c + 1 + 2 * n > ownFaces.count) return fail("the file's faces (its magerie extras) run past their list");
                std::vector<size_t> at(n);
                std::vector<uint32_t> was(n);
                for (size_t k = 0; k < n; ++k) {
                    at[k] = static_cast<size_t>(GlbReader::Component(ownFaces, c + 1 + 2 * k, 0));
                    was[k] = static_cast<uint32_t>(GlbReader::Component(ownFaces, c + 2 + 2 * k, 0));
                    if (at[k] >= pos.count) return fail("the file's faces (its magerie extras) name a vertex it does not have");
                }
                c += 1 + 2 * n;
                if (det < 0) {
                    std::reverse(at.begin(), at.end());
                    std::reverse(was.begin(), was.end());
                }
                std::vector<int32_t> vs(n);
                std::vector<float> uvs(n * 2, 0.0f);
                for (size_t k = 0; k < n; ++k) {
                    vs[k] = vert(at[k], was[k]);
                    if (vs[k] == kNone) return fail("the file has a position that is not a number");
                    if (hasUV) {
                        uvs[k * 2] = static_cast<float>(GlbReader::Component(uv, at[k], 0));
                        uvs[k * 2 + 1] = static_cast<float>(1.0 - GlbReader::Component(uv, at[k], 1));
                        if (!std::isfinite(uvs[k * 2]) || !std::isfinite(uvs[k * 2 + 1])) return fail("the file has a UV that is not a number");
                    }
                }
                uint8_t flags = 0;
                if (hasNormal) {
                    for (size_t k = 1; k < n && !flags; ++k) {
                        if (std::memcmp(nor.at + at[0] * nor.stride, nor.at + at[k] * nor.stride, 12) != 0) flags = kSmooth;
                    }
                }
                const int32_t face = m.AddFace(vs, flags, hasUV ? uvs.data() : nullptr);
                if (face == kNone) continue;
                m.MutableFaces()[static_cast<size_t>(face)].material = part;
                colours.Paint(m, face, at.data());
                if (second) second->Lay(m, face, at.data());
                triangles += static_cast<uint32_t>(n - 2);
            }
            for (size_t c = 0; !own && c + 2 < corners; c += 3) {
                size_t at[3];
                bool ok = true;
                for (size_t k = 0; k < 3; ++k) {
                    at[k] = indexed ? static_cast<size_t>(GlbReader::Component(idx, c + k, 0)) : c + k;
                    if (at[k] >= pos.count) ok = false;
                }
                if (!ok) return fail("the file's indices name a vertex it does not have");
                if (det < 0) std::swap(at[1], at[2]);
                const std::vector<int32_t> vs = {vert(at[0]), vert(at[1]), vert(at[2])};
                if (vs[0] == kNone || vs[1] == kNone || vs[2] == kNone) return fail("the file has a position that is not a number");
                float uvs[6] = {0, 0, 0, 0, 0, 0};
                if (hasUV) {
                    for (size_t k = 0; k < 3; ++k) {
                        uvs[k * 2] = static_cast<float>(GlbReader::Component(uv, at[k], 0));
                        uvs[k * 2 + 1] = static_cast<float>(1.0 - GlbReader::Component(uv, at[k], 1));
                        if (!std::isfinite(uvs[k * 2]) || !std::isfinite(uvs[k * 2 + 1])) return fail("the file has a UV that is not a number");
                    }
                }
                // A triangle whose corners carry different normals was smooth.
                uint8_t flags = 0;
                if (hasNormal) {
                    for (size_t k = 1; k < 3 && !flags; ++k) {
                        if (std::memcmp(nor.at + at[0] * nor.stride, nor.at + at[k] * nor.stride, 12) != 0) flags = kSmooth;
                    }
                }
                const int32_t face = m.AddFace(vs, flags, hasUV ? uvs : nullptr);
                if (face == kNone) continue;  // two corners at one place: no area
                m.MutableFaces()[static_cast<size_t>(face)].material = part;
                colours.Paint(m, face, at);
                if (second) second->Lay(m, face, at);
                ++triangles;
            }
        }
    }
    if (triangles == 0) {
        return fail(skipped > 0 ? "the file has no triangles (its " + std::to_string(skipped) + " part(s) are points or lines)"
                                : "the file has no mesh with triangles in its scene");
    }
    m.SetOrigin(MeshOrigin{MeshOrigin::Kind::Edited, {}, {}});
    // Parts numbered in the table's order (a node's further slot is after
    // it), so our own file comes back with the same numbers.
    if (!parts.empty()) {
        std::vector<uint16_t> to(65536, 0);
        for (size_t i = 0; i < parts.size(); ++i) {
            to[parts[i].part] = static_cast<uint16_t>(i);
            parts[i].part = static_cast<uint16_t>(i);
        }
        for (Face& f : m.MutableFaces()) f.material = to[f.material];
    }
    if (!slotsRead.slots.empty()) m.SetSlots(slotsRead.slots);
    m.SetParts(std::move(parts));
    m.ApplyPartVisibility();
    std::string reason;
    if (!m.Validate(&reason)) return fail("the file's triangles do not make a valid mesh: " + reason);
    uint32_t keys = 0;
    if (skin.rig) {
        if (!ReadClips(r, skin, keys)) return fail(r.error);
        skin.rig->AssignMissingIds();
        m.SetRig(skin.rig);
    }
    if (facts) {
        facts->vertices = static_cast<uint32_t>(m.Vertices().size());
        facts->triangles = triangles;
        facts->joints = skin.rig ? static_cast<uint32_t>(skin.rig->joints.size()) : 0;
        facts->clips = skin.rig ? static_cast<uint32_t>(skin.rig->clips.size()) : 0;
        facts->keys = keys;
    }
    out = std::move(m);
    return true;
}

} // namespace magerie::mesh
