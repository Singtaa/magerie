#include "mesh/anim/ClipEdit.h"

#include "json/Json.h"
#include "mesh/anim/Keys.h"
#include "mesh/MeshData.h"
#include "mesh/MeshOps.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <limits>

namespace magerie::mesh::anim {

namespace {

constexpr size_t kMaxPins = 256;
constexpr size_t kMaxLayers = 16;
constexpr double kMaxPlayed = 3600;    // seconds
constexpr uint32_t kMaxFrames = 100000;
constexpr double kSameFrame = 1e-3;    // keys closer than this are on one frame
constexpr double kPinGap = 1e-4;       // seconds between two pins' `to`s, at least

// A layer's name, as a person types one ("Layer 1"): 1 to 64 of A-Z a-z 0-9
// space _ - ., no space at either end.
bool IsEditLayerName(const std::string& name) {
    if (name.empty() || name.size() > 64 || name.front() == ' ' || name.back() == ' ') return false;
    for (char ch : name) {
        const bool ok = (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || ch == ' ' || ch == '_' || ch == '-' || ch == '.';
        if (!ok) return false;
    }
    return true;
}
const char* const kLayerNameRule = "1 to 64 of A-Z a-z 0-9 space _ - ., no space at either end";

std::string Num(double v) {
    char buf[32];
    std::snprintf(buf, sizeof buf, "%.9g", v);
    return buf;
}

// Turns as x, y, z, w.
void QMul(const double a[4], const double b[4], double out[4]) {
    const double x = a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1];
    const double y = a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0];
    const double z = a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3];
    const double w = a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2];
    out[0] = x;
    out[1] = y;
    out[2] = z;
    out[3] = w;
}

// `q` taken `t` of the way from no turn, the short way (t above 1 goes on
// past it): the same axis, t times the angle.
void QPow(const double q[4], double t, double out[4]) {
    const double sign = q[3] < 0 ? -1.0 : 1.0;
    const double x = q[0] * sign, y = q[1] * sign, z = q[2] * sign, w = q[3] * sign;
    const double s = std::sqrt(x * x + y * y + z * z);
    if (!(s > 1e-12)) {
        out[0] = out[1] = out[2] = 0;
        out[3] = 1;
        return;
    }
    const double half = std::atan2(s, w) * t;
    const double k = std::sin(half) / s;
    out[0] = x * k;
    out[1] = y * k;
    out[2] = z * k;
    out[3] = std::cos(half);
}

void QUnit(double q[4]) {
    const double length = std::sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
    if (length > 1e-12) {
        for (int k = 0; k < 4; ++k) q[k] /= length;
    } else {
        q[0] = q[1] = q[2] = 0;
        q[3] = 1;
    }
}

// The played time to source time map: points (played, source) through
// (0, 0), each pin and the source's end at its own speed, with tangents by
// the weighted harmonic mean (Fritsch-Butland), so the map never falls and
// a flat stretch (a hold) stays flat.
struct TimeMap {
    std::vector<double> p, s, m;
};

TimeMap MapOf(const std::vector<RetimePin>& pins, double length) {
    TimeMap t;
    t.p.push_back(0);
    t.s.push_back(0);
    for (const RetimePin& pin : pins) {
        t.p.push_back(pin.to);
        t.s.push_back(std::min(static_cast<double>(pin.from), length));
    }
    if (!pins.empty() && length - pins.back().from > 1e-9) {
        t.p.push_back(pins.back().to + (length - pins.back().from));
        t.s.push_back(length);
    }
    const size_t n = t.p.size();
    t.m.assign(n, 1);
    if (n < 2) return t;
    std::vector<double> d(n - 1);
    for (size_t k = 0; k + 1 < n; ++k) d[k] = (t.s[k + 1] - t.s[k]) / (t.p[k + 1] - t.p[k]);
    t.m[0] = d[0];
    t.m[n - 1] = d[n - 2];
    for (size_t k = 1; k + 1 < n; ++k) {
        if (!(d[k - 1] > 0) || !(d[k] > 0)) {
            t.m[k] = 0;
            continue;
        }
        const double h0 = t.p[k] - t.p[k - 1], h1 = t.p[k + 1] - t.p[k];
        t.m[k] = 3 * (h0 + h1) / ((2 * h1 + h0) / d[k - 1] + (h1 + 2 * h0) / d[k]);
    }
    return t;
}

double Eval(const TimeMap& t, double x) {
    const size_t n = t.p.size();
    if (n < 2) return std::max(0.0, x);
    x = std::min(std::max(x, t.p.front()), t.p.back());
    size_t k = static_cast<size_t>(std::upper_bound(t.p.begin(), t.p.end(), x) - t.p.begin());
    k = k == 0 ? 0 : std::min(k - 1, n - 2);
    const double h = t.p[k + 1] - t.p[k];
    const double u = (x - t.p[k]) / h;
    const double u2 = u * u, u3 = u2 * u;
    const double v = (2 * u3 - 3 * u2 + 1) * t.s[k] + (u3 - 2 * u2 + u) * h * t.m[k] + (-2 * u3 + 3 * u2) * t.s[k + 1] + (u3 - u2) * h * t.m[k + 1];
    return std::min(std::max(v, t.s[k]), t.s[k + 1]);
}

