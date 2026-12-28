#include "mesh/MeshRig.h"

#include "json/Json.h"
#include "mesh/MeshData.h"
#include "mesh/MeshOps.h"
#include "mesh/anim/ClipEdit.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <limits>

namespace magerie::mesh {

int32_t Rig::JointIndex(const std::string& name) const {
    for (size_t i = 0; i < joints.size(); ++i) if (joints[i].name == name) return static_cast<int32_t>(i);
    return -1;
}

const Clip* Rig::FindClip(const std::string& name) const {
    for (const auto& c : clips) if (c->name == name) return c.get();
    return nullptr;
}

const KeyedClip* Rig::FindKeyed(const std::string& name) const {
    for (const auto& c : keyed) if (c->name == name) return c.get();
    return nullptr;
}

namespace {

// What one call may hold: far above a real body (30 joints, 50 clips of a
// few seconds), far below what would stall the app.
constexpr size_t kMaxJoints = 4096;
constexpr size_t kMaxFrames = 100000;
constexpr size_t kMaxKeys = 20000000;

std::string Num(double v) {
    char buf[32];
    std::snprintf(buf, sizeof(buf), "%.9g", v);
    return buf;
}

bool Numbers(const json::Value& v, size_t n, double* out) {
    if (!v.IsArray() || v.AsArray().size() != n) return false;
    for (size_t i = 0; i < n; ++i) {
        const json::Value& c = v.AsArray()[i];
        if (!c.IsNumber() || !std::isfinite(c.AsNumber())) return false;
        out[i] = c.AsNumber();
    }
    return true;
}

void Finish(std::shared_ptr<MeshData> m, std::shared_ptr<const Rig> rig, const std::string& label, OpOutcome& out) {
    m->SetRig(std::move(rig));
    m->SetOrigin(MeshOrigin{MeshOrigin::Kind::Edited, {}, {}});
    out.edit = true;
    out.geometry = true;
    out.label = label;
    out.replacement = std::move(m);
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
}

bool RunSkeleton(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    const json::Value* jointsValue = op.Find("joints");
    if (!jointsValue || !jointsValue->IsArray()) {
        error = "skeleton: joints is an array of { name, parent?, at: [x, y, z] }, a parent named before its children";
        return false;
    }
    const std::vector<json::Value>& list = jointsValue->AsArray();
    if (list.size() > kMaxJoints) {
        error = "skeleton: more than 4096 joints";
        return false;
    }
    const Rig* old = mesh.GetRig();
    auto rig = std::make_shared<Rig>();
    for (size_t i = 0; i < list.size(); ++i) {
        const std::string which = "skeleton: joints[" + std::to_string(i) + "]";
        const json::Value& j = list[i];
        Joint joint;
        joint.name = j.IsObject() ? j.StringOr("name", "") : "";
        if (!IsJointName(joint.name)) {
            error = which + " needs a name, 1 to 64 printable characters, no \" or \\";
            return false;
        }
        if (rig->JointIndex(joint.name) != -1) {
            error = which + ": two joints are named " + joint.name;
            return false;
        }
        double at[3];
        const json::Value* atValue = j.Find("at");
        if (!atValue || !Numbers(*atValue, 3, at)) {
            error = which + " (" + joint.name + ") needs at: [x, y, z], its rest place";
            return false;
        }
        for (int k = 0; k < 3; ++k) joint.at[k] = static_cast<float>(at[k]);
        const json::Value* parent = j.Find("parent");
        if (parent && !parent->IsNull()) {
            joint.parent = parent->IsString() ? rig->JointIndex(parent->AsString()) : -1;
            if (joint.parent == -1) {
                error = which + " (" + joint.name + "): its parent is not a joint named before it";
                return false;
            }
        }
        rig->joints.push_back(std::move(joint));
    }
    // Weights and tracks name joints by index, so a skeleton that replaces
    // one in use keeps its joints where they were and adds after them.
    const bool inUse = !list.empty() && old && !old->joints.empty() && (mesh.HasWeights() || !old->clips.empty());
    if (inUse) {
        bool same = rig->joints.size() >= old->joints.size();
        for (size_t i = 0; same && i < old->joints.size(); ++i) same = rig->joints[i].name == old->joints[i].name;
        if (!same) {
            error = "skeleton: this mesh's weights or clips use the skeleton it has, so the new one must start with the same " +
                    std::to_string(old->joints.size()) + " joints in the same order (their places and parents may change; new joints go after them)";
            return false;
        }
        rig->clips = old->clips;
    }
    // A joint keeps its id where its name stands in the old skeleton, so a
    // script that sets the skeleton again does not renumber it; new names
    // take new ids, and the controls and settings stay.
    if (old) {
        rig->nextJointId = old->nextJointId;
        rig->controls = old->controls;
        rig->settings = old->settings;
        rig->pose = old->pose;
        rig->controlPose = old->controlPose;
        rig->hold = old->hold;
        for (Joint& j : rig->joints) {
            const int32_t was = old->JointIndex(j.name);
            if (was != -1) j.id = old->joints[static_cast<size_t>(was)].id;
        }
    }
    rig->AssignMissingIds();
    // Twist joints: { twist: { from: joint, share } }, any joint as the driver.
    for (size_t i = 0; i < list.size(); ++i) {
        const json::Value* twist = list[i].Find("twist");
        if (!twist || twist->IsNull()) continue;
        Joint& joint = rig->joints[i];
        const int32_t from = twist->IsObject() ? rig->JointIndex(twist->StringOr("from", "")) : -1;
        const double share = twist->IsObject() ? twist->NumberOr("share", 0.5) : 0;
        const json::Value* bend = twist->IsObject() ? twist->Find("bend") : nullptr;
        if (bend && !bend->IsBool()) {
            error = "skeleton: " + joint.name + "'s twist bend is true or false";
            return false;
        }
        if (from == -1 || static_cast<size_t>(from) == i || joint.parent == -1 || !std::isfinite(share) || std::fabs(share) > 4) {
            error = "skeleton: " + joint.name + "'s twist is { from: another joint, share: -4..4 }, on a joint with a parent";
            return false;
        }
        joint.twistFrom = rig->joints[static_cast<size_t>(from)].id;
        joint.twistShare = static_cast<float>(share);
        joint.bend = bend && twist->BoolOr("bend", false);
    }
    const size_t count = rig->joints.size();
    rig->PrunePose();
    Finish(std::make_shared<MeshData>(mesh), count ? rig : nullptr, count ? "Set a skeleton of " + std::to_string(count) + (count == 1 ? " joint" : " joints") : "Remove the skeleton", out);
    return true;
}

// One kind of track from { joint: [[..], ..] }: `width` numbers a frame.
bool Tracks(const json::Value* value, const char* key, size_t width, const Rig& rig, uint32_t& frames, std::vector<Track>& out, std::string& error) {
    if (!value) return true;
    const std::string shape = std::string("clip: ") + key + " is { joint: [" + (width == 4 ? "[x, y, z, w]" : "[x, y, z]") + ", ..] }, a key a frame";
    if (!value->IsObject()) {
        error = shape;
        return false;
    }
    for (const auto& [jointName, keys] : value->AsObject()) {
        const std::string which = std::string("clip: ") + key + "." + jointName;
        Track track;
        track.joint = rig.JointIndex(jointName);
        if (track.joint == -1) {
            error = which + ": the skeleton has no joint of that name";
            return false;
        }
        for (const Track& t : out) {
            if (t.joint == track.joint) {
                error = which + " is given twice";
                return false;
            }
        }
        if (!keys.IsArray() || keys.AsArray().empty() || keys.AsArray().size() > kMaxFrames) {
            error = shape;
            return false;
        }
        const uint32_t n = static_cast<uint32_t>(keys.AsArray().size());
        if (frames != 0 && n != frames) {
            error = which + " has " + std::to_string(n) + " frames where another track has " + std::to_string(frames) + ": every track of a clip is as long as the others";
            return false;
        }
        frames = n;
        track.keys.reserve(static_cast<size_t>(n) * width);
        for (uint32_t f = 0; f < n; ++f) {
            double k[4];
            if (!Numbers(keys.AsArray()[f], width, k)) {
                error = which + "[" + std::to_string(f) + "] is not " + (width == 4 ? "[x, y, z, w]" : "[x, y, z]");
                return false;
            }
            if (width == 4) {
                const double length = std::sqrt(k[0] * k[0] + k[1] * k[1] + k[2] * k[2] + k[3] * k[3]);
                if (!(length > 1e-9)) {
                    error = which + "[" + std::to_string(f) + "] is a rotation of no length";
                    return false;
                }
                for (double& c : k) c /= length;
                // A rotation and its negative are one turn: each frame takes
                // the side its neighbour is on, so nothing spins the long way between them.
                if (f > 0) {
                    const float* prev = &track.keys[static_cast<size_t>(f - 1) * 4];
                    if (prev[0] * k[0] + prev[1] * k[1] + prev[2] * k[2] + prev[3] * k[3] < 0) for (double& c : k) c = -c;
                }
            }
            for (size_t c = 0; c < width; ++c) track.keys.push_back(static_cast<float>(k[c]));
        }
        out.push_back(std::move(track));
    }
    std::sort(out.begin(), out.end(), [](const Track& a, const Track& b) { return a.joint < b.joint; });
    return true;
}

bool RunClip(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    const Rig* old = mesh.GetRig();
    if (!old || old->joints.empty()) {
        error = "clip: this mesh has no skeleton yet ({ op: \"skeleton\", joints: [..] } first)";
        return false;
    }
    const std::string name = op.StringOr("name", "");
    if (!IsLayerName(name)) {
        error = "clip: name is 1 to 64 of A-Z a-z 0-9 _ - .";
        return false;
    }
    auto rig = std::make_shared<Rig>(*old);
    const auto at = std::find_if(rig->clips.begin(), rig->clips.end(), [&](const auto& c) { return c->name == name; });
    if (op.BoolOr("remove", false)) {
        if (at == rig->clips.end()) {
            error = "clip: no clip named " + name + " to remove";
            return false;
        }
        rig->clips.erase(at);
        // A keyed clip goes with its bake (anim/Keys.h).
        rig->keyed.erase(std::remove_if(rig->keyed.begin(), rig->keyed.end(), [&](const auto& k) { return k->name == name; }), rig->keyed.end());
        Finish(std::make_shared<MeshData>(mesh), rig, "Remove the clip " + name, out);
        return true;
    }
    if (rig->FindKeyed(name)) {
        error = "clip: " + name + " is a keyed clip; key it with the key op, or remove it first";
        return false;
    }
    auto clip = std::make_shared<Clip>();
    clip->name = name;
    const double fps = op.NumberOr("fps", 30);
    if (!std::isfinite(fps) || fps <= 0 || fps > 1000) {
        error = "clip: fps is frames a second, above 0 (default 30)";
        return false;
    }
    clip->fps = static_cast<float>(fps);
    const json::Value* loop = op.Find("loop");
    if (loop && !loop->IsBool()) {
        error = "clip: loop is true or false";
        return false;
    }
    clip->loop = loop && loop->AsBool();
    if (!Tracks(op.Find("rotations"), "rotations", 4, *rig, clip->frames, clip->rotations, error) ||
        !Tracks(op.Find("translations"), "translations", 3, *rig, clip->frames, clip->translations, error)) {
        return false;
    }
    if (clip->frames == 0) {
        error = "clip: give rotations, translations or both: { joint: [a key a frame] }";
        return false;
    }
    if ((clip->rotations.size() * 4 + clip->translations.size() * 3) * static_cast<size_t>(clip->frames) > kMaxKeys) {
        error = "clip: more than 20000000 numbers in one clip";
        return false;
    }
    if (const json::Value* markers = op.Find("markers")) {
        if (!markers->IsObject()) {
            error = "clip: markers is { name: seconds }";
            return false;
        }
        for (const auto& [marker, when] : markers->AsObject()) {
            if (!IsLayerName(marker) || !when.IsNumber() || !std::isfinite(when.AsNumber()) || when.AsNumber() < 0 || when.AsNumber() > clip->Length() + 1e-6) {
                error = "clip: markers." + marker + " is a time in seconds inside the clip (0 to " + Num(clip->Length()) + "), its name 1 to 64 of A-Z a-z 0-9 _ - .";
                return false;
            }
            clip->markers.emplace_back(marker, static_cast<float>(when.AsNumber()));
        }
        std::sort(clip->markers.begin(), clip->markers.end());
    }
    const std::string label = (at == rig->clips.end() ? "Add the clip " : "Replace the clip ") + name;
    if (at == rig->clips.end()) rig->clips.push_back(std::move(clip));
    else *at = std::move(clip);
    Finish(std::make_shared<MeshData>(mesh), rig, label, out);
    return true;
}

using Mat4 = std::array<double, 16>;  // column-major

Mat4 Mul(const Mat4& a, const Mat4& b) {
    Mat4 r{};
    for (int c = 0; c < 4; ++c) {
        for (int row = 0; row < 4; ++row) {
            double s = 0;
            for (int k = 0; k < 4; ++k) s += a[static_cast<size_t>(k * 4 + row)] * b[static_cast<size_t>(c * 4 + k)];
            r[static_cast<size_t>(c * 4 + row)] = s;
        }
    }
    return r;
}

Mat4 FromPlaceAndTurn(const double t[3], const double q[4]) {
    const double x = q[0], y = q[1], z = q[2], w = q[3];
    return {1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 0,
            2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 0,
            2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y), 0,
            t[0], t[1], t[2], 1};
}

const Track* TrackOf(const std::vector<Track>& tracks, int32_t joint) {
    for (const Track& t : tracks) if (t.joint == joint) return &t;
    return nullptr;
}

} // namespace

