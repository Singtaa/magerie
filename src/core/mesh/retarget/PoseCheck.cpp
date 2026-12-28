// Pose Check: a rigged body in a template's stock poses, its weight faults
// measured (Retarget.h CheckPose) pose by pose. Shown parts only unless the
// caller asks for hidden ones too; a severity floor drops the faults just
// over their line. Given the body as it was before a conform and the
// conform's joint map, the same pose is put on the old skeleton (each
// template joint's turn in world axes given to the body joint it came from)
// and its faults told apart: the ones the conform added, and the ones the
// body had already. Counts by part (a face's material) for the panel.

#include "mesh/retarget/Conform.h"

#include "json/Json.h"
#include "mesh/MeshData.h"
#include "mesh/MeshOps.h"
#include "mesh/MeshRig.h"
#include "mesh/MeshSides.h"
#include "mesh/retarget/Retarget.h"
#include "mesh/retarget/RetargetText.h"

#include <algorithm>
#include <cmath>
#include <map>

namespace magerie::mesh {

namespace {

using retarget::Q4;
using retarget::V3;
using retarget::text::IntList;
using retarget::text::Num;
using retarget::text::Quoted;
using retarget::text::RestOf;
using retarget::text::Vec3Of;
using retarget::text::WeightsOf;

// What every pose of one body is measured against: its rest, triangles,
// edges, weights and joints, read once; the vertices that count and each
// vertex's part.
struct PoseSetup {
    const Rig* rig = nullptr;
    std::vector<float> rest;
    std::vector<retarget::Weights4> weights;
    std::vector<uint32_t> triangles, edges;
    retarget::Body body;
    std::vector<bool> shown;
    std::vector<uint16_t> partOf;
};

bool SetUpPoses(const MeshData& mesh, bool hidden, PoseSetup& s, const char* who, std::string& error) {
    s.rig = mesh.GetRig();
    if (!s.rig || s.rig->joints.empty() || !mesh.HasWeights()) {
        error = std::string(who) + ": the mesh has no skeleton or no weights";
        return false;
    }
    s.rest = RestOf(mesh);
    s.weights = WeightsOf(mesh);
    const size_t nv = mesh.Vertices().size();
    s.shown.assign(nv, true);
    if (!hidden) for (size_t v = 0; v < nv; ++v) s.shown[v] = !(mesh.Vertices()[v].flags & kHidden);
    s.partOf.assign(nv, 0);
    for (size_t f = 0; f < mesh.Faces().size(); ++f) {
        std::vector<int32_t> corner;
        for (int32_t li : mesh.FaceLoops(static_cast<int32_t>(f))) corner.push_back(mesh.Loops()[static_cast<size_t>(li)].v);
        for (int32_t v : corner) s.partOf[static_cast<size_t>(v)] = mesh.Faces()[f].material;
        for (size_t k = 1; k + 1 < corner.size(); ++k) {
            s.triangles.push_back(static_cast<uint32_t>(corner[0]));
            s.triangles.push_back(static_cast<uint32_t>(corner[k]));
            s.triangles.push_back(static_cast<uint32_t>(corner[k + 1]));
        }
    }
    for (const Edge& e : mesh.Edges()) {
        s.edges.push_back(static_cast<uint32_t>(e.v[0]));
        s.edges.push_back(static_cast<uint32_t>(e.v[1]));
    }
    retarget::Body& body = s.body;
    body.rest = &s.rest;
    body.triangles = &s.triangles;
    body.edges = &s.edges;
    body.weights = &s.weights;
    double lo = 1e300, hi = -1e300, middle = 0;
    uint32_t centre = 0;
    for (size_t v = 0; v * 3 < s.rest.size(); ++v) {
        lo = std::min(lo, static_cast<double>(s.rest[v * 3 + 1]));
        hi = std::max(hi, static_cast<double>(s.rest[v * 3 + 1]));
    }
    for (const Joint& j : s.rig->joints) {
        body.joints.push_back(V3{j.at[0], j.at[1], j.at[2]});
        body.parents.push_back(j.parent);
        body.twist.push_back(j.twistFrom != 0);
        const Side side = SideOf(j.name);
        body.sides.push_back(side == Side::Left ? 1 : side == Side::Right ? -1 : 0);
        if (side == Side::Centre) {
            middle += j.at[0];
            ++centre;
        }
    }
    body.middle = centre ? middle / centre : 0;
    body.height = hi > lo ? hi - lo : 1;
    return true;
}

// The caller's choices: hidden parts counted, the floor, and the body before
// a conform with the conform's map (template joint, body joint).
struct PoseOptions {
    bool hidden = false;
    double floor = 0;
    const MeshData* before = nullptr;
    std::vector<std::pair<std::string, std::string>> map;
};

bool ReadOptions(const json::Value* options, const MeshData* before, PoseOptions& out, const char* who, std::string& error) {
    if (!options || options->IsNull()) return true;
    if (!options->IsObject()) {
        error = std::string(who) + ": options is { hidden?, floor?, before?: { mesh, map } }";
        return false;
    }
    out.hidden = options->BoolOr("hidden", false);
    out.floor = std::clamp(options->NumberOr("floor", 0), 0.0, 10.0);
    if (!std::isfinite(out.floor)) out.floor = 0;
    const json::Value* given = options->FindObject("before");
    if (!given) return true;
    if (!before) {
        error = std::string(who) + ": before names no mesh there is";
        return false;
    }
    const json::Value* map = given->FindObject("map");
    if (!map) {
        error = std::string(who) + ": before needs map, { template joint: body joint }";
        return false;
    }
    for (const auto& [to, from] : map->AsObject())
        if (from.IsString()) out.map.emplace_back(to, from.AsString());
    out.before = before;
    return true;
}

// A pose's keys on `rig`: each joint's turn in world axes (its rest is
// unturned, so a key is that turn), from the degrees about its orient's
// axes; left turns mirrored to the right unless the pose says not. The
// pose's name, made safe for JSON, in `name`; joints it turns that `rig`
// does not have in `missing` (nothing posed then).
bool KeysOf(const Rig& rig, const json::Value& pose, size_t index, const char* who, std::string& name, std::vector<Q4>& key,
            std::vector<std::string>& missing, std::string& error) {
    const size_t nj = rig.joints.size();
    const json::Value* turns = pose.IsObject() ? pose.FindObject("turns") : nullptr;
    if (!turns) {
        error = std::string(who) + ": each pose is { name, turns: { joint: [x, y, z] degrees } }";
        return false;
    }
    name.clear();
    for (char ch : pose.StringOr("name", "pose " + std::to_string(index + 1))) name += ch == '"' || ch == '\\' || static_cast<unsigned char>(ch) < 32 ? '_' : ch;
    const bool mirror = pose.BoolOr("mirror", true);
    key.assign(nj, Q4{0, 0, 0, 1});
    std::vector<bool> keyed(nj, false);
    for (const auto& [joint, value] : turns->AsObject()) {
        const int32_t j = rig.JointIndex(joint);
        V3 deg;
        if (!Vec3Of(&value, deg)) {
            error = std::string(who) + ": pose " + name + " turns " + joint + " by something that is not [x, y, z] degrees";
            return false;
        }
        if (j < 0) {
            missing.push_back(joint);
            continue;
        }
        const Joint& jt = rig.joints[static_cast<size_t>(j)];
        const Q4 o{jt.orient[0], jt.orient[1], jt.orient[2], jt.orient[3]};
        const Q4 local = retarget::FromEulerDegrees(deg, static_cast<uint8_t>(jt.rotateOrder));
        key[static_cast<size_t>(j)] = retarget::Mul(retarget::Mul(o, local), retarget::Conj(o));
        keyed[static_cast<size_t>(j)] = true;
    }
    if (!mirror) return true;
    for (size_t j = 0; j < nj; ++j) {
        if (!keyed[j] || SideOf(rig.joints[j].name) != Side::Left) continue;
        const int32_t twin = rig.JointIndex(TwinName(rig.joints[j].name));
        if (twin < 0 || keyed[static_cast<size_t>(twin)] || turns->Find(rig.joints[static_cast<size_t>(twin)].name)) continue;
        key[static_cast<size_t>(twin)] = retarget::MirrorX(key[j]);
    }
    return true;
}

// Each joint's world turn as the posed mesh has it: a twist or bend joint
// adds its share of its driver's turn (ApplyTwists), keyed or not.
std::vector<Q4> WorldOf(const Rig& rig, const std::vector<Q4>& key) {
    std::vector<double> turns;
    turns.reserve(key.size() * 4);
    for (const Q4& q : key) turns.insert(turns.end(), q.begin(), q.end());
    ApplyTwists(rig, turns);
    std::vector<Q4> world(rig.joints.size());
    for (size_t j = 0; j < world.size(); ++j) {
        const Q4 local{turns[j * 4], turns[j * 4 + 1], turns[j * 4 + 2], turns[j * 4 + 3]};
        const int32_t parent = rig.joints[j].parent;
        world[j] = parent >= 0 ? retarget::Mul(world[static_cast<size_t>(parent)], local) : local;
    }
    return world;
}

// The same pose on the body before the conform: each body joint a template
// joint came from turns as that joint does in world axes, every other one
// with its parent.
std::vector<Q4> KeysBefore(const Rig& before, const Rig& after, const std::vector<Q4>& afterWorld, const PoseOptions& o) {
    const size_t nb = before.joints.size();
    std::vector<int32_t> from(nb, -1);
    for (const auto& [to, body] : o.map) {
        const int32_t t = after.JointIndex(to), b = before.JointIndex(body);
        if (t >= 0 && b >= 0 && from[static_cast<size_t>(b)] < 0) from[static_cast<size_t>(b)] = t;
    }
    std::vector<Q4> world(nb), key(nb, Q4{0, 0, 0, 1});
    for (size_t b = 0; b < nb; ++b) {
        const int32_t p = before.joints[b].parent;
        const Q4 parent = p >= 0 ? world[static_cast<size_t>(p)] : Q4{0, 0, 0, 1};
        world[b] = from[b] >= 0 ? afterWorld[static_cast<size_t>(from[b])] : parent;
        key[b] = retarget::Mul(retarget::Conj(parent), world[b]);
    }
    return key;
}

Clip ClipOf(const std::vector<Q4>& key) {
    Clip clip;
    clip.name = "check";
    clip.frames = 1;
    for (size_t j = 0; j < key.size(); ++j) {
        const Q4& q = key[j];
        if (std::fabs(q[0]) + std::fabs(q[1]) + std::fabs(q[2]) < 1e-12) continue;
        Track t;
        t.joint = static_cast<int32_t>(j);
        for (double c : q) t.keys.push_back(static_cast<float>(c));
        clip.rotations.push_back(std::move(t));
    }
    return clip;
}

// One pose measured: after (the mesh as it is) and, given, before.
struct Posed {
    std::string name;
    std::vector<std::string> missing;
    std::vector<float> positions;
    Clip clip;
    retarget::PoseFaults faults;
    bool compared = false;
    retarget::PoseFaults before;
};

bool PoseOne(const MeshData& mesh, const PoseSetup& s, const PoseOptions& o, const PoseSetup* b, const json::Value& pose, size_t index,
             const char* who, Posed& out, std::string& error) {
    std::vector<Q4> key;
    if (!KeysOf(*s.rig, pose, index, who, out.name, key, out.missing, error)) return false;
    if (!out.missing.empty()) return true;
    const std::vector<Q4> world = WorldOf(*s.rig, key);
    out.clip = ClipOf(key);
    // The hold left out: a stock pose is measured on the body's own joints,
    // as WorldOf reads them.
    out.positions = PosedPositions(mesh, &out.clip, 0, false);
    out.faults = retarget::CheckPose(s.body, out.positions, world, &s.shown, o.floor);
    if (!b) return true;
    const std::vector<Q4> bkey = KeysBefore(*b->rig, *s.rig, world, o);
    const Clip bclip = ClipOf(bkey);
    const std::vector<float> bposed = PosedPositions(*o.before, &bclip, 0, false);
    out.before = retarget::CheckPose(b->body, bposed, WorldOf(*b->rig, bkey), &b->shown, o.floor);
    out.compared = true;
    return true;
}

bool Added(const Posed& p, size_t v) {
    return p.faults.kinds[v] && (!p.compared || v >= p.before.kinds.size() || !p.before.kinds[v]);
}

std::string PartName(const MeshData& mesh, uint16_t part) {
    const MeshPart* named = mesh.FindPart(part);
    return named && !named->name.empty() ? named->name : "part " + std::to_string(part);
}

// The pose's counts, then (compared) the faults the conform added by kind
// and the old body's own count, and each part's vertices at fault.
std::string PoseJson(const MeshData& mesh, const PoseSetup& s, const Posed& p) {
    const retarget::PoseFaults& f = p.faults;
    std::string out = "{\"name\":\"" + p.name + "\",\"flipped\":" + std::to_string(f.flipped) + ",\"stretched\":" + std::to_string(f.stretched) +
                      ",\"crushed\":" + std::to_string(f.crushed) + ",\"spikes\":" + std::to_string(f.spikes) + ",\"worstStretch\":" + Num(f.worstStretch) +
                      ",\"worstCrush\":" + Num(f.worstCrush) + ",\"sample\":" + IntList(f.sample);
    std::map<uint16_t, std::pair<uint32_t, uint32_t>> parts;
    uint32_t added = 0, kinds[4] = {0, 0, 0, 0};
    for (int32_t vi : f.vertices) {
        const size_t v = static_cast<size_t>(vi);
        auto& part = parts[s.partOf[v]];
        ++part.first;
        if (!Added(p, v)) continue;
        ++part.second;
        ++added;
        for (int k = 0; k < 4; ++k) kinds[k] += (f.kinds[v] >> k) & 1;
    }
    if (p.compared) {
        out += ",\"added\":{\"vertices\":" + std::to_string(added) + ",\"flipped\":" + std::to_string(kinds[0]) + ",\"stretched\":" + std::to_string(kinds[1]) +
               ",\"crushed\":" + std::to_string(kinds[2]) + ",\"spikes\":" + std::to_string(kinds[3]) + "},\"before\":{\"faults\":" +
               std::to_string(p.before.flipped + p.before.stretched + p.before.crushed + p.before.spikes) + ",\"vertices\":" +
               std::to_string(p.before.vertices.size()) + "}";
    }
    out += ",\"parts\":[";
    bool first = true;
    for (const auto& [part, n] : parts) {
        out += std::string(first ? "" : ",") + "{\"name\":" + Quoted(PartName(mesh, part)) + ",\"vertices\":" + std::to_string(n.first);
        if (p.compared) out += ",\"added\":" + std::to_string(n.second);
        out += "}";
        first = false;
    }
    return out + "]}";
}

// The old body measured too, when one is given: its own setup.
bool SetUpBefore(const PoseOptions& o, PoseSetup& b, const char* who, std::string& error) {
    return !o.before || SetUpPoses(*o.before, o.hidden, b, who, error);
}

} // namespace

std::string PoseCheckJson(const MeshData& mesh, const json::Value& poses, const json::Value* options, const MeshData* before, std::string& error) {
    PoseOptions o;
    if (!ReadOptions(options, before, o, "poseCheck", error)) return {};
    PoseSetup setup, old;
    if (!SetUpPoses(mesh, o.hidden, setup, "poseCheck", error) || !SetUpBefore(o, old, "poseCheck", error)) return {};
    if (o.before && old.rest.size() != setup.rest.size()) {
        error = "poseCheck: before has another number of vertices";
        return {};
    }
    if (!poses.IsArray() || poses.AsArray().size() > 64) {
        error = "poseCheck: poses is a list of { name, turns: { joint: [x, y, z] degrees }, mirror? }";
        return {};
    }
    const retarget::RestFaults r = retarget::CheckRest(setup.body, &setup.shown);
    std::string s = "{\"rest\":{\"unweighted\":" + std::to_string(r.unweighted) + ",\"underWeighted\":" + std::to_string(r.underWeighted) +
                    ",\"crossSide\":" + std::to_string(r.crossSide) + ",\"far\":" + std::to_string(r.pastBone) + ",\"sample\":" + IntList(r.sample) + "}";
    uint64_t faults = r.unweighted + r.underWeighted + r.crossSide + r.pastBone;
    s += ",\"poses\":[";
    std::string skipped;
    bool first = true;
    for (size_t i = 0; i < poses.AsArray().size(); ++i) {
        Posed p;
        if (!PoseOne(mesh, setup, o, o.before ? &old : nullptr, poses.AsArray()[i], i, "poseCheck", p, error)) return {};
        if (!p.missing.empty()) {
            skipped += std::string(skipped.empty() ? "" : ",") + "{\"name\":\"" + p.name + "\",\"missing\":[";
            for (size_t m = 0; m < p.missing.size() && m < 16; ++m) skipped += (m ? "," : "") + Quoted(p.missing[m]);
            skipped += "],\"missingCount\":" + std::to_string(p.missing.size()) + "}";
            continue;
        }
        faults += p.faults.flipped + p.faults.stretched + p.faults.crushed + p.faults.spikes;
        s += std::string(first ? "" : ",") + PoseJson(mesh, setup, p);
        first = false;
    }
    s += "],\"skipped\":[" + skipped + "],\"faults\":" + std::to_string(faults) + ",\"hidden\":" + (o.hidden ? "true" : "false") + ",\"floor\":" + Num(o.floor) + "}";
    return s;
}

std::shared_ptr<MeshData> PosePreview(const MeshData& mesh, const json::Value& pose, const json::Value* options, const MeshData* before,
                                      std::string& faultsJson, std::string& error) {
    PoseOptions o;
    if (!ReadOptions(options, before, o, "posePreview", error)) return nullptr;
    PoseSetup setup, old;
    if (!SetUpPoses(mesh, o.hidden, setup, "posePreview", error) || !SetUpBefore(o, old, "posePreview", error)) return nullptr;
    if (o.before && old.rest.size() != setup.rest.size()) {
        error = "posePreview: before has another number of vertices";
        return nullptr;
    }
    Posed p;
    if (!PoseOne(mesh, setup, o, o.before ? &old : nullptr, pose, 0, "posePreview", p, error)) return nullptr;
    if (!p.missing.empty()) {
        error = "posePreview: pose " + p.name + " turns " + p.missing[0] + ", which is no joint of this skeleton";
        return nullptr;
    }
    auto out = std::make_shared<MeshData>(mesh);
    out->SetPosedPositions(p.positions);
    // Its joints where the pose puts them, so Show Joints draws them bent.
    const std::vector<double> frame = PoseFrame(*setup.rig, &p.clip, 0);
    auto rig = std::make_shared<Rig>(*setup.rig);
    for (size_t j = 0; j < rig->joints.size() && j * 16 + 14 < frame.size(); ++j)
        for (size_t k = 0; k < 3; ++k) rig->joints[j].at[k] = static_cast<float>(frame[j * 16 + 12 + k]);
    out->SetRig(rig);
    // Where to mark: each vertex at fault as it stands in the pose; compared,
    // the ones the conform added in `marks` and the body's own in `kept`.
    std::string marks = "[", kept = "[";
    for (int32_t vi : p.faults.vertices) {
        const size_t v = static_cast<size_t>(vi);
        std::string& to = Added(p, v) ? marks : kept;
        to += std::string(to.size() > 1 ? "," : "") + Num(p.positions[v * 3]) + "," + Num(p.positions[v * 3 + 1]) + "," + Num(p.positions[v * 3 + 2]);
    }
    faultsJson = PoseJson(mesh, setup, p);
    faultsJson.pop_back();
    const retarget::PoseFaults& f = p.faults;
    faultsJson += ",\"faults\":" + std::to_string(f.flipped + f.stretched + f.crushed + f.spikes) + ",\"vertices\":" +
                  std::to_string(f.vertices.size()) + ",\"hidden\":" + (o.hidden ? "true" : "false") + ",\"floor\":" + Num(o.floor) +
                  ",\"marks\":" + marks + "],\"kept\":" + kept + "]}";
    return out;
}

} // namespace magerie::mesh