// Each layer's weight in effect: its own, or an override's, 0 when muted.
std::vector<double> WeightsOf(const ClipEdit& edit, const EditOverrides* overrides) {
    std::vector<double> w(edit.layers.size(), 0);
    for (size_t i = 0; i < edit.layers.size(); ++i) {
        const EditLayer& layer = edit.layers[i];
        double weight = layer.weight;
        bool muted = layer.muted;
        if (overrides) {
            for (const LayerOverride& o : overrides->layers) {
                if (o.layer != layer.name) continue;
                if (o.weight >= 0 && std::isfinite(o.weight)) weight = o.weight;
                if (o.muted >= 0) muted = o.muted != 0;
            }
        }
        w[i] = muted ? 0 : std::min(std::max(weight, 0.0), 1.0);
    }
    return w;
}

// The source's places and turns at `s` seconds with layers [0, upTo)
// applied at `weights`.
void EditedPose(const Rig& rig, const Clip& source, const ClipEdit& edit, const std::vector<double>& weights, double s, size_t upTo,
                std::vector<double>& places, std::vector<double>& turns) {
    SampleOwn(rig, source, s, places, turns, source.loop && s >= source.Length() - 1e-9);
    std::vector<JointPose> pose;
    std::vector<ControlValue> values;
    for (size_t i = 0; i < std::min(upTo, edit.layers.size()); ++i) {
        const double w = weights[i];
        if (!(w > 0)) continue;
        const EditLayer& layer = edit.layers[i];
        KeyedPoseAt(layer.keys, s * layer.keys.fps, pose, values);
        for (const JointPose& off : pose) {
            const int32_t j = rig.IndexOfJoint(off.joint);
            if (j < 0) continue;
            double q[4] = {off.turn[0], off.turn[1], off.turn[2], off.turn[3]}, part[4];
            QPow(q, w, part);
            double* turn = &turns[static_cast<size_t>(j) * 4];
            QMul(turn, part, turn);
            QUnit(turn);
            double* place = &places[static_cast<size_t>(j) * 3];
            for (size_t k = 0; k < 3; ++k) place[k] += w * off.move[k];
        }
    }
}

// The edit with its layers' channels on joints the rig lacks left out
// (`edit` itself when all are there).
std::shared_ptr<const ClipEdit> Pruned(const Rig& rig, const std::shared_ptr<const ClipEdit>& edit) {
    bool gone = false;
    for (const EditLayer& layer : edit->layers)
        for (const auto& ch : layer.keys.joints) gone = gone || rig.IndexOfJoint(ch.joint) < 0;
    if (!gone) return edit;
    auto kept = std::make_shared<ClipEdit>(*edit);
    for (EditLayer& layer : kept->layers) {
        auto& joints = layer.keys.joints;
        joints.erase(std::remove_if(joints.begin(), joints.end(), [&](const auto& ch) { return rig.IndexOfJoint(ch.joint) < 0; }), joints.end());
    }
    return kept;
}

std::shared_ptr<Clip> Bake(const Rig& rig, const Clip& source, const ClipEdit& edit) {
    auto clip = std::make_shared<Clip>();
    clip->name = source.name;
    clip->fps = source.fps;
    clip->loop = source.loop;
    const double length = source.Length();
    const double played = PlayedLength(edit.pins, length);
    clip->frames = edit.pins.empty() ? source.frames
                                     : static_cast<uint32_t>(std::min<double>(kMaxFrames, std::llround(played * source.fps) + 1.0));
    const std::vector<double> weights = WeightsOf(edit, nullptr);
    const size_t n = rig.joints.size();
    std::vector<bool> turned(n, false), placed(n, false);
    for (const Track& t : source.rotations) if (t.joint >= 0 && static_cast<size_t>(t.joint) < n) turned[static_cast<size_t>(t.joint)] = true;
    for (const Track& t : source.translations) if (t.joint >= 0 && static_cast<size_t>(t.joint) < n) placed[static_cast<size_t>(t.joint)] = true;
    for (size_t i = 0; i < edit.layers.size(); ++i) {
        if (!(weights[i] > 0)) continue;
        for (const auto& ch : edit.layers[i].keys.joints) {
            const int32_t j = rig.IndexOfJoint(ch.joint);
            if (j < 0 || ch.keys.empty()) continue;
            for (const JointKey& k : ch.keys) {
                if (std::fabs(k.value.turn[0]) + std::fabs(k.value.turn[1]) + std::fabs(k.value.turn[2]) > 0) turned[static_cast<size_t>(j)] = true;
                if (std::fabs(k.value.move[0]) + std::fabs(k.value.move[1]) + std::fabs(k.value.move[2]) > 0) placed[static_cast<size_t>(j)] = true;
            }
        }
    }
    std::vector<std::vector<float>> turnKeys(n), placeKeys(n);
    std::vector<double> places, turns;
    for (uint32_t f = 0; f < clip->frames; ++f) {
        const double p = std::min(f / static_cast<double>(source.fps), played);
        const double s = SourceTime(edit.pins, length, p);
        EditedPose(rig, source, edit, weights, s, edit.layers.size(), places, turns);
        for (size_t j = 0; j < n; ++j) {
            if (turned[j]) {
                float q[4];
                for (size_t k = 0; k < 4; ++k) q[k] = static_cast<float>(turns[j * 4 + k]);
                // Each frame on its neighbour's side, so the player's straight
                // blend between frames turns the short way.
                if (f > 0) {
                    const float* prev = &turnKeys[j][(f - 1) * 4];
                    if (prev[0] * q[0] + prev[1] * q[1] + prev[2] * q[2] + prev[3] * q[3] < 0) for (float& c : q) c = -c;
                }
                turnKeys[j].insert(turnKeys[j].end(), q, q + 4);
            }
            if (placed[j]) for (size_t k = 0; k < 3; ++k) placeKeys[j].push_back(static_cast<float>(places[j * 3 + k]));
        }
    }
    for (size_t j = 0; j < n; ++j) {
        if (turned[j]) clip->rotations.push_back({static_cast<int32_t>(j), std::move(turnKeys[j])});
        if (placed[j]) clip->translations.push_back({static_cast<int32_t>(j), std::move(placeKeys[j])});
    }
    for (const auto& [name, when] : source.markers) clip->markers.emplace_back(name, static_cast<float>(PlayedTime(edit.pins, length, when)));
    return clip;
}