bool IsRigOp(const std::string& name) {
    return name == "skeleton" || name == "clip";
}

bool RunRigOp(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    return op.StringOr("op", "") == "skeleton" ? RunSkeleton(op, mesh, out, error) : RunClip(op, mesh, out, error);
}

std::string RigInfoJson(const MeshData& mesh) {
    const Rig* rig = mesh.GetRig();
    if (!rig || rig->joints.empty()) return {};
    std::string s = ",\"skeleton\":[";
    for (size_t i = 0; i < rig->joints.size(); ++i) {
        const Joint& j = rig->joints[i];
        if (i) s += ',';
        static const char* const kOrders[] = {"XYZ", "YZX", "ZXY", "XZY", "YXZ", "ZYX"};
        static const char* const kSides[] = {"centre", "left", "right"};
        s += "{\"id\":" + std::to_string(j.id) + ",\"name\":\"" + j.name + "\",\"parent\":" +
             (j.parent == -1 ? std::string("null") : "\"" + rig->joints[static_cast<size_t>(j.parent)].name + "\"") +
             ",\"parentId\":" + (j.parent == -1 ? std::string("null") : std::to_string(rig->joints[static_cast<size_t>(j.parent)].id)) +
             ",\"at\":[" + Num(j.at[0]) + "," + Num(j.at[1]) + "," + Num(j.at[2]) + "],\"orient\":[" + Num(j.orient[0]) + "," + Num(j.orient[1]) + "," +
             Num(j.orient[2]) + "," + Num(j.orient[3]) + "],\"rotateOrder\":\"" + kOrders[static_cast<size_t>(j.rotateOrder)] + "\",\"side\":\"" +
             kSides[static_cast<size_t>(SideOf(j.name))] + "\"";
        const int32_t from = j.twistFrom ? rig->IndexOfJoint(j.twistFrom) : -1;
        if (from >= 0) s += ",\"twist\":{\"from\":\"" + rig->joints[static_cast<size_t>(from)].name + "\",\"share\":" + Num(j.twistShare) + (j.bend ? ",\"bend\":true}" : "}");
        if (j.motion.Holds()) {
            const JointMotion& m = j.motion;
            if (m.kind == MotionKind::Hinge) {
                s += ",\"motion\":{\"kind\":\"hinge\",\"axis\":\"" + std::string(1, static_cast<char>('x' + m.axis)) + "\",\"min\":" + Num(m.min[m.axis]) +
                     ",\"max\":" + Num(m.max[m.axis]) + "}";
            } else {
                s += ",\"motion\":{\"kind\":\"ball\",\"min\":[" + Num(m.min[0]) + "," + Num(m.min[1]) + "," + Num(m.min[2]) + "],\"max\":[" + Num(m.max[0]) + "," +
                     Num(m.max[1]) + "," + Num(m.max[2]) + "]}";
            }
        }
        s += "}";
    }
    s += "]";
    if (!rig->controls.empty() || !rig->settings.empty()) s += ",\"controls\":" + json::Quote(rig->controls) + ",\"settings\":" + json::Quote(rig->settings);
    if (!rig->pose.empty()) {
        s += ",\"pose\":[";
        bool first = true;
        for (const JointPose& p : rig->pose) {
            const int32_t at = rig->IndexOfJoint(p.joint);
            if (at < 0) continue;
            s += std::string(first ? "" : ",") + "{\"joint\":" + std::to_string(p.joint) + ",\"name\":" + json::Quote(rig->joints[static_cast<size_t>(at)].name) +
                 ",\"turn\":[" + Num(p.turn[0]) + "," + Num(p.turn[1]) + "," + Num(p.turn[2]) + "," + Num(p.turn[3]) + "],\"move\":[" + Num(p.move[0]) + "," +
                 Num(p.move[1]) + "," + Num(p.move[2]) + "]}";
            first = false;
        }
        s += "]";
    }
    if (!rig->hold.empty()) {
        s += ",\"hold\":[";
        bool first = true;
        for (const HeldJoint& h : rig->hold) {
            const int32_t at = rig->IndexOfJoint(h.joint);
            if (at < 0) continue;
            s += std::string(first ? "" : ",") + "{\"joint\":" + std::to_string(h.joint) + ",\"name\":" + json::Quote(rig->joints[static_cast<size_t>(at)].name) +
                 ",\"turn\":[" + Num(h.turn[0]) + "," + Num(h.turn[1]) + "," + Num(h.turn[2]) + "," + Num(h.turn[3]) + "]" +
                 (h.placed ? ",\"place\":[" + Num(h.place[0]) + "," + Num(h.place[1]) + "," + Num(h.place[2]) + "]}" : std::string("}"));
            first = false;
        }
        s += "]";
    }
    if (!rig->armature.name.empty()) {
        const Rig::Armature& a = rig->armature;
        s += ",\"armature\":{\"name\":" + json::Quote(a.name) + ",\"translation\":[" + Num(a.t[0]) + "," + Num(a.t[1]) + "," + Num(a.t[2]) + "],\"rotation\":[" +
             Num(a.r[0]) + "," + Num(a.r[1]) + "," + Num(a.r[2]) + "," + Num(a.r[3]) + "],\"scale\":[" + Num(a.s[0]) + "," + Num(a.s[1]) + "," + Num(a.s[2]) + "]}";
    }
    s += ",\"clips\":[";
    const auto names = [&](const std::vector<Track>& tracks) {
        std::string list = "[";
        for (size_t i = 0; i < tracks.size(); ++i) list += std::string(i ? "," : "") + "\"" + rig->joints[static_cast<size_t>(tracks[i].joint)].name + "\"";
        return list + "]";
    };
    for (size_t i = 0; i < rig->clips.size(); ++i) {
        const Clip& c = *rig->clips[i];
        if (i) s += ',';
        s += "{\"name\":\"" + c.name + "\",\"frames\":" + std::to_string(c.frames) + ",\"fps\":" + Num(c.fps) + ",\"length\":" + Num(c.Length()) +
             ",\"loop\":" + (c.loop ? "true" : "false") + ",\"markers\":{";
        for (size_t k = 0; k < c.markers.size(); ++k) s += std::string(k ? "," : "") + "\"" + c.markers[k].first + "\":" + Num(c.markers[k].second);
        s += "},\"rotations\":" + names(c.rotations) + ",\"translations\":" + names(c.translations) + anim::ClipEditJson(*rig, c) + "}";
    }
    return s + "]";
}

