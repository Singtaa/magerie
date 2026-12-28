#include "scripting/bindings/EffectBindings.h"
#include "scripting/bindings/BindingServices.h"
#include "scripting/bindings/RuntimeLedger.h"
#include "effect/Effect.h"
#include "MeshView.h"
#include "json/Json.h"

#include <cmath>
#include <memory>
#include <string>
#include <unordered_map>
#include <vector>

namespace magerie {

namespace {

thread_local std::string tLastError;

// Undo captures by number: the effect's model as it was (models are
// immutable and shared, so a capture is a pointer). An effect's go with it.
struct Captured {
    std::string effect;
    std::shared_ptr<const effect::EffectModel> model;
};
std::unordered_map<uint32_t, Captured> g_captures;
uint32_t g_nextCapture = 1;

effect::Registry* Effects(JSContext* c) {
    const BindingServices* svc = JSRuntime::Services(c);
    return svc ? svc->effects : nullptr;
}

std::string StringArg(JSContext* c, ::JSValueConst v) {
    const char* s = JS_ToCString(c, v);
    if (!s) return {};
    std::string out(s);
    JS_FreeCString(c, s);
    return out;
}

effect::Entry* EffectArg(JSContext* c, int argc, ::JSValue* argv) {
    effect::Registry* effects = Effects(c);
    if (!effects || argc < 1 || !JS_IsString(argv[0])) return nullptr;
    effect::Entry* e = effects->Get(StringArg(c, argv[0]));
    if (!e) tLastError = "no effect with that id";
    return e;
}

JSValue Bool(JSContext* c, bool b) { return JSValue(c, b ? JS_TRUE : JS_FALSE); }
JSValue Str(JSContext* c, const std::string& s) { return JSValue(c, JS_NewStringLen(c, s.data(), s.size())); }

bool ToCoreJson(JSContext* c, ::JSValueConst v, json::Value& out) {
    ::JSValue text = JS_JSONStringify(c, v, JS_UNDEFINED, JS_UNDEFINED);
    if (JS_IsException(text)) {
        ::JSValue ex = JS_GetException(c);
        JS_FreeValue(c, ex);
        return false;
    }
    const std::string s = StringArg(c, text);
    JS_FreeValue(c, text);
    return json::Parse(s, out);
}

JSValue Parsed(JSContext* c, const std::string& s) {
    ::JSValue v = JS_ParseJSON(c, s.c_str(), s.size(), "<effect>");
    if (JS_IsException(v)) {
        ::JSValue ex = JS_GetException(c);
        JS_FreeValue(c, ex);
        return JSValue(c, JS_NULL);
    }
    return JSValue(c, v);
}

// The entry takes a model whole (a load, a restore): its preview starts over.
void Take(effect::Entry& e, std::shared_ptr<const effect::EffectModel> model) {
    e.model = std::move(model);
    ++e.revision;
    e.preview.SetModel(e.model);
}

} // namespace

void EffectBindings::Register(JSRuntime& runtime, JSValue& magerieNS) {
    JSValue ns = runtime.NewObject();

    // create(): id ("effect_<n>"), an empty effect. The caller releases it.
    ns.SetProperty("create", runtime.NewFunction("create",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            effect::Registry* effects = Effects(c);
            if (!effects) return JSValue(c, JS_NULL);
            const std::string id = effects->Create();
            NoteCreated(c, LedgerKind::Effect, id);
            return Str(c, id);
        }));