// A joint named by id or name: its index, or -1.
int32_t JointOf(const Rig& rig, const json::Value& v) {
    if (v.IsNumber()) {
        const double id = v.AsNumber();
        return id >= 1 && id <= 4294967295.0 && id == std::floor(id) ? rig.IndexOfJoint(static_cast<uint32_t>(id)) : -1;
    }
    return v.IsString() ? rig.JointIndex(v.AsString()) : -1;
}

bool Numbers(const json::Value* v, size_t count, double* out) {
    if (!v || !v->IsArray() || v->AsArray().size() != count) return false;
    for (size_t k = 0; k < count; ++k) {
        const json::Value& x = v->AsArray()[k];
        if (!x.IsNumber() || !std::isfinite(x.AsNumber())) return false;
        out[k] = x.AsNumber();
    }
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

// What every op starts from: the rig, the clip, its source and its edit.
struct Target {
    const Rig* rig = nullptr;
    size_t index = 0;
    std::shared_ptr<const Clip> base;
    ClipEdit edit;
};

bool TargetOf(const json::Value& op, const MeshData& mesh, const std::string& name, Target& t, std::string& error) {
    t.rig = mesh.GetRig();
    if (!t.rig || t.rig->joints.empty()) {
        error = name + ": this mesh has no skeleton";
        return false;
    }
    if (!mesh.WornFrom().empty()) {
        error = name + ": this body wears a Skeleton node; edit the clip on the Skeleton node";
        return false;
    }
    const std::string clip = op.StringOr("clip", "");
    const auto at = std::find_if(t.rig->clips.begin(), t.rig->clips.end(), [&](const auto& c) { return c->name == clip; });
    if (at == t.rig->clips.end()) {
        error = name + ": no clip named \"" + clip + "\"";
        return false;
    }
    t.index = static_cast<size_t>(at - t.rig->clips.begin());
    t.base = (*at)->source ? (*at)->source : *at;
    if ((*at)->edit) t.edit = *(*at)->edit;
    return true;
}

// The rig with the target clip edited, as one whole-mesh step.
void Install(const MeshData& mesh, const Target& t, const std::string& label, OpOutcome& out) {
    auto made = std::make_shared<Rig>(*t.rig);
    std::shared_ptr<const ClipEdit> edit = t.edit.Empty() ? nullptr : std::make_shared<ClipEdit>(t.edit);
    made->clips[t.index] = WithEdit(*made, t.base, edit);
    auto m = std::make_shared<MeshData>(mesh);
    m->SetRig(std::shared_ptr<const Rig>(std::move(made)));
    out.edit = true;
    out.geometry = true;
    out.label = label;
    out.replacement = std::move(m);
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
}

// Pins the retime op takes for a clip `length` seconds long at `fps`
// (pins' from clamped to the clip); false with the reason.
bool CheckPins(std::vector<RetimePin>& pins, double length, double fps, std::string& error) {
    if (pins.size() > kMaxPins) {
        error = "retime: up to 256 pins";
        return false;
    }
    if (!pins.empty() && !(length > 0)) {
        error = "retime: the clip is a single pose";
        return false;
    }
    double lastTo = 0, lastFrom = 0;
    for (RetimePin& pin : pins) {
        const double f = pin.from, p = pin.to;
        if (!std::isfinite(f) || !std::isfinite(p)) {
            error = "retime: each pin is { from, to } in seconds";
            return false;
        }
        if (f < 0 || f > length + 1e-6) {
            error = "retime: a pin's from is a moment of the clip, 0 to " + Num(length) + " seconds";
            return false;
        }
        if (!(p >= lastTo + kPinGap)) {
            error = "retime: the pins' to times rise, each after the one before (and after 0)";
            return false;
        }
        if (f < lastFrom - 1e-9) {
            error = "retime: a pin's from is never before the one before it (the clip does not run backwards)";
            return false;
        }
        pin.from = static_cast<float>(std::min(f, length));
        lastTo = p;
        lastFrom = f;
    }
    const double played = PlayedLength(pins, length);
    if (played > kMaxPlayed || played * fps + 1 > kMaxFrames) {
        error = "retime: the played clip would run past an hour or 100000 frames";
        return false;
    }
    return true;
}

bool RunRetime(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    Target t;
    if (!TargetOf(op, mesh, "retime", t, error)) return false;
    const json::Value* list = op.Find("pins");
    const json::Value* add = op.Find("add");
    if ((list ? 1 : 0) + (add ? 1 : 0) != 1 || (list && (!list->IsArray() || list->AsArray().size() > kMaxPins)) || (add && !add->IsNumber())) {
        error = "retime: give pins, a list of { from, to } in seconds (up to 256; [] takes the retime away), or add, a time of the played clip in seconds";
        return false;
    }
    const double length = t.base->Length();
    std::vector<RetimePin> pins;
    std::string label = "Retime " + t.base->name;
    if (add) {
        // A pin at that played time on the moment it plays now: nothing
        // moves until the pin does.
        const double at = add->AsNumber();
        const double played = PlayedLength(t.edit.pins, length);
        if (!std::isfinite(at) || !(at > 0) || at > played + 1e-9) {
            error = "retime: add is a time of the played clip, above 0 and up to " + Num(played) + " seconds";
            return false;
        }
        pins = t.edit.pins;
        for (const RetimePin& p : pins) {
            if (std::fabs(p.to - at) < kPinGap) {
                error = "retime: a pin is at " + Num(at) + " seconds already";
                return false;
            }
        }
        RetimePin pin{static_cast<float>(SourceTime(t.edit.pins, length, at)), static_cast<float>(at)};
        pins.insert(std::upper_bound(pins.begin(), pins.end(), pin, [](const RetimePin& a, const RetimePin& b) { return a.to < b.to; }), pin);
        label = "Add a retime pin to " + t.base->name;
    } else {
        for (const json::Value& v : list->AsArray()) {
            const json::Value* from = v.IsObject() ? v.Find("from") : nullptr;
            const json::Value* to = v.IsObject() ? v.Find("to") : nullptr;
            if (!from || !to || !from->IsNumber() || !to->IsNumber()) {
                error = "retime: each pin is { from, to } in seconds";
                return false;
            }
            pins.push_back({static_cast<float>(from->AsNumber()), static_cast<float>(to->AsNumber())});
        }
        if (pins.empty()) label = "Remove the retime of " + t.base->name;
    }
    if (!pins.empty() && !(length > 0)) {
        error = "retime: the clip \"" + t.base->name + "\" is a single pose";
        return false;
    }
    if (!CheckPins(pins, length, t.base->fps, error)) return false;
    t.edit.pins = std::move(pins);
    Install(mesh, t, label, out);
    return true;
}

// A new layer on top of the target's edit, weight 1, no keys; false with
// `error` set when the name is taken or not one, or the clip is full.
bool AddLayer(Target& t, const std::string& name, const char* who, std::string& error) {
    auto& layers = t.edit.layers;
    if (!IsEditLayerName(name)) {
        error = std::string(who) + ": layer is a name, " + kLayerNameRule;
        return false;
    }
    if (std::any_of(layers.begin(), layers.end(), [&](const EditLayer& l) { return l.name == name; })) {
        error = std::string(who) + ": the clip already has a layer named " + name;
        return false;
    }
    if (layers.size() >= kMaxLayers) {
        error = std::string(who) + ": a clip has up to 16 layers";
        return false;
    }
    EditLayer layer;
    layer.name = name;
    layer.keys.fps = t.base->fps;
    layer.keys.frames = std::max<uint32_t>(t.base->frames, 2);
    layers.push_back(std::move(layer));
    return true;
}

bool RunClipLayer(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    Target t;
    if (!TargetOf(op, mesh, "clipLayer", t, error)) return false;
    const std::string name = op.StringOr("layer", "");
    if (op.BoolOr("add", false)) {
        if (!AddLayer(t, name, "clipLayer", error)) return false;
        Install(mesh, t, "Add the layer " + name + " to " + t.base->name, out);
        return true;
    }
    if (!IsEditLayerName(name)) {
        error = std::string("clipLayer: layer is a name, ") + kLayerNameRule;
        return false;
    }
    auto& layers = t.edit.layers;
    const auto at = std::find_if(layers.begin(), layers.end(), [&](const EditLayer& l) { return l.name == name; });
    if (at == layers.end()) {
        error = "clipLayer: the clip has no layer named " + name + " ({ add: true } makes one)";
        return false;
    }
    if (op.BoolOr("remove", false)) {
        layers.erase(at);
        Install(mesh, t, "Remove the layer " + name + " of " + t.base->name, out);
        return true;
    }
    bool changed = false;
    if (const json::Value* w = op.Find("weight")) {
        if (!w->IsNumber() || !std::isfinite(w->AsNumber()) || w->AsNumber() < 0 || w->AsNumber() > 1) {
            error = "clipLayer: weight is 0 to 1";
            return false;
        }
        at->weight = static_cast<float>(w->AsNumber());
        changed = true;
    }
    if (const json::Value* m = op.Find("muted")) {
        if (!m->IsBool()) {
            error = "clipLayer: muted is true or false";
            return false;
        }
        at->muted = m->AsBool();
        changed = true;
    }
    if (const json::Value* r = op.Find("rename")) {
        const std::string to = r->IsString() ? r->AsString() : "";
        if (!IsEditLayerName(to)) {
            error = std::string("clipLayer: rename is a name, ") + kLayerNameRule;
            return false;
        }
        if (to != name && std::any_of(layers.begin(), layers.end(), [&](const EditLayer& l) { return l.name == to; })) {
            error = "clipLayer: the clip already has a layer named " + to;
            return false;
        }
        at->name = to;
        changed = true;
    }
    if (!changed) {
        error = "clipLayer: give add, remove, weight, muted or rename";
        return false;
    }
    Install(mesh, t, "Change the layer " + name + " of " + t.base->name, out);
    return true;
}

// The source frame (of the layer's own rate) for frame `at` of the played clip.
double LayerFrame(const Target& t, const EditLayer& layer, double at) {
    return SourceTime(t.edit.pins, t.base->Length(), at / t.base->fps) * layer.keys.fps;
}

bool PlayedFrameOf(const json::Value* v, const Target& t, double& out) {
    if (!v || !v->IsNumber() || !std::isfinite(v->AsNumber())) return false;
    out = v->AsNumber();
    const double last = PlayedLength(t.edit.pins, t.base->Length()) * t.base->fps;
    return out >= 0 && out <= last + kSameFrame;
}

bool RunLayerKey(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    Target t;
    if (!TargetOf(op, mesh, "layerKey", t, error)) return false;
    const std::string name = op.StringOr("layer", "");
    auto& layers = t.edit.layers;
    auto found = std::find_if(layers.begin(), layers.end(), [&](const EditLayer& l) { return l.name == name; });
    // addLayer: a layer the clip has not is made on top in the same step.
    const bool added = found == layers.end() && op.BoolOr("addLayer", false) && (op.Find("set") || op.Find("pose"));
    if (added) {
        if (!AddLayer(t, name, "layerKey", error)) return false;
        found = layers.end() - 1;
    }
    if (found == layers.end()) {
        error = "layerKey: the clip has no layer named \"" + name + "\"";
        return false;
    }
    const size_t index = static_cast<size_t>(found - layers.begin());
    EditLayer& layer = *found;
    const Rig& rig = *t.rig;
    const std::string frames = "0 to " + Num(PlayedLength(t.edit.pins, t.base->Length()) * t.base->fps);
    const auto channel = [&](uint32_t joint) -> KeyedClip::JointChannel& {
        auto& joints = layer.keys.joints;
        auto it = std::lower_bound(joints.begin(), joints.end(), joint, [](const auto& ch, uint32_t id) { return ch.joint < id; });
        if (it == joints.end() || it->joint != joint) {
            KeyedClip::JointChannel ch;
            ch.joint = joint;
            it = joints.insert(it, std::move(ch));
        }
        return *it;
    };
    if (const json::Value* move = op.Find("move")) {
        // Each key from one frame of the played clip to another; every key
        // leaves first, then lands (replacing one there), as the key op's
        // move does.
        if (!move->IsArray() || move->AsArray().empty()) {
            error = "layerKey: move is a list of { joint, from, to }, frames of the played clip";
            return false;
        }
        struct Moved { uint32_t joint; double from, to; JointKey key; };
        std::vector<Moved> moves;
        for (const json::Value& e : move->AsArray()) {
            const json::Value* joint = e.IsObject() ? e.Find("joint") : nullptr;
            const int32_t j = joint ? JointOf(rig, *joint) : -1;
            double from = 0, to = 0;
            if (j < 0 || !PlayedFrameOf(e.Find("from"), t, from) || !PlayedFrameOf(e.Find("to"), t, to)) {
                error = "layerKey: each move entry is { joint, from, to }, the joint of the rig, from and to frames " + frames;
                return false;
            }
            moves.push_back({rig.joints[static_cast<size_t>(j)].id, from, to, {}});
        }
        size_t count = 0;
        for (Moved& m : moves) {
            auto& joints = layer.keys.joints;
            const auto ch = std::find_if(joints.begin(), joints.end(), [&](const auto& c) { return c.joint == m.joint; });
            const double frame = LayerFrame(t, layer, m.from);
            const auto key = ch == joints.end() ? decltype(ch->keys.begin()){} : std::find_if(ch->keys.begin(), ch->keys.end(), [&](const JointKey& k) { return std::fabs(k.frame - frame) < kSameFrame; });
            if (ch == joints.end() || key == ch->keys.end()) {
                error = "layerKey: the layer has no key on " + rig.joints[static_cast<size_t>(rig.IndexOfJoint(m.joint))].name + " at frame " + Num(m.from);
                return false;
            }
            m.key = *key;
            ch->keys.erase(key);
            if (std::fabs(m.from - m.to) >= kSameFrame) ++count;
        }
        for (Moved& m : moves) {
            m.key.frame = static_cast<float>(LayerFrame(t, layer, m.to));
            auto& keys = channel(m.joint).keys;
            auto it = std::lower_bound(keys.begin(), keys.end(), m.key.frame - kSameFrame, [](const JointKey& k, double f) { return k.frame < f; });
            if (it != keys.end() && std::fabs(it->frame - m.key.frame) < kSameFrame) *it = m.key;
            else keys.insert(it, m.key);
        }
        if (count == 0) {
            out.edit = false;
            out.label = "Move layer keys";
            return true;
        }
        Install(mesh, t, count == 1 ? "Move a key of the layer " + name : "Move " + std::to_string(count) + " keys of the layer " + name, out);
        return true;
    }
    if (const json::Value* remove = op.Find("remove")) {
        if (!remove->IsArray() || remove->AsArray().empty()) {
            error = "layerKey: remove is a list of joints, or of { joint, at }";
            return false;
        }
        double at = 0;
        const bool haveAt = PlayedFrameOf(op.Find("at"), t, at);
        for (const json::Value& e : remove->AsArray()) {
            const json::Value* joint = e.IsObject() ? e.Find("joint") : &e;
            const int32_t j = joint ? JointOf(rig, *joint) : -1;
            double when = at;
            if (e.IsObject() && !PlayedFrameOf(e.Find("at"), t, when)) {
                error = "layerKey: a remove entry's at is a frame of the played clip, " + frames;
                return false;
            }
            if (j < 0 || (!e.IsObject() && !haveAt)) {
                error = "layerKey: each remove entry names a joint of the rig, and a frame (the op's at or its own)";
                return false;
            }
            const uint32_t id = rig.joints[static_cast<size_t>(j)].id;
            const double frame = LayerFrame(t, layer, when);
            auto& joints = layer.keys.joints;
            const auto ch = std::find_if(joints.begin(), joints.end(), [&](const auto& c) { return c.joint == id; });
            bool dropped = false;
            if (ch != joints.end()) {
                const auto key = std::find_if(ch->keys.begin(), ch->keys.end(), [&](const JointKey& k) { return std::fabs(k.frame - frame) < kSameFrame; });
                if (key != ch->keys.end()) {
                    ch->keys.erase(key);
                    if (ch->keys.empty()) joints.erase(ch);
                    dropped = true;
                }
            }
            if (!dropped) {
                error = "layerKey: the layer has no key on " + rig.joints[static_cast<size_t>(j)].name + " at frame " + Num(when);
                return false;
            }
        }
        Install(mesh, t, "Remove layer keys of " + name, out);
        return true;
    }
    const json::Value* set = op.Find("set");
    const json::Value* pose = op.Find("pose");
    const json::Value* entries = set ? set : pose;
    if (!entries || (set && pose) || !entries->IsArray() || entries->AsArray().empty()) {
        error = "layerKey: give set (the changes) or pose (the pose wanted), a list of { joint, turn?, move? }, or remove";
        return false;
    }
    double at = 0;
    if (!PlayedFrameOf(op.Find("at"), t, at)) {
        error = "layerKey: at is a frame of the played clip, " + frames;
        return false;
    }
    Ease ease = Ease::Smooth;
    const json::Value* easeValue = op.Find("ease");
    if (easeValue && !EaseOf(easeValue, ease)) {
        error = "layerKey: ease is \"linear\", \"smooth\" or \"hold\"";
        return false;
    }
    const double frame = LayerFrame(t, layer, at);
    const double s = frame / layer.keys.fps;
    // The layer's change now at that moment, a joint each.
    std::vector<JointPose> current;
    std::vector<ControlValue> values;
    KeyedPoseAt(layer.keys, frame, current, values);
    const auto currentOf = [&](uint32_t id) {
        for (const JointPose& p : current) if (p.joint == id) return p;
        JointPose rest;
        rest.joint = id;
        return rest;
    };
    // For a pose: the clip with the layers under this one.
    std::vector<double> places, turns;
    const double weight = layer.muted ? 0 : layer.weight;
    if (pose) {
        if (!(weight > 1e-6)) {
            error = "layerKey: the layer " + name + " is muted or at weight 0, so no pose can be keyed through it";
            return false;
        }
        const std::vector<double> weights = WeightsOf(t.edit, nullptr);
        EditedPose(rig, *t.base, t.edit, weights, s, index, places, turns);
    }
    std::vector<JointKey> made;
    for (const json::Value& e : entries->AsArray()) {
        const json::Value* joint = e.IsObject() ? e.Find("joint") : nullptr;
        const int32_t j = joint ? JointOf(rig, *joint) : -1;
        if (j < 0) {
            error = "layerKey: each entry is { joint, turn?, move? }, the joint an id or a name of the rig";
            return false;
        }
        const uint32_t id = rig.joints[static_cast<size_t>(j)].id;
        JointKey key;
        key.frame = static_cast<float>(frame);
        key.ease = ease;
        key.value = currentOf(id);
        double q[4], m[3];
        const json::Value* turn = e.Find("turn");
        const json::Value* move = e.Find("move");
        if ((turn && !Numbers(turn, 4, q)) || (move && !Numbers(move, 3, m))) {
            error = "layerKey: turn is [x, y, z, w], move is [x, y, z]";
            return false;
        }
        if (turn) {
            QUnit(q);
            if (pose) {
                // The change at full weight that, at the layer's weight, takes
                // the joint from the pose under it to the one wanted.
                const double* under = &turns[static_cast<size_t>(j) * 4];
                const double inv[4] = {-under[0], -under[1], -under[2], under[3]};
                double partial[4];
                QMul(inv, q, partial);
                QPow(partial, 1 / weight, q);
            }
            for (int k = 0; k < 4; ++k) key.value.turn[k] = static_cast<float>(q[k]);
        }
        if (move) {
            for (int k = 0; k < 3; ++k) {
                const double change = pose ? (m[k] - places[static_cast<size_t>(j) * 3 + k]) / weight : m[k];
                key.value.move[k] = static_cast<float>(change);
            }
        }
        key.value.joint = id;
        made.push_back(key);
    }
    for (const JointKey& key : made) {
        auto& keys = channel(key.value.joint).keys;
        auto it = std::lower_bound(keys.begin(), keys.end(), key.frame - kSameFrame, [](const JointKey& k, double f) { return k.frame < f; });
        if (it != keys.end() && std::fabs(it->frame - key.frame) < kSameFrame) {
            JointKey kept = key;
            if (!easeValue) kept.ease = it->ease;
            *it = kept;
        } else {
            keys.insert(it, key);
        }
    }
    Install(mesh, t, (added ? "Add the layer " + name + " to " : "Key the layer " + name + " of ") + t.base->name + (added ? " and key it" : ""), out);
    return true;
}

} // namespace