namespace {

// The frames either side of `time` in `clip`, and how far between them.
struct Between {
    uint32_t a = 0, b = 0;
    double t = 0;
};

Between FramesAt(const Clip* clip, double time, bool endOfBlock = false) {
    Between f;
    if (clip && clip->frames > 1) {
        const double length = clip->Length();
        double at = std::isfinite(time) ? time : 0;
        if (clip->loop) {
            const double laps = at / length;
            const double nearest = endOfBlock ? std::round(laps) : 0;
            // At a completed final lap, show its last key. A block can also end mid-lap.
            const bool finalLap = nearest >= 1
                && std::abs(laps - nearest) <= 4 * std::numeric_limits<double>::epsilon() * nearest;
            at = finalLap ? length : at - std::floor(laps) * length;
        }
        at = std::min(std::max(at, 0.0), length);
        const double frame = at * clip->fps;
        f.a = std::min(static_cast<uint32_t>(frame), clip->frames - 1);
        f.b = std::min(f.a + 1, clip->frames - 1);
        f.t = frame - f.a;
    }
    return f;
}

// Each joint's place and turn relative to its parent at `f` of `clip`.
void Sample(const Rig& rig, const Clip* clip, const Between& f, std::vector<double>& places, std::vector<double>& turns) {
    const size_t n = rig.joints.size();
    places.assign(n * 3, 0);
    turns.assign(n * 4, 0);
    for (size_t j = 0; j < n; ++j) {
        const Joint& joint = rig.joints[j];
        double* place = &places[j * 3];
        double* turn = &turns[j * 4];
        turn[3] = 1;
        for (int k = 0; k < 3; ++k) place[k] = joint.at[k] - (joint.parent == -1 ? 0.0f : rig.joints[static_cast<size_t>(joint.parent)].at[k]);
        if (!clip) continue;
        if (const Track* tr = TrackOf(clip->translations, static_cast<int32_t>(j))) {
            for (int k = 0; k < 3; ++k) place[k] = tr->keys[f.a * 3 + k] + (tr->keys[f.b * 3 + k] - tr->keys[f.a * 3 + k]) * f.t;
        }
        if (const Track* tr = TrackOf(clip->rotations, static_cast<int32_t>(j))) {
            // Neighbouring keys are on one side, so a straight blend made
            // unit again turns the short way.
            double length = 0;
            for (int k = 0; k < 4; ++k) {
                turn[k] = tr->keys[f.a * 4 + k] + (tr->keys[f.b * 4 + k] - tr->keys[f.a * 4 + k]) * f.t;
                length += turn[k] * turn[k];
            }
            length = std::sqrt(length);
            for (int k = 0; k < 4; ++k) turn[k] = length > 1e-12 ? turn[k] / length : 0;
            if (!(length > 1e-12)) turn[3] = 1;
        }
    }
}

} // namespace

