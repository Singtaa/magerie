#include "mesh/anim/Keys.h"

#include "json/Json.h"
#include "mesh/anim/ClipEdit.h"
#include "mesh/anim/Pose.h"
#include "mesh/MeshData.h"
#include "mesh/MeshOps.h"

#include <algorithm>
#include <cmath>
#include <cstdio>

namespace magerie::mesh::anim {

namespace {

using controls::Control;
using controls::Kind;

constexpr uint32_t kMaxKeyedFrames = 100000;
constexpr double kSameFrame = 1e-3;   // keys closer than this are on one frame
constexpr double kRestTurn = 1e-7;
constexpr double kRestPlace = 1e-7;

// The weight toward the next key at `u` (0 to 1) of the way there.
double Eased(Ease ease, double u) {
    switch (ease) {
        case Ease::Linear: return u;
        case Ease::Smooth: return u * u * (3 - 2 * u);
        case Ease::Hold: return 0;
    }
    return u;
}

// Turns a of b the short way, by slerp; unit out.
void Slerp(const float a[4], const float b[4], double t, float out[4]) {
    double dot = 0;
    for (int k = 0; k < 4; ++k) dot += static_cast<double>(a[k]) * b[k];
    const double sign = dot < 0 ? -1.0 : 1.0;
    dot *= sign;
    double wa = 1 - t, wb = t * sign;
    if (dot < 0.9995) {
        const double angle = std::acos(std::min(1.0, dot));
        const double s = std::sin(angle);
        wa = std::sin((1 - t) * angle) / s;
        wb = std::sin(t * angle) / s * sign;
    }
    double q[4], n = 0;
    for (int k = 0; k < 4; ++k) {
        q[k] = wa * a[k] + wb * b[k];
        n += q[k] * q[k];
    }
    n = std::sqrt(n);
    const double w = n > 1e-12 ? (q[3] < 0 ? -1.0 : 1.0) / n : 0;
    for (int k = 0; k < 4; ++k) out[k] = static_cast<float>(n > 1e-12 ? q[k] * w : (k == 3 ? 1 : 0));
}

float Mix(float a, float b, double t) {
    return static_cast<float>(a + (b - a) * t);
}

// Where `frame` falls among the keys: the key at or before it and the
// weight toward the one after (0 before the first and after the last).
template <typename K>
void Between(const std::vector<K>& keys, double frame, size_t& at, double& t) {
    t = 0;
    at = 0;
    if (keys.empty() || frame <= keys.front().frame) return;
    if (frame >= keys.back().frame) {
        at = keys.size() - 1;
        return;
    }
    const auto next = std::upper_bound(keys.begin(), keys.end(), frame, [](double f, const K& k) { return f < k.frame; });
    at = static_cast<size_t>(next - keys.begin()) - 1;
    const K& a = keys[at];
    const double span = static_cast<double>(next->frame) - a.frame;
    t = span > 0 ? Eased(a.ease, (frame - a.frame) / span) : 0;
}

JointPose JointAt(const KeyedClip::JointChannel& ch, double frame) {
    size_t at = 0;
    double t = 0;
    Between(ch.keys, frame, at, t);
    JointPose p = ch.keys[at].value;
    p.joint = ch.joint;
    if (t > 0) {
        const JointPose& b = ch.keys[at + 1].value;
        Slerp(ch.keys[at].value.turn, b.turn, t, p.turn);
        for (int k = 0; k < 3; ++k) p.move[k] = Mix(p.move[k], b.move[k], t);
    }
    return p;
}

ControlValue ControlAt(const KeyedClip::ControlChannel& ch, double frame) {
    size_t at = 0;
    double t = 0;
    Between(ch.keys, frame, at, t);
    ControlValue v = ch.keys[at].value;
    v.control = ch.control;
    if (t > 0) {
        const ControlValue& a = ch.keys[at].value;
        const ControlValue& b = ch.keys[at + 1].value;
        Slerp(a.turn, b.turn, t, v.turn);
        for (int k = 0; k < 3; ++k) v.move[k] = Mix(a.move[k], b.move[k], t);
        v.roll = Mix(a.roll, b.roll, t);
        v.rock = Mix(a.rock, b.rock, t);
        v.toeTap = Mix(a.toeTap, b.toeTap, t);
        v.curl = Mix(a.curl, b.curl, t);
        v.spread = Mix(a.spread, b.spread, t);
        // IK or FK holds until the next key: a limb switches on a frame.
    }
    return v;
}

// A joint or control named by an entry: { joint: id | name } or { control }.
struct Target {
    uint32_t joint = 0;   // 0: a control
    std::string control;
    std::string name;     // for errors and labels
};

bool TargetOf(const Rig& rig, const std::vector<Control>& list, const json::Value& v, const char* opName, Target& out, std::string& error) {
    const json::Value* joint = v.IsObject() ? v.Find("joint") : &v;
    if (v.IsObject() && v.Find("control")) {
        out.control = v.StringOr("control", "");
        out.name = out.control;
        const Control* c = controls::Find(list, out.control);
        if (!c || c->kind == Kind::Fk) {
            error = std::string(opName) + (c ? ": " + out.control + " is an FK control; key its joint" : ": no control " + out.control + " on this skeleton");
            return false;
        }
        return true;
    }
    int32_t at = -1;
    if (joint && joint->IsNumber()) {
        const double id = joint->AsNumber();
        if (id >= 1 && id <= 4294967295.0 && id == std::floor(id)) at = rig.IndexOfJoint(static_cast<uint32_t>(id));
    } else if (joint && joint->IsString()) {
        at = rig.JointIndex(joint->AsString());
        // A bare name that is no joint may be a control (remove: [names]).
        if (at < 0 && !v.IsObject()) {
            const Control* c = controls::Find(list, joint->AsString());
            if (c && c->kind != Kind::Fk) {
                out.control = c->name;
                out.name = c->name;
                return true;
            }
        }
    }
    if (at < 0) {
        error = std::string(opName) + ": no joint or control " + (joint && joint->IsString() ? joint->AsString() : joint && joint->IsNumber() ? std::to_string(static_cast<long long>(joint->AsNumber())) : std::string("named")) +
                " on this skeleton";
        return false;
    }
    out.joint = rig.joints[static_cast<size_t>(at)].id;
    out.name = rig.joints[static_cast<size_t>(at)].name;
    return true;
}

KeyedClip::JointChannel& JointChannelOf(KeyedClip& clip, uint32_t joint) {
    auto it = std::lower_bound(clip.joints.begin(), clip.joints.end(), joint, [](const KeyedClip::JointChannel& c, uint32_t id) { return c.joint < id; });
    if (it == clip.joints.end() || it->joint != joint) {
        KeyedClip::JointChannel made;
        made.joint = joint;
        it = clip.joints.insert(it, std::move(made));
    }
    return *it;
}

KeyedClip::ControlChannel& ControlChannelOf(KeyedClip& clip, const std::string& control) {
    auto it = std::lower_bound(clip.controls.begin(), clip.controls.end(), control, [](const KeyedClip::ControlChannel& c, const std::string& n) { return c.control < n; });
    if (it == clip.controls.end() || it->control != control) {
        KeyedClip::ControlChannel made;
        made.control = control;
        it = clip.controls.insert(it, std::move(made));
    }
    return *it;
}

// A key put at its frame: one already there is replaced (its ease kept
// unless `ease` is given).
template <typename K>
void PutKey(std::vector<K>& keys, K key, bool easeGiven) {
    auto it = std::lower_bound(keys.begin(), keys.end(), key.frame - kSameFrame, [](const K& k, double f) { return k.frame < f; });
    if (it != keys.end() && std::fabs(it->frame - key.frame) < kSameFrame) {
        if (!easeGiven) key.ease = it->ease;
        *it = std::move(key);
        return;
    }
    keys.insert(it, std::move(key));
}

template <typename K>
bool DropKey(std::vector<K>& keys, double frame) {
    const auto it = std::find_if(keys.begin(), keys.end(), [&](const K& k) { return std::fabs(k.frame - frame) < kSameFrame; });
    if (it == keys.end()) return false;
    keys.erase(it);
    return true;
}

bool EaseOf(const json::Value* v, Ease& out) {
    if (!v || !v->IsString()) return false;
    const std::string& s = v->AsString();
    if (s == "linear") out = Ease::Linear;
    else if (s == "smooth") out = Ease::Smooth;
    else if (s == "hold") out = Ease::Hold;
    else return false;
    return true;
}

bool FrameOf(const json::Value* v, const KeyedClip& clip, double& out) {
    if (!v || !v->IsNumber() || !std::isfinite(v->AsNumber())) return false;
    out = v->AsNumber();
    return out >= 0 && out <= static_cast<double>(clip.frames > 0 ? clip.frames - 1 : 0) + kSameFrame;
}

std::string FrameText(const KeyedClip& clip) {
    return std::to_string(clip.frames > 0 ? clip.frames - 1 : 0);
}

// The rig with `clip` in place of the keyed clip of its name (or added),
// the controls spec stored when the op brought one, every keyed clip
// baked, as one whole-mesh step.
void Install(const MeshData& mesh, const Rig& rig, std::shared_ptr<const KeyedClip> clip, const std::string* storeControls, const std::string& label, OpOutcome& out,
             const std::string* renamedFrom = nullptr) {
    auto made = std::make_shared<Rig>(rig);
    if (storeControls) made->controls = *storeControls;
    const std::string& was = renamedFrom ? *renamedFrom : clip->name;
    // A renamed clip's old bake goes; RebakeKeyed makes the new one, and
    // the old one's edit (anim/ClipEdit.h) goes over it.
    std::shared_ptr<const ClipEdit> edited;
    if (renamedFrom) {
        if (const Clip* old = made->FindClip(was)) edited = old->edit;
        made->clips.erase(std::remove_if(made->clips.begin(), made->clips.end(), [&](const auto& c) { return c->name == was; }), made->clips.end());
    }
    const std::string named = clip->name;
    auto at = std::find_if(made->keyed.begin(), made->keyed.end(), [&](const auto& c) { return c->name == was; });
    if (at == made->keyed.end()) made->keyed.push_back(std::move(clip));
    else *at = std::move(clip);
    RebakeKeyed(*made);
    if (edited) {
        for (auto& c : made->clips) if (c->name == named) c = WithEdit(*made, c, edited);
    }
    auto m = std::make_shared<MeshData>(mesh);
    m->SetRig(std::shared_ptr<const Rig>(std::move(made)));
    out.edit = true;
    out.geometry = true;
    out.label = label;
    out.replacement = std::move(m);
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
}

std::string Label(const char* verb, const std::vector<std::string>& names, const char* many) {
    return names.size() == 1 ? std::string(verb) + " " + controls::PlainName(names[0]) : std::string(verb) + " " + std::to_string(names.size()) + " " + many;
}

bool RunNewClip(const json::Value& op, const MeshData& mesh, const Rig& rig, const std::vector<Control>& list, const std::string* store, OpOutcome& out,
                std::string& error) {
    std::string name = op.StringOr("name", "");
    const auto taken = [&](const std::string& n) { return rig.FindClip(n) || rig.FindKeyed(n); };
    if (name.empty()) {
        // Lowercase, as a file's unnamed animation is named on import (clip0, ..).
        for (int i = 1; name.empty() || taken(name); ++i) name = "clip" + std::to_string(i);
    } else if (!IsLayerName(name)) {
        error = "newClip: name is 1 to 64 of A-Z a-z 0-9 _ - .";
        return false;
    } else if (taken(name)) {
        error = "newClip: the skeleton has a clip named " + name + " already";
        return false;
    }
    auto clip = std::make_shared<KeyedClip>();
    clip->name = name;
    const double fps = op.NumberOr("fps", 30);
    const double frames = op.NumberOr("frames", 61);
    if (!std::isfinite(fps) || fps <= 0 || fps > 1000) {
        error = "newClip: fps is frames a second, above 0 (default 30)";
        return false;
    }
    if (!std::isfinite(frames) || frames < 2 || frames > kMaxKeyedFrames || frames != std::floor(frames)) {
        error = "newClip: frames is a whole number from 2 to 100000 (default 61: frame 0 to 60)";
        return false;
    }
    const json::Value* loop = op.Find("loop");
    if (loop && !loop->IsBool()) {
        error = "newClip: loop is true or false";
        return false;
    }
    clip->fps = static_cast<float>(fps);
    clip->frames = static_cast<uint32_t>(frames);
    clip->loop = loop && loop->AsBool();
    // The kept pose keyed at 0: every joint, and every control but an FK
    // one (its joint is keyed).
    for (const Joint& j : rig.joints) {
        JointKey k;
        k.value.joint = j.id;
        for (const JointPose& p : rig.pose) if (p.joint == j.id) k.value = p;
        clip->joints.push_back({j.id, {k}});
    }
    std::sort(clip->joints.begin(), clip->joints.end(), [](const auto& a, const auto& b) { return a.joint < b.joint; });
    for (const Control& c : list) {
        if (c.kind == Kind::Fk) continue;
        ControlKey k;
        k.value.control = c.name;
        if (const ControlValue* v = ValueOf(rig.controlPose, c.name)) k.value = *v;
        clip->controls.push_back({c.name, {k}});
    }
    std::sort(clip->controls.begin(), clip->controls.end(), [](const auto& a, const auto& b) { return a.control < b.control; });
    Install(mesh, rig, std::move(clip), store, "New Clip " + name, out);
    return true;
}

bool RunKey(const json::Value& op, const MeshData& mesh, const Rig& rig, const std::vector<Control>& list, const std::string* store, OpOutcome& out,
            std::string& error) {
    const std::string name = op.StringOr("clip", "");
    const KeyedClip* was = rig.FindKeyed(name);
    if (!was) {
        error = rig.FindClip(name) ? "key: " + name + " is a baked clip (a key a frame); key a clip made with newClip" : "key: no keyed clip named " + name;
        return false;
    }
    const json::Value* set = op.Find("set");
    const json::Value* remove = op.Find("remove");
    const json::Value* move = op.Find("move");
    const json::Value* ikfk = op.Find("ikfk");
    const json::Value* reset = op.Find("reset");
    const json::Value* keys = op.Find("keys");
    if ((set ? 1 : 0) + (remove ? 1 : 0) + (move ? 1 : 0) + (ikfk ? 1 : 0) + (reset ? 1 : 0) + (keys ? 1 : 0) != 1 || (set && !set->IsArray()) || (remove && !remove->IsArray()) ||
        (move && !move->IsArray()) || (ikfk && !ikfk->IsObject()) || (reset && !reset->IsArray() && !(reset->IsBool() && reset->AsBool())) || (keys && !keys->IsArray())) {
        error = "key: give set: [{ joint | control, .. }], remove: [joint | control | { joint | control, at }, ..], move: [{ joint | control, from, to }], "
                "keys: [{ joint | control, at }] with ease, ikfk: { control, to } or reset: true | [joint | control, ..]";
        return false;
    }
    auto clip = std::make_shared<KeyedClip>(*was);
    if (keys) {
        // Each key at its own frame given the ease; its value stays.
        Ease ease;
        if (!EaseOf(op.Find("ease"), ease)) {
            error = "key: keys takes ease: \"linear\", \"smooth\" or \"hold\"";
            return false;
        }
        size_t count = 0;
        for (const json::Value& e : keys->AsArray()) {
            Target t;
            if (!TargetOf(rig, list, e, "key", t, error)) return false;
            double frame = 0;
            if (!FrameOf(e.IsObject() ? e.Find("at") : nullptr, *clip, frame)) {
                error = "key: at is a frame from 0 to " + FrameText(*clip);
                return false;
            }
            Ease* has = nullptr;
            if (t.joint) {
                for (JointKey& k : JointChannelOf(*clip, t.joint).keys) if (std::fabs(k.frame - frame) < kSameFrame) has = &k.ease;
            } else {
                for (ControlKey& k : ControlChannelOf(*clip, t.control).keys) if (std::fabs(k.frame - frame) < kSameFrame) has = &k.ease;
            }
            if (!has) {
                error = "key: " + controls::PlainName(t.name) + " has no key at frame " + std::to_string(static_cast<long long>(std::lround(frame)));
                return false;
            }
            if (*has != ease) {
                *has = ease;
                ++count;
            }
        }
        const std::string word = ease == Ease::Linear ? "Linear" : ease == Ease::Smooth ? "Smooth" : "Hold";
        if (count == 0) {
            out.edit = false;
            out.label = "Make keys " + word;
            return true;
        }
        Install(mesh, rig, std::move(clip), store, count == 1 ? "Make a key " + word : "Make " + std::to_string(count) + " keys " + word, out);
        return true;
    }
    if (move) {
        struct Moved { Target target; double from, to; };
        std::vector<Moved> moves;
        for (const json::Value& e : move->AsArray()) {
            Moved m;
            if (!TargetOf(rig, list, e, "key", m.target, error)) return false;
            if (!FrameOf(e.Find("from"), *clip, m.from) || !FrameOf(e.Find("to"), *clip, m.to)) {
                error = "key: from and to are frames from 0 to " + FrameText(*clip);
                return false;
            }
            moves.push_back(std::move(m));
        }
        // Every key leaves first, then lands, so keys passing each other
        // in one move never collide.
        std::vector<JointKey> jointKeys(moves.size());
        std::vector<ControlKey> controlKeys(moves.size());
        std::vector<bool> found(moves.size(), false);
        for (size_t i = 0; i < moves.size(); ++i) {
            const Moved& m = moves[i];
            if (m.target.joint) {
                auto& keys = JointChannelOf(*clip, m.target.joint).keys;
                const auto it = std::find_if(keys.begin(), keys.end(), [&](const JointKey& k) { return std::fabs(k.frame - m.from) < kSameFrame; });
                if (it != keys.end()) {
                    jointKeys[i] = *it;
                    keys.erase(it);
                    found[i] = true;
                }
            } else {
                auto& keys = ControlChannelOf(*clip, m.target.control).keys;
                const auto it = std::find_if(keys.begin(), keys.end(), [&](const ControlKey& k) { return std::fabs(k.frame - m.from) < kSameFrame; });
                if (it != keys.end()) {
                    controlKeys[i] = *it;
                    keys.erase(it);
                    found[i] = true;
                }
            }
        }
        size_t count = 0;
        for (size_t i = 0; i < moves.size(); ++i) {
            if (!found[i]) {
                error = "key: " + moves[i].target.name + " has no key at frame " + std::to_string(static_cast<long long>(std::lround(moves[i].from)));
                return false;
            }
            if (std::fabs(moves[i].from - moves[i].to) >= kSameFrame) ++count;
            if (moves[i].target.joint) {
                jointKeys[i].frame = static_cast<float>(moves[i].to);
                PutKey(JointChannelOf(*clip, moves[i].target.joint).keys, jointKeys[i], true);
            } else {
                controlKeys[i].frame = static_cast<float>(moves[i].to);
                PutKey(ControlChannelOf(*clip, moves[i].target.control).keys, controlKeys[i], true);
            }
        }
        if (count == 0) {
            out.edit = false;
            out.label = "Move keys";
            return true;
        }
        Install(mesh, rig, std::move(clip), store, count == 1 ? "Move a key" : "Move " + std::to_string(count) + " keys", out);
        return true;
    }
    double at = 0;
    const bool atGiven = FrameOf(op.Find("at"), *clip, at);
    const std::string atError = "key: at is a frame from 0 to " + FrameText(*clip);
    if (!atGiven && !(op.Find("at") == nullptr && remove)) {
        error = atError;
        return false;
    }
    if (remove) {
        std::vector<std::string> named;
        for (const json::Value& e : remove->AsArray()) {
            Target t;
            if (!TargetOf(rig, list, e, "key", t, error)) return false;
            // A key of its own frame ({ joint | control, at }), else the op's.
            double frame = at;
            const json::Value* own = e.IsObject() ? e.Find("at") : nullptr;
            if (own ? !FrameOf(own, *clip, frame) : !atGiven) {
                error = atError;
                return false;
            }
            const bool dropped = t.joint ? DropKey(JointChannelOf(*clip, t.joint).keys, frame) : DropKey(ControlChannelOf(*clip, t.control).keys, frame);
            if (dropped) named.push_back(t.name);
        }
        clip->joints.erase(std::remove_if(clip->joints.begin(), clip->joints.end(), [](const auto& c) { return c.keys.empty(); }), clip->joints.end());
        clip->controls.erase(std::remove_if(clip->controls.begin(), clip->controls.end(), [](const auto& c) { return c.keys.empty(); }), clip->controls.end());
        if (named.empty()) {
            out.edit = false;
            out.label = "Delete keys";
            return true;
        }
        Install(mesh, rig, std::move(clip), store, Label("Delete the key of", named, "keys"), out);
        return true;
    }
    Ease ease = Ease::Smooth;
    const json::Value* easeValue = op.Find("ease");
    if (easeValue && !EaseOf(easeValue, ease)) {
        error = "key: ease is \"linear\", \"smooth\" or \"hold\"";
        return false;
    }
    // The clip's values at the frame, the entries over them.
    std::vector<JointPose> pose;
    std::vector<ControlValue> values;
    KeyedPoseAt(*clip, at, pose, values);
    SetNamed named;
    std::string label;
    if (reset) {
        // Rest keyed at the frame: every keyed joint and control (true) or
        // the ones named. A limb keeps its IK or FK there: a reset never
        // switches one, as the pose op's.
        if (reset->IsBool()) {
            for (const auto& ch : clip->joints) named.joints.push_back(ch.joint);
            for (const auto& ch : clip->controls) named.controls.push_back(ch.control);
            label = "Back to Rest Pose";
            named.names.push_back(label);
        } else {
            for (const json::Value& e : reset->AsArray()) {
                Target t;
                if (!TargetOf(rig, list, e, "key", t, error)) return false;
                if (t.joint) named.joints.push_back(t.joint);
                else named.controls.push_back(t.control);
                if (std::find(named.names.begin(), named.names.end(), t.name) == named.names.end()) named.names.push_back(t.name);
            }
            label = Label("Reset", named.names, "controls");
        }
        for (uint32_t joint : named.joints) {
            pose.erase(std::remove_if(pose.begin(), pose.end(), [&](const JointPose& p) { return p.joint == joint; }), pose.end());
        }
        for (const std::string& control : named.controls) {
            const ControlValue* v = ValueOf(values, control);
            const int8_t ik = v ? v->ik : -1;
            values.erase(std::remove_if(values.begin(), values.end(), [&](const ControlValue& x) { return x.control == control; }), values.end());
            if (ik >= 0) {
                ControlValue kept;
                kept.control = control;
                kept.ik = ik;
                values.push_back(std::move(kept));
            }
        }
    } else if (ikfk) {
        // The switch keyed with its snap: nothing moves at this frame.
        const std::string control = ikfk->StringOr("control", "");
        const std::string to = ikfk->StringOr("to", "");
        const Control* c = controls::Find(list, control);
        int32_t chain[3];
        if (!c || c->kind != Kind::Ik || !controls::ChainOf(rig, *c, chain) || (to != "ik" && to != "fk")) {
            error = "key: ikfk is { control: an ik control, to: \"ik\" or \"fk\" }";
            return false;
        }
        SnapIkFk(rig, list, *c, to == "ik", pose, values, &named);
        label = "Switch " + controls::PlainName(control) + " to " + (to == "ik" ? "IK" : "FK");
        named.names.push_back(control);
        const auto dedupe = [](auto& v) {
            std::sort(v.begin(), v.end());
            v.erase(std::unique(v.begin(), v.end()), v.end());
        };
        dedupe(named.joints);
        dedupe(named.controls);
        if (named.controls.empty()) named.names.clear();
    } else {
        if (!ApplySet(rig, list, *set, "key", pose, values, named, error)) return false;
        label = Label("Key", named.names, "controls");
    }
    for (uint32_t joint : named.joints) {
        JointKey k;
        k.frame = static_cast<float>(at);
        k.ease = ease;
        for (const JointPose& p : pose) if (p.joint == joint) k.value = p;
        k.value.joint = joint;
        PutKey(JointChannelOf(*clip, joint).keys, k, easeValue != nullptr);
    }
    for (const std::string& control : named.controls) {
        ControlKey k;
        k.frame = static_cast<float>(at);
        k.ease = ease;
        if (const ControlValue* v = ValueOf(values, control)) k.value = *v;
        k.value.control = control;
        PutKey(ControlChannelOf(*clip, control).keys, k, easeValue != nullptr);
    }
    if (named.names.empty()) {
        out.edit = false;
        out.label = "Key";
        return true;
    }
    Install(mesh, rig, std::move(clip), store, label, out);
    return true;
}

// Keys retimed by `scale` (whole frames, inside the clip's `frames`); of
// two landing on one frame the later stays.
template <typename K>
void Retime(std::vector<K>& keys, double scale, uint32_t frames) {
    std::vector<K> out;
    for (K k : keys) {
        k.frame = static_cast<float>(std::round(k.frame * scale));
        if (k.frame > static_cast<float>(frames - 1) + static_cast<float>(kSameFrame)) continue;
        PutKey(out, k, true);
    }
    keys = std::move(out);
}

bool RunClipSettings(const json::Value& op, const MeshData& mesh, const Rig& rig, OpOutcome& out, std::string& error) {
    const std::string name = op.StringOr("clip", "");
    const KeyedClip* was = rig.FindKeyed(name);
    if (!was) {
        error = rig.FindClip(name) ? "clipSettings: " + name + " is a baked clip; its settings are the file's" : "clipSettings: no keyed clip named " + name;
        return false;
    }
    auto clip = std::make_shared<KeyedClip>(*was);
    std::vector<std::string> changed;
    const json::Value* rename = op.Find("name");
    if (rename) {
        const std::string to = rename->IsString() ? rename->AsString() : std::string();
        if (!IsLayerName(to)) {
            error = "clipSettings: name is 1 to 64 of A-Z a-z 0-9 _ - .";
            return false;
        }
        if (to != name && (rig.FindClip(to) || rig.FindKeyed(to))) {
            error = "clipSettings: the skeleton has a clip named " + to + " already";
            return false;
        }
        if (to != name) {
            clip->name = to;
            changed.push_back("Rename " + name + " to " + to);
        }
    }
    const json::Value* fps = op.Find("fps");
    if (fps) {
        const double f = fps->IsNumber() ? fps->AsNumber() : 0;
        if (!std::isfinite(f) || f <= 0 || f > 1000) {
            error = "clipSettings: fps is frames a second, above 0";
            return false;
        }
        if (std::fabs(f - clip->fps) > 1e-6) {
            // The keys keep their time in seconds: their frames scale.
            const double scale = f / clip->fps;
            clip->frames = static_cast<uint32_t>(std::max(2.0, std::round((clip->frames - 1) * scale) + 1));
            clip->fps = static_cast<float>(f);
            for (auto& ch : clip->joints) Retime(ch.keys, scale, clip->frames);
            for (auto& ch : clip->controls) Retime(ch.keys, scale, clip->frames);
            changed.push_back("Frame Rate of " + clip->name);
        }
    }
    const json::Value* frames = op.Find("frames");
    if (frames) {
        const double n = frames->IsNumber() ? frames->AsNumber() : 0;
        if (!std::isfinite(n) || n < 2 || n > kMaxKeyedFrames || n != std::floor(n)) {
            error = "clipSettings: frames is a whole number from 2 to 100000 (61: frame 0 to 60)";
            return false;
        }
        if (static_cast<uint32_t>(n) != clip->frames) {
            // A shorter clip lets the keys past its end go (an undo brings them back).
            clip->frames = static_cast<uint32_t>(n);
            for (auto& ch : clip->joints) Retime(ch.keys, 1, clip->frames);
            for (auto& ch : clip->controls) Retime(ch.keys, 1, clip->frames);
            changed.push_back("Length of " + clip->name);
        }
    }
    const json::Value* loop = op.Find("loop");
    if (loop) {
        if (!loop->IsBool()) {
            error = "clipSettings: loop is true or false";
            return false;
        }
        if (loop->AsBool() != clip->loop) {
            clip->loop = loop->AsBool();
            changed.push_back("Loop " + clip->name);
        }
    }
    clip->joints.erase(std::remove_if(clip->joints.begin(), clip->joints.end(), [](const auto& c) { return c.keys.empty(); }), clip->joints.end());
    clip->controls.erase(std::remove_if(clip->controls.begin(), clip->controls.end(), [](const auto& c) { return c.keys.empty(); }), clip->controls.end());
    if (changed.empty()) {
        out.edit = false;
        out.label = "Clip settings";
        return true;
    }
    const std::string label = changed.size() == 1 ? changed[0] : "Clip settings of " + clip->name;
    Install(mesh, rig, std::move(clip), nullptr, label, out, &name);
    return true;
}

void PutNumber(std::string& s, double v) {
    char b[32];
    std::snprintf(b, sizeof b, "%.6g", v);
    s += b;
}

template <typename K>
void PutFrames(std::string& s, const std::vector<K>& keys) {
    s += "\"frames\":[";
    for (size_t i = 0; i < keys.size(); ++i) {
        if (i) s += ',';
        PutNumber(s, keys[i].frame);
    }
    s += "],\"eases\":[";
    for (size_t i = 0; i < keys.size(); ++i) {
        if (i) s += ',';
        s += std::to_string(static_cast<int>(keys[i].ease));
    }
    s += ']';
}

} // namespace

bool IsKeyOp(const std::string& name) {
    return name == "newClip" || name == "key" || name == "clipSettings";
}

bool RunKeyOp(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    const std::string name = op.StringOr("op", "");
    const Rig* rig = mesh.GetRig();
    if (!rig || rig->joints.empty()) {
        error = name + ": this mesh has no skeleton";
        return false;
    }
    if (!mesh.WornFrom().empty()) {
        error = name + ": this body wears a Skeleton node; key the Skeleton node";
        return false;
    }
    const json::Value* spec = op.Find("controls");
    if (spec && !spec->IsArray()) {
        error = name + ": controls is a template's controls list";
        return false;
    }
    // The controls keyed and solved, stored with the rig as the pose op
    // stores them (anim/Pose.h), so every view solves the same.
    std::vector<Control> kept;
    const bool stored = controls::Stored(*rig, kept);
    const std::vector<Control> list = controls::Resolve(*rig, spec);
    const bool storeList = spec && !spec->AsArray().empty() && (stored ? list.size() > kept.size() : rig->controls.empty());
    const std::string text = storeList ? controls::StoredText(list) : std::string();
    const std::string* store = storeList ? &text : nullptr;
    if (name == "clipSettings") return RunClipSettings(op, mesh, *rig, out, error);
    return name == "newClip" ? RunNewClip(op, mesh, *rig, list, store, out, error) : RunKey(op, mesh, *rig, list, store, out, error);
}

void KeyedPoseAt(const KeyedClip& clip, double frame, std::vector<JointPose>& pose, std::vector<ControlValue>& values) {
    pose.clear();
    values.clear();
    for (const auto& ch : clip.joints) if (!ch.keys.empty()) pose.push_back(JointAt(ch, frame));
    for (const auto& ch : clip.controls) if (!ch.keys.empty()) values.push_back(ControlAt(ch, frame));
}

std::shared_ptr<const Clip> BakeKeyed(const Rig& rig, const std::vector<Control>& list, const KeyedClip& keyed, bool held) {
    auto clip = std::make_shared<Clip>();
    clip->name = keyed.name;
    clip->fps = keyed.fps;
    clip->frames = keyed.frames;
    clip->loop = keyed.loop;
    const size_t n = rig.joints.size();
    std::vector<double> restPlaces, restTurns;
    SampleLocal(rig, nullptr, 0, restPlaces, restTurns);
    std::vector<std::vector<float>> turns(n), places(n);
    std::vector<bool> turned(n, false), placed(n, false);
    std::vector<JointPose> pose;
    std::vector<ControlValue> values;
    std::vector<double> p, t;
    for (uint32_t f = 0; f < keyed.frames; ++f) {
        KeyedPoseAt(keyed, f, pose, values);
        if (held) {
            PosedLocal(rig, list, pose, values, p, t);
        } else {
            PoseLocal(rig, pose, p, t);
            SolveControls(rig, list, values, p, t);
        }
        for (size_t j = 0; j < n; ++j) {
            float q[4];
            for (size_t k = 0; k < 4; ++k) q[k] = static_cast<float>(t[j * 4 + k]);
            // Each frame on its neighbour's side, so the player's straight
            // blend between frames turns the short way.
            if (f > 0) {
                const float* prev = &turns[j][(f - 1) * 4];
                if (prev[0] * q[0] + prev[1] * q[1] + prev[2] * q[2] + prev[3] * q[3] < 0) for (float& c : q) c = -c;
            }
            turns[j].insert(turns[j].end(), q, q + 4);
            for (size_t k = 0; k < 3; ++k) {
                places[j].push_back(static_cast<float>(p[j * 3 + k]));
                placed[j] = placed[j] || std::fabs(p[j * 3 + k] - restPlaces[j * 3 + k]) > kRestPlace;
            }
            turned[j] = turned[j] || std::fabs(q[0]) > kRestTurn || std::fabs(q[1]) > kRestTurn || std::fabs(q[2]) > kRestTurn;
        }
    }
    for (size_t j = 0; j < n; ++j) {
        if (turned[j]) clip->rotations.push_back({static_cast<int32_t>(j), std::move(turns[j])});
        if (placed[j]) clip->translations.push_back({static_cast<int32_t>(j), std::move(places[j])});
    }
    return clip;
}

void RebakeKeyed(Rig& rig) {
    if (rig.keyed.empty()) return;
    const std::vector<Control> list = KeptControls(rig);
    for (auto& keyedPtr : rig.keyed) {
        // Channels of joints gone from the rig go.
        bool gone = false;
        for (const auto& ch : keyedPtr->joints) gone = gone || rig.IndexOfJoint(ch.joint) < 0;
        if (gone) {
            auto kept = std::make_shared<KeyedClip>(*keyedPtr);
            kept->joints.erase(std::remove_if(kept->joints.begin(), kept->joints.end(), [&](const auto& ch) { return rig.IndexOfJoint(ch.joint) < 0; }), kept->joints.end());
            keyedPtr = std::move(kept);
        }
        std::shared_ptr<const Clip> baked = BakeKeyed(rig, list, *keyedPtr);
        if (!rig.hold.empty()) {
            auto withPlayed = std::make_shared<Clip>(*baked);
            withPlayed->played = BakeKeyed(rig, list, *keyedPtr, true);
            baked = std::move(withPlayed);
        }
        auto at = std::find_if(rig.clips.begin(), rig.clips.end(), [&](const auto& c) { return c->name == keyedPtr->name; });
        // An edit on the clip (anim/ClipEdit.h) goes over the new bake.
        if (at != rig.clips.end() && (*at)->edit) baked = WithEdit(rig, baked, (*at)->edit);
        if (at == rig.clips.end()) rig.clips.push_back(std::move(baked));
        else *at = std::move(baked);
    }
}

std::string KeyedClipsJson(const Rig& rig) {
    std::string s = "[";
    for (size_t i = 0; i < rig.keyed.size(); ++i) {
        const KeyedClip& c = *rig.keyed[i];
        if (i) s += ',';
        s += "{\"name\":" + json::Quote(c.name) + ",\"fps\":";
        PutNumber(s, c.fps);
        s += ",\"frames\":" + std::to_string(c.frames) + ",\"loop\":" + (c.loop ? "true" : "false") + ",\"joints\":[";
        for (size_t k = 0; k < c.joints.size(); ++k) {
            const auto& ch = c.joints[k];
            if (k) s += ',';
            const int32_t j = rig.IndexOfJoint(ch.joint);
            s += "{\"joint\":" + std::to_string(ch.joint) + ",\"name\":" + json::Quote(j >= 0 ? rig.joints[static_cast<size_t>(j)].name : std::string()) + ',';
            PutFrames(s, ch.keys);
            s += '}';
        }
        s += "],\"controls\":[";
        for (size_t k = 0; k < c.controls.size(); ++k) {
            const auto& ch = c.controls[k];
            if (k) s += ',';
            s += "{\"control\":" + json::Quote(ch.control) + ',';
            PutFrames(s, ch.keys);
            s += '}';
        }
        s += "]}";
    }
    return s + "]";
}

} // namespace magerie::mesh::anim
