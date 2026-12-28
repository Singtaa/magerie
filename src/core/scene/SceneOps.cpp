#include "scene/SceneOps.h"

#include "scene/Scene.h"
#include "scene/SceneInternal.h"
#include "json/Json.h"
#include "mesh/MeshData.h"
#include "mesh/MeshRig.h"

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdio>
#include <functional>

namespace magerie::scene {

namespace {

constexpr double kDeg = 3.14159265358979323846 / 180.0;

std::string Num(double v) {
    char buf[32];
    std::snprintf(buf, sizeof buf, "%.6g", std::fabs(v) < 5e-7 ? 0.0 : v);
    return buf;
}

std::string Num3(const float v[3], const char* sep = " ") {
    return Num(v[0]) + sep + Num(v[1]) + sep + Num(v[2]);
}

const Object* ByName(const Scene& s, const std::string& name) {
    for (const Object& o : s.Objects())
        if (o.name == name) return &o;
    return nullptr;
}

// An object by id (a number) or by name (a string).
const Object* ObjectArg(const Scene& s, const json::Value* v, std::string& why) {
    const Object* o = nullptr;
    if (v && v->IsNumber()) o = s.Find(static_cast<uint32_t>(v->AsNumber()));
    else if (v && v->IsString()) o = ByName(s, v->AsString());
    if (!o) why = v && v->IsString() ? "no object named " + v->AsString() : "no such object";
    return o;
}

// A time in seconds from frames, or from an event's name.
bool TimeArg(const Scene& s, const json::Value* v, double& seconds, std::string& why) {
    if (v && v->IsNumber() && std::isfinite(v->AsNumber())) {
        seconds = v->AsNumber() / s.Fps();
        return true;
    }
    if (v && v->IsString()) {
        for (const Event& e : s.Events())
            if (e.name == v->AsString()) {
                seconds = e.time;
                return true;
            }
        why = "no event named " + v->AsString();
        return false;
    }
    why = "at: a frame or an event's name";
    return false;
}

bool Vec3(const json::Value* v, float out[3]) {
    if (!v || !v->IsArray() || v->AsArray().size() != 3) return false;
    for (size_t i = 0; i < 3; ++i) {
        const json::Value& n = v->AsArray()[i];
        if (!n.IsNumber() || !std::isfinite(n.AsNumber())) return false;
        out[i] = static_cast<float>(n.AsNumber());
    }
    return true;
}

// A turn in degrees: a number about the up axis, or [x, y, z] applied as
// y, then x, then z (heading, pitch, roll).
bool TurnDegrees(const json::Value* v, float d[3]) {
    if (v && v->IsNumber() && std::isfinite(v->AsNumber())) {
        d[0] = d[2] = 0;
        d[1] = static_cast<float>(v->AsNumber());
        return true;
    }
    return Vec3(v, d);
}

bool TurnArg(const json::Value* v, float q[4]) {
    float d[3] = {0, 0, 0};
    if (!TurnDegrees(v, d)) return false;
    QuatOfDegrees(d, q);
    return true;
}

// The turn as the dump writes it: one number when it is about the up axis
// alone, else x y z in TurnArg's order.
std::string TurnText(const float q[4]) {
    if (std::fabs(q[0]) < 1e-6 && std::fabs(q[2]) < 1e-6) return Num(2 * std::atan2(q[1], q[3]) / kDeg);
    float d[3];
    DegreesOfQuat(q, d);
    return Num(d[0]) + " " + Num(d[1]) + " " + Num(d[2]);
}

const mesh::Rig* RigOf(const Scene& s, const Object& o) {
    if (o.kind != ObjectKind::Mesh) return nullptr;
    // The first part with a rig (a Character's parts share one).
    for (uint32_t part : o.sources) {
        const Source* src = s.FindSource(part);
        if (src && src->mesh && src->mesh->GetRig()) return src->mesh->GetRig();
    }
    return nullptr;
}

std::string Frames(const Scene& s, double seconds) {
    return Num(std::round(seconds * s.Fps() * 1000) / 1000);
}

const char* kFields[] = {"position", "size", "shown", "turn"};
const char* kEases[] = {"linear", "smooth", "hold"};

bool FieldArg(const std::string& name, KeyField& field) {
    for (uint8_t i = 0; i < kKeyFields; ++i)
        if (name == kFields[i]) {
            field = static_cast<KeyField>(i);
            return true;
        }
    return false;
}

// A field's value from JSON into a key's three numbers.
bool KeyValue(KeyField field, const json::Value* v, float out[3]) {
    if (field == KeyField::Position) return Vec3(v, out);
    if (field == KeyField::Turn) return TurnDegrees(v, out);
    if (field == KeyField::Size && v && v->IsNumber() && std::isfinite(v->AsNumber())) {
        out[0] = static_cast<float>(v->AsNumber());
        return true;
    }
    if (field == KeyField::Shown && v && v->IsBool()) {
        out[0] = v->AsBool() ? 1.f : 0.f;
        return true;
    }
    return false;
}

// The field's value now, for a key with no value.
void CurrentValue(const Object& o, KeyField field, float out[3]) {
    if (field == KeyField::Position) std::copy(o.trs.t, o.trs.t + 3, out);
    else if (field == KeyField::Size) out[0] = o.trs.s[0];
    else if (field == KeyField::Turn) DegreesOfQuat(o.trs.q, out);
    else out[0] = o.hidden ? 0.f : 1.f;
}

std::string KeyValueText(const Key& k) {
    if (k.field == KeyField::Position || k.field == KeyField::Turn) return Num3(k.value);
    if (k.field == KeyField::Size) return Num(k.value[0]);
    return k.value[0] > 0.5f ? "on" : "off";
}

std::string Quote(const std::string& s) { return json::Quote(s); }

bool IsLightField(const std::string& f) {
    return f == "preset" || f.rfind("sun.", 0) == 0 || f.rfind("sky.", 0) == 0 || f.rfind("ambient.", 0) == 0;
}

// One of the light's fields: preset (a name), sun.heading, sun.elevation,
// sun.strength (numbers), sun.colour, sky.zenith, sky.horizon, sky.below,
// ambient.sky, ambient.ground ([r, g, b]). A field after a preset keeps the
// preset's name: it reads as "dusk" with a change.
bool SetLightField(Scene& s, const std::string& field, const json::Value* v, std::string& why) {
    SceneLight light = s.Light();
    const auto number = [&](float& out) {
        if (!v || !v->IsNumber() || !std::isfinite(v->AsNumber())) return why = field + " takes a number", false;
        out = static_cast<float>(v->AsNumber());
        return true;
    };
    const auto colour = [&](float out[3]) {
        if (!Vec3(v, out)) return why = field + " takes [r, g, b]", false;
        return true;
    };
    bool ok = false;
    if (field == "preset") {
        const std::string name = v && v->IsString() ? v->AsString() : "";
        std::string lower = name;
        std::transform(lower.begin(), lower.end(), lower.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
        ok = SceneLightPreset(lower, light);
        if (!ok) why = "preset: studio, day, dusk or night";
    } else if (field == "sun.heading") ok = number(light.sunHeading);
    else if (field == "sun.elevation") ok = number(light.sunElevation);
    else if (field == "sun.strength") ok = number(light.sunStrength);
    else if (field == "sun.colour") ok = colour(light.sunColor);
    else if (field == "sky.zenith") ok = colour(light.zenith);
    else if (field == "sky.horizon") ok = colour(light.horizon);
    else if (field == "sky.below") ok = colour(light.below);
    else if (field == "ambient.sky") ok = colour(light.skyLight);
    else if (field == "ambient.ground") ok = colour(light.groundLight);
    else why = "light fields: preset, sun.heading, sun.elevation, sun.strength, sun.colour, sky.zenith, sky.horizon, sky.below, ambient.sky, ambient.ground";
    return ok && s.SetLight(light);
}

} // namespace

std::string EffectJson(const Effect& e) {
    static const char* kKinds[] = {"glow", "fireball", "burst", "wired"};
    const auto rgba = [](const float c[4]) { return "[" + Num(c[0]) + "," + Num(c[1]) + "," + Num(c[2]) + "," + Num(c[3]) + "]"; };
    return std::string("{\"kind\":\"") + kKinds[static_cast<int>(e.kind)] + "\",\"size\":" + Num(e.size) + ",\"core\":" + rgba(e.core) +
           ",\"edge\":" + rgba(e.edge) + ",\"trail\":" + Num(e.trail) + ",\"seed\":" + std::to_string(e.seed) + ",\"light\":" + Num(e.light) +
           ",\"lightReach\":" + Num(e.lightReach) + "}";
}

std::string LightJson(const LightObject& l) {
    return std::string("{\"kind\":\"") + (l.kind == LightKind::Spot ? "spot" : "point") + "\",\"colour\":[" + Num(l.color[0]) + "," + Num(l.color[1]) + "," +
           Num(l.color[2]) + "],\"strength\":" + Num(l.strength) + ",\"reach\":" + Num(l.reach) + ",\"cone\":" + Num(l.cone) + ",\"softness\":" +
           Num(l.softness) + ",\"flicker\":" + Num(l.flicker) + ",\"seed\":" + std::to_string(l.seed) + "}";
}

bool ParseLight(const json::Value& v, LightObject& l, std::string& why) {
    if (!v.IsObject()) return why = "a light is { kind?, colour?, strength?, reach?, cone?, softness?, flicker?, seed? }", false;
    if (const json::Value* k = v.Find("kind")) {
        const std::string kind = k->IsString() ? k->AsString() : "";
        if (kind == "point") l.kind = LightKind::Point;
        else if (kind == "spot") l.kind = LightKind::Spot;
        else return why = "light kind: point or spot", false;
    }
    const auto number = [&](const char* name, float& out, float lo, float hi) {
        const json::Value* n = v.Find(name);
        if (!n) return true;
        if (!n->IsNumber() || !std::isfinite(n->AsNumber()) || n->AsNumber() < lo || n->AsNumber() > hi)
            return why = std::string(name) + " takes a number from " + Num(lo) + " to " + Num(hi), false;
        out = static_cast<float>(n->AsNumber());
        return true;
    };
    if (const json::Value* c = v.Find("colour")) {
        float rgb[3];
        if (!Vec3(c, rgb)) return why = "colour takes [r, g, b]", false;
        std::copy(rgb, rgb + 3, l.color);
    }
    float seed = static_cast<float>(l.seed);
    if (!number("strength", l.strength, 0, 1000) || !number("reach", l.reach, 0.01f, 1000) || !number("cone", l.cone, 1, 89) ||
        !number("softness", l.softness, 0, 1) || !number("flicker", l.flicker, 0, 1) || !number("seed", seed, 0, 4294967295.0f))
        return false;
    l.seed = static_cast<uint32_t>(seed);
    return true;
}

bool ParseEffect(const json::Value& v, Effect& e, std::string& why) {
    if (!v.IsObject()) return why = "an effect is { kind, size?, core?, edge?, trail?, seed?, light?, lightReach? }", false;
    if (const json::Value* k = v.Find("kind")) {
        const std::string kind = k->IsString() ? k->AsString() : "";
        if (kind == "glow") e.kind = EffectKind::Glow;
        else if (kind == "fireball") e.kind = EffectKind::Fireball;
        else if (kind == "burst") e.kind = EffectKind::Burst;
        else return why = "effect kind: glow, fireball or burst", false;
    }
    const auto number = [&](const char* name, float& out) {
        const json::Value* n = v.Find(name);
        if (!n) return true;
        if (!n->IsNumber() || !std::isfinite(n->AsNumber()) || n->AsNumber() < 0) return why = std::string(name) + " takes a number, 0 or more", false;
        out = static_cast<float>(n->AsNumber());
        return true;
    };
    const auto rgba = [&](const char* name, float out[4]) {
        const json::Value* c = v.Find(name);
        if (!c) return true;
        if (!c->IsArray() || (c->AsArray().size() != 3 && c->AsArray().size() != 4)) return why = std::string(name) + " takes [r, g, b] or [r, g, b, a]", false;
        float tmp[4] = {0, 0, 0, 1};
        for (size_t i = 0; i < c->AsArray().size(); ++i) {
            const json::Value& x = c->AsArray()[i];
            if (!x.IsNumber() || !std::isfinite(x.AsNumber())) return why = std::string(name) + " takes numbers", false;
            tmp[i] = static_cast<float>(x.AsNumber());
        }
        std::copy(tmp, tmp + 4, out);
        return true;
    };
    float seed = static_cast<float>(e.seed);
    if (!number("size", e.size) || !number("trail", e.trail) || !rgba("core", e.core) || !rgba("edge", e.edge) || !number("seed", seed) || !number("light", e.light) ||
        !number("lightReach", e.lightReach))
        return false;
    if (!(e.lightReach > 0)) return why = "lightReach takes a number above 0", false;
    e.seed = static_cast<uint32_t>(seed);
    return true;
}

bool ApplyOp(Scene& s, const json::Value& op, std::string& result, std::string& why) {
    if (!op.IsObject()) {
        why = "an op is an object: { op, ... }";
        return false;
    }
    const std::string name = op.StringOr("op", "");

    if (name == "set" && IsLightField(op.StringOr("field", ""))) {
        const json::Value* target = op.Find("object");
        if (target && !(target->IsString() && target->AsString() == "Scene")) return why = "light fields are the scene's: object \"Scene\" or none", false;
        if (!SetLightField(s, op.StringOr("field", ""), op.Find("value"), why)) return false;
        result = "{\"preset\":" + Quote(s.Light().preset) + "}";
        return true;
    }

    if (name == "set") {
        const Object* o = ObjectArg(s, op.Find("object"), why);
        if (!o) return false;
        const std::string field = op.StringOr("field", "");
        const json::Value* v = op.Find("value");
        Trs trs = o->trs;
        if (field == "position") {
            if (!Vec3(v, trs.t)) return why = "position takes [x, y, z]", false;
        } else if (field == "turn") {
            if (!TurnArg(v, trs.q)) return why = "turn takes degrees about up, or [x, y, z] degrees", false;
        } else if (field == "size") {
            if (!v || !v->IsNumber() || !std::isfinite(v->AsNumber())) return why = "size takes a number", false;
            trs.s[0] = trs.s[1] = trs.s[2] = static_cast<float>(v->AsNumber());
        } else if (field == "shown") {
            if (!v || !v->IsBool()) return why = "shown takes true or false", false;
            s.SetHidden(o->id, !v->AsBool());
            result = "{\"object\":" + std::to_string(o->id) + "}";
            return true;
        } else {
            why = "set: fields are position, turn, size, shown";
            return false;
        }
        if (!s.SetTrs(o->id, trs)) return why = "set: not a finite place", false;
        result = "{\"object\":" + std::to_string(o->id) + "}";
        return true;
    }

    if (name == "parent") {
        const Object* o = ObjectArg(s, op.Find("object"), why);
        if (!o) return false;
        const json::Value* h = op.Find("hangsFrom");
        uint32_t parent = kNoObject;
        std::string joint;
        if (h && h->IsString() && !h->AsString().empty()) {
            const std::string text = h->AsString();
            const Object* p = ByName(s, text);
            const size_t colon = text.rfind(':');
            if (!p && colon != std::string::npos) {
                p = ByName(s, text.substr(0, colon));
                joint = text.substr(colon + 1);
            }
            if (!p) return why = "no object named " + text, false;
            parent = p->id;
        } else if (h && h->IsNumber()) {
            const Object* p = s.Find(static_cast<uint32_t>(h->AsNumber()));
            if (!p) return why = "no such parent", false;
            parent = p->id;
            joint = op.StringOr("joint", "");
        } else if (h && !h->IsNull()) {
            why = "hangsFrom: an object, \"object:joint\", or null";
            return false;
        }
        // SetParent puts parents first in a new list: `o` dangles after it.
        const uint32_t id = o->id;
        if (!s.SetParent(id, parent, joint)) {
            why = joint.empty() ? "parent: it would hang under itself" : "parent: no joint " + joint + " in the parent's rig, or it would hang under itself";
            return false;
        }
        if (op.BoolOr("sit", false)) {
            // Sits on what it hangs from (a fireball in the palm): its place
            // there nothing, its turn and size kept.
            Trs trs = s.Find(id)->trs;
            trs.t[0] = trs.t[1] = trs.t[2] = 0;
            s.SetTrs(id, trs);
        }
        result = "{\"object\":" + std::to_string(id) + "}";
        return true;
    }

    if (name == "key") {
        const Object* o = ObjectArg(s, op.Find("object"), why);
        if (!o) return false;
        Key k;
        k.object = o->id;
        if (!FieldArg(op.StringOr("field", ""), k.field)) return why = "key: fields are position, size, shown, turn", false;
        if (!TimeArg(s, op.Find("at"), k.time, why)) return false;
        const std::string ease = op.StringOr("ease", "linear");
        if (ease == "smooth") k.ease = KeyEase::Smooth;
        else if (ease == "hold") k.ease = KeyEase::Hold;
        else if (ease != "linear") return why = "ease: linear, smooth or hold", false;
        const json::Value* v = op.Find("value");
        if (v && !v->IsNull()) {
            if (!KeyValue(k.field, v, k.value)) return why = "key: position takes [x, y, z], size a number, shown true or false, turn degrees about up or [x, y, z] degrees", false;
        } else {
            CurrentValue(*o, k.field, k.value);
        }
        if (!s.SetKey(k)) return why = "key: not a finite time or value", false;
        result = "{\"object\":" + std::to_string(o->id) + ",\"time\":" + Num(k.time) + "}";
        return true;
    }

    if (name == "play") {
        const Object* o = ObjectArg(s, op.Find("object"), why);
        if (!o) return false;
        ClipBlock b;
        b.object = o->id;
        b.clip = op.StringOr("clip", "");
        if (!TimeArg(s, op.Find("at"), b.start, why)) return false;
        const mesh::Rig* rig = RigOf(s, *o);
        const mesh::Clip* clip = rig ? rig->FindClip(b.clip) : nullptr;
        if (!clip) return why = o->name + " has no clip named " + b.clip, false;
        b.speed = op.NumberOr("speed", 1);
        if (!(b.speed > 0) || !std::isfinite(b.speed)) return why = "speed: above 0", false;
        const json::Value* length = op.Find("length");
        b.length = length && length->IsNumber() ? length->AsNumber() / s.Fps() : clip->Length() / b.speed;
        b.blendIn = op.NumberOr("blendIn", 0) / s.Fps();
        const uint32_t id = s.AddClipBlock(b);
        if (!id) return why = "play: a length above 0", false;
        result = "{\"block\":" + std::to_string(id) + ",\"start\":" + Num(b.start) + ",\"length\":" + Num(b.length) + "}";
        return true;
    }

    if (name == "fire") {
        // The Fire block: { object, at } (a frame or an event's name), or
        // at: null to take it away.
        const Object* o = ObjectArg(s, op.Find("object"), why);
        if (!o) return false;
        if (o->kind != ObjectKind::Effect) return why = o->name + " is not an effect: only an effect fires", false;
        const json::Value* at = op.Find("at");
        double t = -1;
        if (!(at && at->IsNull()) && !TimeArg(s, at, t, why)) return false;
        if (at && !at->IsNull() && t < 0) return why = "fire: at a frame from 0", false;
        s.SetFire(o->id, t);
        result = t < 0 ? "{\"fire\":null}" : "{\"fire\":" + Num(t) + "}";
        return true;
    }

    if (name == "renameClip") {
        const Object* o = ObjectArg(s, op.Find("object"), why);
        if (!o) return false;
        const std::string from = op.StringOr("from", ""), to = op.StringOr("to", "");
        if (from.empty() || to.empty()) return why = "renameClip: from and to are clip names", false;
        result = "{\"blocks\":" + std::to_string(s.RenameClip(o->id, from, to)) + "}";
        return true;
    }

    if (name == "mark") {
        const std::string mark = op.StringOr("name", "");
        double t = 0;
        if (!TimeArg(s, op.Find("at"), t, why)) return false;
        if (!s.SetEvent(mark, t)) return why = "mark: a name", false;
        result = "{\"time\":" + Num(t) + "}";
        return true;
    }

    if (name == "time") {
        const json::Value* fps = op.Find("fps");
        if (fps) {
            if (!fps->IsNumber() || !s.SetFps(fps->AsNumber())) return why = "fps: above 0", false;
        }
        const json::Value* at = op.Find("at");
        if (at) {
            double t = 0;
            if (!TimeArg(s, at, t, why)) return false;
            s.SetTime(t);
        }
        result = "{\"time\":" + Num(s.Time()) + ",\"frame\":" + Frames(s, s.Time()) + ",\"fps\":" + Num(s.Fps()) + "}";
        return true;
    }

    if (name == "dump") {
        uint32_t id = 0;
        if (const json::Value* v = op.Find("object")) {
            const Object* o = ObjectArg(s, v, why);
            if (!o) return false;
            id = o->id;
        }
        result = "{\"text\":" + Quote(Dump(s, id)) + "}";
        return true;
    }

    if (name == "add" && op.StringOr("type", "") == "Effect") {
        // A held effect (no node): { type: "Effect", effect: {...} | kind, name?, at?: [x, y, z] }.
        Effect e;
        const json::Value* spec = op.Find("effect");
        if (spec && spec->IsString()) {
            json::Value wrapped;
            json::Parse("{\"kind\":" + json::Quote(spec->AsString()) + "}", wrapped);
            if (!ParseEffect(wrapped, e, why)) return false;
        } else if (spec && !ParseEffect(*spec, e, why)) {
            return false;
        }
        static const char* kNames[] = {"Glow", "Fireball", "Burst"};
        Trs trs;
        const json::Value* at = op.Find("at");
        if (at && !Vec3(at, trs.t)) return why = "add: at takes [x, y, z]", false;
        const uint32_t id = s.AddEffect(op.StringOr("name", kNames[static_cast<int>(e.kind)]), e);
        if (!id) return why = "add: an effect's numbers must be finite", false;
        s.SetTrs(id, trs);
        result = "{\"object\":" + std::to_string(id) + ",\"name\":" + Quote(s.Find(id)->name) + "}";
        return true;
    }

    if (name == "effect") {
        // Changes an effect's fields: { object, effect: {...} }.
        const Object* o = ObjectArg(s, op.Find("object"), why);
        if (!o) return false;
        if (o->kind != ObjectKind::Effect) return why = o->name + " is not an effect", false;
        if (o->effect.kind == EffectKind::Wired) return why = o->name + "'s effect is its Effect node's: edit it there", false;
        Effect e = o->effect;
        const json::Value* spec = op.Find("effect");
        if (!spec || !ParseEffect(*spec, e, why)) return why.empty() ? (why = "effect: { effect: {...} }", false) : false;
        s.SetEffect(o->id, e);
        result = "{\"object\":" + std::to_string(o->id) + "}";
        return true;
    }

    if (name == "add" && op.StringOr("type", "") == "Light") {
        // A held light (no node): { type: "Light", light?: {...} | kind, name?, at?: [x, y, z] }.
        LightObject l;
        const json::Value* spec = op.Find("light");
        if (spec && spec->IsString()) {
            json::Value wrapped;
            json::Parse("{\"kind\":" + json::Quote(spec->AsString()) + "}", wrapped);
            if (!ParseLight(wrapped, l, why)) return false;
        } else if (spec && !ParseLight(*spec, l, why)) {
            return false;
        }
        Trs trs;
        const json::Value* at = op.Find("at");
        if (at && !Vec3(at, trs.t)) return why = "add: at takes [x, y, z]", false;
        const uint32_t id = s.AddLight(op.StringOr("name", l.kind == LightKind::Spot ? "Spot" : "Light"), l);
        if (!id) return why = "add: a light's numbers must be finite", false;
        s.SetTrs(id, trs);
        result = "{\"object\":" + std::to_string(id) + ",\"name\":" + Quote(s.Find(id)->name) + "}";
        return true;
    }

    if (name == "light") {
        // Changes a light's fields: { object, light: {...} }.
        const Object* o = ObjectArg(s, op.Find("object"), why);
        if (!o) return false;
        if (o->kind != ObjectKind::Light) return why = o->name + " is not a light", false;
        LightObject l = o->light;
        const json::Value* spec = op.Find("light");
        if (!spec || !ParseLight(*spec, l, why)) return why.empty() ? (why = "light: { light: {...} }", false) : false;
        s.SetLight(o->id, l);
        result = "{\"object\":" + std::to_string(o->id) + "}";
        return true;
    }

    if (name == "add" || name == "remove") {
        why = name + ": the Scene node's editor makes and takes Mesh objects (not yet); add takes type \"Effect\" or \"Light\"";
        return false;
    }
    why = "unknown op " + name + " (add, effect, light, set, parent, key, play, fire, mark, time, dump)";
    return false;
}

std::string Dump(const Scene& s, uint32_t only) {
    const std::vector<Object>& objects = s.Objects();
    double end = 0;
    for (const ClipBlock& b : s.ClipBlocks()) end = std::max(end, b.start + b.length);
    for (const Key& k : s.Keys()) end = std::max(end, k.time);
    for (const Event& e : s.Events()) end = std::max(end, e.time);

    std::string out;
    if (!only) {
        out += "Scene  " + Frames(s, end) + " f at " + Num(s.Fps()) + " (" + Num(std::round(end * 100) / 100) + " s)  now f " + Frames(s, s.Time()) + "\n";
        const SceneLight& L = s.Light();
        if (L.preset != "studio")
            out += "  light " + L.preset + ": sun " + Num(L.sunHeading) + " deg, " + Num(L.sunElevation) + " deg high, " + Num3(L.sunColor) + " x " + Num(L.sunStrength) + "\n";
        else
            out += "  light studio\n";
    }

    auto depth = [&](const Object& o) {
        int d = 0;
        for (const Object* p = s.Find(o.parent); p; p = s.Find(p->parent)) ++d;
        return d;
    };
    auto inSubtree = [&](const Object& o) {
        if (!only) return true;
        for (const Object* p = &o; p; p = s.Find(p->parent))
            if (p->id == only) return true;
        return false;
    };
    const int base = only ? depth(*s.Find(only)) : 0;
    for (const Object& o : objects) {
        if (!inSubtree(o)) continue;
        const std::string pad(static_cast<size_t>(2 * (depth(o) - base)), ' ');
        static const char* kEffects[] = {"glow", "fireball", "burst", "wired"};
        const std::string kind = o.kind == ObjectKind::Mesh ? "Mesh" : o.kind == ObjectKind::Set ? "Set" : o.kind == ObjectKind::Effect ? std::string("Effect ") + kEffects[static_cast<int>(o.effect.kind)]
                               : o.kind == ObjectKind::Light ? std::string(o.light.kind == LightKind::Spot ? "Light spot" : "Light point")
                                                             : "Folder";
        std::string line = "#" + std::to_string(o.id) + " " + pad + o.name + "  " + kind;
        const Object* parent = s.Find(o.parent);
        if (parent && !o.joint.empty()) line += "  on " + parent->name + ":" + o.joint;
        line += "  at " + Num3(o.trs.t);
        const std::string turn = TurnText(o.trs.q);
        if (turn != "0") line += "  turn " + turn;
        if (o.trs.s[0] != 1 || o.trs.s[1] != 1 || o.trs.s[2] != 1)
            line += o.trs.s[0] == o.trs.s[1] && o.trs.s[1] == o.trs.s[2] ? "  size " + Num(o.trs.s[0]) : "  size " + Num3(o.trs.s);
        if (o.hidden) line += "  hidden";
        if (o.kind == ObjectKind::Effect && o.effect.fire >= 0) line += "  fires at f " + Frames(s, o.effect.fire);
        out += line + "\n";

        std::string plays;
        for (const ClipBlock& b : s.ClipBlocks()) {
            if (b.object != o.id) continue;
            if (!plays.empty()) plays += " | ";
            plays += b.clip + " f " + Frames(s, b.start) + "-" + Frames(s, b.start + b.length);
            if (b.speed != 1) plays += " x" + Num(b.speed);
            if (b.blendIn > 0) plays += " (blend " + Frames(s, b.blendIn) + " f)";
        }
        if (!plays.empty()) out += "     plays " + plays + "\n";
        for (uint8_t f = 0; f < kKeyFields; ++f) {
            std::string keys;
            for (const Key& k : s.Keys()) {
                if (k.object != o.id || static_cast<uint8_t>(k.field) != f) continue;
                if (!keys.empty()) keys += " | ";
                keys += "f " + Frames(s, k.time) + " " + KeyValueText(k);
                if (k.ease != KeyEase::Linear) keys += std::string(" ") + kEases[static_cast<int>(k.ease)];
            }
            if (!keys.empty()) out += std::string("     ") + kFields[f] + " keys " + keys + "\n";
        }
    }
    if (!only && !s.Events().empty()) {
        std::string events;
        for (const Event& e : s.Events()) {
            if (!events.empty()) events += " | ";
            events += e.name + " f " + Frames(s, e.time);
        }
        out += "events: " + events + "\n";
    }
    return out;
}

} // namespace magerie::scene