bool DrivenShare(const Rig& rig, const Joint& joint, const double q[4], double out[4]) {
    if (joint.twistFrom == 0 || joint.parent < 0 || !(joint.twistShare != 0)) return false;
    // q and -q are one turn: take w >= 0 so the angle is in -180..180.
    const double sign = q[3] < 0 ? -1.0 : 1.0;
    double axis[3];
    double along;
    if (joint.bend) {
        // The whole turn, about its own axis.
        along = std::sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2]);
        if (!(along > 1e-12)) return false;
        for (int k = 0; k < 3; ++k) axis[k] = sign * q[k] / along;
    } else {
        // The bone's axis at rest, in the parent's frame (rests are
        // unturned); the driver's turn about it, the swing taken out.
        const float* p = rig.joints[static_cast<size_t>(joint.parent)].at;
        for (int k = 0; k < 3; ++k) axis[k] = joint.at[k] - p[k];
        const double length = std::sqrt(axis[0] * axis[0] + axis[1] * axis[1] + axis[2] * axis[2]);
        if (!(length > 1e-9)) return false;
        for (double& c : axis) c /= length;
        along = sign * (q[0] * axis[0] + q[1] * axis[1] + q[2] * axis[2]);
    }
    const double angle = 2 * std::atan2(along, sign * q[3]) * joint.twistShare;
    const double half = std::sin(angle / 2);
    for (int k = 0; k < 3; ++k) out[k] = axis[k] * half;
    out[3] = std::cos(angle / 2);
    return true;
}

