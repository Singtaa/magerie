#include "scripting/bindings/StrokeRouterBindings.h"
#include "scripting/JSBoundary.h"
#include "scripting/JSCallSafe.h"
#include "scripting/bindings/BindingServices.h"
#include "canvas/Canvas.h"
#include "canvas/CanvasRegistry.h"
#include "stroke/DabRouter.h"

#include <cstdint>
#include <memory>
#include <string>
#include <utility>

namespace magerie {

namespace {

JSClassID g_routerClassId = 0;

// The JS hooks object handed to createDabRouter, called through SafeJSCall.
// A hook that throws leaves its exception pending and marks the router
// aborted; the binding that started the dab returns JS_EXCEPTION.
class JsRouterHooks final : public stroke::DabRouterHooks {
public:
    JSContext* ctx = nullptr;
    ::JSValue obj = JS_UNDEFINED;  // owned by the handle (finalizer / gc mark)
    bool aborted = false;

    bool BuildPlan(std::size_t walkIndex, const stroke::WorldDab& dab, stroke::ContainTransform& plan) override {
        ::JSValue argv[2] = { JS_NewInt32(ctx, static_cast<int32_t>(walkIndex)), DabToJS(dab) };
        ::JSValue r = Call("plan", 2, argv);
        bool ok = false;
        if (JS_IsArray(r)) {
            double v[3] = { 1, 0, 0 };
            ok = true;
            for (uint32_t i = 0; i < 3; i++) {
                ::JSValue e = JS_GetPropertyUint32(ctx, r, i);
                if (JS_ToFloat64(ctx, &v[i], e) != 0) ok = false;
                JS_FreeValue(ctx, e);
            }
            plan.scale = v[0];
            plan.offsetX = v[1];
            plan.offsetY = v[2];
        }
        JS_FreeValue(ctx, r);
        return ok;
    }

    bool StampImage(const std::string& nodeId, const stroke::WorldDab& dab, double texX, double texY,
                    double texSize, stroke::RouterSession& session) override {
        ::JSValue argv[5] = {
            JS_NewStringLen(ctx, nodeId.data(), nodeId.size()), DabToJS(dab),
            JS_NewFloat64(ctx, texX), JS_NewFloat64(ctx, texY), JS_NewFloat64(ctx, texSize),
        };
        ::JSValue r = Call("stampImage", 5, argv);
        const bool ok = ReadSession(r, session);
        JS_FreeValue(ctx, r);
        return ok;
    }

    bool StampBrush(std::size_t walkIndex, const stroke::WorldDab& dab, double localX, double localY,
                    stroke::RouterSession& session) override {
        ::JSValue argv[4] = {
            JS_NewInt32(ctx, static_cast<int32_t>(walkIndex)), DabToJS(dab),
            JS_NewFloat64(ctx, localX), JS_NewFloat64(ctx, localY),
        };
        ::JSValue r = Call("stampBrush", 4, argv);
        const bool ok = ReadSession(r, session);
        JS_FreeValue(ctx, r);
        return ok;
    }

    bool Aborted() const override { return aborted; }
    void ClearAbort() override { aborted = false; }

private:
    // The dab as JS's `Dab` (js/src/brush/types.ts): what the JS full paths
    // read (x, y, size, dabOpacity, rotation, final, wet) and the rest.
    ::JSValue DabToJS(const stroke::WorldDab& d) const {
        ::JSValue o = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, o, "x", JS_NewFloat64(ctx, d.x));
        JS_SetPropertyStr(ctx, o, "y", JS_NewFloat64(ctx, d.y));
        JS_SetPropertyStr(ctx, o, "pressure", JS_NewFloat64(ctx, d.pressure));
        JS_SetPropertyStr(ctx, o, "size", JS_NewFloat64(ctx, d.size));
        JS_SetPropertyStr(ctx, o, "dabOpacity", JS_NewFloat64(ctx, d.dabOpacity));
        JS_SetPropertyStr(ctx, o, "rotation", JS_NewFloat64(ctx, d.rotation));
        if (d.roundness != 1.0) JS_SetPropertyStr(ctx, o, "roundness", JS_NewFloat64(ctx, d.roundness));
        JS_SetPropertyStr(ctx, o, "flow", JS_NewFloat64(ctx, d.flow));
        JS_SetPropertyStr(ctx, o, "velocity", JS_NewFloat64(ctx, d.velocity));
        JS_SetPropertyStr(ctx, o, "tiltX", JS_NewFloat64(ctx, d.tiltX));
        JS_SetPropertyStr(ctx, o, "tiltY", JS_NewFloat64(ctx, d.tiltY));
        JS_SetPropertyStr(ctx, o, "final", JS_NewBool(ctx, d.final));
        if (d.hasWet) {
            ::JSValue w = JS_NewObject(ctx);
            JS_SetPropertyStr(ctx, w, "pull", JS_NewFloat64(ctx, d.wet.pull));
            JS_SetPropertyStr(ctx, w, "deposit", JS_NewFloat64(ctx, d.wet.deposit));
            JS_SetPropertyStr(ctx, w, "blurRadius", JS_NewFloat64(ctx, d.wet.blurRadius));
            JS_SetPropertyStr(ctx, o, "wet", w);
        }
        return o;
    }