bool IsClipEditOp(const std::string& name) {
    return name == "retime" || name == "clipLayer" || name == "layerKey";
}

bool RunClipEditOp(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    const std::string name = op.StringOr("op", "");
    if (name == "retime") return RunRetime(op, mesh, out, error);
    if (name == "clipLayer") return RunClipLayer(op, mesh, out, error);
    return RunLayerKey(op, mesh, out, error);
}

double PlayedLength(const std::vector<RetimePin>& pins, double sourceLength) {
    if (pins.empty()) return sourceLength;
    return pins.back().to + std::max(0.0, sourceLength - pins.back().from);
}

double SourceTime(const std::vector<RetimePin>& pins, double sourceLength, double played) {
    if (pins.empty()) return std::min(std::max(played, 0.0), sourceLength);
    return Eval(MapOf(pins, sourceLength), played);
}

double PlayedTime(const std::vector<RetimePin>& pins, double sourceLength, double source) {
    if (pins.empty()) return std::min(std::max(source, 0.0), sourceLength);
    const TimeMap map = MapOf(pins, sourceLength);
    double lo = 0, hi = map.p.back();
    if (Eval(map, lo) >= source) return lo;
    for (int i = 0; i < 64; ++i) {
        const double mid = (lo + hi) / 2;
        if (Eval(map, mid) >= source - 1e-12) hi = mid;
        else lo = mid;
    }
    return hi;
}

