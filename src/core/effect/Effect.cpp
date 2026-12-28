#include "effect/Effect.h"

#include "json/Json.h"

#include <algorithm>
#include <cmath>
#include <cstdio>

// The model as JSON (the node's saved form and E5's export), the ops and the
// dump. One field path names a field everywhere: the JSON, `set`, the dump.
//   effect: name, length, loop, seed, light.colour / strength / reach / flicker
//     / shown
//   emitter: name, shown, rate, delay, duration, max, shape (point, sphere, cone),
//     shape.size / angle / surface, start.life / speed / size / spin / colour,
//     life.size / colour / speed / erosion (ramps), gravity, blend (additive,
//     alpha), space (world, local), softness, stretch, texture (dot, noise,
//     flame, a Texture input's number, or { frames: n }), bursts ([[at, count], ...])
// `set` writes a field by patching the model's JSON and reading it back, so
// every field is checked by the one reader.

namespace magerie::effect {

namespace {

using json::Value;

std::string Num(double v) {
    if (!std::isfinite(v)) return "0";
    char b[32];
    std::snprintf(b, sizeof b, "%.6g", v);
    return b;
}

// Short numbers for the dump: two decimals at most, trailing zeros dropped.
std::string Short(double v) {
    char b[32];
    std::snprintf(b, sizeof b, "%.2f", v);
    std::string s = b;
    while (!s.empty() && s.back() == '0') s.pop_back();
    if (!s.empty() && s.back() == '.') s.pop_back();
    return s == "-0" ? "0" : s;
}

const char* ShapeName(Shape s) { return s == Shape::Sphere ? "sphere" : s == Shape::Cone ? "cone" : "point"; }
std::string RangeJson(const Range& r) { return r.lo == r.hi ? Num(r.lo) : "[" + Num(r.lo) + "," + Num(r.hi) + "]"; }
std::string Rgba(const float c[4]) { return "[" + Num(c[0]) + "," + Num(c[1]) + "," + Num(c[2]) + "," + Num(c[3]) + "]"; }

std::string RampJson(const Ramp& r, int width) {
    std::string s = "[";
    for (size_t i = 0; i < r.size(); ++i) {
        if (i) s += ",";
        s += "[" + Num(r[i].t);
        for (int c = 0; c < width; ++c) s += "," + Num(r[i].v[c]);
        s += "]";
    }
    return s + "]";
}

bool Finite(double v) { return std::isfinite(v); }

bool ReadNumber(const Value& o, const char* key, float& out, const std::string& at, std::string& why, double lo = -1e9, double hi = 1e9) {
    const Value* v = o.Find(key);
    if (!v) return true;
    if (!v->IsNumber() || !Finite(v->AsNumber()) || v->AsNumber() < lo || v->AsNumber() > hi) {
        why = at + key + ": a number from " + Short(lo) + " to " + Short(hi);
        return false;
    }
    out = static_cast<float>(v->AsNumber());
    return true;
}

bool ReadRange(const Value& o, const char* key, Range& out, const std::string& at, std::string& why, double lo, double hi) {
    const Value* v = o.Find(key);
    if (!v) return true;
    const auto ok = [&](const Value& x) { return x.IsNumber() && Finite(x.AsNumber()) && x.AsNumber() >= lo && x.AsNumber() <= hi; };
    if (ok(*v)) {
        out.lo = out.hi = static_cast<float>(v->AsNumber());
        return true;
    }
    if (v->IsArray() && v->AsArray().size() == 2 && ok(v->AsArray()[0]) && ok(v->AsArray()[1])) {
        out.lo = static_cast<float>(v->AsArray()[0].AsNumber());
        out.hi = static_cast<float>(v->AsArray()[1].AsNumber());
        if (out.lo > out.hi) std::swap(out.lo, out.hi);
        return true;
    }
    why = at + key + ": a number or [low, high], from " + Short(lo) + " to " + Short(hi);
    return false;
}

bool ReadRgba(const Value& v, float out[4]) {
    if (!v.IsArray() || (v.AsArray().size() != 3 && v.AsArray().size() != 4)) return false;
    float c[4] = {1, 1, 1, 1};
    for (size_t i = 0; i < v.AsArray().size(); ++i) {
        const Value& x = v.AsArray()[i];
        if (!x.IsNumber() || !Finite(x.AsNumber()) || x.AsNumber() < 0 || x.AsNumber() > 64) return false;
        c[i] = static_cast<float>(x.AsNumber());
    }
    std::copy(c, c + 4, out);
    return true;
}

bool ReadColourRange(const Value& o, const char* key, ColourRange& out, const std::string& at, std::string& why) {
    const Value* v = o.Find(key);
    if (!v) return true;
    if (ReadRgba(*v, out.lo)) {
        std::copy(out.lo, out.lo + 4, out.hi);
        return true;
    }
    if (v->IsArray() && v->AsArray().size() == 2 && ReadRgba(v->AsArray()[0], out.lo) && ReadRgba(v->AsArray()[1], out.hi)) return true;
    why = at + key + ": a colour [r, g, b, a] (0 to 64) or [low, high] colours";
    return false;
}

bool ReadRamp(const Value& o, const char* key, int width, Ramp& out, const std::string& at, std::string& why) {
    const Value* v = o.Find(key);
    if (!v) return true;
    const std::string bad = at + key + ": 2 to 8 points [t" + (width == 1 ? ", value" : ", r, g, b, a") + "], t from 0 to 1 in order";
    if (!v->IsArray()) return (why = bad, false);
    if (v->AsArray().empty()) {
        out.clear();
        return true;
    }
    if (v->AsArray().size() < 2 || v->AsArray().size() > kMaxRampPoints) return (why = bad, false);
    Ramp r;
    for (const Value& p : v->AsArray()) {
        if (!p.IsArray() || p.AsArray().size() != static_cast<size_t>(1 + width)) return (why = bad, false);
        RampPoint q;
        for (size_t i = 0; i < p.AsArray().size(); ++i) {
            const Value& x = p.AsArray()[i];
            if (!x.IsNumber() || !Finite(x.AsNumber()) || x.AsNumber() < 0 || x.AsNumber() > 64) return (why = bad, false);
            if (i == 0) q.t = static_cast<float>(x.AsNumber());
            else q.v[i - 1] = static_cast<float>(x.AsNumber());
        }
        if (width == 1) q.v[1] = q.v[2] = q.v[3] = q.v[0];
        if (q.t > 1 || (!r.empty() && q.t < r.back().t)) return (why = bad, false);
        r.push_back(q);
    }
    out = std::move(r);
    return true;
}

template <typename E>
bool ReadWord(const Value& o, const char* key, E& out, std::initializer_list<std::pair<const char*, E>> words, const std::string& at, std::string& why) {
    const Value* v = o.Find(key);
    if (!v) return true;
    std::string list;
    for (const auto& [w, e] : words) {
        if (v->IsString() && v->AsString() == w) {
            out = e;
            return true;
        }
        list += list.empty() ? w : std::string(", ") + w;
    }
    why = at + key + ": one of " + list;
    return false;
}

bool ReadEmitter(const Value& o, Emitter& e, std::string& why) {
    if (!o.IsObject()) return (why = "an emitter is an object", false);
    const std::string at = "";
    if (const Value* n = o.Find("name")) {
        if (!n->IsString() || n->AsString().empty() || n->AsString().size() > 64) return (why = "name: 1 to 64 characters", false);
        e.name = n->AsString();
    }
    if (const Value* v = o.Find("shown")) {
        if (!v->IsBool()) return (why = "shown: true or false", false);
        e.shown = v->AsBool();
    }
    float max = static_cast<float>(e.max);
    if (!ReadNumber(o, "rate", e.rate, at, why, 0, 20000) || !ReadNumber(o, "delay", e.start, at, why, 0, 600) ||
        !ReadNumber(o, "duration", e.duration, at, why, -1, 600) || !ReadNumber(o, "max", max, at, why, 0, kMaxParticlesPerEmitter) ||
        !ReadNumber(o, "gravity", e.gravity, at, why, -100, 100) || !ReadNumber(o, "softness", e.softness, at, why, 0, 1) ||
        !ReadNumber(o, "stretch", e.stretch, at, why, 0, 1))
        return false;
    e.max = static_cast<int>(max);
    if (const Value* s = o.Find("shape")) {
        const Value* kind = s->IsObject() ? s->Find("kind") : s;
        if (kind) {
            Value wrap = Value::MakeObject({{"shape", *kind}});
            if (!ReadWord(wrap, "shape", e.shape, {{"point", Shape::Point}, {"sphere", Shape::Sphere}, {"cone", Shape::Cone}}, at, why)) return false;
        }
        if (s->IsObject()) {
            if (!ReadNumber(*s, "size", e.size, "shape.", why, 0, 100) || !ReadNumber(*s, "angle", e.angle, "shape.", why, 0, 180)) return false;
            if (const Value* f = s->Find("surface")) {
                if (!f->IsBool()) return (why = "shape.surface: true or false", false);
                e.surface = f->AsBool();
            }
        }
    }
    if (const Value* s = o.Find("start")) {
        if (!s->IsObject()) return (why = "start: an object", false);
        if (!ReadRange(*s, "life", e.life, "start.", why, 0.01, 60) || !ReadRange(*s, "speed", e.speed, "start.", why, 0, 1000) ||
            !ReadRange(*s, "size", e.startSize, "start.", why, 0, 100) || !ReadRange(*s, "spin", e.spin, "start.", why, -3600, 3600) ||
            !ReadColourRange(*s, "colour", e.colour, "start.", why))
            return false;
    }
    if (const Value* l = o.Find("life")) {
        if (!l->IsObject()) return (why = "life: an object of ramps", false);
        if (!ReadRamp(*l, "size", 1, e.lifeSize, "life.", why) || !ReadRamp(*l, "colour", 4, e.lifeColour, "life.", why) ||
            !ReadRamp(*l, "speed", 1, e.lifeSpeed, "life.", why) || !ReadRamp(*l, "erosion", 1, e.lifeErosion, "life.", why))
            return false;
        for (const RampPoint& q : e.lifeErosion)
            if (!(q.v[0] >= 0 && q.v[0] <= 1)) return (why = "life.erosion: values 0 to 1", false);
    }
    if (const Value* t = o.Find("texture")) {
        const auto whole = [](const Value* v, int hi) { return v && v->IsNumber() && v->AsNumber() >= 1 && v->AsNumber() <= hi && v->AsNumber() == std::floor(v->AsNumber()); };
        if (t->IsString() && t->AsString() == "dot") e.texture = kPictureDot;
        else if (t->IsString() && t->AsString() == "noise") e.texture = kPictureNoise;
        else if (t->IsString() && t->AsString() == "flame") e.texture = kPictureFlame;
        else if (whole(t, kMaxTextureInputs)) e.texture = static_cast<int>(t->AsNumber());
        else if (t->IsObject() && whole(t->Find("frames"), kMaxFramesInputs)) e.texture = kPictureFrames + static_cast<int>(t->Find("frames")->AsNumber());
        else
            return (why = "texture: dot, noise, flame, a Texture input 1 to " + std::to_string(kMaxTextureInputs) + ", or { frames: 1 to " +
                          std::to_string(kMaxFramesInputs) + " }",
                    false);
    }
    if (!ReadWord(o, "blend", e.blend, {{"additive", Blend::Additive}, {"alpha", Blend::Alpha}}, at, why) ||
        !ReadWord(o, "space", e.space, {{"world", Space::World}, {"local", Space::Local}}, at, why))
        return false;
    if (const Value* b = o.Find("bursts")) {
        if (!b->IsArray()) return (why = "bursts: [[at, count], ...]", false);
        std::vector<Burst> list;
        for (const Value& x : b->AsArray()) {
            if (!x.IsArray() || x.AsArray().size() != 2 || !x.AsArray()[0].IsNumber() || !x.AsArray()[1].IsNumber() || !Finite(x.AsArray()[0].AsNumber()) ||
                x.AsArray()[0].AsNumber() < 0 || x.AsArray()[1].AsNumber() < 1 || x.AsArray()[1].AsNumber() > kMaxParticlesPerEmitter)
                return (why = "bursts: [[at seconds, count 1 or more], ...]", false);
            list.push_back({static_cast<float>(x.AsArray()[0].AsNumber()), static_cast<int>(x.AsArray()[1].AsNumber())});
        }
        std::sort(list.begin(), list.end(), [](const Burst& a, const Burst& b) { return a.at < b.at; });
        e.bursts = std::move(list);
    }
    return true;
}

bool ReadModel(const Value& o, EffectModel& m, std::string& why) {
    if (!o.IsObject()) return (why = "an effect is an object", false);
    if (const Value* n = o.Find("name")) {
        if (!n->IsString() || n->AsString().empty() || n->AsString().size() > 64) return (why = "name: 1 to 64 characters", false);
        m.name = n->AsString();
    }
    float seed = static_cast<float>(m.seed);
    if (!ReadNumber(o, "length", m.length, "", why, 0.05, 600)) return false;
    if (const Value* s = o.Find("seed")) {
        if (!s->IsNumber() || s->AsNumber() < 0 || s->AsNumber() > 4294967295.0 || s->AsNumber() != std::floor(s->AsNumber())) return (why = "seed: a whole number from 0", false);
        m.seed = static_cast<uint32_t>(s->AsNumber());
    }
    (void)seed;
    if (const Value* l = o.Find("loop")) {
        if (!l->IsBool()) return (why = "loop: true or false", false);
        m.loop = l->AsBool();
    }
    if (const Value* l = o.Find("light")) {
        if (!l->IsObject()) return (why = "light: an object", false);
        if (const Value* c = l->Find("colour")) {
            float rgba[4];
            if (!ReadRgba(*c, rgba)) return (why = "light.colour: [r, g, b]", false);
            std::copy(rgba, rgba + 3, m.light.colour);
        }
        if (!ReadNumber(*l, "strength", m.light.strength, "light.", why, 0, 1000) || !ReadNumber(*l, "reach", m.light.reach, "light.", why, 0.01, 1000) ||
            !ReadNumber(*l, "flicker", m.light.flicker, "light.", why, 0, 1))
            return false;
        if (const Value* v = l->Find("shown")) {
            if (!v->IsBool()) return (why = "light.shown: true or false", false);
            m.light.shown = v->AsBool();
        }
    }
    if (const Value* es = o.Find("emitters")) {
        if (!es->IsArray() || es->AsArray().size() > kMaxEmitters) return (why = "emitters: up to 16", false);
        std::vector<Emitter> list;
        for (const Value& x : es->AsArray()) {
            Emitter e;
            if (!ReadEmitter(x, e, why)) return false;
            if (e.name.empty()) e.name = "Emitter " + std::to_string(list.size() + 1);
            for (const Emitter& other : list)
                if (other.name == e.name) return (why = "two emitters named " + e.name, false);
            list.push_back(std::move(e));
        }
        m.emitters = std::move(list);
    }
    return true;
}

// A part's picture as the model's JSON names it.
std::string PictureJson(int texture) {
    if (texture == kPictureDot) return "\"dot\"";
    if (texture == kPictureNoise) return "\"noise\"";
    if (texture == kPictureFlame) return "\"flame\"";
    if (texture > kPictureFrames) return "{\"frames\":" + std::to_string(texture - kPictureFrames) + "}";
    return std::to_string(texture);
}

std::string EmitterJson(const Emitter& e) {
    std::string s = "{\"name\":" + json::Quote(e.name) + (e.shown ? "" : ",\"shown\":false") + ",\"rate\":" + Num(e.rate);
    s += ",\"bursts\":[";
    for (size_t i = 0; i < e.bursts.size(); ++i) s += (i ? ",[" : "[") + Num(e.bursts[i].at) + "," + std::to_string(e.bursts[i].count) + "]";
    s += "],\"delay\":" + Num(e.start) + ",\"duration\":" + Num(e.duration) + ",\"max\":" + std::to_string(e.max);
    s += std::string(",\"shape\":{\"kind\":\"") + ShapeName(e.shape) + "\",\"size\":" + Num(e.size) + ",\"angle\":" + Num(e.angle) + ",\"surface\":" + (e.surface ? "true" : "false") + "}";
    s += ",\"start\":{\"life\":" + RangeJson(e.life) + ",\"speed\":" + RangeJson(e.speed) + ",\"size\":" + RangeJson(e.startSize) + ",\"spin\":" + RangeJson(e.spin);
    const bool one = std::equal(e.colour.lo, e.colour.lo + 4, e.colour.hi);
    s += ",\"colour\":" + (one ? Rgba(e.colour.lo) : "[" + Rgba(e.colour.lo) + "," + Rgba(e.colour.hi) + "]") + "}";
    s += ",\"life\":{\"size\":" + RampJson(e.lifeSize, 1) + ",\"colour\":" + RampJson(e.lifeColour, 4) + ",\"speed\":" + RampJson(e.lifeSpeed, 1) +
         ",\"erosion\":" + RampJson(e.lifeErosion, 1) + "}";
    s += ",\"gravity\":" + Num(e.gravity) + ",\"blend\":\"" + (e.blend == Blend::Alpha ? "alpha" : "additive") + "\",\"space\":\"" + (e.space == Space::Local ? "local" : "world") + "\"";
    s += ",\"softness\":" + Num(e.softness) + ",\"stretch\":" + Num(e.stretch) + ",\"texture\":" + PictureJson(e.texture) + "}";
    return s;
}

// `v` with the member at `path` (dotted) replaced by `with`; objects on the
// way are made when missing.
Value Patched(const Value& v, const std::vector<std::string>& path, size_t i, const Value& with) {
    if (i == path.size()) return with;
    std::vector<std::pair<std::string, Value>> members = v.IsObject() ? v.AsObject() : std::vector<std::pair<std::string, Value>>{};
    for (auto& [k, x] : members)
        if (k == path[i]) {
            x = Patched(x, path, i + 1, with);
            return Value::MakeObject(std::move(members));
        }
    members.emplace_back(path[i], Patched(Value(), path, i + 1, with));
    return Value::MakeObject(std::move(members));
}

std::vector<std::string> Split(const std::string& field) {
    std::vector<std::string> out;
    size_t from = 0;
    for (size_t at; (at = field.find('.', from)) != std::string::npos; from = at + 1) out.push_back(field.substr(from, at - from));
    out.push_back(field.substr(from));
    return out;
}

const std::vector<std::string>& EffectFields() {
    static const std::vector<std::string> f = {"name", "length", "loop", "seed", "light.colour", "light.strength", "light.reach", "light.flicker", "light.shown"};
    return f;
}
const std::vector<std::string>& EmitterFields() {
    static const std::vector<std::string> f = {"name", "shown", "rate", "delay", "duration", "max", "shape", "shape.size", "shape.angle", "shape.surface",
        "start.life", "start.speed", "start.size", "start.spin", "start.colour", "life.size", "life.colour", "life.speed", "life.erosion", "gravity",
        "blend", "space", "softness", "stretch", "texture", "bursts"};
    return f;
}

std::string Join(const std::vector<std::string>& v) {
    std::string s;
    for (const std::string& x : v) s += (s.empty() ? "" : ", ") + x;
    return s;
}

int FindPart(const EffectModel& m, const Value& op, std::string& why) {
    const Value* p = op.Find("part");
    if (p && p->IsNumber()) {
        const double i = p->AsNumber();
        if (i >= 0 && i < static_cast<double>(m.emitters.size()) && i == std::floor(i)) return static_cast<int>(i);
    } else if (p && p->IsString()) {
        for (size_t i = 0; i < m.emitters.size(); ++i)
            if (m.emitters[i].name == p->AsString()) return static_cast<int>(i);
    }
    std::vector<std::string> names;
    for (const Emitter& e : m.emitters) names.push_back(e.name);
    const std::string asked = p && p->IsString() ? json::Quote(p->AsString()) : p && p->IsNumber() ? Num(p->AsNumber()) : std::string("missing");
    why = names.empty() ? "the effect has no parts" : "no part " + asked + "; the parts: " + Join(names);
    return -1;
}

std::string UniqueName(const EffectModel& m, const std::string& base) {
    const auto taken = [&](const std::string& n) { return std::any_of(m.emitters.begin(), m.emitters.end(), [&](const Emitter& e) { return e.name == n; }); };
    if (!taken(base)) return base;
    for (int i = 2;; ++i)
        if (!taken(base + " " + std::to_string(i))) return base + " " + std::to_string(i);
}

std::string RangeText(const Range& r) { return r.lo == r.hi ? Short(r.lo) : Short(r.lo) + "-" + Short(r.hi); }

std::string RampText(const Ramp& r) {
    std::string s;
    for (const RampPoint& p : r) s += (s.empty() ? "" : " ") + Short(p.v[0]);
    return s;
}

// The presets: our numbers, tuned on the stand-ins (E1c). Fireball tuned
// again by eye in the Effect editor at dusk and night, still and in flight
// (F4, round 2 on the glow buffer, round 3 on textured sprites): the head a
// few large Core particles drawn with the built-in noise and eroded over
// life, so its rim tears; it is stretched along the flight and is the
// widest, brightest part, its overlap white in the middle and orange at the
// rim; a faint orange halo that makes the head read from across a room; a
// flame body left behind as one streaked trail drawn with the built-in
// flame frames (MeshSpriteFlame.h), so the tongues inside it move with
// nothing wired, eroded more as it ages, so it tapers back from the head in
// torn tongues; streaked embers and a smoke tail.
const char* kFireball = R"({"name":"Fireball","length":1.2,"loop":true,"seed":7,
 "light":{"colour":[1,0.55,0.2],"strength":1.4,"reach":6,"flicker":0.35},
 "emitters":[
  {"name":"Core","rate":64,"shape":{"kind":"sphere","size":0.03},"start":{"life":[0.14,0.18],"speed":[0,0.05],"size":[0.26,0.32],"spin":[-60,60],"colour":[1,0.6,0.25,0.45]},
   "life":{"size":[[0,0.8],[0.3,1],[1,0.9]],"colour":[[0,1,1,1,0.6],[0.2,1,1,1,1],[1,1,0.45,0.2,0]],"erosion":[[0,0.2],[1,0.65]]},
   "space":"local","softness":0.3,"stretch":0.08,"texture":"noise"},
  {"name":"Flame","rate":300,"shape":{"kind":"sphere","size":0.1},"start":{"life":[0.28,0.45],"speed":[0.1,0.3],"size":[0.24,0.32],"colour":[[1,0.24,0.05,0.5],[1,0.34,0.07,0.6]]},
   "life":{"size":[[0,1],[0.3,1.1],[1,0.4]],"colour":[[0,1,1,1,1],[0.4,0.85,0.5,0.4,0.85],[1,0.45,0.15,0.12,0]],"erosion":[[0,0.1],[1,0.75]]},
   "gravity":0.6,"softness":0,"stretch":0.06,"texture":"flame"},
  {"name":"Embers","rate":70,"shape":{"kind":"sphere","size":0.15},"start":{"life":[0.5,1.0],"speed":[0.4,1.2],"size":[0.02,0.03],"colour":[1,0.7,0.3,1]},
   "life":{"colour":[[0,1,1,1,1],[1,1,0.45,0.2,0]]},"gravity":0.5,"softness":0.6,"stretch":0.04},
  {"name":"Smoke","rate":90,"shape":{"kind":"sphere","size":0.15},"start":{"life":[0.8,1.3],"speed":[0.1,0.3],"size":[0.26,0.36],"spin":[-40,40],"colour":[0.2,0.17,0.15,1]},
   "life":{"size":[[0,0.6],[1,2.6]],"colour":[[0,1,1,1,0],[0.25,1,1,1,0.6],[1,1,1,1,0]],"erosion":[[0,0.15],[1,0.7]]},"gravity":0.5,"blend":"alpha","softness":1,"texture":"noise"},
  {"name":"Halo","rate":60,"shape":{"kind":"point"},"start":{"life":[0.25,0.3],"speed":0,"size":[1.2,1.3],"colour":[1,0.32,0.08,0.04]},
   "life":{"colour":[[0,1,1,1,0],[0.2,1,1,1,1],[0.8,1,1,1,1],[1,1,1,1,0]]},"space":"local","softness":1}]})";