    // Calls hooks[name](...argv) and frees argv. JS_UNDEFINED when the hook
    // is missing; JS_EXCEPTION (pending, aborted set) when it threw.
    ::JSValue Call(const char* name, int argc, ::JSValue* argv) {
        ::JSValue fn = JS_GetPropertyStr(ctx, obj, name);
        // Propagating: the binding that started the dab returns the throw to its JS caller.
        ::JSValue r = JS_IsFunction(ctx, fn) ? SafeJSCallPropagating(ctx, fn, obj, argc, argv) : JS_UNDEFINED;
        JS_FreeValue(ctx, fn);
        for (int i = 0; i < argc; i++) JS_FreeValue(ctx, argv[i]);
        if (JS_IsException(r)) aborted = true;
        return r;
    }

    // [canvasId, trackingKey], or anything else for "no active session".
    bool ReadSession(::JSValue r, stroke::RouterSession& session) const {
        if (!JS_IsArray(r)) return false;
        ::JSValue a = JS_GetPropertyUint32(ctx, r, 0);
        ::JSValue b = JS_GetPropertyUint32(ctx, r, 1);
        const char* canvasId = JS_IsString(a) ? JS_ToCString(ctx, a) : nullptr;
        const char* key = JS_IsString(b) ? JS_ToCString(ctx, b) : nullptr;
        const bool ok = canvasId && key;
        if (ok) {
            session.canvasId = canvasId;
            session.trackingKey = key;
        }
        if (canvasId) JS_FreeCString(ctx, canvasId);
        if (key) JS_FreeCString(ctx, key);
        JS_FreeValue(ctx, a);
        JS_FreeValue(ctx, b);
        return ok;
    }
};

struct RouterHandle {
    JsRouterHooks hooks;
    std::unique_ptr<stroke::DabRouter> router;
};

RouterHandle* GetHandle(::JSValueConst thisVal) {
    return static_cast<RouterHandle*>(JS_GetOpaque(thisVal, g_routerClassId));
}

void RouterFinalizer(::JSRuntime* rt, ::JSValueConst val) noexcept {
    auto* h = GetHandle(val);
    if (!h) return;
    JS_FreeValueRT(rt, h->hooks.obj);
    delete h;
}

// The handle keeps its hooks object alive, and the hooks' closures usually
// reach the handle back: marking lets the cycle collector see the edge.
void RouterMark(::JSRuntime* rt, ::JSValueConst val, JS_MarkFunc* mark) noexcept {
    auto* h = GetHandle(val);
    if (h) JS_MarkValue(rt, h->hooks.obj, mark);
}

const JSClassDef kRouterClass = { "DabRouter", RouterFinalizer, RouterMark, nullptr, nullptr };

double NumberProp(JSContext* c, ::JSValueConst obj, const char* name) {
    ::JSValue v = JS_GetPropertyStr(c, obj, name);
    double d = 0;
    JS_ToFloat64(c, &d, v);
    JS_FreeValue(c, v);
    return d;
}

bool BoolProp(JSContext* c, ::JSValueConst obj, const char* name) {
    ::JSValue v = JS_GetPropertyStr(c, obj, name);
    const bool b = JS_ToBool(c, v) > 0;
    JS_FreeValue(c, v);
    return b;
}

std::string StringArg(JSContext* c, ::JSValueConst v) {
    const char* s = JS_ToCString(c, v);
    if (!s) return {};
    std::string out(s);
    JS_FreeCString(c, s);
    return out;
}

void SetMethod(JSContext* ctx, ::JSValue proto, const char* name, JSCFunction* fn, int length) {
    JS_SetPropertyStr(ctx, proto, name, NewGuardedCFunction(ctx, fn, name, length));
}

} // namespace

