#include "scripting/bindings/CanvasBindings.h"
#include "scripting/bindings/JSBytes.h"
#include "scripting/bindings/TestOnlyBindings.h"
#include "scripting/JSBoundary.h"
#include "canvas/Canvas.h"
#include "canvas/CanvasRegistry.h"
#include "canvas/CanvasRecorder.h"
#include "canvas/DabStreamTap.h"
#include "canvas/DabTileBins.h"
#include "canvas/HistoryStore.h"
#include "canvas/ContentFolder.h"
#include "canvas/TimelapseSegments.h"
#include "scripting/bindings/BindingServices.h"
#include "storage/BlobStore.h"
#include "scripting/bindings/BlobStoreBindings.h"
#include "async/TaskQueue.h"
#include "scripting/HeldCallback.h"
#include "storage/Sha256.h"
#include <string>

namespace magerie {

// The context is still alive here (JSRuntime::DestroyStates), and what this
// state still holds has to go with it (#1092): a prototype's methods are C
// functions that keep the context, and so the whole heap, alive.
CanvasBindingState::~CanvasBindingState() {
    if (!ctx) return;
    JS_FreeValue(ctx, canvasProto);
}

// Helpers

static CanvasRegistry* GetRegistry(JSContext* ctx) {
    const BindingServices* svc = JSRuntime::Services(ctx);
    return svc ? svc->canvases : nullptr;
}

static CanvasBindingState* GetState(JSContext* ctx) {
    return JSRuntime::FindState<CanvasBindingState>(ctx);
}

// Resolve a JS BlobStoreHandle (created by magerie.blobstore.open) to
// its underlying BlobStore*. Returns nullptr if the handle is stale or
// the binding state isn't wired.
static BlobStore* GetStoreFromHandle(JSContext* ctx, ::JSValue handle) {
    auto* state = JSRuntime::FindState<BlobStoreBindingState>(ctx);
    if (!state) return nullptr;
    ::JSValue idVal = JS_GetPropertyStr(ctx, handle, "_storeId");
    if (JS_IsUndefined(idVal) || JS_IsNull(idVal)) {
        JS_FreeValue(ctx, idVal);
        return nullptr;
    }
    double id = 0;
    JS_ToFloat64(ctx, &id, idVal);
    JS_FreeValue(ctx, idVal);
    auto it = state->stores.find(static_cast<uint64_t>(id));
    if (it == state->stores.end()) return nullptr;
    return it->second.get();
}

// The strings of a JS array (anything else in it skipped; not an array: none).
static std::vector<std::string> StringArray(JSContext* ctx, ::JSValue array) {
    std::vector<std::string> out;
    uint32_t n = 0;
    ::JSValue len = JS_GetPropertyStr(ctx, array, "length");
    JS_ToUint32(ctx, &n, len);
    JS_FreeValue(ctx, len);
    for (uint32_t i = 0; i < n; i++) {
        ::JSValue v = JS_GetPropertyUint32(ctx, array, i);
        if (const char* str = JS_IsString(v) ? JS_ToCString(ctx, v) : nullptr) {
            out.emplace_back(str);
            JS_FreeCString(ctx, str);
        }
        JS_FreeValue(ctx, v);
    }
    return out;
}

// Resolve `this._canvasId` against the registry. Returns nullptr if the
// handle is stale (canvas was released) or the registry isn't wired.
static Canvas* GetCanvas(JSContext* ctx, ::JSValue thisVal) {
    auto* reg = GetRegistry(ctx);
    if (!reg) return nullptr;
    ::JSValue idVal = JS_GetPropertyStr(ctx, thisVal, "_canvasId");
    if (JS_IsUndefined(idVal) || JS_IsNull(idVal)) return nullptr;
    const char* idStr = JS_ToCString(ctx, idVal);
    JS_FreeValue(ctx, idVal);
    if (!idStr) return nullptr;
    Canvas* canvas = reg->Get(idStr);
    JS_FreeCString(ctx, idStr);
    return canvas;
}

// The bytes of an ArrayBuffer or a typed-array view, handed to `fn`;
// false when `value` is neither.
template <typename Fn>
static bool WithBytes(JSContext* ctx, ::JSValue value, Fn&& fn) {
    const JSBytes b = ReadJSBytes(ctx, value);
    return b.data && fn(b.data, b.size);
}

// Refresh the handle's cached `width`/`height` props from the live
// canvas. The handle caches these at create() to avoid a C++ round-trip
// on every read; resize made canvas dimensions mutable (#333), so every
// op that can change them (resizeCanvas + undo/redo/seekHistory, since a
// history walk may cross a resize entry) must re-sync the cache or a
// held handle reads stale dimensions.
static void RefreshHandleDims(JSContext* ctx, ::JSValue thisVal, Canvas* canvas) {
    if (!canvas) return;
    JS_SetPropertyStr(ctx, thisVal, "width",
        JS_NewInt32(ctx, static_cast<int32_t>(canvas->Width())));
    JS_SetPropertyStr(ctx, thisVal, "height",
        JS_NewInt32(ctx, static_cast<int32_t>(canvas->Height())));
}

// BlendMode ↔ string. Mirrors the `CanvasBlendMode` TS union and the
// IRenderer-side numeric enum. Default "normal" on unknown strings.
static BlendMode StringToBlendMode(const std::string& s) {
    if (s == "multiply")     return BlendMode::Multiply;
    if (s == "screen")       return BlendMode::Screen;
    if (s == "overlay")      return BlendMode::Overlay;
    if (s == "add")          return BlendMode::Add;
    if (s == "subtract")     return BlendMode::Subtract;
    if (s == "softLight")    return BlendMode::SoftLight;
    if (s == "hardLight")    return BlendMode::HardLight;
    if (s == "colorDodge")   return BlendMode::ColorDodge;
    if (s == "colorBurn")    return BlendMode::ColorBurn;
    if (s == "darken")       return BlendMode::Darken;
    if (s == "lighten")      return BlendMode::Lighten;
    if (s == "difference")   return BlendMode::Difference;
    if (s == "exclusion")    return BlendMode::Exclusion;
    if (s == "hue")          return BlendMode::Hue;
    if (s == "saturation")   return BlendMode::Saturation;
    if (s == "color")        return BlendMode::Color;
    if (s == "luminosity")   return BlendMode::Luminosity;
    if (s == "vividLight")   return BlendMode::VividLight;
    if (s == "linearLight")  return BlendMode::LinearLight;
    if (s == "pinLight")     return BlendMode::PinLight;
    if (s == "linearBurn")   return BlendMode::LinearBurn;
    if (s == "erase")        return BlendMode::Erase;
    if (s == "smudge")       return BlendMode::Smudge;
    if (s == "clone")        return BlendMode::Clone;
    if (s == "heal")         return BlendMode::Heal;
    return BlendMode::Normal;
}

// BrushRenderingMode ↔ int. Mirrors the order in `BrushRenderingMode`
// in `js/src/brush/types.ts`. Default "lightGlaze" = 0 (matches the
// old max-alpha behavior — safe for brush/eraser).
static int RenderingModeStringToInt(const std::string& s) {
    if (s == "uniformGlaze")     return 1;
    if (s == "intenseGlaze")     return 2;
    if (s == "heavyGlaze")       return 3;
    if (s == "uniformBlending")  return 4;
    if (s == "intenseBlending")  return 5;
    return 0;  // lightGlaze default
}

// Grain coord mode: "moving" = UV follows each dab, "texturized" =
// UV pinned to canvas coordinates (paper texture). Default is
// "texturized" — matches the JS BrushSettings default and the
// renderer-side convention for the watercolor pipeline.
static int GrainModeStringToInt(const std::string& s) {
    if (s == "moving") return 0;
    return 1;  // texturized
}

static const char* BlendModeToString(BlendMode m) {
    switch (m) {
        case BlendMode::Multiply:    return "multiply";
        case BlendMode::Screen:      return "screen";
        case BlendMode::Overlay:     return "overlay";
        case BlendMode::Add:         return "add";
        case BlendMode::Subtract:    return "subtract";
        case BlendMode::SoftLight:   return "softLight";
        case BlendMode::HardLight:   return "hardLight";
        case BlendMode::ColorDodge:  return "colorDodge";
        case BlendMode::ColorBurn:   return "colorBurn";
        case BlendMode::Darken:      return "darken";
        case BlendMode::Lighten:     return "lighten";
        case BlendMode::Difference:  return "difference";
        case BlendMode::Exclusion:   return "exclusion";
        case BlendMode::Hue:         return "hue";
        case BlendMode::Saturation:  return "saturation";
        case BlendMode::Color:       return "color";
        case BlendMode::Luminosity:  return "luminosity";
        case BlendMode::VividLight:  return "vividLight";
        case BlendMode::LinearLight: return "linearLight";
        case BlendMode::PinLight:    return "pinLight";
        case BlendMode::LinearBurn:  return "linearBurn";
        case BlendMode::Erase:       return "erase";
        case BlendMode::Smudge:      return "smudge";
        case BlendMode::Clone:       return "clone";
        case BlendMode::Heal:        return "heal";
        default:                     return "normal";
    }
}

// Read an optional string property. Returns true and writes `out` if
// present and a string; otherwise leaves `out` unchanged and returns
// false.
static bool ReadStringProp(JSContext* ctx, ::JSValue obj, const char* key, std::string& out) {
    ::JSValue v = JS_GetPropertyStr(ctx, obj, key);
    if (JS_IsString(v)) {
        const char* s = JS_ToCString(ctx, v);
        if (s) {
            out = s;
            JS_FreeCString(ctx, s);
            JS_FreeValue(ctx, v);
            return true;
        }
    }
    JS_FreeValue(ctx, v);
    return false;
}

static bool ReadBoolProp(JSContext* ctx, ::JSValue obj, const char* key, bool& out) {
    ::JSValue v = JS_GetPropertyStr(ctx, obj, key);
    if (JS_IsBool(v)) { out = JS_ToBool(ctx, v); JS_FreeValue(ctx, v); return true; }
    JS_FreeValue(ctx, v);
    return false;
}

static bool ReadNumberProp(JSContext* ctx, ::JSValue obj, const char* key, double& out) {
    ::JSValue v = JS_GetPropertyStr(ctx, obj, key);
    if (JS_IsNumber(v)) { JS_ToFloat64(ctx, &out, v); JS_FreeValue(ctx, v); return true; }
    JS_FreeValue(ctx, v);
    return false;
}

// Convert a JS object (CanvasStrokeOpts) into StrokeOpts. Caller is
// expected to provide all required fields; we overlay reasonable
// defaults on any missing field so partial test payloads still work.
static StrokeOpts JSToStrokeOpts(JSContext* ctx, ::JSValue obj) {
    StrokeOpts opts;
    if (!JS_IsObject(obj)) return opts;

    ReadStringProp(ctx, obj, "brushShapeTextureId", opts.brushShapeTextureId);

    double n;
    if (ReadNumberProp(ctx, obj, "size", n))     opts.size     = static_cast<float>(n);
    if (ReadNumberProp(ctx, obj, "opacity", n))  opts.opacity  = static_cast<float>(n);
    if (ReadNumberProp(ctx, obj, "flow", n))     opts.flow     = static_cast<float>(n);
    if (ReadNumberProp(ctx, obj, "spacing", n))  opts.spacing  = static_cast<float>(n);
    if (ReadNumberProp(ctx, obj, "hardness", n)) opts.hardness = static_cast<float>(n);

    std::string bm;
    if (ReadStringProp(ctx, obj, "blendMode", bm)) opts.blendMode = StringToBlendMode(bm);

    // Clone stamp source offset (canvas pixels). Only meaningful for Clone mode.
    if (ReadNumberProp(ctx, obj, "cloneOffsetX", n)) opts.cloneOffsetX = static_cast<float>(n);
    if (ReadNumberProp(ctx, obj, "cloneOffsetY", n)) opts.cloneOffsetY = static_cast<float>(n);
    bool healSeamlessBool = false;
    if (ReadBoolProp(ctx, obj, "healSeamless", healSeamlessBool)) opts.healSeamless = healSeamlessBool;

    std::string rm;
    if (ReadStringProp(ctx, obj, "renderingMode", rm)) opts.renderingMode = RenderingModeStringToInt(rm);

    // Shape squash + mirror (textured-stamp path only).
    if (ReadNumberProp(ctx, obj, "roundness", n)) opts.roundness = static_cast<float>(n);
    bool flipBool;
    if (ReadBoolProp(ctx, obj, "flipX", flipBool)) opts.flipX = flipBool;
    if (ReadBoolProp(ctx, obj, "flipY", flipBool)) opts.flipY = flipBool;

    // The Pixel brush's tip: "round" | "square"; absent = antialiased.
    std::string pixelShape;
    if (ReadStringProp(ctx, obj, "pixelShape", pixelShape)) {
        opts.aliasedShape = pixelShape == "square" ? 2 : pixelShape == "round" ? 1 : 0;
    }

    // Color is a nested object: { r, g, b, a }.
    ::JSValue color = JS_GetPropertyStr(ctx, obj, "color");
    if (JS_IsObject(color)) {
        double v;
        if (ReadNumberProp(ctx, color, "r", v)) opts.r = static_cast<float>(v);
        if (ReadNumberProp(ctx, color, "g", v)) opts.g = static_cast<float>(v);
        if (ReadNumberProp(ctx, color, "b", v)) opts.b = static_cast<float>(v);
        if (ReadNumberProp(ctx, color, "a", v)) opts.a = static_cast<float>(v);
    }
    JS_FreeValue(ctx, color);

    // Grain — optional. Fields default to "no grain" if absent.
    ReadStringProp(ctx, obj, "grainTextureId", opts.grainTextureId);
    std::string gm;
    if (ReadStringProp(ctx, obj, "grainMode", gm))  opts.grainMode  = GrainModeStringToInt(gm);
    if (ReadNumberProp(ctx, obj, "grainDepth", n))  opts.grainDepth = static_cast<float>(n);
    if (ReadNumberProp(ctx, obj, "grainScale", n))  opts.grainScale = static_cast<float>(n);
    if (ReadNumberProp(ctx, obj, "grainSeed", n)) {
        opts.hasGrainSeed = true;
        opts.grainSeed    = static_cast<uint32_t>(static_cast<int64_t>(n));
    }
    if (ReadNumberProp(ctx, obj, "grade", n))       opts.grade      = static_cast<float>(n);

    // Intra-stroke buildup (#552). 0 (absent) = classic flat Glaze.
    if (ReadNumberProp(ctx, obj, "buildup", n))     opts.buildup    = static_cast<float>(n);

    // Grain application (#552 rework): "multiply" (default, soft alpha
    // modulation) or "height" (dry-media stencil: opaque paint through a
    // pressure-cut grain height field).
    std::string ga;
    if (ReadStringProp(ctx, obj, "grainApply", ga)) opts.grainApply = (ga == "height") ? 1 : 0;

    // Grain-detail mip bias (#552): 0..1 -> 0..-2 mips of grain sharpening
    // (0.5 = the tuned default).
    if (ReadNumberProp(ctx, obj, "grainDetail", n)) opts.grainDetail = static_cast<float>(n);

    // Pressure-crush floor (#552): hard press slides effective grain depth
    // from grainDepth toward this, so max pressure reaches solid. Absent =
    // -1 = follow grainDepth (no crush).
    if (ReadNumberProp(ctx, obj, "grainDepthMin", n)) opts.grainDepthMin = static_cast<float>(n);

    // Moving grain: 0 = canvas-pinned, 1 = dab-pinned.
    if (ReadNumberProp(ctx, obj, "grainMovement", n)) opts.grainMovement = static_cast<float>(n);

    // Alpha lock.
    bool b;
    if (ReadBoolProp(ctx, obj, "alphaLock", b)) opts.alphaLock = b;

    // Wet Mix. Dilution / charge / wetness jitter are JS-side per-dab maths
    // (StrokeCoordinator + resolveWetMix) and arrive on dab(); only the two
    // wet-path switches live at stroke level. wetBlur is the commit-time
    // wash blur.
    if (ReadNumberProp(ctx, obj, "pull", n))       opts.pull       = static_cast<float>(n);
    if (ReadNumberProp(ctx, obj, "wetMixBlur", n)) opts.wetMixBlur = static_cast<float>(n);
    if (ReadNumberProp(ctx, obj, "wetBlur", n))    opts.wetBlur    = static_cast<float>(n);

    // Edge effects.
    if (ReadNumberProp(ctx, obj, "wetEdges", n))     opts.wetEdges     = static_cast<float>(n);
    if (ReadNumberProp(ctx, obj, "burntEdges", n))   opts.burntEdges   = static_cast<float>(n);
    std::string beb;
    if (ReadStringProp(ctx, obj, "burntEdgesBlendMode", beb)) {
        if      (beb == "multiply")   opts.burntEdgesBlendMode = 0;
        else if (beb == "colorBurn")  opts.burntEdgesBlendMode = 1;
        else if (beb == "linearBurn") opts.burntEdgesBlendMode = 2;
    }

    return opts;
}

// StrokeResult → JS object matching the `CanvasStrokeResult` interface
// in `magerie.d.ts`.
static ::JSValue StrokeResultToJS(JSContext* ctx, const StrokeResult& r) {
    ::JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "layerId",
        JS_NewString(ctx, r.layerId.c_str()));
    JS_SetPropertyStr(ctx, obj, "preStrokeTextureId",
        JS_NewString(ctx, r.preStrokeTextureId.c_str()));
    JS_SetPropertyStr(ctx, obj, "postStrokeTextureId",
        JS_NewString(ctx, r.postStrokeTextureId.c_str()));