const char* kHitBurst = R"({"name":"Hit burst","length":1.3,"loop":true,"seed":11,
 "light":{"colour":[1,0.7,0.4],"strength":4,"reach":5,"flicker":0},
 "emitters":[
  {"name":"Flash","rate":0,"bursts":[[0,3]],"shape":{"kind":"point"},"start":{"life":[0.16,0.22],"speed":0,"size":[0.4,0.5],"colour":[1,0.95,0.85,1]},
   "life":{"size":[[0,0.6],[0.3,1],[1,1.2]],"colour":[[0,1,1,1,1],[1,1,0.6,0.3,0]]},"softness":0.9},
  {"name":"Sparks","rate":0,"bursts":[[0,40]],"shape":{"kind":"sphere","size":0.05},"start":{"life":[0.3,0.55],"speed":[2,4.5],"size":[0.012,0.02],"colour":[1,0.75,0.35,1]},
   "life":{"speed":[[0,1],[1,0.2]],"colour":[[0,1,1,1,1],[1,1,0.5,0.2,0]]},"gravity":-4,"softness":0.6},
  {"name":"Embers","rate":0,"bursts":[[0,16]],"shape":{"kind":"sphere","size":0.1},"start":{"life":[0.8,1.3],"speed":[0.2,0.7],"size":[0.012,0.02],"colour":[1,0.55,0.2,1]},
   "life":{"speed":[[0,1],[1,0.1]],"colour":[[0,1,1,1,1],[1,1,0.4,0.2,0]]},"gravity":0.25,"softness":0.6}]})";

} // namespace