void ApplyTwists(const Rig& rig, std::vector<double>& turns) {
    const size_t n = rig.joints.size();
    if (turns.size() < n * 4) return;
    std::vector<std::array<double, 4>> added;
    std::vector<size_t> at;
    for (size_t j = 0; j < n; ++j) {
        const Joint& joint = rig.joints[j];
        const int32_t d = joint.twistFrom ? rig.IndexOfJoint(joint.twistFrom) : -1;
        if (d < 0 || static_cast<size_t>(d) == j) continue;
        std::array<double, 4> a;
        if (!DrivenShare(rig, joint, &turns[static_cast<size_t>(d) * 4], a.data())) continue;
        added.push_back(a);
        at.push_back(j);
    }
    for (size_t i = 0; i < at.size(); ++i) {
        double* q = &turns[at[i] * 4];
        const auto& a = added[i];
        const double x = q[0], y = q[1], z = q[2], w = q[3];
        // The share first, about the bone at rest, then the joint's own turn.
        q[0] = a[3] * x + a[0] * w + a[1] * z - a[2] * y;
        q[1] = a[3] * y - a[0] * z + a[1] * w + a[2] * x;
        q[2] = a[3] * z + a[0] * y - a[1] * x + a[2] * w;
        q[3] = a[3] * w - a[0] * x - a[1] * y - a[2] * z;
    }
}