    ::JSValue bounds = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, bounds, "x", JS_NewInt32(ctx, r.boundsX));
    JS_SetPropertyStr(ctx, bounds, "y", JS_NewInt32(ctx, r.boundsY));
    JS_SetPropertyStr(ctx, bounds, "w", JS_NewInt32(ctx, r.boundsW));
    JS_SetPropertyStr(ctx, bounds, "h", JS_NewInt32(ctx, r.boundsH));
    JS_SetPropertyStr(ctx, obj, "bounds", bounds);
    return obj;
}

// Convert a JS object (Partial<CanvasLayerProps>) into LayerProps,
// overlaying defaults on missing fields.
static LayerProps JSToLayerProps(JSContext* ctx, ::JSValue obj) {
    LayerProps props;
    if (!JS_IsObject(obj)) return props;
    ReadStringProp(ctx, obj, "name", props.name);
    ReadBoolProp(ctx, obj, "visible", props.visible);
    double op = 1.0;
    if (ReadNumberProp(ctx, obj, "opacity", op)) props.opacity = static_cast<float>(op);
    std::string bm;
    if (ReadStringProp(ctx, obj, "blendMode", bm)) props.blendMode = StringToBlendMode(bm);
    ReadBoolProp(ctx, obj, "locked", props.locked);
    ReadBoolProp(ctx, obj, "alphaLock", props.alphaLock);
    ReadBoolProp(ctx, obj, "clippingMask", props.clippingMask);
    ReadBoolProp(ctx, obj, "guide", props.guide);
    std::string filter;
    if (ReadStringProp(ctx, obj, "filterNodeId", filter)) props.filterNodeId = filter;
    return props;
}

static ::JSValue LayerPropsToJS(JSContext* ctx, const LayerProps& p) {
    ::JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "name",         JS_NewString(ctx, p.name.c_str()));
    JS_SetPropertyStr(ctx, obj, "visible",      JS_NewBool(ctx, p.visible));
    JS_SetPropertyStr(ctx, obj, "opacity",      JS_NewFloat64(ctx, p.opacity));
    JS_SetPropertyStr(ctx, obj, "blendMode",    JS_NewString(ctx, BlendModeToString(p.blendMode)));
    JS_SetPropertyStr(ctx, obj, "locked",       JS_NewBool(ctx, p.locked));
    JS_SetPropertyStr(ctx, obj, "alphaLock",    JS_NewBool(ctx, p.alphaLock));
    JS_SetPropertyStr(ctx, obj, "clippingMask", JS_NewBool(ctx, p.clippingMask));
    JS_SetPropertyStr(ctx, obj, "guide",        JS_NewBool(ctx, p.guide));
    if (p.filterNodeId) {
        JS_SetPropertyStr(ctx, obj, "filterNodeId", JS_NewString(ctx, p.filterNodeId->c_str()));
    }
    return obj;
}

// Build a JS handle object for a given canvas id. Pulls in the
// per-canvas methods via the shared prototype.
static ::JSValue CreateCanvasHandle(JSContext* ctx, const Canvas& canvas) {
    auto* state = GetState(ctx);
    if (!state) return JS_NULL;

    ::JSValue obj = JS_NewObject(ctx);
    if (!JS_IsUndefined(state->canvasProto)) {
        JS_SetPrototype(ctx, obj, state->canvasProto);
    }
    JS_SetPropertyStr(ctx, obj, "_canvasId", JS_NewString(ctx, canvas.Id().c_str()));
    // Static fields exposed as data properties; readers don't need a
    // C++ round-trip just to read width/height.
    JS_SetPropertyStr(ctx, obj, "id",     JS_NewString(ctx, canvas.Id().c_str()));
    JS_SetPropertyStr(ctx, obj, "width",  JS_NewInt32(ctx, static_cast<int32_t>(canvas.Width())));
    JS_SetPropertyStr(ctx, obj, "height", JS_NewInt32(ctx, static_cast<int32_t>(canvas.Height())));
    return obj;
}

// Registration

