// The shared timeline's key band (elements/KeyBandElement.h; declared in
// js/src/magerie.d.ts as KeyBandElement): rows, each track row's three key
// arrays, the view, the colours and the one action callback.

#include "scripting/bindings/ElementBindingsInternal.h"
#include "scripting/bindings/JSBytes.h"
#include "scripting/JSBoundary.h"
#include "scripting/JSCallSafe.h"

#include <cstring>
#include <memory>
#include <string>
#include <vector>

namespace magerie {
namespace internal {

namespace {

double NumberOr(JSContext* c, ::JSValue v, double fallback) {
    double out = fallback;
    if (!JS_IsUndefined(v) && !JS_IsNull(v)) JS_ToFloat64(c, &out, v);
    return out;
}

std::string StringProp(JSContext* c, ::JSValue obj, const char* name) {
    ::JSValue v = JS_GetPropertyStr(c, obj, name);
    std::string out;
    if (JS_IsString(v)) {
        if (const char* s = JS_ToCString(c, v)) {
            out = s;
            JS_FreeCString(c, s);
        }
    }
    JS_FreeValue(c, v);
    return out;
}

struct BandCallback {
    JSContext* ctx = nullptr;
    ::JSValue fn = JS_UNDEFINED;
    ~BandCallback() {
        if (ctx && !JS_IsUndefined(fn)) JS_FreeValue(ctx, fn);
    }
};

}  // namespace

void SetupKeyBandElementPrototype(JSContext* ctx, ::JSValue proto, ::JSValue baseProto) {
    JS_SetPrototype(ctx, proto, baseProto);

    // rows: [{ id, depth, kind: "group" | "track" | "blocks", folded }], parents first.
    JS_SetPropertyStr(ctx, proto, "setRows",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisKeyBandElement(c, thisVal);
            if (!elem || argc < 1 || !JS_IsArray(argv[0])) return JS_DupValue(c, thisVal);
            int64_t length = 0;
            ::JSValue lv = JS_GetPropertyStr(c, argv[0], "length");
            JS_ToInt64(c, &length, lv);
            JS_FreeValue(c, lv);
            std::vector<KeyBandElement::RowSpec> rows;
            rows.reserve(static_cast<size_t>(length > 0 ? length : 0));
            for (int64_t i = 0; i < length; ++i) {
                ::JSValue item = JS_GetPropertyUint32(c, argv[0], static_cast<uint32_t>(i));
                KeyBandElement::RowSpec spec;
                spec.id = StringProp(c, item, "id");
                ::JSValue d = JS_GetPropertyStr(c, item, "depth");
                spec.depth = static_cast<int>(NumberOr(c, d, 0.0));
                JS_FreeValue(c, d);
                const std::string kind = StringProp(c, item, "kind");
                spec.kind = kind == "group" ? KeyBandElement::RowKind::Group
                          : kind == "blocks" ? KeyBandElement::RowKind::Blocks
                          : KeyBandElement::RowKind::Track;
                ::JSValue f = JS_GetPropertyStr(c, item, "folded");
                spec.folded = JS_ToBool(c, f) == 1;
                JS_FreeValue(c, f);
                JS_FreeValue(c, item);
                rows.push_back(std::move(spec));
            }
            elem->SetRows(std::move(rows));
            return JS_DupValue(c, thisVal);
        }, "setRows", 1));