void ApplyHold(const Rig& rig, std::vector<double>& places, std::vector<double>& turns, const std::vector<char>* skip) {
    for (const HeldJoint& h : rig.hold) {
        const int32_t j = rig.IndexOfJoint(h.joint);
        if (j < 0 || turns.size() < (static_cast<size_t>(j) + 1) * 4) continue;
        if (skip && static_cast<size_t>(j) < skip->size() && (*skip)[static_cast<size_t>(j)]) continue;
        for (size_t k = 0; k < 4; ++k) turns[static_cast<size_t>(j) * 4 + k] = h.turn[k];
        if (h.placed && places.size() >= (static_cast<size_t>(j) + 1) * 3)
            for (size_t k = 0; k < 3; ++k) places[static_cast<size_t>(j) * 3 + k] = h.place[k];
    }
}

std::shared_ptr<const Clip> WithTwistsBaked(const Rig& rig, const std::shared_ptr<const Clip>& clip) {
    if (!clip || clip->frames == 0) return clip;
    std::vector<size_t> moved;
    for (size_t j = 0; j < rig.joints.size(); ++j) {
        const Joint& joint = rig.joints[j];
        if (joint.twistFrom == 0 || !(joint.twistShare != 0)) continue;
        const int32_t d = rig.IndexOfJoint(joint.twistFrom);
        if (d >= 0 && TrackOf(clip->rotations, d)) moved.push_back(j);
    }
    if (moved.empty()) return clip;
    auto baked = std::make_shared<Clip>(*clip);
    std::vector<Track> tracks(moved.size());
    for (size_t i = 0; i < moved.size(); ++i) {
        tracks[i].joint = static_cast<int32_t>(moved[i]);
        tracks[i].keys.resize(static_cast<size_t>(clip->frames) * 4);
    }
    std::vector<double> places, turns;
    for (uint32_t f = 0; f < clip->frames; ++f) {
        Between at;
        at.a = at.b = f;
        Sample(rig, clip.get(), at, places, turns);
        ApplyTwists(rig, turns);
        for (size_t i = 0; i < moved.size(); ++i) {
            for (size_t k = 0; k < 4; ++k) tracks[i].keys[static_cast<size_t>(f) * 4 + k] = static_cast<float>(turns[moved[i] * 4 + k]);
        }
    }
    for (Track& t : tracks) {
        auto own = std::find_if(baked->rotations.begin(), baked->rotations.end(), [&](const Track& r) { return r.joint == t.joint; });
        if (own != baked->rotations.end()) *own = std::move(t);
        else baked->rotations.push_back(std::move(t));
    }
    std::sort(baked->rotations.begin(), baked->rotations.end(), [](const Track& a, const Track& b) { return a.joint < b.joint; });
    return baked;
}