void CanvasBindings::Register(JSRuntime& runtime, JSValue& magerie) {
    JSContext* ctx = runtime.GetContext();
    auto* state = GetState(ctx);
    if (!state) return;

    auto canvasNS = runtime.NewObject();

    // Shared per-handle prototype.
    state->ctx = ctx;
    state->canvasProto = JS_NewObject(ctx);

    // Layer ops

    JS_SetPropertyStr(ctx, state->canvasProto, "addLayer",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (!canvas) return JS_NewString(c, "");
            LayerProps props;
            if (argc >= 1 && JS_IsObject(argv[0])) props = JSToLayerProps(c, argv[0]);
            LayerId id = canvas->AddLayer(props);
            return JS_NewString(c, id.c_str());
        }, "addLayer", 1));

    JS_SetPropertyStr(ctx, state->canvasProto, "removeLayer",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (!canvas || argc < 1) return JS_NewBool(c, false);
            const char* id = JS_ToCString(c, argv[0]);
            if (!id) return JS_NewBool(c, false);
            bool ok = canvas->RemoveLayer(id);
            JS_FreeCString(c, id);
            return JS_NewBool(c, ok);
        }, "removeLayer", 1));

    JS_SetPropertyStr(ctx, state->canvasProto, "moveLayer",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (!canvas || argc < 2) return JS_NewBool(c, false);
            const char* id = JS_ToCString(c, argv[0]);
            if (!id) return JS_NewBool(c, false);
            int32_t toIndex = 0;
            JS_ToInt32(c, &toIndex, argv[1]);
            bool ok = canvas->MoveLayer(id, static_cast<size_t>(toIndex));
            JS_FreeCString(c, id);
            return JS_NewBool(c, ok);
        }, "moveLayer", 2));

    JS_SetPropertyStr(ctx, state->canvasProto, "listLayers",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            ::JSValue arr = JS_NewArray(c);
            if (!canvas) return arr;
            auto layers = canvas->ListLayers();
            for (size_t i = 0; i < layers.size(); i++) {
                JS_SetPropertyUint32(c, arr, static_cast<uint32_t>(i),
                    JS_NewString(c, layers[i].c_str()));
            }
            return arr;
        }, "listLayers", 0));

    JS_SetPropertyStr(ctx, state->canvasProto, "getLayerProps",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (!canvas || argc < 1) return JS_NULL;
            const char* id = JS_ToCString(c, argv[0]);
            if (!id) return JS_NULL;
            auto props = canvas->GetLayerProps(id);
            JS_FreeCString(c, id);
            if (!props) return JS_NULL;
            return LayerPropsToJS(c, *props);
        }, "getLayerProps", 1));

    JS_SetPropertyStr(ctx, state->canvasProto, "setLayerProps",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (!canvas || argc < 2 || !JS_IsObject(argv[1])) return JS_NewBool(c, false);
            const char* id = JS_ToCString(c, argv[0]);
            if (!id) return JS_NewBool(c, false);
            // Read current and overlay partial — matches the JS-side
            // `setLayerProps(layerId, Partial<CanvasLayerProps>)` shape.
            auto current = canvas->GetLayerProps(id);
            LayerProps merged = current ? *current : LayerProps{};
            std::string s;
            if (ReadStringProp(c, argv[1], "name", s)) merged.name = s;
            bool b;
            if (ReadBoolProp(c, argv[1], "visible", b))      merged.visible = b;
            if (ReadBoolProp(c, argv[1], "locked", b))       merged.locked = b;
            if (ReadBoolProp(c, argv[1], "alphaLock", b))    merged.alphaLock = b;
            if (ReadBoolProp(c, argv[1], "clippingMask", b)) merged.clippingMask = b;
            if (ReadBoolProp(c, argv[1], "guide", b))        merged.guide = b;
            double n;
            if (ReadNumberProp(c, argv[1], "opacity", n))    merged.opacity = static_cast<float>(n);
            std::string bm;
            if (ReadStringProp(c, argv[1], "blendMode", bm)) merged.blendMode = StringToBlendMode(bm);
            std::string fid;
            if (ReadStringProp(c, argv[1], "filterNodeId", fid)) merged.filterNodeId = fid;

            bool ok = canvas->SetLayerProps(id, merged);
            JS_FreeCString(c, id);
            return JS_NewBool(c, ok);
        }, "setLayerProps", 2));

    JS_SetPropertyStr(ctx, state->canvasProto, "activeLayer",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            return JS_NewString(c, canvas ? canvas->ActiveLayer().c_str() : "");
        }, "activeLayer", 0));

    JS_SetPropertyStr(ctx, state->canvasProto, "setActiveLayer",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (!canvas || argc < 1) return JS_UNDEFINED;
            const char* id = JS_ToCString(c, argv[0]);
            if (!id) return JS_UNDEFINED;
            canvas->SetActiveLayer(id);
            JS_FreeCString(c, id);
            return JS_UNDEFINED;
        }, "setActiveLayer", 1));

    // GPU handles

    JS_SetPropertyStr(ctx, state->canvasProto, "layerTextureId",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (!canvas || argc < 1) return JS_NewString(c, "");
            const char* id = JS_ToCString(c, argv[0]);
            if (!id) return JS_NewString(c, "");
            std::string tex = canvas->LayerTextureId(id);
            JS_FreeCString(c, id);
            return JS_NewString(c, tex.c_str());
        }, "layerTextureId", 1));

    JS_SetPropertyStr(ctx, state->canvasProto, "compositeTextureId",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            return JS_NewString(c, canvas ? canvas->CompositeTextureId().c_str() : "");
        }, "compositeTextureId", 0));

    // The node's output, live (guide layers left out), and the revision a
    // watcher compares once a frame (Canvas::OutputTextureId, LiveRevision).
    JS_SetPropertyStr(ctx, state->canvasProto, "outputTextureId",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            return JS_NewString(c, canvas ? canvas->OutputTextureId().c_str() : "");
        }, "outputTextureId", 0));
    JS_SetPropertyStr(ctx, state->canvasProto, "liveRevision",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            return JS_NewFloat64(c, canvas ? static_cast<double>(canvas->LiveRevision()) : 0.0);
        }, "liveRevision", 0));

    // Per-layer display-override (#388, live filter Option B). Blend `texId`
    // for `layerId` in place of the raw layer texture in the native composite;
    // "" clears the override. Borrowed id — JS owns the texture's lifetime.
    JS_SetPropertyStr(ctx, state->canvasProto, "setLayerDisplayTexture",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (!canvas || argc < 2) return JS_UNDEFINED;
            const char* layerId = JS_ToCString(c, argv[0]);
            const char* texId = JS_ToCString(c, argv[1]);
            if (layerId && texId) canvas->SetLayerDisplayTexture(layerId, texId);
            if (layerId) JS_FreeCString(c, layerId);
            if (texId) JS_FreeCString(c, texId);
            return JS_UNDEFINED;
        }, "setLayerDisplayTexture", 2));

    // A layer filter's output (#766): the composite shows it in place of the
    // raw layer from then on. Retained by the canvas; "" clears it.
    JS_SetPropertyStr(ctx, state->canvasProto, "setLayerFilterTexture",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (!canvas || argc < 2) return JS_UNDEFINED;
            const char* layerId = JS_ToCString(c, argv[0]);
            const char* texId = JS_ToCString(c, argv[1]);
            const bool filterChanged = argc >= 3 && JS_ToBool(c, argv[2]) == 1;
            if (layerId && texId) canvas->SetLayerFilterTexture(layerId, texId, filterChanged);
            if (layerId) JS_FreeCString(c, layerId);
            if (texId) JS_FreeCString(c, texId);
            return JS_UNDEFINED;
        }, "setLayerFilterTexture", 3));

    // Whether a layer's filter output is behind its pixels (#766).
    JS_SetPropertyStr(ctx, state->canvasProto, "layerFilterBehind",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (!canvas || argc < 1) return JS_FALSE;
            const char* layerId = JS_ToCString(c, argv[0]);
            if (!layerId) return JS_FALSE;
            const bool behind = canvas->IsLayerFilterBehind(layerId);
            JS_FreeCString(c, layerId);
            return JS_NewBool(c, behind);
        }, "layerFilterBehind", 1));

    // Caller-side hint for the cached multi-layer composite (#217). JS
    // code that mutates a layer texture out-of-band (e.g. direct
    // `gpu.blitTexture` against `layerTextureId(...)`) must call this so
    // the next `compositeTextureId()` rebuilds. Canvas methods like
    // `addLayer`, `setLayerProps`, `commitStroke`, etc. mark dirty
    // themselves; only raw GPU writes need this.
    JS_SetPropertyStr(ctx, state->canvasProto, "markCompositeDirty",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (canvas) canvas->MarkCompositeDirty();
            return JS_UNDEFINED;
        }, "markCompositeDirty", 0));

    // Painting (N2a: round brush dispatch through native Canvas)

    JS_SetPropertyStr(ctx, state->canvasProto, "beginStroke",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (!canvas || argc < 2) return JS_NewBool(c, false);
            const char* layerId = JS_ToCString(c, argv[0]);
            if (!layerId) return JS_NewBool(c, false);
            StrokeOpts opts = JSToStrokeOpts(c, argv[1]);
            bool ok = canvas->BeginStroke(layerId, opts);
            JS_FreeCString(c, layerId);
            return JS_NewBool(c, ok);
        }, "beginStroke", 2));

    // dab(x, y, radius, opacity, rotation, final, wetPull, wetDeposit, wetBlurRadius, roundness): void
    //
    // All values are RESOLVED — JS-side StrokeCoordinator folds
    // pressure dynamics, jitter, scatter, falloff, flow into radius
    // and opacity before calling. `rotation` is optional (defaults
    // 0). Mirrors the `BrushEngine.stampDabDirect` contract.
    // `final` (optional, default true): false marks a catch-up growth
    // re-stamp — the dab will fire again — so the stroke's buildup
    // deposit (#552) is withheld until the last fire.
    // The three wet terms (optional) only matter on the wet path (a stroke
    // with pull or wetMixBlur > 0): drag strength, fresh-paint fraction
    // (dilution x charge), soften radius in px. Omitted = the stroke-level
    // pull, full deposit, blur derived from the stroke's wetMixBlur.
    // `roundness` (optional, default 1) multiplies the stroke's: the tilt oval.
    JS_SetPropertyStr(ctx, state->canvasProto, "dab",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (!canvas || argc < 4) return JS_UNDEFINED;
            double x, y, radius, opacity, rotation = 0.0;
            JS_ToFloat64(c, &x, argv[0]);
            JS_ToFloat64(c, &y, argv[1]);
            JS_ToFloat64(c, &radius, argv[2]);
            JS_ToFloat64(c, &opacity, argv[3]);
            if (argc >= 5 && JS_IsNumber(argv[4])) {
                JS_ToFloat64(c, &rotation, argv[4]);
            }
            bool finalFire = true;
            if (argc >= 6 && JS_IsBool(argv[5])) {
                finalFire = JS_ToBool(c, argv[5]);
            }
            DabOpts dab;
            dab.worldX    = static_cast<float>(x);
            dab.worldY    = static_cast<float>(y);
            dab.radius    = static_cast<float>(radius);
            dab.opacity   = static_cast<float>(opacity);
            dab.rotation  = static_cast<float>(rotation);
            dab.finalFire = finalFire;
            double wv;
            if (argc >= 7 && JS_IsNumber(argv[6]) && JS_ToFloat64(c, &wv, argv[6]) == 0) {
                dab.wetPull = static_cast<float>(wv);
            }
            if (argc >= 8 && JS_IsNumber(argv[7]) && JS_ToFloat64(c, &wv, argv[7]) == 0) {
                dab.wetDeposit = static_cast<float>(wv);
            }
            if (argc >= 9 && JS_IsNumber(argv[8]) && JS_ToFloat64(c, &wv, argv[8]) == 0) {
                dab.wetBlurRadius = static_cast<float>(wv);
            }
            if (argc >= 10 && JS_IsNumber(argv[9]) && JS_ToFloat64(c, &wv, argv[9]) == 0) {
                dab.roundness = static_cast<float>(wv);
            }
            canvas->Dab(dab);
            return JS_UNDEFINED;
        }, "dab", 10));

    JS_SetPropertyStr(ctx, state->canvasProto, "commitStroke",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (!canvas || !canvas->IsStrokeInProgress()) return JS_NULL;
            StrokeResult result = canvas->CommitStroke();
            // Treat empty layerId as "no commit happened" (e.g. layer
            // was removed mid-stroke).
            if (result.layerId.empty()) return JS_NULL;
            return StrokeResultToJS(c, result);
        }, "commitStroke", 0));

    JS_SetPropertyStr(ctx, state->canvasProto, "cancelStroke",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (canvas) canvas->CancelStroke();
            return JS_UNDEFINED;
        }, "cancelStroke", 0));

    JS_SetPropertyStr(ctx, state->canvasProto, "clearStrokeLayer",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (canvas) canvas->ClearStrokeLayer();
            return JS_UNDEFINED;
        }, "clearStrokeLayer", 0));

    // A projected stroke (painting on a model): CanvasProjectedStrokeBindings.cpp
    RegisterProjectedStroke(ctx, state->canvasProto);

    JS_SetPropertyStr(ctx, state->canvasProto, "beginDabBatch",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (canvas) canvas->BeginDabBatch();
            return JS_UNDEFINED;
        }, "beginDabBatch", 0));

    JS_SetPropertyStr(ctx, state->canvasProto, "endDabBatch",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (canvas) canvas->EndDabBatch();
            return JS_UNDEFINED;
        }, "endDabBatch", 0));

    // renderDabs(layerId, dabsFloat32, opts, floatsPerDab = 5): boolean
    //
    // Offscreen batch render — see Canvas::RenderDabs header. `dabsFloat32`
    // is a Float32Array packed as `floatsPerDab` floats per dab: 5 =
    //   [x, y, radius, opacity, rotation], 8 adds the wet terms
    //   [..., wetPull, wetDeposit, wetBlurRadius] (see dab()), 9 the
    //   roundness after them.
    // One FFI bounce, one batched stamp dispatch on the renderer side,
    // one composite. Caller seeds the layer before invocation.
    JS_SetPropertyStr(ctx, state->canvasProto, "renderDabs",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (!canvas || argc < 3) return JS_NewBool(c, false);

            const char* layerId = JS_ToCString(c, argv[0]);
            if (!layerId) return JS_NewBool(c, false);

            size_t stride = 5;
            if (argc >= 4 && JS_IsNumber(argv[3])) {
                int32_t s = 5;
                if (JS_ToInt32(c, &s, argv[3]) == 0 && (s == 8 || s == 9)) stride = static_cast<size_t>(s);
            }
            auto unpack = [&](DabOpts& d, size_t k, double v) {
                switch (k) {
                    case 0: d.worldX = static_cast<float>(v); break;
                    case 1: d.worldY = static_cast<float>(v); break;
                    case 2: d.radius = static_cast<float>(v); break;
                    case 3: d.opacity = static_cast<float>(v); break;
                    case 4: d.rotation = static_cast<float>(v); break;
                    case 5: d.wetPull = static_cast<float>(v); break;
                    case 6: d.wetDeposit = static_cast<float>(v); break;
                    case 7: d.wetBlurRadius = static_cast<float>(v); break;
                    case 8: d.roundness = static_cast<float>(v); break;
                    default: break;
                }
            };

            // Pull the dab buffer. Accepts a Float32Array (preferred —
            // zero-copy) or a plain Array (per-element fallback).
            const JSBytes buf = ReadJSBytes(c, argv[1]);
            std::vector<DabOpts> dabs;
            if (buf.ok) {
                if (buf.data && buf.typedArrayType >= 0 && buf.bytesPerElement == sizeof(float)) {
                    const float* fdata = reinterpret_cast<const float*>(buf.data);
                    const size_t floatCount = buf.size / sizeof(float);
                    const size_t dabCount   = floatCount / stride;
                    dabs.reserve(dabCount);
                    for (size_t i = 0; i < dabCount; i++) {
                        DabOpts d;
                        for (size_t k = 0; k < stride; k++) unpack(d, k, fdata[i * stride + k]);
                        dabs.push_back(d);
                    }
                }
            } else {
                // Plain Array fallback — slower but lets tests pass
                // unpacked arrays.
                ::JSValue lenVal = JS_GetPropertyStr(c, argv[1], "length");
                int32_t len = 0;
                if (JS_ToInt32(c, &len, lenVal) == 0 && len >= 0) {
                    const size_t dabCount = static_cast<size_t>(len) / stride;
                    dabs.reserve(dabCount);
                    for (size_t i = 0; i < dabCount; i++) {
                        DabOpts d;
                        for (size_t k = 0; k < stride; k++) {
                            double v = 0.0;
                            ::JSValue ev = JS_GetPropertyUint32(c, argv[1], static_cast<uint32_t>(i * stride + k));
                            JS_ToFloat64(c, &v, ev);
                            JS_FreeValue(c, ev);
                            unpack(d, k, v);
                        }
                        dabs.push_back(d);
                    }
                }
                JS_FreeValue(c, lenVal);
            }

            StrokeOpts opts = JSToStrokeOpts(c, argv[2]);
            bool ok = canvas->RenderDabs(layerId, dabs, opts);
            JS_FreeCString(c, layerId);
            return JS_NewBool(c, ok);
        }, "renderDabs", 3));

    JS_SetPropertyStr(ctx, state->canvasProto, "isStrokeInProgress",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            return JS_NewBool(c, canvas && canvas->IsStrokeInProgress());
        }, "isStrokeInProgress", 0));

    // History (N4)

    JS_SetPropertyStr(ctx, state->canvasProto, "undo",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            bool ok = canvas && canvas->Undo();
            if (ok) RefreshHandleDims(c, thisVal, canvas);  // may cross a resize entry
            return JS_NewBool(c, ok);
        }, "undo", 0));

    JS_SetPropertyStr(ctx, state->canvasProto, "redo",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            bool ok = canvas && canvas->Redo();
            if (ok) RefreshHandleDims(c, thisVal, canvas);  // may cross a resize entry
            return JS_NewBool(c, ok);
        }, "redo", 0));

    // resizeCanvas(newWidth, newHeight, layerTexturePairs): boolean
    //
    // Replace the canvas dimensions + every layer's pixels in one
    // undoable step (#333). `layerTexturePairs` is a FLAT string array
    // [layerId0, texId0, layerId1, texId1, ...]; each texId is a
    // caller-produced texture sized newWidth×newHeight (resample for
    // resize, anchored copy for crop, rotation for rotate). The canvas
    // retains each texture (caller keeps + releases its own ref). Pushes
    // a compound resize history entry so undo() restores size + pixels.
    JS_SetPropertyStr(ctx, state->canvasProto, "resizeCanvas",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (!canvas || argc < 3) return JS_NewBool(c, false);
            int32_t newW = 0, newH = 0;
            JS_ToInt32(c, &newW, argv[0]);
            JS_ToInt32(c, &newH, argv[1]);

            std::vector<std::pair<std::string, std::string>> replacements;
            ::JSValue lenVal = JS_GetPropertyStr(c, argv[2], "length");
            int32_t len = 0;
            JS_ToInt32(c, &len, lenVal);
            JS_FreeValue(c, lenVal);
            for (int32_t i = 0; i + 1 < len; i += 2) {
                ::JSValue lv = JS_GetPropertyUint32(c, argv[2], static_cast<uint32_t>(i));
                ::JSValue tv = JS_GetPropertyUint32(c, argv[2], static_cast<uint32_t>(i + 1));
                const char* layerId = JS_ToCString(c, lv);
                const char* texId   = JS_ToCString(c, tv);
                if (layerId && texId) {
                    replacements.emplace_back(layerId, texId);
                }
                if (layerId) JS_FreeCString(c, layerId);
                if (texId)   JS_FreeCString(c, texId);
                JS_FreeValue(c, lv);
                JS_FreeValue(c, tv);
            }

            bool ok = canvas->ResizeCanvas(
                static_cast<uint32_t>(newW < 0 ? 0 : newW),
                static_cast<uint32_t>(newH < 0 ? 0 : newH),
                replacements);
            if (ok) RefreshHandleDims(c, thisVal, canvas);
            return JS_NewBool(c, ok);
        }, "resizeCanvas", 3));

    JS_SetPropertyStr(ctx, state->canvasProto, "historyCursor",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            return JS_NewInt32(c, canvas ? static_cast<int32_t>(canvas->HistoryCursor()) : 0);
        }, "historyCursor", 0));

    JS_SetPropertyStr(ctx, state->canvasProto, "historySize",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            return JS_NewInt32(c, canvas ? static_cast<int32_t>(canvas->HistorySize()) : 0);
        }, "historySize", 0));

    JS_SetPropertyStr(ctx, state->canvasProto, "historyByteSize",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            return JS_NewFloat64(c, canvas ? static_cast<double>(canvas->HistoryByteSize()) : 0);
        }, "historyByteSize", 0));

    // Entry identity (#766): serials are below 2^53, so a JS number holds them.
    JS_SetPropertyStr(ctx, state->canvasProto, "historyTopSerial",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            return JS_NewFloat64(c, canvas ? static_cast<double>(canvas->HistoryTopSerial()) : 0);
        }, "historyTopSerial", 0));

    JS_SetPropertyStr(ctx, state->canvasProto, "discardHistoryThrough",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (!canvas || argc < 1) return JS_NewInt32(c, 0);
            double serial = 0;
            if (JS_ToFloat64(c, &serial, argv[0]) != 0 || !(serial >= 1)) return JS_NewInt32(c, 0);
            return JS_NewInt32(c, static_cast<int32_t>(canvas->DiscardHistoryThrough(static_cast<uint64_t>(serial))));
        }, "discardHistoryThrough", 1));

    JS_SetPropertyStr(ctx, state->canvasProto, "historyDroppedForMemory",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            return JS_NewInt32(c, canvas ? static_cast<int32_t>(canvas->HistoryDroppedForMemory()) : 0);
        }, "historyDroppedForMemory", 0));

    JS_SetPropertyStr(ctx, state->canvasProto, "clearHistory",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (canvas) canvas->ClearHistory();
            return JS_UNDEFINED;
        }, "clearHistory", 0));

    JS_SetPropertyStr(ctx, state->canvasProto, "seekHistory",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (!canvas || argc < 1) return JS_NewBool(c, false);
            int32_t target = 0;
            if (JS_ToInt32(c, &target, argv[0]) != 0) return JS_NewBool(c, false);
            if (target < 0) return JS_NewBool(c, false);
            bool ok = canvas->SeekHistory(static_cast<size_t>(target));
            if (ok) RefreshHandleDims(c, thisVal, canvas);  // may cross a resize entry
            return JS_NewBool(c, ok);
        }, "seekHistory", 1));

    // Read-only history-frame reconstruction (#458 Phase 0). Never moves the
    // cursor or canvas dims, so no RefreshHandleDims. Returns "" on failure.
    JS_SetPropertyStr(ctx, state->canvasProto, "renderHistoryFrame",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (!canvas || argc < 1) return JS_NewString(c, "");
            int32_t target = 0;
            if (JS_ToInt32(c, &target, argv[0]) != 0) return JS_NewString(c, "");
            if (target < 0) return JS_NewString(c, "");
            std::string tex = canvas->RenderHistoryFrame(static_cast<size_t>(target));
            return JS_NewString(c, tex.c_str());
        }, "renderHistoryFrame", 1));

    // One-pass history walk (#766 P2-3): renderHistoryFrame for ascending
    // targets in O(depth) total. Read-only like renderHistoryFrame, so no
    // RefreshHandleDims. historyWalkFrame returns "" when the walk cannot
    // serve the target (the caller falls back to renderHistoryFrame).
    JS_SetPropertyStr(ctx, state->canvasProto, "beginHistoryWalk",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            return JS_NewBool(c, canvas && canvas->BeginHistoryWalk());
        }, "beginHistoryWalk", 0));

    JS_SetPropertyStr(ctx, state->canvasProto, "historyWalkFrame",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (!canvas || argc < 1) return JS_NewString(c, "");
            int32_t target = 0;
            if (JS_ToInt32(c, &target, argv[0]) != 0) return JS_NewString(c, "");
            if (target < 0) return JS_NewString(c, "");
            std::string tex = canvas->HistoryWalkFrame(static_cast<size_t>(target));
            return JS_NewString(c, tex.c_str());
        }, "historyWalkFrame", 1));

    JS_SetPropertyStr(ctx, state->canvasProto, "endHistoryWalk",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (canvas) canvas->EndHistoryWalk();
            return JS_UNDEFINED;
        }, "endHistoryWalk", 0));

    // Tests (#766 P2-3): a hash of both history stacks, pixels included.
    SetTestOnlyPropertyStr(ctx, state->canvasProto, "historyFingerprintForTests",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            std::string fp = canvas ? canvas->HistoryFingerprintForTests() : std::string();
            return JS_NewString(c, fp.c_str());
        }, "historyFingerprintForTests", 0));

    SetTestOnlyPropertyStr(ctx, state->canvasProto, "commitStatsForTests",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (!canvas) return JS_NULL;
            const Canvas::CommitStats s = canvas->CommitStatsForTests();
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "x", JS_NewInt32(c, s.x));
            JS_SetPropertyStr(c, obj, "y", JS_NewInt32(c, s.y));
            JS_SetPropertyStr(c, obj, "w", JS_NewInt32(c, s.w));
            JS_SetPropertyStr(c, obj, "h", JS_NewInt32(c, s.h));
            const char* comp = s.composite == Canvas::CommitStats::Composite::Region ? "region"
                             : s.composite == Canvas::CommitStats::Composite::Lazy ? "lazy" : "none";
            JS_SetPropertyStr(c, obj, "composite", JS_NewString(c, comp));
            return obj;
        }, "commitStatsForTests", 0));

    // Tests (#1130): the in-flight stroke buffer as floats, or null.
    SetTestOnlyPropertyStr(ctx, state->canvasProto, "strokeBufferForTests",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            std::vector<float> data;
            int width = 0, height = 0;
            if (!canvas || !canvas->ReadStrokeBufferForTests(data, width, height)) return JS_NULL;
            ::JSValue buffer = JS_NewArrayBufferCopy(c,
                reinterpret_cast<const uint8_t*>(data.data()), data.size() * sizeof(float));
            ::JSValue ctorArgs[3] = { buffer, JS_UNDEFINED, JS_UNDEFINED };
            ::JSValue floats = JS_NewTypedArray(c, 3, ctorArgs, JS_TYPED_ARRAY_FLOAT32);
            JS_FreeValue(c, buffer);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "width", JS_NewInt32(c, width));
            JS_SetPropertyStr(c, obj, "height", JS_NewInt32(c, height));
            JS_SetPropertyStr(c, obj, "data", floats);
            return obj;
        }, "strokeBufferForTests", 0));

    SetTestOnlyPropertyStr(ctx, state->canvasProto, "setFullCommitForTests",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (canvas) canvas->SetFullCommitForTests(argc >= 1 && JS_ToBool(c, argv[0]) != 0);
            return JS_UNDEFINED;
        }, "setFullCommitForTests", 1));

    // Timelapse recording (#458 Phase 2 / #461)

    JS_SetPropertyStr(ctx, state->canvasProto, "startTimelapseRecording",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (canvas) canvas->StartTimelapseRecording();
            return JS_UNDEFINED;
        }, "startTimelapseRecording", 0));

    JS_SetPropertyStr(ctx, state->canvasProto, "stopTimelapseRecording",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (canvas) canvas->StopTimelapseRecording();
            return JS_UNDEFINED;
        }, "stopTimelapseRecording", 0));

    JS_SetPropertyStr(ctx, state->canvasProto, "isTimelapseRecording",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            return JS_NewBool(c, canvas && canvas->IsTimelapseRecording());
        }, "isTimelapseRecording", 0));

    JS_SetPropertyStr(ctx, state->canvasProto, "setTimelapseDabCapture",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (canvas && argc >= 1) canvas->SetTimelapseDabCapture(JS_ToBool(c, argv[0]) == 1);
            return JS_UNDEFINED;
        }, "setTimelapseDabCapture", 1));

    JS_SetPropertyStr(ctx, state->canvasProto, "isTimelapseDabCapture",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            return JS_NewBool(c, canvas && canvas->IsTimelapseDabCapture());
        }, "isTimelapseDabCapture", 0));

    JS_SetPropertyStr(ctx, state->canvasProto, "timelapseFrameCount",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            return JS_NewInt32(c, canvas ? static_cast<int32_t>(canvas->TimelapseFrameCount()) : 0);
        }, "timelapseFrameCount", 0));

    JS_SetPropertyStr(ctx, state->canvasProto, "renderTimelapseFrame",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (!canvas || argc < 1) return JS_NewString(c, "");
            int32_t index = 0;
            if (JS_ToInt32(c, &index, argv[0]) != 0) return JS_NewString(c, "");
            if (index < 0) return JS_NewString(c, "");
            std::string tex = canvas->RenderTimelapseFrame(static_cast<size_t>(index));
            return JS_NewString(c, tex.c_str());
        }, "renderTimelapseFrame", 1));

    // timelapseEventTimesMs() -> number[] (#554 Phase A). Index-aligned
    // with timelapseFrameCount/renderTimelapseFrame; ms since log start.
    // One call returns the whole array — the bake/UI read it once per
    // refresh, never per frame.
    JS_SetPropertyStr(ctx, state->canvasProto, "timelapseEventTimesMs",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            ::JSValue arr = JS_NewArray(c);
            Canvas* canvas = GetCanvas(c, thisVal);
            if (!canvas) return arr;
            const std::vector<uint32_t> times = canvas->TimelapseEventTimesMs();
            for (size_t i = 0; i < times.size(); i++) {
                // Float64: u32 stamps exceed int32 range after ~25 days of
                // cumulative recording time.
                JS_SetPropertyUint32(c, arr, static_cast<uint32_t>(i),
                                     JS_NewFloat64(c, static_cast<double>(times[i])));
            }
            return arr;
        }, "timelapseEventTimesMs", 0));

    // The non-flushing twins (#766 P1-5): the count and stamps including
    // captures still on their way. Safe on every UI render.
    JS_SetPropertyStr(ctx, state->canvasProto, "timelapseQueuedFrameCount",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            return JS_NewInt32(c, canvas ? static_cast<int32_t>(canvas->TimelapseQueuedFrameCount()) : 0);
        }, "timelapseQueuedFrameCount", 0));

    JS_SetPropertyStr(ctx, state->canvasProto, "timelapseQueuedEventTimesMs",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            ::JSValue arr = JS_NewArray(c);
            Canvas* canvas = GetCanvas(c, thisVal);
            if (!canvas) return arr;
            const std::vector<uint32_t> times = canvas->TimelapseQueuedEventTimesMs();
            for (size_t i = 0; i < times.size(); i++) {
                JS_SetPropertyUint32(c, arr, static_cast<uint32_t>(i),
                                     JS_NewFloat64(c, static_cast<double>(times[i])));
            }
            return arr;
        }, "timelapseQueuedEventTimesMs", 0));

    JS_SetPropertyStr(ctx, state->canvasProto, "timelapseByteSize",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            return JS_NewFloat64(c, canvas ? static_cast<double>(canvas->TimelapseByteSize()) : 0);
        }, "timelapseByteSize", 0));

    JS_SetPropertyStr(ctx, state->canvasProto, "timelapseStorage",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            const Canvas::TimelapseStorage s = canvas ? canvas->TimelapseStorageInfo() : Canvas::TimelapseStorage{};
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "bytes", JS_NewFloat64(c, static_cast<double>(s.bytes)));
            JS_SetPropertyStr(c, obj, "residentBytes", JS_NewFloat64(c, static_cast<double>(s.residentBytes)));
            JS_SetPropertyStr(c, obj, "pendingCropBytes", JS_NewFloat64(c, static_cast<double>(s.pendingCropBytes)));
            JS_SetPropertyStr(c, obj, "segments", JS_NewFloat64(c, static_cast<double>(s.segments)));
            JS_SetPropertyStr(c, obj, "writtenSegments", JS_NewFloat64(c, static_cast<double>(s.writtenSegments)));
            JS_SetPropertyStr(c, obj, "mirrorBytes", JS_NewFloat64(c, static_cast<double>(s.mirrorBytes)));
            return obj;
        }, "timelapseStorage", 0));

    JS_SetPropertyStr(ctx, state->canvasProto, "finishTimelapseWrites",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            if (Canvas* canvas = GetCanvas(c, thisVal)) canvas->FinishTimelapseSegmentWrites();
            return JS_UNDEFINED;
        }, "finishTimelapseWrites", 0));

    JS_SetPropertyStr(ctx, state->canvasProto, "sealTimelapseForBackup",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            return JS_NewFloat64(c, canvas ? static_cast<double>(canvas->SealTimelapseForBackup()) : 0);
        }, "sealTimelapseForBackup", 0));

    JS_SetPropertyStr(ctx, state->canvasProto, "timelapseSegmentWritesInFlight",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            return JS_NewFloat64(c, canvas ? static_cast<double>(canvas->TimelapseSegmentWritesInFlight()) : 0);
        }, "timelapseSegmentWritesInFlight", 0));

    JS_SetPropertyStr(ctx, state->canvasProto, "saveTimelapseTo",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (!canvas || argc < 2) return JS_NewBool(c, false);
            BlobStore* store = GetStoreFromHandle(c, argv[0]);
            if (!store || store->IsReadOnly()) return JS_NewBool(c, false);
            const char* nodeId = JS_ToCString(c, argv[1]);
            if (!nodeId) return JS_NewBool(c, false);
            const bool ok = canvas->SaveTimelapseTo(*store, nodeId);
            JS_FreeCString(c, nodeId);
            return JS_NewBool(c, ok);
        }, "saveTimelapseTo", 2));

    // addTimelapseSource(docPath, assetId, hash): boolean
    JS_SetPropertyStr(ctx, state->canvasProto, "addTimelapseSource",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (!canvas || argc < 3) return JS_NewBool(c, false);
            std::string args[3];
            for (int i = 0; i < 3; i++) {
                const char* s = JS_ToCString(c, argv[i]);
                if (!s) return JS_NewBool(c, false);
                args[i] = s;
                JS_FreeCString(c, s);
            }
            return JS_NewBool(c, canvas->AddTimelapseSourcePicture(args[0], args[1], args[2]));
        }, "addTimelapseSource", 3));

    // referenceTimelapseSources(store, assetIds): number (store-once leg 4)
    JS_SetPropertyStr(ctx, state->canvasProto, "referenceTimelapseSources",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (!canvas || argc < 2) return JS_NewFloat64(c, 0);
            BlobStore* store = GetStoreFromHandle(c, argv[0]);
            if (!store) return JS_NewFloat64(c, 0);
            const size_t n = canvas->ReferenceTimelapseSources(*store, StringArray(c, argv[1]));
            return JS_NewFloat64(c, static_cast<double>(n));
        }, "referenceTimelapseSources", 2));

    JS_SetPropertyStr(ctx, state->canvasProto, "saveTimelapseManifestTo",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (!canvas || argc < 2) return JS_NewBool(c, false);
            BlobStore* store = GetStoreFromHandle(c, argv[0]);
            if (!store || store->IsReadOnly()) return JS_NewBool(c, false);
            const char* nodeId = JS_ToCString(c, argv[1]);
            if (!nodeId) return JS_NewBool(c, false);
            const bool ok = canvas->SaveTimelapseManifestTo(*store, nodeId);
            JS_FreeCString(c, nodeId);
            return JS_NewBool(c, ok);
        }, "saveTimelapseManifestTo", 2));

    JS_SetPropertyStr(ctx, state->canvasProto, "timelapseIsStale",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            return JS_NewBool(c, canvas && canvas->IsTimelapseStale());
        }, "timelapseIsStale", 0));

    JS_SetPropertyStr(ctx, state->canvasProto, "timelapseRevision",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            return JS_NewFloat64(c, canvas ? static_cast<double>(canvas->TimelapseRevision()) : 0);
        }, "timelapseRevision", 0));

    JS_SetPropertyStr(ctx, state->canvasProto, "purgeTimelapse",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (canvas) canvas->PurgeTimelapse();
            return JS_UNDEFINED;
        }, "purgeTimelapse", 0));

    JS_SetPropertyStr(ctx, state->canvasProto, "endTimelapseReplay",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            if (Canvas* canvas = GetCanvas(c, thisVal)) canvas->EndTimelapseReplay();
            return JS_UNDEFINED;
        }, "endTimelapseReplay", 0));

    // beginTimelapseSeek() / endTimelapseSeek() (#766 P2-11): a history
    // scrub's walk records one Bridge at its end, not one patch per step.
    JS_SetPropertyStr(ctx, state->canvasProto, "beginTimelapseSeek",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            if (Canvas* canvas = GetCanvas(c, thisVal)) canvas->BeginTimelapseSeek();
            return JS_UNDEFINED;
        }, "beginTimelapseSeek", 0));
    JS_SetPropertyStr(ctx, state->canvasProto, "endTimelapseSeek",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            if (Canvas* canvas = GetCanvas(c, thisVal)) canvas->EndTimelapseSeek();
            return JS_UNDEFINED;
        }, "endTimelapseSeek", 0));

    // serializeTimelapse() -> Uint8Array | undefined. The JS save flow
    // persists the bytes via handle.writeAsset (production BlobStore path
    // with content-addressed dedup + GC + Save-As migration).
    JS_SetPropertyStr(ctx, state->canvasProto, "serializeTimelapse",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (!canvas) return JS_UNDEFINED;
            std::vector<uint8_t> bytes = canvas->SerializeTimelapse();
            if (bytes.empty()) return JS_UNDEFINED;
            return JS_NewUint8ArrayCopy(c, bytes.data(), bytes.size());
        }, "serializeTimelapse", 0));

    // loadTimelapse(bytes: ArrayBuffer | Uint8Array) -> boolean.
    JS_SetPropertyStr(ctx, state->canvasProto, "loadTimelapse",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (!canvas || argc < 1) return JS_NewBool(c, false);
            return JS_NewBool(c, WithBytes(c, argv[0], [canvas](const uint8_t* data, size_t size) {
                return canvas->LoadTimelapse(data, size);
            }));
        }, "loadTimelapse", 1));

    // resumeTimelapse(docPath, nodeId, extraFolder | undefined, manifestHash)
    //   -> "running" | "waiting" | "done" | "failed".
    JS_SetPropertyStr(ctx, state->canvasProto, "resumeTimelapse",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            auto* reg = GetRegistry(c);
            if (!canvas || !reg || argc < 4) return JS_NewString(c, "failed");
            auto str = [c](::JSValue v) {
                std::string out;
                if (!JS_IsString(v)) return out;
                if (const char* p = JS_ToCString(c, v)) { out = p; JS_FreeCString(c, p); }
                return out;
            };
            const uint64_t token = canvas->BeginTimelapseResume();
            if (token == 0) return JS_NewString(c, "failed");
            const CanvasRegistry::SegmentCopy copy =
                reg->ResumeTimelapse(canvas->Id(), token, str(argv[0]), str(argv[1]), str(argv[2]), str(argv[3]));
            if (copy == CanvasRegistry::SegmentCopy::Failed) canvas->TimelapseResumeCopyFailed(token);
            switch (static_cast<CanvasRecorder::ResumeState>(canvas->TimelapseResumeState())) {
                case CanvasRecorder::ResumeState::Running: return JS_NewString(c, "running");
                case CanvasRecorder::ResumeState::Waiting: return JS_NewString(c, "waiting");
                case CanvasRecorder::ResumeState::Done:    return JS_NewString(c, "done");
                case CanvasRecorder::ResumeState::None:    break;
            }
            return JS_NewString(c, "failed");
        }, "resumeTimelapse", 4));

    // timelapseResumeState() -> "none" | "running" | "waiting" | "done";
    // undefined for a released canvas.
    JS_SetPropertyStr(ctx, state->canvasProto, "timelapseResumeState",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (!canvas) return JS_UNDEFINED;
            switch (static_cast<CanvasRecorder::ResumeState>(canvas->TimelapseResumeState())) {
                case CanvasRecorder::ResumeState::Running: return JS_NewString(c, "running");
                case CanvasRecorder::ResumeState::Waiting: return JS_NewString(c, "waiting");
                case CanvasRecorder::ResumeState::Done:    return JS_NewString(c, "done");
                case CanvasRecorder::ResumeState::None:    break;
            }
            return JS_NewString(c, "none");
        }, "timelapseResumeState", 0));

    // prependTimelapse(bytes) -> boolean: the inline settle of a resume.
    JS_SetPropertyStr(ctx, state->canvasProto, "prependTimelapse",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (!canvas || argc < 1) return JS_NewBool(c, false);
            return JS_NewBool(c, WithBytes(c, argv[0], [canvas](const uint8_t* data, size_t size) {
                return canvas->FinishTimelapseResume(0, data, size);
            }));
        }, "prependTimelapse", 1));

    JS_SetPropertyStr(ctx, state->canvasProto, "cancelTimelapseResume",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            if (Canvas* canvas = GetCanvas(c, thisVal)) canvas->CancelTimelapseResume();
            return JS_UNDEFINED;
        }, "cancelTimelapseResume", 0));

    // Selection mask binding

    JS_SetPropertyStr(ctx, state->canvasProto, "setSelectionMask",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (!canvas || argc < 1) return JS_UNDEFINED;
            const char* tex = JS_ToCString(c, argv[0]);
            if (!tex) return JS_UNDEFINED;
            canvas->SetSelectionMask(tex);
            JS_FreeCString(c, tex);
            return JS_UNDEFINED;
        }, "setSelectionMask", 1));

    JS_SetPropertyStr(ctx, state->canvasProto, "clearSelectionMask",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Canvas* canvas = GetCanvas(c, thisVal);
            if (canvas) canvas->ClearSelectionMask();
            return JS_UNDEFINED;
        }, "clearSelectionMask", 0));

    // Release

    JS_SetPropertyStr(ctx, state->canvasProto, "release",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            auto* reg = GetRegistry(c);
            if (!reg) return JS_UNDEFINED;
            ::JSValue idVal = JS_GetPropertyStr(c, thisVal, "_canvasId");
            if (JS_IsUndefined(idVal) || JS_IsNull(idVal)) return JS_UNDEFINED;
            const char* idStr = JS_ToCString(c, idVal);
            JS_FreeValue(c, idVal);
            if (!idStr) return JS_UNDEFINED;
            reg->Release(idStr);
            JS_FreeCString(c, idStr);
            JS_SetPropertyStr(c, thisVal, "_canvasId", JS_UNDEFINED);
            return JS_UNDEFINED;
        }, "release", 0));

    // Namespace functions

    canvasNS.SetProperty("create", runtime.NewFunction("create",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto* reg = GetRegistry(c);
            if (!reg || argc < 2) return JSValue(c, JS_NULL);
            int32_t w = 0, h = 0;
            JS_ToInt32(c, &w, argv[0]);
            JS_ToInt32(c, &h, argv[1]);
            if (w <= 0 || h <= 0) return JSValue(c, JS_NULL);
            Canvas* canvas = reg->CreateCanvas(static_cast<uint32_t>(w), static_cast<uint32_t>(h));
            if (!canvas) return JSValue(c, JS_NULL);
            return JSValue(c, CreateCanvasHandle(c, *canvas));
        }));

    canvasNS.SetProperty("get", runtime.NewFunction("get",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto* reg = GetRegistry(c);
            if (!reg || argc < 1) return JSValue(c, JS_NULL);
            const char* idStr = JS_ToCString(c, argv[0]);
            if (!idStr) return JSValue(c, JS_NULL);
            Canvas* canvas = reg->Get(idStr);
            JS_FreeCString(c, idStr);
            if (!canvas) return JSValue(c, JS_NULL);
            return JSValue(c, CreateCanvasHandle(c, *canvas));
        }));

    canvasNS.SetProperty("list", runtime.NewFunction("list",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            auto* reg = GetRegistry(c);
            ::JSValue arr = JS_NewArray(c);
            if (!reg) return JSValue(c, arr);
            reg->ForEach([&](Canvas& canvas) {
                uint32_t idx = 0;
                ::JSValue lenVal = JS_GetPropertyStr(c, arr, "length");
                JS_ToUint32(c, &idx, lenVal);
                JS_FreeValue(c, lenVal);
                JS_SetPropertyUint32(c, arr, idx, JS_NewString(c, canvas.Id().c_str()));
            });
            return JSValue(c, arr);
        }));

    // canvas.contentRevisionForTexture(textureId) -> number
    // Pixel-content revision of the live canvas layer owning `textureId`, or
    // -1 when no layer does (#493). The save / autosave PNG bakes gate their
    // per-layer re-encode on this: a stroke paints IN PLACE, so the texture id
    // is stable across mutations and cannot answer "did this change?".
    // Callers MUST treat -1 as "assume dirty", never as a comparable value.
    // Paint history tiers (#766)

    canvasNS.SetProperty("historyTiers", runtime.NewFunction("historyTiers",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            auto* reg = GetRegistry(c);
            if (!reg) return JSValue(c, JS_NULL);
            HistoryStore& store = reg->History();
            uint64_t gpu = 0, memory = 0, disk = 0, copying = 0, pendingEncode = 0;
            reg->ForEach([&](Canvas& canvas) {
                const Canvas::HistoryTierUsage u = canvas.HistoryTiers();
                gpu += u.gpuBytes; memory += u.memoryBytes; disk += u.diskBytes;
                copying += u.copyingBytes; pendingEncode += u.pendingEncodeBytes;
            });
            const HistoryStore::Budgets& b = store.GetBudgets();
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "gpuBytes", JS_NewFloat64(c, static_cast<double>(gpu)));
            JS_SetPropertyStr(c, obj, "memoryBytes", JS_NewFloat64(c, static_cast<double>(memory)));
            JS_SetPropertyStr(c, obj, "diskBytes", JS_NewFloat64(c, static_cast<double>(disk)));
            JS_SetPropertyStr(c, obj, "copyingBytes", JS_NewFloat64(c, static_cast<double>(copying)));
            JS_SetPropertyStr(c, obj, "pendingEncodeBytes", JS_NewFloat64(c, static_cast<double>(pendingEncode)));
            JS_SetPropertyStr(c, obj, "gpuBudget", JS_NewFloat64(c, static_cast<double>(b.gpu)));
            JS_SetPropertyStr(c, obj, "memoryBudget", JS_NewFloat64(c, static_cast<double>(b.memory)));
            JS_SetPropertyStr(c, obj, "diskBudget", JS_NewFloat64(c, static_cast<double>(store.EffectiveDiskBudget())));
            const std::string folder = store.SpillFolder();
            JS_SetPropertyStr(c, obj, "spillFolder", JS_NewString(c, folder.c_str()));
            JS_SetPropertyStr(c, obj, "spillLiveBytes", JS_NewFloat64(c, static_cast<double>(store.SpillLiveBytes())));
            return JSValue(c, obj);
        }));

    canvasNS.SetProperty("setHistoryBudgets", runtime.NewFunction("setHistoryBudgets",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto* reg = GetRegistry(c);
            if (!reg) return JSValue(c, JS_UNDEFINED);
            HistoryStore::Budgets b;   // null / undefined = the shipped defaults
            if (argc >= 1 && JS_IsObject(argv[0])) {
                auto read = [&](const char* key, uint64_t& out) {
                    ::JSValue v = JS_GetPropertyStr(c, argv[0], key);
                    double d = 0;
                    if (!JS_IsUndefined(v) && JS_ToFloat64(c, &d, v) == 0 && d >= 0) out = static_cast<uint64_t>(d);
                    JS_FreeValue(c, v);
                };
                read("gpu", b.gpu);
                read("memory", b.memory);
                read("disk", b.disk);
            }
            reg->History().SetBudgets(b);
            return JSValue(c, JS_UNDEFINED);
        }));

    // Timelapse segments (#766 P1-4)
    // This window's segment folder: its CanvasRegistry's (each window's
    // session is its own instance), else the process default.
    static auto segmentFolder = [](JSContext* c) -> TimelapseSegments& {
        auto* reg = GetRegistry(c);
        return reg ? reg->TimelapseSegmentFolder() : TimelapseSegments::Shared();
    };

    canvasNS.SetProperty("timelapseSegments", runtime.NewFunction("timelapseSegments",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            TimelapseSegments& segs = segmentFolder(c);
            ::JSValue obj = JS_NewObject(c);
            const std::string folder = segs.Folder();
            JS_SetPropertyStr(c, obj, "folder", JS_NewString(c, folder.c_str()));
            JS_SetPropertyStr(c, obj, "segmentBytes", JS_NewFloat64(c, static_cast<double>(segs.SegmentBytes())));
            JS_SetPropertyStr(c, obj, "filesWritten", JS_NewFloat64(c, static_cast<double>(segs.FilesWritten())));
            return JSValue(c, obj);
        }));

    canvasNS.SetProperty("importTimelapseSegments", runtime.NewFunction("importTimelapseSegments",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 2) return JSValue(c, JS_NewFloat64(c, -1));
            BlobStore* store = GetStoreFromHandle(c, argv[0]);
            if (!store) return JSValue(c, JS_NewFloat64(c, -1));
            const char* nodeId = JS_ToCString(c, argv[1]);
            if (!nodeId) return JSValue(c, JS_NewFloat64(c, -1));
            std::string extra;
            if (argc >= 3 && JS_IsString(argv[2])) {
                if (const char* e = JS_ToCString(c, argv[2])) { extra = e; JS_FreeCString(c, e); }
            }
            const size_t missing = CanvasRecorder::ImportSegments(segmentFolder(c), *store, nodeId, extra);
            JS_FreeCString(c, nodeId);
            return JSValue(c, JS_NewFloat64(c, static_cast<double>(missing)));
        }));

    // A parked recording's shape without loading it (#766 P2-7).
    auto peekToJs = [](JSContext* c, const std::optional<CanvasRecorder::Peek>& peek) -> JSValue {
        if (!peek) return JSValue(c, JS_NULL);
        ::JSValue obj = JS_NewObject(c);
        JS_SetPropertyStr(c, obj, "frames", JS_NewFloat64(c, static_cast<double>(peek->frames)));
        JS_SetPropertyStr(c, obj, "byteSize", JS_NewFloat64(c, static_cast<double>(peek->byteSize)));
        JS_SetPropertyStr(c, obj, "stale", JS_NewBool(c, peek->stale));
        ::JSValue times = JS_NewArray(c);
        for (size_t i = 0; i < peek->timesMs.size(); i++) {
            JS_SetPropertyUint32(c, times, static_cast<uint32_t>(i), JS_NewFloat64(c, peek->timesMs[i]));
        }
        JS_SetPropertyStr(c, obj, "timesMs", times);
        return JSValue(c, obj);
    };

    canvasNS.SetProperty("peekTimelapse", runtime.NewFunction("peekTimelapse",
        [peekToJs](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 2) return JSValue(c, JS_NULL);
            BlobStore* store = GetStoreFromHandle(c, argv[0]);
            const char* nodeId = store ? JS_ToCString(c, argv[1]) : nullptr;
            if (!nodeId) return JSValue(c, JS_NULL);
            const auto peek = CanvasRecorder::PeekIn(*store, nodeId);
            JS_FreeCString(c, nodeId);
            return peekToJs(c, peek);
        }));

    canvasNS.SetProperty("peekTimelapseAsync", runtime.NewFunction("peekTimelapseAsync",
        [peekToJs](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->tasks || argc < 4 || !JS_IsFunction(c, argv[3])) return JSValue(c, JS_UNDEFINED);
            std::string args[3];
            for (int i = 0; i < 3; i++) {
                const char* s = JS_ToCString(c, argv[i]);
                if (!s) return JSValue(c, JS_UNDEFINED);
                args[i] = s;
                JS_FreeCString(c, s);
            }
            auto held = HoldJSCallback(c, JS_DupValue(c, argv[3]), "canvas.peekTimelapseAsync callback");
            const std::string docPath = args[0], nodeId = args[1], hash = args[2];
            svc->tasks->Submit<std::optional<CanvasRecorder::Peek>>(
                [docPath, nodeId, hash]() -> std::optional<CanvasRecorder::Peek> {
                    std::unique_ptr<BlobStore> store = BlobStore::OpenReadOnly(docPath);
                    std::optional<std::vector<uint8_t>> bytes = store ? store->ReadAsset("timelapse-" + nodeId) : std::nullopt;
                    if (!bytes || Sha256::Compute(*bytes) != hash) return std::nullopt;
                    return CanvasRecorder::PeekBytes(bytes->data(), bytes->size());
                },
                [held, peekToJs](std::optional<CanvasRecorder::Peek> peek) {
                    JSContext* c = held->Context();
                    if (!c) return;   // the runtime went in a reload (#828)
                    ::JSValue arg = peekToJs(c, peek).Release();
                    ::JSValue result = held->Call(1, &arg);
                    JS_FreeValue(c, result);
                    JS_FreeValue(c, arg);
                    held->Release();
                },
                nullptr, "timelapse-peek");
            return JSValue(c, JS_UNDEFINED);
        }));

    canvasNS.SetProperty("copiedTimelapseManifest", runtime.NewFunction("copiedTimelapseManifest",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto* reg = GetRegistry(c);
            if (!reg || argc < 3) return JSValue(c, JS_NULL);
            std::string args[3];
            for (int i = 0; i < 3; i++) {
                const char* s = JS_ToCString(c, argv[i]);
                if (!s) return JSValue(c, JS_NULL);
                args[i] = s;
                JS_FreeCString(c, s);
            }
            const auto bytes = reg->CopiedTimelapseManifest(args[0], args[1], args[2]);
            if (!bytes) return JSValue(c, JS_NULL);
            return JSValue(c, JS_NewArrayBufferCopy(c, bytes->data(), bytes->size()));
        }));

    canvasNS.SetProperty("peekTimelapseBytes", runtime.NewFunction("peekTimelapseBytes",
        [peekToJs](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            size_t length = 0;
            uint8_t* data = argc >= 1 ? ReadJSBytes(c, &length, argv[0]) : nullptr;
            if (!data) return JSValue(c, JS_NULL);
            return peekToJs(c, CanvasRecorder::PeekBytes(data, length));
        }));

    canvasNS.SetProperty("copyTimelapseSegments", runtime.NewFunction("copyTimelapseSegments",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto* reg = GetRegistry(c);
            if (!reg || argc < 2 || !JS_IsString(argv[0]) || !JS_IsString(argv[1])) {
                return JSValue(c, JS_NewString(c, "failed"));
            }
            std::string docPath, nodeId, extra, manifestHash;
            if (const char* s = JS_ToCString(c, argv[0])) { docPath = s; JS_FreeCString(c, s); }
            if (const char* s = JS_ToCString(c, argv[1])) { nodeId = s; JS_FreeCString(c, s); }
            if (argc >= 3 && JS_IsString(argv[2])) {
                if (const char* s = JS_ToCString(c, argv[2])) { extra = s; JS_FreeCString(c, s); }
            }
            if (argc >= 4 && JS_IsString(argv[3])) {
                if (const char* s = JS_ToCString(c, argv[3])) { manifestHash = s; JS_FreeCString(c, s); }
            }
            const char* state = "failed";
            switch (reg->CopyTimelapseSegments(docPath, nodeId, extra, manifestHash)) {
                case CanvasRegistry::SegmentCopy::Running: state = "running"; break;
                case CanvasRegistry::SegmentCopy::Done:    state = "done"; break;
                case CanvasRegistry::SegmentCopy::Failed:  state = "failed"; break;
            }
            return JSValue(c, JS_NewString(c, state));
        }));

    canvasNS.SetProperty("resetTimelapseSegmentCopies", runtime.NewFunction("resetTimelapseSegmentCopies",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            if (auto* reg = GetRegistry(c)) reg->ResetTimelapseSegmentCopies();
            return JSValue(c, JS_UNDEFINED);
        }));

    canvasNS.SetProperty("saveParkedTimelapseTo", runtime.NewFunction("saveParkedTimelapseTo",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 3) return JSValue(c, JS_FALSE);
            BlobStore* store = GetStoreFromHandle(c, argv[0]);
            if (!store) return JSValue(c, JS_FALSE);
            const char* nodeId = JS_ToCString(c, argv[1]);
            if (!nodeId) return JSValue(c, JS_FALSE);
            size_t length = 0;
            uint8_t* data = ReadJSBytes(c, &length, argv[2]);
            const bool manifestOnly = argc >= 4 && JS_ToBool(c, argv[3]) == 1;
            const bool ok = data && CanvasRecorder::SaveParkedTo(segmentFolder(c), *store, nodeId, data, length, manifestOnly);
            JS_FreeCString(c, nodeId);
            return JSValue(c, ok ? JS_TRUE : JS_FALSE);
        }));

    canvasNS.SetProperty("aliasSamePicture", runtime.NewFunction("aliasSamePicture",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto* reg = GetRegistry(c);
            if (!reg || argc < 3 || !JS_IsString(argv[1]) || !JS_IsString(argv[2])) return JSValue(c, JS_FALSE);
            BlobStore* store = GetStoreFromHandle(c, argv[0]);
            if (!store || store->IsReadOnly()) return JSValue(c, JS_FALSE);
            std::string id, fromId;
            if (const char* s = JS_ToCString(c, argv[1])) { id = s; JS_FreeCString(c, s); }
            if (const char* s = JS_ToCString(c, argv[2])) { fromId = s; JS_FreeCString(c, s); }
            return JSValue(c, reg->AliasSamePicture(*store, id, fromId) ? JS_TRUE : JS_FALSE);
        }));

    canvasNS.SetProperty("referenceStoredTimelapseSources", runtime.NewFunction("referenceStoredTimelapseSources",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto* reg = GetRegistry(c);
            if (!reg || argc < 3 || !JS_IsString(argv[1])) return JSValue(c, JS_NewFloat64(c, 0));
            BlobStore* store = GetStoreFromHandle(c, argv[0]);
            if (!store || store->IsReadOnly()) return JSValue(c, JS_NewFloat64(c, 0));
            std::string nodeId;
            if (const char* s = JS_ToCString(c, argv[1])) { nodeId = s; JS_FreeCString(c, s); }
            const int n = reg->ReferenceStoredTimelapseSources(*store, nodeId, StringArray(c, argv[2]));
            return JSValue(c, JS_NewFloat64(c, static_cast<double>(n)));
        }));

    canvasNS.SetProperty("setTimelapseSegmentFolder", runtime.NewFunction("setTimelapseSegmentFolder",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            std::string folder;
            if (argc >= 1 && JS_IsString(argv[0])) {
                if (const char* s = JS_ToCString(c, argv[0])) { folder = s; JS_FreeCString(c, s); }
            }
            segmentFolder(c).SetFolder(folder);
            return JSValue(c, JS_UNDEFINED);
        }));

    canvasNS.SetProperty("setLayerFileFolder", runtime.NewFunction("setLayerFileFolder",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            std::string folder;
            if (argc >= 1 && JS_IsString(argv[0])) {
                if (const char* s = JS_ToCString(c, argv[0])) { folder = s; JS_FreeCString(c, s); }
            }
            if (auto* reg = GetRegistry(c)) reg->LayerFiles().SetFolder(folder);
            return JSValue(c, JS_UNDEFINED);
        }));

    canvasNS.SetProperty("layerFileFolder", runtime.NewFunction("layerFileFolder",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            auto* reg = GetRegistry(c);
            return JSValue(c, JS_NewString(c, reg ? reg->LayerFiles().Folder().c_str() : ""));
        }));

    canvasNS.SetProperty("writeLayerFile", runtime.NewFunction("writeLayerFile",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto* reg = GetRegistry(c);
            size_t length = 0;
            uint8_t* data = argc >= 1 ? ReadJSBytes(c, &length, argv[0]) : nullptr;
            if (!reg || !data || length == 0) return JSValue(c, JS_NewInt32(c, 0));
            const uint32_t id = reg->WriteLayerFile(std::vector<uint8_t>(data, data + length));
            return JSValue(c, JS_NewUint32(c, id));
        }));

    canvasNS.SetProperty("writeLayerFileFromTexture", runtime.NewFunction("writeLayerFileFromTexture",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto* reg = GetRegistry(c);
            std::string textureId;
            if (argc >= 1 && JS_IsString(argv[0])) {
                if (const char* s = JS_ToCString(c, argv[0])) { textureId = s; JS_FreeCString(c, s); }
            }
            if (!reg || textureId.empty()) return JSValue(c, JS_NewInt32(c, 0));
            return JSValue(c, JS_NewUint32(c, reg->WriteLayerFileFromTexture(textureId)));
        }));

    canvasNS.SetProperty("encodePngFromTexture", runtime.NewFunction("encodePngFromTexture",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto* reg = GetRegistry(c);
            std::string textureId;
            if (argc >= 1 && JS_IsString(argv[0])) {
                if (const char* s = JS_ToCString(c, argv[0])) { textureId = s; JS_FreeCString(c, s); }
            }
            if (!reg || textureId.empty()) return JSValue(c, JS_NewInt32(c, 0));
            return JSValue(c, JS_NewUint32(c, reg->EncodePngFromTexture(textureId)));
        }));

    auto pngJobObject = [](JSContext* c, const CanvasRegistry::PngJob& job) -> JSValue {
        const char* state = "unknown";
        switch (job.state) {
            case CanvasRegistry::PngJob::State::Running: state = "running"; break;
            case CanvasRegistry::PngJob::State::Done:    state = "done"; break;
            case CanvasRegistry::PngJob::State::Failed:  state = "failed"; break;
            case CanvasRegistry::PngJob::State::Unknown: break;
        }
        ::JSValue obj = JS_NewObject(c);
        JS_SetPropertyStr(c, obj, "state", JS_NewString(c, state));
        if (!job.png.empty()) JS_SetPropertyStr(c, obj, "png", JS_NewArrayBufferCopy(c, job.png.data(), job.png.size()));
        return JSValue(c, obj);
    };

    canvasNS.SetProperty("waitPngResult", runtime.NewFunction("waitPngResult",
        [pngJobObject](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto* reg = GetRegistry(c);
            uint32_t id = 0;
            int32_t timeoutMs = 10000;
            if (argc >= 1) JS_ToUint32(c, &id, argv[0]);
            if (argc >= 2) JS_ToInt32(c, &timeoutMs, argv[1]);
            return pngJobObject(c, reg ? reg->WaitPngResult(id, timeoutMs) : CanvasRegistry::PngJob{});
        }));

    canvasNS.SetProperty("takePngResult", runtime.NewFunction("takePngResult",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto* reg = GetRegistry(c);
            uint32_t id = 0;
            if (argc >= 1) JS_ToUint32(c, &id, argv[0]);
            const CanvasRegistry::PngJob job = reg ? reg->TakePngResult(id) : CanvasRegistry::PngJob{};
            const char* state = "unknown";
            switch (job.state) {
                case CanvasRegistry::PngJob::State::Running: state = "running"; break;
                case CanvasRegistry::PngJob::State::Done:    state = "done"; break;
                case CanvasRegistry::PngJob::State::Failed:  state = "failed"; break;
                case CanvasRegistry::PngJob::State::Unknown: break;
            }
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "state", JS_NewString(c, state));
            if (!job.png.empty()) JS_SetPropertyStr(c, obj, "png", JS_NewArrayBufferCopy(c, job.png.data(), job.png.size()));
            return JSValue(c, obj);
        }));

    canvasNS.SetProperty("layerFileReadbacks", runtime.NewFunction("layerFileReadbacks",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            auto* reg = GetRegistry(c);
            return JSValue(c, JS_NewFloat64(c, static_cast<double>(reg ? reg->LayerFileReadbacks() : 0)));
        }));

    canvasNS.SetProperty("takeLayerFileResult", runtime.NewFunction("takeLayerFileResult",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto* reg = GetRegistry(c);
            uint32_t id = 0;
            if (argc >= 1) JS_ToUint32(c, &id, argv[0]);
            const CanvasRegistry::LayerFileJob job = reg ? reg->TakeLayerFileResult(id) : CanvasRegistry::LayerFileJob{};
            const char* state = "unknown";
            switch (job.state) {
                case CanvasRegistry::LayerFileJob::State::Running: state = "running"; break;
                case CanvasRegistry::LayerFileJob::State::Done:    state = "done"; break;
                case CanvasRegistry::LayerFileJob::State::Failed:  state = "failed"; break;
                case CanvasRegistry::LayerFileJob::State::Unknown: break;
            }
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "state", JS_NewString(c, state));
            if (!job.hash.empty()) JS_SetPropertyStr(c, obj, "hash", JS_NewString(c, job.hash.c_str()));
            return JSValue(c, obj);
        }));

    canvasNS.SetProperty("importLayerFileAsset", runtime.NewFunction("importLayerFileAsset",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            BlobStore* store = argc >= 3 ? GetStoreFromHandle(c, argv[0]) : nullptr;
            std::string assetId, hash;
            if (argc >= 3 && JS_IsString(argv[1])) {
                if (const char* s = JS_ToCString(c, argv[1])) { assetId = s; JS_FreeCString(c, s); }
            }
            if (argc >= 3 && JS_IsString(argv[2])) {
                if (const char* s = JS_ToCString(c, argv[2])) { hash = s; JS_FreeCString(c, s); }
            }
            auto* reg = GetRegistry(c);
            return JSValue(c, JS_NewBool(c, store && reg && reg->ImportLayerFileAsset(*store, assetId, hash)));
        }));

    canvasNS.SetProperty("hasLayerFile", runtime.NewFunction("hasLayerFile",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            std::string hash;
            if (argc >= 1 && JS_IsString(argv[0])) {
                if (const char* s = JS_ToCString(c, argv[0])) { hash = s; JS_FreeCString(c, s); }
            }
            auto* reg = GetRegistry(c);
            return JSValue(c, JS_NewBool(c, reg && reg->LayerFiles().HasInCurrent(hash)));
        }));

    canvasNS.SetProperty("nameTimelapseManifest", runtime.NewFunction("nameTimelapseManifest",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            BlobStore* store = argc >= 3 ? GetStoreFromHandle(c, argv[0]) : nullptr;
            std::string assetId, hash;
            if (argc >= 3 && JS_IsString(argv[1])) {
                if (const char* s = JS_ToCString(c, argv[1])) { assetId = s; JS_FreeCString(c, s); }
            }
            if (argc >= 3 && JS_IsString(argv[2])) {
                if (const char* s = JS_ToCString(c, argv[2])) { hash = s; JS_FreeCString(c, s); }
            }
            auto* reg = GetRegistry(c);
            return JSValue(c, JS_NewBool(c, store && reg && reg->NameTimelapseManifest(*store, assetId, hash)));
        }));

    canvasNS.SetProperty("noteArchiveLayerFiles", runtime.NewFunction("noteArchiveLayerFiles",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto* reg = GetRegistry(c);
            if (!reg || argc < 2 || !JS_IsString(argv[0])) return JSValue(c, JS_UNDEFINED);
            std::string path;
            if (const char* s = JS_ToCString(c, argv[0])) { path = s; JS_FreeCString(c, s); }
            reg->NoteArchiveLayerFiles(path, StringArray(c, argv[1]));
            return JSValue(c, JS_UNDEFINED);
        }));

    canvasNS.SetProperty("sweepLayerFiles", runtime.NewFunction("sweepLayerFiles",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto* reg = GetRegistry(c);
            if (!reg) return JSValue(c, JS_NewFloat64(c, 0));
            const std::vector<std::string> keep = argc >= 1 ? StringArray(c, argv[0]) : std::vector<std::string>{};
            return JSValue(c, JS_NewFloat64(c, static_cast<double>(reg->SweepLayerFiles(keep))));
        }));

    canvasNS.SetProperty("archiveLayerFiles", runtime.NewFunction("archiveLayerFiles",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            ::JSValue obj = JS_NewObject(c);
            auto* reg = GetRegistry(c);
            if (!reg) return JSValue(c, obj);
            for (const auto& [path, hashes] : reg->ArchiveLayerFiles()) {
                ::JSValue arr = JS_NewArray(c);
                for (size_t i = 0; i < hashes.size(); i++) {
                    JS_SetPropertyUint32(c, arr, static_cast<uint32_t>(i), JS_NewString(c, hashes[i].c_str()));
                }
                JS_SetPropertyStr(c, obj, path.c_str(), arr);
            }
            return JSValue(c, obj);
        }));

    canvasNS.SetProperty("importArchiveFiles", runtime.NewFunction("importArchiveFiles",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            BlobStore* store = argc >= 3 ? GetStoreFromHandle(c, argv[0]) : nullptr;
            std::string folders[2];
            for (int i = 0; i < 2 && store; i++) {
                if (!JS_IsString(argv[i + 1])) continue;
                if (const char* s = JS_ToCString(c, argv[i + 1])) { folders[i] = s; JS_FreeCString(c, s); }
            }
            auto* reg = GetRegistry(c);
            const bool ok = store && reg;
            const CanvasRegistry::RefImport layers = ok ? reg->ImportLayerFiles(*store, folders[0]) : CanvasRegistry::RefImport{};
            const CanvasRegistry::RefImport recordings = ok ? reg->ImportTimelapseManifests(*store, folders[1]) : CanvasRegistry::RefImport{};
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "layersMissing", JS_NewFloat64(c, static_cast<double>(layers.missing)));
            JS_SetPropertyStr(c, obj, "recordingsMissing", JS_NewFloat64(c, static_cast<double>(recordings.missing)));
            return JSValue(c, obj);
        }));

    canvasNS.SetProperty("layerFilesWritten", runtime.NewFunction("layerFilesWritten",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            auto* reg = GetRegistry(c);
            return JSValue(c, JS_NewFloat64(c, static_cast<double>(reg ? reg->LayerFiles().FilesWritten() : 0)));
        }));

    canvasNS.SetProperty("setTimelapseSegmentBytes", runtime.NewFunction("setTimelapseSegmentBytes",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            double d = 0;
            if (argc >= 1 && !JS_IsNull(argv[0]) && !JS_IsUndefined(argv[0])) JS_ToFloat64(c, &d, argv[0]);
            TimelapseSegments::SetSegmentBytes(d > 0 && d < 4294967295.0 ? static_cast<uint32_t>(d) : 0);
            return JSValue(c, JS_UNDEFINED);
        }));

    canvasNS.SetProperty("stepHistory", runtime.NewFunction("stepHistory",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            auto* reg = GetRegistry(c);
            const bool did = reg && reg->History().Step(/* inlineWork */ false);
            return JSValue(c, JS_NewBool(c, did));
        }));

    SetTestOnlyProperty(canvasNS, "countHistoryWorkForTests", runtime.NewFunction("countHistoryWorkForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            HistoryStore::CountThreadWorkForTests(argc >= 1 && JS_ToBool(c, argv[0]) == 1);
            return JSValue(c, JS_UNDEFINED);
        }));

    SetTestOnlyProperty(canvasNS, "countedHistoryWorkForTests", runtime.NewFunction("countedHistoryWorkForTests",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            const HistoryStore::CountedWork w = HistoryStore::CountedWorkForTests();
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "encodes", JS_NewFloat64(c, static_cast<double>(w.encodes)));
            JS_SetPropertyStr(c, obj, "syncReadbacks", JS_NewFloat64(c, static_cast<double>(w.syncReadbacks)));
            JS_SetPropertyStr(c, obj, "waits", JS_NewFloat64(c, static_cast<double>(w.waits)));
            return JSValue(c, obj);
        }));

    SetTestOnlyProperty(canvasNS, "historyStatsForTests", runtime.NewFunction("historyStatsForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const HistoryStore::Stats s = HistoryStore::StatsForTests();
            if (argc >= 1 && JS_ToBool(c, argv[0]) == 1) HistoryStore::ResetStatsForTests();
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "copies", JS_NewFloat64(c, static_cast<double>(s.copies)));
            JS_SetPropertyStr(c, obj, "peakGpuBytes", JS_NewFloat64(c, static_cast<double>(s.peakGpuBytes)));
            JS_SetPropertyStr(c, obj, "peakPendingEncodeBytes",
                              JS_NewFloat64(c, static_cast<double>(s.peakPendingEncodeBytes)));
            return JSValue(c, obj);
        }));

    SetTestOnlyProperty(canvasNS, "setHistoryEncodeDelayForTests", runtime.NewFunction("setHistoryEncodeDelayForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            double ms = 0;
            if (argc >= 1) JS_ToFloat64(c, &ms, argv[0]);
            HistoryStore::SetEncodeDelayForTests(ms > 0 && ms < 60000 ? static_cast<uint32_t>(ms) : 0u);
            return JSValue(c, JS_UNDEFINED);
        }));

    canvasNS.SetProperty("settleHistory", runtime.NewFunction("settleHistory",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            if (auto* reg = GetRegistry(c)) reg->SettleHistory();
            return JSValue(c, JS_UNDEFINED);
        }));

    canvasNS.SetProperty("_dabTap", runtime.NewFunction("_dabTap",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            DabStreamTap::Enable(argc >= 1 && JS_ToBool(c, argv[0]) == 1);
            return JSValue(c, JS_UNDEFINED);
        }));

    canvasNS.SetProperty("_dabTapMark", runtime.NewFunction("_dabTapMark",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            uint32_t tick = 0;
            if (argc >= 1) JS_ToUint32(c, &tick, argv[0]);
            DabStreamTap::Mark(tick);
            return JSValue(c, JS_UNDEFINED);
        }));

    canvasNS.SetProperty("_dabTapTake", runtime.NewFunction("_dabTapTake",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            const std::vector<DabTapRecord> records = DabStreamTap::Take();
            return JSValue(c, JS_NewArrayBufferCopy(c, reinterpret_cast<const uint8_t*>(records.data()),
                                                    records.size() * sizeof(DabTapRecord)));
        }));

    canvasNS.SetProperty("_fusedDabWork", runtime.NewFunction("_fusedDabWork",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            FusedDabWork::Enable(argc >= 1 && JS_ToBool(c, argv[0]) == 1);
            return JSValue(c, JS_UNDEFINED);
        }));

    canvasNS.SetProperty("_fusedDabWorkTake", runtime.NewFunction("_fusedDabWorkTake",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            const FusedDabWorkStats s = FusedDabWork::Take();
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "batches", JS_NewFloat64(c, static_cast<double>(s.batches)));
            JS_SetPropertyStr(c, obj, "dabs", JS_NewFloat64(c, static_cast<double>(s.dabs)));
            JS_SetPropertyStr(c, obj, "iterations", JS_NewFloat64(c, s.iterations));
            JS_SetPropertyStr(c, obj, "regionPixels", JS_NewFloat64(c, s.regionPixels));
            JS_SetPropertyStr(c, obj, "maxBinTile", JS_NewFloat64(c, static_cast<double>(s.maxBinTile)));
            return JSValue(c, obj);
        }));

    // Timelapse async capture (#766), test hooks: CanvasTimelapseTestBindings.cpp
    RegisterTimelapseTestHooks(runtime, canvasNS);

    canvasNS.SetProperty("contentRevisionForTexture", runtime.NewFunction("contentRevisionForTexture",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto* reg = GetRegistry(c);
            if (!reg || argc < 1) return JSValue(c, JS_NewInt64(c, -1));
            const char* texStr = JS_ToCString(c, argv[0]);
            if (!texStr) return JSValue(c, JS_NewInt64(c, -1));
            const int64_t rev = reg->ContentRevisionForTexture(texStr);
            JS_FreeCString(c, texStr);
            return JSValue(c, JS_NewInt64(c, rev));
        }));

    canvasNS.SetProperty("release", runtime.NewFunction("release",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto* reg = GetRegistry(c);
            if (!reg || argc < 1) return JSValue(c, JS_UNDEFINED);
            const char* idStr = JS_ToCString(c, argv[0]);
            if (!idStr) return JSValue(c, JS_UNDEFINED);
            reg->Release(idStr);
            JS_FreeCString(c, idStr);
            return JSValue(c, JS_UNDEFINED);
        }));

    // N5 cross-canvas operations
    //
    // Wrapped GPU ops that AUTOMATICALLY record undo history on the
    // affected canvases. Replaces JS-side patterns where callers had
    // to capture snapshots + push undo entries manually.

    canvasNS.SetProperty("clonePixels", runtime.NewFunction("clonePixels",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto* reg = GetRegistry(c);
            if (!reg || argc < 4) return JSValue(c, JS_NewBool(c, false));
            const char* s1 = JS_ToCString(c, argv[0]);
            const char* s2 = JS_ToCString(c, argv[1]);
            const char* s3 = JS_ToCString(c, argv[2]);
            const char* s4 = JS_ToCString(c, argv[3]);
            // Optional 5th arg: pushHistory (default true). false = the
            // transient lasso-float write path — copy without recording
            // a history entry or clearing the destination's redo stack.
            const bool pushHistory = argc >= 5 ? JS_ToBool(c, argv[4]) != 0 : true;
            bool ok = false;
            if (s1 && s2 && s3 && s4) {
                ok = reg->ClonePixels(s1, s2, s3, s4, pushHistory);
            }
            if (s1) JS_FreeCString(c, s1);
            if (s2) JS_FreeCString(c, s2);
            if (s3) JS_FreeCString(c, s3);
            if (s4) JS_FreeCString(c, s4);
            return JSValue(c, JS_NewBool(c, ok));
        }));

    magerie.SetProperty("canvas", std::move(canvasNS));
}

} // namespace magerie