stroke::DabRouter* StrokeRouterBindings::FromHandle(::JSValueConst handle) {
    if (g_routerClassId == 0) return nullptr;
    RouterHandle* h = GetHandle(handle);
    return h ? h->router.get() : nullptr;
}

void StrokeRouterBindings::Register(JSRuntime& runtime, JSValue& magerieNS) {
    JSContext* ctx = runtime.GetContext();
    ::JSRuntime* rt = JS_GetRuntime(ctx);
    JS_NewClassID(rt, &g_routerClassId);
    if (!JS_IsRegisteredClass(rt, g_routerClassId)) JS_NewClass(rt, g_routerClassId, &kRouterClass);

    ::JSValue proto = JS_NewObject(ctx);

    // dab(x, y, pressure, size, dabOpacity, rotation, flow, velocity, tiltX,
    //     tiltY, final, wetPull?, wetDeposit?, wetBlurRadius?, roundness?): void
    // One world dab (StrokeTypes.h WorldDab), routed as handleWorldDab would.
    // The wet terms are defined exactly when the dab's `wet` is. Throws what a
    // hook threw.
    SetMethod(ctx, proto, "dab", [](JSContext* c, ::JSValueConst thisVal, int argc, ::JSValueConst* argv) -> ::JSValue {
        RouterHandle* h = GetHandle(thisVal);
        if (!h || argc < 11) return JS_UNDEFINED;
        stroke::WorldDab d;
        double* fields[10] = { &d.x, &d.y, &d.pressure, &d.size, &d.dabOpacity, &d.rotation, &d.flow,
                               &d.velocity, &d.tiltX, &d.tiltY };
        for (int i = 0; i < 10; i++) JS_ToFloat64(c, fields[i], argv[i]);
        d.final = JS_ToBool(c, argv[10]) > 0;
        if (argc >= 14 && !JS_IsUndefined(argv[11])) {
            d.hasWet = true;
            JS_ToFloat64(c, &d.wet.pull, argv[11]);
            JS_ToFloat64(c, &d.wet.deposit, argv[12]);
            JS_ToFloat64(c, &d.wet.blurRadius, argv[13]);
        }
        if (argc >= 15 && !JS_IsUndefined(argv[14])) JS_ToFloat64(c, &d.roundness, argv[14]);
        h->router->Route(d);
        return h->router->Aborted() ? JS_EXCEPTION : JS_UNDEFINED;
    }, 15);

    // setContext(walk, hasSettings, recording, brushPreviewHeight, pixelSized?): void
    // walk: [{ id, brush, x, y, w, h, rotation, previewPad, headerOffset }]
    // in walk order (buildStrokeWalkList), every number already resolved.
    SetMethod(ctx, proto, "setContext", [](JSContext* c, ::JSValueConst thisVal, int argc, ::JSValueConst* argv) -> ::JSValue {
        RouterHandle* h = GetHandle(thisVal);
        if (!h || argc < 4 || !JS_IsArray(argv[0])) return JS_UNDEFINED;
        stroke::RouterContext context;
        uint32_t len = 0;
        ::JSValue lenVal = JS_GetPropertyStr(c, argv[0], "length");
        JS_ToUint32(c, &len, lenVal);
        JS_FreeValue(c, lenVal);
        context.walk.reserve(len);
        for (uint32_t i = 0; i < len; i++) {
            ::JSValue n = JS_GetPropertyUint32(c, argv[0], i);
            stroke::RouterNode node;
            ::JSValue idVal = JS_GetPropertyStr(c, n, "id");
            node.id = StringArg(c, idVal);
            JS_FreeValue(c, idVal);
            node.kind = BoolProp(c, n, "brush") ? stroke::RouterNode::Kind::Brush : stroke::RouterNode::Kind::Image;
            node.x = NumberProp(c, n, "x");
            node.y = NumberProp(c, n, "y");
            node.w = NumberProp(c, n, "w");
            node.h = NumberProp(c, n, "h");
            node.rotation = NumberProp(c, n, "rotation");
            node.previewPad = NumberProp(c, n, "previewPad");
            node.headerOffset = NumberProp(c, n, "headerOffset");
            JS_FreeValue(c, n);
            context.walk.push_back(std::move(node));
        }
        context.hasSettings = JS_ToBool(c, argv[1]) > 0;
        context.recording = JS_ToBool(c, argv[2]) > 0;
        JS_ToFloat64(c, &context.brushPreviewHeight, argv[3]);
        context.pixelSized = argc >= 5 && JS_ToBool(c, argv[4]) > 0;
        h->router->SetContext(std::move(context));
        return JS_UNDEFINED;
    }, 5);

    // resetStroke(): drop the stamp plans and the solo node.
    SetMethod(ctx, proto, "resetStroke", [](JSContext*, ::JSValueConst thisVal, int, ::JSValueConst*) -> ::JSValue {
        if (RouterHandle* h = GetHandle(thisVal)) h->router->ResetStroke();
        return JS_UNDEFINED;
    }, 0);

    // engineAdded(key) / engineRemoved(key) / enginesCleared():
    // the JS ActiveStrokes keys, mirrored.
    SetMethod(ctx, proto, "engineAdded", [](JSContext* c, ::JSValueConst thisVal, int argc, ::JSValueConst* argv) -> ::JSValue {
        RouterHandle* h = GetHandle(thisVal);
        if (h && argc >= 1) h->router->EngineAdded(StringArg(c, argv[0]));
        return JS_UNDEFINED;
    }, 1);
    SetMethod(ctx, proto, "engineRemoved", [](JSContext* c, ::JSValueConst thisVal, int argc, ::JSValueConst* argv) -> ::JSValue {
        RouterHandle* h = GetHandle(thisVal);
        if (h && argc >= 1) h->router->EngineRemoved(StringArg(c, argv[0]));
        return JS_UNDEFINED;
    }, 1);
    SetMethod(ctx, proto, "enginesCleared", [](JSContext*, ::JSValueConst thisVal, int, ::JSValueConst*) -> ::JSValue {
        if (RouterHandle* h = GetHandle(thisVal)) h->router->EnginesCleared();
        return JS_UNDEFINED;
    }, 0);

    // stats(): [native stamps, hook stamps] since the router was made.
    SetMethod(ctx, proto, "stats", [](JSContext* c, ::JSValueConst thisVal, int, ::JSValueConst*) -> ::JSValue {
        RouterHandle* h = GetHandle(thisVal);
        ::JSValue arr = JS_NewArray(c);
        JS_SetPropertyUint32(c, arr, 0, JS_NewFloat64(c, h ? static_cast<double>(h->router->NativeStamps()) : 0));
        JS_SetPropertyUint32(c, arr, 1, JS_NewFloat64(c, h ? static_cast<double>(h->router->HookStamps()) : 0));
        return arr;
    }, 0);

    JS_SetClassProto(ctx, g_routerClassId, proto);

    // The shared namespace: get it, or create it for the pieces after us.
    JSValue strokeNS = magerieNS.GetProperty("stroke");
    if (!strokeNS.IsObject()) {
        magerieNS.SetProperty("stroke", runtime.NewObject());
        strokeNS = magerieNS.GetProperty("stroke");
    }

    strokeNS.SetProperty("createDabRouter", runtime.NewFunction("createDabRouter",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            CanvasRegistry* canvases = svc ? svc->canvases : nullptr;
            if (!canvases || argc < 1 || !JS_IsObject(argv[0])) return JSValue(c, JS_NULL);
            ::JSValue obj = JS_NewObjectClass(c, g_routerClassId);
            if (JS_IsException(obj)) return JSValue(c, obj);
            auto* h = new RouterHandle();
            h->hooks.ctx = c;
            h->hooks.obj = JS_DupValue(c, argv[0]);
            h->router = std::make_unique<stroke::DabRouter>(*canvases, h->hooks);
            JS_SetOpaque(obj, h);
            return JSValue(c, obj);
        }));
}

} // namespace magerie