    ns.SetProperty("release", runtime.NewFunction("release",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            effect::Registry* effects = Effects(c);
            if (!effects || argc < 1 || !JS_IsString(argv[0])) return Bool(c, false);
            const std::string id = StringArg(c, argv[0]);
            const bool ok = effects->Release(id);
            if (ok) NoteReleased(c, LedgerKind::Effect, id);
            for (auto it = g_captures.begin(); it != g_captures.end();) it = it->second.effect == id ? g_captures.erase(it) : std::next(it);
            return Bool(c, ok);
        }));

    ns.SetProperty("count", runtime.NewFunction("count",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            effect::Registry* effects = Effects(c);
            return JSValue(c, JS_NewInt64(c, effects ? static_cast<int64_t>(effects->Count()) : 0));
        }));

    // apply(id, op): the op's result, or null (lastError). Ops: Effect.h.
    ns.SetProperty("apply", runtime.NewFunction("apply",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            effect::Entry* e = EffectArg(c, argc, argv);
            json::Value op;
            if (!e || argc < 2 || !ToCoreJson(c, argv[1], op) || !op.IsObject()) {
                if (e) tLastError = "apply(id, op): an op object";
                return JSValue(c, JS_NULL);
            }
            std::string result, why;
            if (!effect::ApplyOp(*e, op, result, why)) {
                tLastError = why;
                return JSValue(c, JS_NULL);
            }
            if (const BindingServices* svc = JSRuntime::Services(c); svc && op.StringOr("op", "") != "dump") svc->MarkRenderDirty();
            return Parsed(c, result);
        }));

    // dump(id, part?): the effect as text.
    ns.SetProperty("dump", runtime.NewFunction("dump",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            effect::Entry* e = EffectArg(c, argc, argv);
            if (!e) return JSValue(c, JS_NULL);
            return Str(c, effect::Dump(*e->model, argc >= 2 && JS_IsString(argv[1]) ? StringArg(c, argv[1]) : ""));
        }));

    // toJson(id): the saved form. load(id, json): the effect replaced by it.
    ns.SetProperty("toJson", runtime.NewFunction("toJson",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            effect::Entry* e = EffectArg(c, argc, argv);
            return e ? Str(c, effect::ToJson(*e->model)) : JSValue(c, JS_NULL);
        }));
    ns.SetProperty("load", runtime.NewFunction("load",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            effect::Entry* e = EffectArg(c, argc, argv);
            if (!e || argc < 2 || !JS_IsString(argv[1])) return Bool(c, false);
            effect::EffectModel m;
            std::string why;
            if (!effect::FromJson(StringArg(c, argv[1]), m, why)) {
                tLastError = why;
                return Bool(c, false);
            }
            Take(*e, std::make_shared<const effect::EffectModel>(std::move(m)));
            return Bool(c, true);
        }));

    // capture(id): number. restore(id, capture): the model put back.
    ns.SetProperty("capture", runtime.NewFunction("capture",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            effect::Entry* e = EffectArg(c, argc, argv);
            if (!e) return JSValue(c, JS_NULL);
            const uint32_t n = g_nextCapture++;
            g_captures[n] = { StringArg(c, argv[0]), e->model };
            return JSValue(c, JS_NewInt64(c, n));
        }));
    ns.SetProperty("restore", runtime.NewFunction("restore",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            effect::Entry* e = EffectArg(c, argc, argv);
            int32_t n = 0;
            if (!e || argc < 2 || JS_ToInt32(c, &n, argv[1]) < 0) return Bool(c, false);
            auto it = g_captures.find(static_cast<uint32_t>(n));
            if (it == g_captures.end() || it->second.effect != StringArg(c, argv[0])) {
                tLastError = "restore(id, capture): no such capture of this effect";
                return Bool(c, false);
            }
            if (e->model != it->second.model) Take(*e, it->second.model);
            if (const BindingServices* svc = JSRuntime::Services(c)) svc->MarkRenderDirty();
            return Bool(c, true);
        }));
    ns.SetProperty("releaseCapture", runtime.NewFunction("releaseCapture",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            int32_t n = 0;
            if (argc < 1 || JS_ToInt32(c, &n, argv[0]) < 0) return Bool(c, false);
            return Bool(c, g_captures.erase(static_cast<uint32_t>(n)) > 0);
        }));

    // particles(id, t?, motion?): { count, steps, data } with 9 floats a
    // particle (x y z size r g b a additive), at `t` seconds (default the
    // preview's time) along a test motion (default the preview's). steps:
    // the simulation steps this call ran.
    ns.SetProperty("particles", runtime.NewFunction("particles",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            effect::Entry* e = EffectArg(c, argc, argv);
            if (!e) return JSValue(c, JS_NULL);
            double t = e->time;
            if (argc >= 2 && JS_IsNumber(argv[1])) JS_ToFloat64(c, &t, argv[1]);
            if (!std::isfinite(t) || t < 0) {
                tLastError = "particles: t, seconds from 0";
                return JSValue(c, JS_NULL);
            }
            const std::string motion = argc >= 3 && JS_IsString(argv[2]) ? StringArg(c, argv[2]) : e->motion;
            const uint64_t before = e->preview.StepsRun();
            std::vector<effect::Particle> ps;
            e->preview.At(t, effect::PreviewPath(motion, e->model->length), ps);
            std::vector<float> data;
            data.reserve(ps.size() * 9);
            for (const effect::Particle& p : ps) {
                data.insert(data.end(), { p.pos[0], p.pos[1], p.pos[2], p.size, p.colour[0], p.colour[1], p.colour[2], p.colour[3],
                                          p.blend == effect::Blend::Additive ? 1.0f : 0.0f });
            }
            ::JSValue buffer = JS_NewArrayBufferCopy(c, reinterpret_cast<const uint8_t*>(data.data()), data.size() * sizeof(float));
            ::JSValue args[3] = { buffer, JS_UNDEFINED, JS_UNDEFINED };
            ::JSValue floats = JS_NewTypedArray(c, 3, args, JS_TYPED_ARRAY_FLOAT32);
            JS_FreeValue(c, buffer);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "count", JS_NewInt64(c, static_cast<int64_t>(ps.size())));
            JS_SetPropertyStr(c, obj, "steps", JS_NewInt64(c, static_cast<int64_t>(e->preview.StepsRun() - before)));
            JS_SetPropertyStr(c, obj, "data", floats);
            return JSValue(c, obj);
        }));

    // setTextures(id, ids): the Effect node's Texture inputs now ((texture
    // id | null) an input, at most kMaxTextureInputs), what a Scene wired to
    // it draws its parts' pictures from (taken on the next setWired). True
    // when they changed, which moves the revision.
    ns.SetProperty("setTextures", runtime.NewFunction("setTextures",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            effect::Entry* e = EffectArg(c, argc, argv);
            json::Value list;
            if (!e || argc < 2 || !ToCoreJson(c, argv[1], list) || !list.IsArray() ||
                list.AsArray().size() > static_cast<size_t>(effect::kMaxTextureInputs)) {
                if (e) tLastError = "setTextures(id, ids): up to " + std::to_string(effect::kMaxTextureInputs) + " texture ids (or null)";
                return Bool(c, false);
            }
            std::vector<std::string> ids;
            for (const json::Value& v : list.AsArray()) ids.push_back(v.IsString() ? v.AsString() : std::string());
            while (!ids.empty() && ids.back().empty()) ids.pop_back();
            if (ids == e->textures) return Bool(c, false);
            e->textures = std::move(ids);
            ++e->revision;
            if (const BindingServices* svc = JSRuntime::Services(c)) svc->MarkRenderDirty();
            return Bool(c, true);
        }));

    // setFrames(id, sheets): the Effect node's Frames inputs now ({ texture,
    // columns, rows, frames } | null an input, at most kMaxFramesInputs):
    // each a sheet, its frames row-major from the top left, played once over
    // a particle's life. True when they changed, which moves the revision.
    ns.SetProperty("setFrames", runtime.NewFunction("setFrames",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            effect::Entry* e = EffectArg(c, argc, argv);
            json::Value list;
            const std::string usage = "setFrames(id, sheets): up to " + std::to_string(effect::kMaxFramesInputs) +
                                      " { texture, columns, rows, frames } (or null), frames 1 to columns x rows";
            if (!e || argc < 2 || !ToCoreJson(c, argv[1], list) || !list.IsArray() ||
                list.AsArray().size() > static_cast<size_t>(effect::kMaxFramesInputs)) {
                if (e) tLastError = usage;
                return Bool(c, false);
            }
            std::vector<MeshSpritePicture> sheets;
            for (const json::Value& v : list.AsArray()) {
                MeshSpritePicture p;
                if (v.IsObject()) {
                    const double columns = v.NumberOr("columns", 1), rows = v.NumberOr("rows", 1), frames = v.NumberOr("frames", columns * rows);
                    const bool whole = columns == std::floor(columns) && rows == std::floor(rows) && frames == std::floor(frames);
                    if (!whole || columns < 1 || rows < 1 || columns > 64 || rows > 64 || frames < 1 || frames > columns * rows) {
                        tLastError = usage;
                        return Bool(c, false);
                    }
                    p.texture = v.StringOr("texture", "");
                    p.sheet = {static_cast<float>(columns), static_cast<float>(rows), static_cast<float>(frames), 0};
                }
                sheets.push_back(p);
            }
            while (!sheets.empty() && sheets.back().texture.empty()) sheets.pop_back();
            if (sheets == e->sheets) return Bool(c, false);
            e->sheets = std::move(sheets);
            ++e->revision;
            if (const BindingServices* svc = JSRuntime::Services(c)) svc->MarkRenderDirty();
            return Bool(c, true);
        }));

    // info(id): { name, length, loop, parts, light, revision, time, motion, textures, frames }.
    ns.SetProperty("info", runtime.NewFunction("info",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            effect::Entry* e = EffectArg(c, argc, argv);
            if (!e) return JSValue(c, JS_NULL);
            const effect::EffectModel& m = *e->model;
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "name", JS_NewStringLen(c, m.name.data(), m.name.size()));
            JS_SetPropertyStr(c, obj, "length", JS_NewFloat64(c, m.length));
            JS_SetPropertyStr(c, obj, "loop", JS_NewBool(c, m.loop));
            JS_SetPropertyStr(c, obj, "parts", JS_NewInt64(c, static_cast<int64_t>(m.emitters.size())));
            JS_SetPropertyStr(c, obj, "light", JS_NewBool(c, m.light.strength > 0 && m.light.shown));
            JS_SetPropertyStr(c, obj, "revision", JS_NewInt64(c, static_cast<int64_t>(e->revision)));
            JS_SetPropertyStr(c, obj, "time", JS_NewFloat64(c, e->time));
            JS_SetPropertyStr(c, obj, "motion", JS_NewStringLen(c, e->motion.data(), e->motion.size()));
            JS_SetPropertyStr(c, obj, "textures", JS_NewInt64(c, static_cast<int64_t>(e->textures.size())));
            JS_SetPropertyStr(c, obj, "frames", JS_NewInt64(c, static_cast<int64_t>(e->sheets.size())));
            return JSValue(c, obj);
        }));

    // presets(): the preset names.
    ns.SetProperty("presets", runtime.NewFunction("presets",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            std::string s = "[";
            for (const std::string& n : effect::PresetNames()) s += (s.size() > 1 ? "," : "") + json::Quote(n);
            return Parsed(c, s + "]");
        }));

    ns.SetProperty("lastError", runtime.NewFunction("lastError",
        [](JSContext* c, int, ::JSValue*) -> JSValue { return Str(c, tLastError); }));

    magerieNS.SetProperty("effect", std::move(ns));
}

} // namespace magerie