std::string ToJson(const EffectModel& m) {
    std::string s = "{\"name\":" + json::Quote(m.name) + ",\"length\":" + Num(m.length) + ",\"loop\":" + (m.loop ? "true" : "false") + ",\"seed\":" + std::to_string(m.seed);
    s += ",\"light\":{\"colour\":[" + Num(m.light.colour[0]) + "," + Num(m.light.colour[1]) + "," + Num(m.light.colour[2]) + "],\"strength\":" + Num(m.light.strength) +
         ",\"reach\":" + Num(m.light.reach) + ",\"flicker\":" + Num(m.light.flicker) + (m.light.shown ? "" : ",\"shown\":false") + "}";
    s += ",\"emitters\":[";
    for (size_t i = 0; i < m.emitters.size(); ++i) s += (i ? "," : "") + EmitterJson(m.emitters[i]);
    return s + "]}";
}

bool FromJson(const std::string& text, EffectModel& out, std::string& why) {
    Value v;
    json::ParseError err;
    if (!json::Parse(text, v, &err)) return (why = "not JSON at byte " + std::to_string(err.offset) + ": " + err.message, false);
    EffectModel m;
    if (!ReadModel(v, m, why)) return false;
    out = std::move(m);
    return true;
}

const std::vector<std::string>& PresetNames() {
    static const std::vector<std::string> names = {"Fireball", "Hit burst"};
    return names;
}