namespace {

std::vector<double> PoseAt(const Rig& rig, const Clip* clip, const Between& at, bool held = true) {
    std::vector<double> places, turns, out;
    Sample(rig, held && clip && clip->played ? clip->played.get() : clip, at, places, turns);
    if (held) ApplyHold(rig, places, turns);
    ApplyTwists(rig, turns);
    WorldFromLocal(rig, places, turns, out);
    return out;
}

} // namespace

void SampleLocal(const Rig& rig, const Clip* clip, double time, std::vector<double>& places, std::vector<double>& turns, bool endOfBlock) {
    Sample(rig, clip && clip->played ? clip->played.get() : clip, FramesAt(clip, time, endOfBlock), places, turns);
}

void SampleOwn(const Rig& rig, const Clip& clip, double time, std::vector<double>& places, std::vector<double>& turns, bool endOfBlock) {
    Sample(rig, &clip, FramesAt(&clip, time, endOfBlock), places, turns);
}

void WorldFromLocal(const Rig& rig, const std::vector<double>& places, const std::vector<double>& turns, std::vector<double>& out) {
    out.resize(rig.joints.size() * 16);
    for (size_t j = 0; j < rig.joints.size(); ++j) {
        const Joint& joint = rig.joints[j];
        const Mat4 local = FromPlaceAndTurn(&places[j * 3], &turns[j * 4]);
        Mat4 world = local;
        if (joint.parent != -1) {
            Mat4 parent;
            std::copy_n(out.begin() + static_cast<ptrdiff_t>(joint.parent) * 16, 16, parent.begin());
            world = Mul(parent, local);
        }
        std::copy(world.begin(), world.end(), out.begin() + static_cast<ptrdiff_t>(j) * 16);
    }
}