std::shared_ptr<const Clip> WithEdit(const Rig& rig, const std::shared_ptr<const Clip>& base, const std::shared_ptr<const ClipEdit>& edit) {
    const std::shared_ptr<const Clip> source = base && base->source ? base->source : base;
    if (!source || !edit || edit->Empty()) return source;
    const std::shared_ptr<const ClipEdit> kept = Pruned(rig, edit);
    std::shared_ptr<Clip> clip = Bake(rig, *source, *kept);
    if (source->played) clip->played = Bake(rig, *source->played, *kept);
    clip->source = source;
    clip->edit = kept;
    return clip;
}

bool ValidEdit(const Clip& base, const ClipEdit& edit) {
    const double length = base.Length();
    if (edit.pins.size() > kMaxPins || (!edit.pins.empty() && !(length > 0))) return false;
    double lastTo = 0, lastFrom = 0;
    for (const RetimePin& p : edit.pins) {
        if (!std::isfinite(p.from) || !std::isfinite(p.to) || p.from < 0 || p.from > length + 1e-6) return false;
        if (!(p.to >= lastTo + kPinGap - 1e-7) || p.from < lastFrom - 1e-9) return false;
        lastTo = p.to;
        lastFrom = p.from;
    }
    const double played = PlayedLength(edit.pins, length);
    if (played > kMaxPlayed || played * base.fps + 1 > kMaxFrames) return false;
    if (edit.layers.size() > kMaxLayers) return false;
    for (size_t i = 0; i < edit.layers.size(); ++i) {
        const EditLayer& layer = edit.layers[i];
        if (!IsEditLayerName(layer.name) || !std::isfinite(layer.weight) || layer.weight < 0 || layer.weight > 1) return false;
        if (!std::isfinite(layer.keys.fps) || !(layer.keys.fps > 0)) return false;
        for (size_t j = 0; j < i; ++j) if (edit.layers[j].name == layer.name) return false;
        for (size_t c = 0; c < layer.keys.joints.size(); ++c) {
            const auto& ch = layer.keys.joints[c];
            if (ch.keys.empty() || (c && !(layer.keys.joints[c - 1].joint < ch.joint))) return false;
            for (size_t k = 0; k < ch.keys.size(); ++k) {
                const JointKey& key = ch.keys[k];
                const float* q = key.value.turn;
                const float* m = key.value.move;
                if (!std::isfinite(key.frame) || (k && !(ch.keys[k - 1].frame < key.frame))) return false;
                if (!std::isfinite(m[0]) || !std::isfinite(m[1]) || !std::isfinite(m[2])) return false;
                if (!(std::fabs(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3] - 1.0f) < 1e-3f)) return false;
                if (static_cast<uint8_t>(key.ease) >= kEases) return false;
            }
        }
    }
    return true;
}