bool Preset(const std::string& name, EffectModel& out) {
    std::string why;
    if (name == "Fireball") return FromJson(kFireball, out, why);
    if (name == "Hit burst") return FromJson(kHitBurst, out, why);
    return false;
}

std::string Dump(const EffectModel& m, const std::string& part) {
    std::string s;
    if (part.empty()) {
        s += "effect " + json::Quote(m.name) + "  " + Short(m.length) + " s, " + (m.loop ? "loops" : "once") + "  (" + std::to_string(m.emitters.size()) +
             (m.emitters.size() == 1 ? " emitter" : " emitters") + (m.light.strength > 0 ? ", a light" : "") + ")  seed " + std::to_string(m.seed) + "\n";
        if (m.light.strength > 0)
            s += "  light  " + Short(m.light.colour[0]) + " " + Short(m.light.colour[1]) + " " + Short(m.light.colour[2]) + "  strength " + Short(m.light.strength) +
                 "  reach " + Short(m.light.reach) + " m" + (m.light.flicker > 0 ? "  flicker " + Short(m.light.flicker) : "") + (m.light.shown ? "" : "  off") + "\n";
    }
    for (const Emitter& e : m.emitters) {
        if (!part.empty() && e.name != part) continue;
        std::string l = "  " + e.name + (e.shown ? "" : "  off") + "  " + ShapeName(e.shape);
        if (e.shape == Shape::Cone) l += " " + Short(e.angle) + " deg";
        if (e.size > 0) l += " " + Short(e.size) + " m" + (e.surface ? " surface" : "");
        if (e.rate > 0) l += "  rate " + Short(e.rate) + "/s";
        for (const Burst& b : e.bursts) l += "  burst " + Short(b.at) + " x" + std::to_string(b.count);
        if (e.start > 0) l += "  from " + Short(e.start) + " s";
        if (e.duration >= 0) l += "  for " + Short(e.duration) + " s";
        l += "  life " + RangeText(e.life) + " s  speed " + RangeText(e.speed) + "  size " + RangeText(e.startSize);
        if (!e.lifeSize.empty()) l += " (x " + RampText(e.lifeSize) + ")";
        if (!e.lifeSpeed.empty()) l += "  speed x " + RampText(e.lifeSpeed);
        if (!e.lifeColour.empty()) l += "  colour " + std::to_string(e.lifeColour.size()) + " points";
        if (e.texture == kPictureNoise) l += "  noise";
        else if (e.texture == kPictureFlame) l += "  flame";
        else if (e.texture > kPictureFrames) l += "  frames " + std::to_string(e.texture - kPictureFrames);
        else if (e.texture > 0) l += "  texture " + std::to_string(e.texture);
        if (!e.lifeErosion.empty()) l += "  erosion " + RampText(e.lifeErosion);
        if (e.gravity != 0) l += "  gravity " + Short(e.gravity);
        l += e.blend == Blend::Alpha ? "  alpha" : "  add";
        if (e.space == Space::Local) l += "  local";
        if (e.max < 1000) l += "  max " + std::to_string(e.max);
        s += l + "\n";
    }
    return s;
}