std::vector<double> PoseMatrices(const Rig& rig, const Clip* clip, double time, bool held) {
    return PoseAt(rig, clip, FramesAt(clip, time), held);
}

std::vector<double> PoseFrame(const Rig& rig, const Clip* clip, uint32_t frame) {
    Between at;
    if (clip && clip->frames > 0) at.a = at.b = std::min(frame, clip->frames - 1);
    return PoseAt(rig, clip, at);
}

std::array<double, 3> PosedVertex(const MeshData& mesh, size_t vertex, const std::vector<double>& world) {
    const float* co = mesh.Vertices()[vertex].co;
    const Rig* rig = mesh.GetRig();
    if (!world.empty() && rig && mesh.HasWeights()) {
        const VertexWeights& w = mesh.Weights()[vertex];
        double sum[3] = {0, 0, 0}, total = 0;
        for (int k = 0; k < 4; ++k) {
            if (!(w.weight[k] > 0) || w.joint[k] >= rig->joints.size()) continue;
            // The joint's move from rest, applied to the vertex in its rest frame.
            const double* m = &world[static_cast<size_t>(w.joint[k]) * 16];
            const float* rest = rig->joints[w.joint[k]].at;
            const double x = co[0] - rest[0], y = co[1] - rest[1], z = co[2] - rest[2];
            sum[0] += w.weight[k] * (m[0] * x + m[4] * y + m[8] * z + m[12]);
            sum[1] += w.weight[k] * (m[1] * x + m[5] * y + m[9] * z + m[13]);
            sum[2] += w.weight[k] * (m[2] * x + m[6] * y + m[10] * z + m[14]);
            total += w.weight[k];
        }
        if (total > 0) return {sum[0] / total, sum[1] / total, sum[2] / total};
    }
    return {co[0], co[1], co[2]};
}

std::vector<float> PosedPositions(const MeshData& mesh, const Clip* clip, double time, bool held) {
    const size_t count = mesh.Vertices().size();
    std::vector<float> out(count * 3);
    const Rig* rig = mesh.GetRig();
    const bool skinned = rig && !rig->joints.empty() && mesh.HasWeights();
    const std::vector<double> world = skinned ? PoseMatrices(*rig, clip, time, held) : std::vector<double>();
    for (size_t i = 0; i < count; ++i) {
        const auto p = PosedVertex(mesh, i, world);
        for (int k = 0; k < 3; ++k) out[i * 3 + static_cast<size_t>(k)] = static_cast<float>(p[k]);
    }
    return out;
}

MeshData PosedMesh(const MeshData& mesh, const Clip* clip, double time) {
    MeshData posed = mesh;
    posed.SetPosedPositions(PosedPositions(mesh, clip, time));
    return posed;
}

} // namespace magerie::mesh