void ReapplyEdits(Rig& rig) {
    for (auto& clip : rig.clips) {
        if (!clip->edit || rig.FindKeyed(clip->name)) continue;  // a keyed clip's: RebakeKeyed's
        clip = WithEdit(rig, clip->source, clip->edit);
    }
}

void SampleEdited(const Rig& rig, const Clip& clip, double time, const EditOverrides& overrides, std::vector<double>& places, std::vector<double>& turns,
                  bool endOfBlock) {
    // A clip with no edit of its own takes override pins over its own keys.
    static const ClipEdit kUnedited;
    const bool edited = clip.edit && clip.source;
    if (!edited && !overrides.retimed) {
        SampleLocal(rig, &clip, time, places, turns, endOfBlock);
        return;
    }
    const ClipEdit& edit = edited ? *clip.edit : kUnedited;
    const Clip& base = edited ? *clip.source : clip;
    const Clip& source = base.played ? *base.played : base;
    const std::vector<RetimePin>& pins = overrides.retimed ? overrides.pins : edit.pins;
    const double length = base.Length();
    const double played = PlayedLength(pins, length);
    double at = std::isfinite(time) ? time : 0;
    if (clip.loop && played > 0) {
        const double laps = at / played;
        const double nearest = endOfBlock ? std::round(laps) : 0;
        const bool finalLap = nearest >= 1 && std::abs(laps - nearest) <= 4 * std::numeric_limits<double>::epsilon() * nearest;
        at = finalLap ? played : at - std::floor(laps) * played;
    }
    at = std::min(std::max(at, 0.0), played);
    EditedPose(rig, source, edit, WeightsOf(edit, &overrides), SourceTime(pins, length, at), edit.layers.size(), places, turns);
}