bool ApplyOp(Entry& entry, const json::Value& op, std::string& result, std::string& why) {
    const std::string name = op.StringOr("op", "");
    const EffectModel& m = *entry.model;
    const auto commit = [&](EffectModel next) {
        // An op that changes nothing (a value set to what it is, a ramp
        // handed back as it was) keeps the model and its revision, so
        // nothing downstream simulates again and no undo step is made.
        if (ToJson(next) == ToJson(m)) return;
        entry.model = std::make_shared<const EffectModel>(std::move(next));
        ++entry.revision;
        entry.preview.SetModel(entry.model);
    };
    if (name == "dump") {
        const Value* p = op.Find("part");
        if (p) {
            if (FindPart(m, op, why) < 0) return false;
        }
        result = "{\"text\":" + json::Quote(Dump(m, p && p->IsString() ? p->AsString() : p ? m.emitters[static_cast<size_t>(p->AsNumber())].name : "")) + "}";
        return true;
    }
    if (name == "time") {
        double at = entry.time;
        if (const Value* a = op.Find("at")) {
            if (!a->IsNumber() || !Finite(a->AsNumber()) || a->AsNumber() < 0 || a->AsNumber() > 3600) return (why = "time: at, seconds from 0", false);
            at = a->AsNumber();
        }
        std::string motion = op.StringOr("motion", entry.motion);
        if (motion != "still" && motion != "moving" && motion != "hit") return (why = "time: motion is still, moving or hit", false);
        entry.time = at;
        entry.motion = motion;
        result = "{\"time\":" + Num(at) + ",\"motion\":\"" + motion + "\",\"length\":" + Num(m.length) + ",\"loop\":" + (m.loop ? "true" : "false") + "}";
        return true;
    }
    if (name == "preset") {
        EffectModel next;
        if (!Preset(op.StringOr("name", ""), next)) return (why = "preset: one of " + Join(PresetNames()), false);
        commit(std::move(next));
        result = "{\"name\":" + json::Quote(entry.model->name) + ",\"parts\":" + std::to_string(entry.model->emitters.size()) + "}";
        return true;
    }
    if (name == "add") {
        const std::string kind = op.StringOr("kind", "emitter");
        if (kind != "emitter") return (why = "add: kind emitter (trails and lights come later)", false);
        if (m.emitters.size() >= kMaxEmitters) return (why = "add: 16 emitters at most", false);
        EffectModel next = m;
        Emitter e;
        if (op.Find("from")) {
            Value from = Value::MakeObject({{"part", *op.Find("from")}});
            const int i = FindPart(m, from, why);
            if (i < 0) return (why = "add from: " + why, false);
            e = m.emitters[static_cast<size_t>(i)];
        }
        const std::string base = op.StringOr("name", op.Find("from") ? e.name : "Emitter");
        if (base.empty() || base.size() > 64) return (why = "add: name 1 to 64 characters", false);
        e.name = UniqueName(m, base);
        next.emitters.push_back(e);
        commit(std::move(next));
        result = "{\"part\":" + json::Quote(e.name) + "}";
        return true;
    }
    if (name == "remove") {
        const int i = FindPart(m, op, why);
        if (i < 0) return false;
        EffectModel next = m;
        next.emitters.erase(next.emitters.begin() + i);
        commit(std::move(next));
        result = "{}";
        return true;
    }
    if (name == "order") {
        const int i = FindPart(m, op, why);
        if (i < 0) return false;
        int to = static_cast<int>(m.emitters.size());
        if (const Value* b = op.Find("before"); b && !b->IsNull()) {
            Value w = Value::MakeObject({{"part", *b}});
            to = FindPart(m, w, why);
            if (to < 0) return (why = "order before: " + why, false);
        }
        EffectModel next = m;
        Emitter e = next.emitters[static_cast<size_t>(i)];
        next.emitters.erase(next.emitters.begin() + i);
        if (to > i) --to;
        next.emitters.insert(next.emitters.begin() + std::min<int>(to, static_cast<int>(next.emitters.size())), e);
        commit(std::move(next));
        result = "{}";
        return true;
    }
    if (name == "burst") {
        const int i = FindPart(m, op, why);
        if (i < 0) return false;
        const double at = op.NumberOr("at", -1), count = op.NumberOr("count", -1);
        if (!Finite(at) || at < 0 || at > 600) return (why = "burst: at, seconds from 0", false);
        if (!Finite(count) || count < 0 || count > kMaxParticlesPerEmitter || count != std::floor(count)) return (why = "burst: count, a whole number (0 removes)", false);
        EffectModel next = m;
        auto& list = next.emitters[static_cast<size_t>(i)].bursts;
        list.erase(std::remove_if(list.begin(), list.end(), [&](const Burst& b) { return std::fabs(b.at - at) < 0.5 / kStepsPerSecond; }), list.end());
        if (count > 0) list.push_back({static_cast<float>(at), static_cast<int>(count)});
        std::sort(list.begin(), list.end(), [](const Burst& a, const Burst& b) { return a.at < b.at; });
        commit(std::move(next));
        result = "{\"bursts\":" + std::to_string(list.size()) + "}";
        return true;
    }
    if (name == "set") {
        const std::string field = op.StringOr("field", "");
        const Value* value = op.Find("value");
        if (!value) return (why = "set: a field and a value", false);
        const Value* p = op.Find("part");
        const bool whole = !p || (p->IsString() && p->AsString() == "effect");
        Value doc;
        json::Parse(ToJson(m), doc);
        if (whole) {
            if (std::find(EffectFields().begin(), EffectFields().end(), field) == EffectFields().end()) return (why = "set: the effect's field is one of " + Join(EffectFields()), false);
            doc = Patched(doc, Split(field), 0, *value);
        } else {
            const int i = FindPart(m, op, why);
            if (i < 0) return false;
            if (std::find(EmitterFields().begin(), EmitterFields().end(), field) == EmitterFields().end()) return (why = "set: an emitter's field is one of " + Join(EmitterFields()), false);
            // A part is found by its name: two may not share one.
            if (field == "name" && value->IsString())
                for (size_t k = 0; k < m.emitters.size(); ++k)
                    if (static_cast<int>(k) != i && m.emitters[k].name == value->AsString()) return (why = "set name: another part is called " + json::Quote(value->AsString()), false);
            std::vector<std::string> path = Split(field);
            // "shape" alone is the kind.
            if (path.size() == 1 && path[0] == "shape") path.push_back("kind");
            std::vector<Value> list = doc.Find("emitters")->AsArray();
            list[static_cast<size_t>(i)] = Patched(list[static_cast<size_t>(i)], path, 0, *value);
            doc = Patched(doc, {"emitters"}, 0, Value::MakeArray(std::move(list)));
        }
        EffectModel next;
        std::string err;
        if (!ReadModel(doc, next, err)) return (why = "set " + field + ": " + err, false);
        commit(std::move(next));
        result = "{}";
        return true;
    }
    why = "op: one of preset, add, remove, set, burst, order, time, dump";
    return false;
}

std::string Registry::Create() {
    const std::string id = "effect_" + std::to_string(_next++);
    _effects[id] = std::make_unique<Entry>();
    return id;
}

Entry* Registry::Get(const std::string& id) {
    auto it = _effects.find(id);
    return it == _effects.end() ? nullptr : it->second.get();
}

bool Registry::Release(const std::string& id) { return _effects.erase(id) > 0; }

} // namespace magerie::effect