    // (rowId, frames: Float32Array, eases: Uint8Array, flags: Uint8Array) -> boolean
    JS_SetPropertyStr(ctx, proto, "setKeys",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisKeyBandElement(c, thisVal);
            if (!elem || argc < 4) return JS_FALSE;
            const char* id = JS_ToCString(c, argv[0]);
            if (!id) return JS_FALSE;
            const std::string rowId = id;
            JS_FreeCString(c, id);
            const JSBytes frames = ReadJSBytes(c, argv[1]);
            const JSBytes eases = ReadJSBytes(c, argv[2]);
            const JSBytes flags = ReadJSBytes(c, argv[3]);
            if (!frames.ok || !eases.ok || !flags.ok || frames.typedArrayType != JS_TYPED_ARRAY_FLOAT32) return JS_FALSE;
            const size_t count = frames.size / sizeof(float);
            if (eases.size != count || flags.size != count) return JS_FALSE;
            std::vector<float> f(count);
            if (count) std::memcpy(f.data(), frames.data, count * sizeof(float));
            return JS_NewBool(c, elem->SetKeys(rowId, f.data(), eases.data, flags.data, count));
        }, "setKeys", 4));

    // (first, last, playhead): static frames.
    JS_SetPropertyStr(ctx, proto, "setView",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisKeyBandElement(c, thisVal);
            if (elem && argc >= 3) {
                elem->SetView(static_cast<float>(NumberOr(c, argv[0], 0.0)), static_cast<float>(NumberOr(c, argv[1], 60.0)));
                elem->SetPlayhead(static_cast<float>(NumberOr(c, argv[2], 0.0)));
            }
            return JS_DupValue(c, thisVal);
        }, "setView", 3));

    // (firstId, lastId, playheadId): SharedValue ids, -1 for the static value.
    JS_SetPropertyStr(ctx, proto, "setViewIds",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisKeyBandElement(c, thisVal);
            if (elem && argc >= 3) {
                elem->SetViewIds(static_cast<int64_t>(NumberOr(c, argv[0], -1.0)),
                                 static_cast<int64_t>(NumberOr(c, argv[1], -1.0)),
                                 static_cast<int64_t>(NumberOr(c, argv[2], -1.0)));
            }
            return JS_DupValue(c, thisVal);
        }, "setViewIds", 3));

    // (rowHeight, scrollY, padX) in logical px.
    JS_SetPropertyStr(ctx, proto, "setRowLayout",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisKeyBandElement(c, thisVal);
            if (elem && argc >= 2) {
                elem->SetRowHeight(static_cast<float>(NumberOr(c, argv[0], 22.0)));
                elem->SetScrollY(static_cast<float>(NumberOr(c, argv[1], 0.0)));
                if (argc >= 3) elem->SetPadX(static_cast<float>(NumberOr(c, argv[2], 0.0)));
            }
            return JS_DupValue(c, thisVal);
        }, "setRowLayout", 2));

    // (key, selected, group, background, playhead, rowLine, box)
    JS_SetPropertyStr(ctx, proto, "setColors",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisKeyBandElement(c, thisVal);
            if (elem && argc >= 7) {
                KeyBandElement::Colors colors;
                colors.key = ColorBindings::GetColor(c, argv[0]);
                colors.selected = ColorBindings::GetColor(c, argv[1]);
                colors.group = ColorBindings::GetColor(c, argv[2]);
                colors.background = ColorBindings::GetColor(c, argv[3]);
                colors.playhead = ColorBindings::GetColor(c, argv[4]);
                colors.rowLine = ColorBindings::GetColor(c, argv[5]);
                colors.box = ColorBindings::GetColor(c, argv[6]);
                elem->SetColors(colors);
            }
            return JS_DupValue(c, thisVal);
        }, "setColors", 7));

    // (fn(action) | null): one plain-words action a gesture (shared-timeline.md 4).
    JS_SetPropertyStr(ctx, proto, "setOnAction",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisKeyBandElement(c, thisVal);
            if (!elem) return JS_DupValue(c, thisVal);
            if (argc < 1 || !JS_IsFunction(c, argv[0])) {
                elem->SetOnAction(nullptr);
                return JS_DupValue(c, thisVal);
            }
            auto data = std::make_shared<BandCallback>();
            data->ctx = c;
            data->fn = JS_DupValue(c, argv[0]);
            elem->SetOnAction([data](const std::string& json) {
                ::JSValue payload = JS_ParseJSON(data->ctx, json.c_str(), json.size(), "<key band action>");
                ::JSValue result = SafeJSCall(data->ctx, data->fn, JS_UNDEFINED, 1, &payload, "key band action");
                JS_FreeValue(data->ctx, result);
                JS_FreeValue(data->ctx, payload);
            });
            return JS_DupValue(c, thisVal);
        }, "setOnAction", 1));

    // Element-local x of a frame; y of a visible row's centre (-1: hidden).
    JS_SetPropertyStr(ctx, proto, "frameX",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisKeyBandElement(c, thisVal);
            return JS_NewFloat64(c, elem && argc > 0 ? elem->FrameX(static_cast<float>(NumberOr(c, argv[0], 0.0))) : 0.0);
        }, "frameX", 1));

    JS_SetPropertyStr(ctx, proto, "rowCenterY",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisKeyBandElement(c, thisVal);
            if (!elem || argc < 1) return JS_NewFloat64(c, -1.0);
            const char* id = JS_ToCString(c, argv[0]);
            if (!id) return JS_NewFloat64(c, -1.0);
            const double y = elem->RowCenterY(id);
            JS_FreeCString(c, id);
            return JS_NewFloat64(c, y);
        }, "rowCenterY", 1));
}

}  // namespace internal
}  // namespace magerie