std::string ClipEditJson(const Rig& rig, const Clip& clip) {
    if (!clip.edit || !clip.source) return {};
    const ClipEdit& edit = *clip.edit;
    const double length = clip.source->Length();
    std::string s = ",\"edit\":{\"sourceLength\":" + Num(length) + ",\"sourceFrames\":" + std::to_string(clip.source->frames) + ",\"pins\":[";
    for (size_t i = 0; i < edit.pins.size(); ++i) s += std::string(i ? "," : "") + "{\"from\":" + Num(edit.pins[i].from) + ",\"to\":" + Num(edit.pins[i].to) + "}";
    s += "],\"layers\":[";
    for (size_t i = 0; i < edit.layers.size(); ++i) {
        const EditLayer& layer = edit.layers[i];
        s += std::string(i ? "," : "") + "{\"name\":" + json::Quote(layer.name) + ",\"weight\":" + Num(layer.weight) + ",\"muted\":" + (layer.muted ? "true" : "false") +
             ",\"joints\":[";
        for (size_t c = 0; c < layer.keys.joints.size(); ++c) {
            const auto& ch = layer.keys.joints[c];
            const int32_t j = rig.IndexOfJoint(ch.joint);
            s += std::string(c ? "," : "") + "{\"joint\":" + std::to_string(ch.joint) + ",\"name\":" +
                 json::Quote(j >= 0 ? rig.joints[static_cast<size_t>(j)].name : std::string()) + ",\"frames\":[";
            for (size_t k = 0; k < ch.keys.size(); ++k)
                s += std::string(k ? "," : "") + Num(PlayedTime(edit.pins, length, ch.keys[k].frame / layer.keys.fps) * clip.fps);
            s += "],\"eases\":[";
            for (size_t k = 0; k < ch.keys.size(); ++k) {
                const Ease ease = ch.keys[k].ease;
                s += std::string(k ? "," : "") + (ease == Ease::Hold ? "\"hold\"" : ease == Ease::Smooth ? "\"smooth\"" : "\"linear\"");
            }
            s += "]}";
        }
        s += "]}";
    }
    return s + "]}";
}

bool ParseEditOverrides(const json::Value& edits, const Clip& clip, EditOverrides& out, std::string& error) {
    const Clip& base = clip.source ? *clip.source : clip;
    out = EditOverrides();
    if (!edits.IsObject()) {
        error = "edits is { layers?, pins? }";
        return false;
    }
    if (const json::Value* named = edits.Find("layers")) {
        if (!named->IsObject()) {
            error = "edits.layers is { <layer>: { weight?, muted? } }";
            return false;
        }
        const std::vector<EditLayer> none;
        const std::vector<EditLayer>& own = clip.edit ? clip.edit->layers : none;
        for (const auto& [name, value] : named->AsObject()) {
            if (std::none_of(own.begin(), own.end(), [&](const EditLayer& l) { return l.name == name; })) {
                error = "the clip " + base.name + " has no layer named " + name;
                return false;
            }
            const json::Value* w = value.IsObject() ? value.Find("weight") : nullptr;
            const json::Value* mu = value.IsObject() ? value.Find("muted") : nullptr;
            if (!value.IsObject() || (w && (!w->IsNumber() || !std::isfinite(w->AsNumber()) || w->AsNumber() < 0 || w->AsNumber() > 1)) || (mu && !mu->IsBool())) {
                error = "a layer's override is { weight?: 0 to 1, muted?: boolean }";
                return false;
            }
            LayerOverride lo;
            lo.layer = name;
            if (w) lo.weight = w->AsNumber();
            if (mu) lo.muted = mu->AsBool() ? 1 : 0;
            out.layers.push_back(lo);
        }
    }
    if (const json::Value* pins = edits.Find("pins")) {
        ClipEdit check;
        bool ok = pins->IsArray();
        if (ok) for (const json::Value& p : pins->AsArray()) {
            const json::Value* from = p.IsObject() ? p.Find("from") : nullptr;
            const json::Value* to = p.IsObject() ? p.Find("to") : nullptr;
            if (!from || !to || !from->IsNumber() || !to->IsNumber()) { ok = false; break; }
            check.pins.push_back({static_cast<float>(from->AsNumber()), static_cast<float>(to->AsNumber())});
        }
        if (!ok || !ValidEdit(base, check)) {
            error = "edits.pins are { from, to } pins the retime op would take";
            return false;
        }
        out.retimed = true;
        out.pins = std::move(check.pins);
    }
    return true;
}

} // namespace magerie::mesh::anim
