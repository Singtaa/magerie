#include "scripting/bindings/StrokeCoordinatorBindings.h"
#include "scripting/JSBoundary.h"

#include "scripting/bindings/StrokeRouterBindings.h"
#include "scripting/bindings/StrokeSettingsJs.h"
#include "scripting/JSCallSafe.h"
#include "stroke/DabRouter.h"
#include "stroke/StrokeCoordinator.h"

#include <cstdint>
#include <exception>
#include <functional>
#include <memory>
#include <optional>
#include <string>

// magerie.stroke.Coordinator (#770 P1): the native StrokeCoordinator as a JS
// class. One instance per JS facade (js/src/brush/nativeStrokeCoordinator.ts),
// which owns the JS-only parts of the API (the stroke id -> seed hash, the
// default clock) and calls these methods with JS's own argument defaults
// already applied.
//
// Lifetime: the native coordinator lives in the object's opaque Holder and
// dies in its finalizer. The three callbacks are held as dup'd JSValues and
// reported to the cycle collector through gc_mark, so a callback closing over
// the facade (which holds this object) is a collectable cycle, not a leak.
//
// Dabs go to EITHER a JS onDab function (one JS object per dab) OR a native
// dab router (magerie.stroke.createDabRouter's handle): with a router the
// dab never becomes a JS object; the router calls its own JS hooks, and when
// one throws (router->Aborted()) the native call stops and the method
// returns the router's pending exception.
//
// Callbacks run through SafeJSCall. A callback that throws aborts the native
// call in progress (a C++ unwind back to the method), and the method returns
// the pending exception: the same as the JS engine, where a throw inside
// onDab propagates out of strokeTo with the walk half done.

namespace magerie {

namespace {

using stroke::DeviceClass;
using stroke::StrokeCoordinator;
using stroke::WorldDab;

JSClassID g_classId = 0;
int64_t g_liveCount = 0;  // test affordance: Coordinator.liveCount()

// A JS callback threw: unwind the native call back to the binding method,
// which returns JS_EXCEPTION with the callback's exception still pending.
struct CallbackThrew {};

// The dab object's keys, in the order JS builds them (StrokeCoordinator.ts
// fireDab), so a native dab has the same shape (and key order) as a JS one.
enum DabKey { kX, kY, kPressure, kSize, kDabOpacity, kRotation, kRoundness, kFlow, kVelocity, kTiltX, kTiltY, kFinal, kWet,
              kPull, kDeposit, kBlurRadius, kKeyCount };
const char* const kDabKeyNames[kKeyCount] = {
    "x", "y", "pressure", "size", "dabOpacity", "rotation", "roundness", "flow", "velocity", "tiltX", "tiltY", "final", "wet",
    "pull", "deposit", "blurRadius",
};

struct Holder {
    JSContext* ctx = nullptr;
    // The first constructor argument, kept alive for the coordinator's
    // lifetime: the onDab function, or the router handle.
    ::JSValue onDab = JS_UNDEFINED;
    stroke::DabRouter* router = nullptr;  // owned by the handle in `onDab`
    ::JSValue onBeforeRestamp = JS_UNDEFINED;  // undefined when not a function
    ::JSValue clock = JS_UNDEFINED;            // undefined when not a function
    JSAtom atoms[kKeyCount] = {};
    // Inside a native call that runs callbacks (begin / strokeTo / end /
    // tick / settle). A callback re-entering one of those would mutate the
    // vectors the outer call is walking: refused with a TypeError.
    bool busy = false;
    std::unique_ptr<StrokeCoordinator> coord;
};

void Define(JSContext* ctx, ::JSValue obj, JSAtom key, ::JSValue v) {
    JS_DefinePropertyValue(ctx, obj, key, v, JS_PROP_C_W_E);
}

// The dab as JS's fireDab builds it: every value a JS number from the double,
// `final` a boolean, `wet` an object or present-and-undefined, `roundness`
// only on an oval dab.
::JSValue MakeDab(Holder* h, const WorldDab& d) {
    JSContext* c = h->ctx;
    ::JSValue o = JS_NewObject(c);
    Define(c, o, h->atoms[kX], JS_NewFloat64(c, d.x));
    Define(c, o, h->atoms[kY], JS_NewFloat64(c, d.y));
    Define(c, o, h->atoms[kPressure], JS_NewFloat64(c, d.pressure));
    Define(c, o, h->atoms[kSize], JS_NewFloat64(c, d.size));
    Define(c, o, h->atoms[kDabOpacity], JS_NewFloat64(c, d.dabOpacity));
    Define(c, o, h->atoms[kRotation], JS_NewFloat64(c, d.rotation));
    if (d.roundness != 1.0) Define(c, o, h->atoms[kRoundness], JS_NewFloat64(c, d.roundness));
    Define(c, o, h->atoms[kFlow], JS_NewFloat64(c, d.flow));
    Define(c, o, h->atoms[kVelocity], JS_NewFloat64(c, d.velocity));
    Define(c, o, h->atoms[kTiltX], JS_NewFloat64(c, d.tiltX));
    Define(c, o, h->atoms[kTiltY], JS_NewFloat64(c, d.tiltY));
    Define(c, o, h->atoms[kFinal], JS_NewBool(c, d.final));
    ::JSValue wet = JS_UNDEFINED;
    if (d.hasWet) {
        wet = JS_NewObject(c);
        Define(c, wet, h->atoms[kPull], JS_NewFloat64(c, d.wet.pull));
        Define(c, wet, h->atoms[kDeposit], JS_NewFloat64(c, d.wet.deposit));
        Define(c, wet, h->atoms[kBlurRadius], JS_NewFloat64(c, d.wet.blurRadius));
    }
    Define(c, o, h->atoms[kWet], wet);
    return o;
}

void OnDab(Holder* h, const WorldDab& d) {
    if (h->router) {
        h->router->Route(d);
        if (h->router->Aborted()) throw CallbackThrew{};
        return;
    }
    ::JSValue dab = MakeDab(h, d);
    // Propagating: Guarded() returns the throw to the JS that called the coordinator.
    ::JSValue r = SafeJSCallPropagating(h->ctx, h->onDab, JS_UNDEFINED, 1, &dab);
    JS_FreeValue(h->ctx, dab);
    if (JS_IsException(r)) throw CallbackThrew{};
    JS_FreeValue(h->ctx, r);
}

void OnBeforeRestamp(Holder* h) {
    // Propagating: Guarded() returns the throw to the JS that called the coordinator.
    ::JSValue r = SafeJSCallPropagating(h->ctx, h->onBeforeRestamp, JS_UNDEFINED, 0, nullptr);
    if (JS_IsException(r)) throw CallbackThrew{};
    JS_FreeValue(h->ctx, r);
}

double Clock(Holder* h) {
    // Propagating: Guarded() returns the throw to the JS that called the coordinator.
    ::JSValue r = SafeJSCallPropagating(h->ctx, h->clock, JS_UNDEFINED, 0, nullptr);
    if (JS_IsException(r)) throw CallbackThrew{};
    double ms = 0;
    const int rc = JS_ToFloat64(h->ctx, &ms, r);
    JS_FreeValue(h->ctx, r);
    if (rc < 0) throw CallbackThrew{};
    return ms;
}

void Finalize(::JSRuntime* rt, ::JSValue val) noexcept {
    Holder* h = static_cast<Holder*>(JS_GetOpaque(val, g_classId));
    if (!h) return;
    h->coord.reset();
    JS_FreeValueRT(rt, h->onDab);
    JS_FreeValueRT(rt, h->onBeforeRestamp);
    JS_FreeValueRT(rt, h->clock);
    for (JSAtom a : h->atoms) JS_FreeAtomRT(rt, a);
    delete h;
    g_liveCount--;
}

void Mark(::JSRuntime* rt, ::JSValue val, JS_MarkFunc* markFunc) noexcept {
    Holder* h = static_cast<Holder*>(JS_GetOpaque(val, g_classId));
    if (!h) return;
    JS_MarkValue(rt, h->onDab, markFunc);
    JS_MarkValue(rt, h->onBeforeRestamp, markFunc);
    JS_MarkValue(rt, h->clock, markFunc);
}

JSClassDef g_classDef = {"StrokeCoordinator", Finalize, Mark, nullptr, nullptr};

Holder* Get(JSContext* ctx, ::JSValue thisVal) {
    return static_cast<Holder*>(JS_GetOpaque2(ctx, thisVal, g_classId));
}

::JSValue Arg(int argc, ::JSValue* argv, int i) {
    return i < argc ? argv[i] : JS_UNDEFINED;
}

// ToNumber, JS arithmetic's conversion (NaN, -0 and infinities untouched).
bool Num(JSContext* ctx, ::JSValue v, double& out) {
    return JS_ToFloat64(ctx, &out, v) >= 0;
}

// An optional number: JS `undefined` is absent.
bool OptNum(JSContext* ctx, ::JSValue v, std::optional<double>& out) {
    if (JS_IsUndefined(v)) {
        out.reset();
        return true;
    }
    double d = 0;
    if (!Num(ctx, v, d)) return false;
    out = d;
    return true;
}

DeviceClass ReadDeviceClass(JSContext* ctx, ::JSValue v) {
    // JS compares against "mouse" (and "touch"); anything else behaves as
    // "pen", the parameter default.
    if (!JS_IsString(v)) return DeviceClass::Pen;
    const char* s = JS_ToCString(ctx, v);
    if (!s) {
        JS_FreeValue(ctx, JS_GetException(ctx));
        return DeviceClass::Pen;
    }
    const std::string str(s);
    JS_FreeCString(ctx, s);
    if (str == "mouse") return DeviceClass::Mouse;
    if (str == "touch") return DeviceClass::Touch;
    return DeviceClass::Pen;
}

const char* DeviceClassName(DeviceClass dc) {
    switch (dc) {
        case DeviceClass::Mouse: return "mouse";
        case DeviceClass::Touch: return "touch";
        case DeviceClass::Pen: break;
    }
    return "pen";
}

// Runs `fn` (a native call that may fire callbacks) with the re-entry guard
// and the callback-exception unwind.
template <typename Fn>
::JSValue Guarded(JSContext* ctx, Holder* h, const char* method, Fn&& fn) {
    if (h->busy) {
        return JS_ThrowTypeError(ctx, "magerie.stroke.Coordinator.%s: called from inside one of its own callbacks",
                                 method);
    }
    h->busy = true;
    ::JSValue result = JS_UNDEFINED;
    try {
        result = fn();
    } catch (const CallbackThrew&) {
        result = JS_EXCEPTION;
    } catch (const std::exception& e) {
        result = JS_ThrowInternalError(ctx, "magerie.stroke.Coordinator.%s: %s", method, e.what());
    }
    h->busy = false;
    return result;
}

// new Coordinator(onDab | router, onBeforeRestamp?, clock?)
::JSValue Construct(JSContext* ctx, ::JSValue newTarget, int argc, ::JSValue* argv) {
    ::JSValue onDab = Arg(argc, argv, 0);
    stroke::DabRouter* router = JS_IsFunction(ctx, onDab) ? nullptr : StrokeRouterBindings::FromHandle(onDab);
    if (!router && !JS_IsFunction(ctx, onDab)) {
        return JS_ThrowTypeError(ctx, "magerie.stroke.Coordinator: the first argument must be an onDab function or a dab router");
    }
    ::JSValue proto = JS_GetPropertyStr(ctx, newTarget, "prototype");
    if (JS_IsException(proto)) return proto;
    ::JSValue obj = JS_NewObjectProtoClass(ctx, proto, g_classId);
    JS_FreeValue(ctx, proto);
    if (JS_IsException(obj)) return obj;

    auto* h = new Holder();
    h->ctx = ctx;
    h->onDab = JS_DupValue(ctx, onDab);
    h->router = router;
    ::JSValue onBeforeRestamp = Arg(argc, argv, 1);
    ::JSValue clock = Arg(argc, argv, 2);
    if (JS_IsFunction(ctx, onBeforeRestamp)) h->onBeforeRestamp = JS_DupValue(ctx, onBeforeRestamp);
    if (JS_IsFunction(ctx, clock)) h->clock = JS_DupValue(ctx, clock);
    for (int i = 0; i < kKeyCount; i++) h->atoms[i] = JS_NewAtom(ctx, kDabKeyNames[i]);

    std::function<void()> restamp;
    if (!JS_IsUndefined(h->onBeforeRestamp)) restamp = [h]() { OnBeforeRestamp(h); };
    StrokeCoordinator::Clock clockFn;  // empty: the native wall clock
    if (!JS_IsUndefined(h->clock)) clockFn = [h]() { return Clock(h); };
    h->coord = std::make_unique<StrokeCoordinator>([h](const WorldDab& d) { OnDab(h, d); }, std::move(restamp),
                                                   std::move(clockFn));
    JS_SetOpaque(obj, h);
    g_liveCount++;
    return obj;
}

// beginStroke(x, y, pressure, settings, seed, time, tiltX, tiltY, deviceClass, routeB)
::JSValue BeginStroke(JSContext* ctx, ::JSValue thisVal, int argc, ::JSValue* argv) {
    Holder* h = Get(ctx, thisVal);
    if (!h) return JS_EXCEPTION;
    double x = 0, y = 0, pressure = 0, tiltX = 0, tiltY = 0;
    uint32_t seed = 0;
    std::optional<double> time;
    if (!Num(ctx, Arg(argc, argv, 0), x) || !Num(ctx, Arg(argc, argv, 1), y) ||
        !Num(ctx, Arg(argc, argv, 2), pressure) || JS_ToUint32(ctx, &seed, Arg(argc, argv, 4)) < 0 ||
        !OptNum(ctx, Arg(argc, argv, 5), time) || !Num(ctx, Arg(argc, argv, 6), tiltX) ||
        !Num(ctx, Arg(argc, argv, 7), tiltY)) {
        return JS_EXCEPTION;
    }
    const DeviceClass dc = ReadDeviceClass(ctx, Arg(argc, argv, 8));
    // Route B (#770 P2): isStrokeRouteB() as the facade read it. ToBoolean,
    // undefined = false.
    const int routeB = JS_ToBool(ctx, Arg(argc, argv, 9));
    if (routeB < 0) return JS_EXCEPTION;
    return Guarded(ctx, h, "beginStroke", [&]() {
        // Read inside the guard: a getter on the settings object is JS too.
        const stroke::StrokeSettings settings = ReadStrokeSettings(ctx, Arg(argc, argv, 3));
        h->coord->BeginStroke(x, y, pressure, settings, seed, time, tiltX, tiltY, dc, routeB != 0);
        return JS_UNDEFINED;
    });
}

// strokeTo(x, y, pressure, time?, tiltX?, tiltY?, sampleTime?)
::JSValue StrokeTo(JSContext* ctx, ::JSValue thisVal, int argc, ::JSValue* argv) {
    Holder* h = Get(ctx, thisVal);
    if (!h) return JS_EXCEPTION;
    double x = 0, y = 0, pressure = 0;
    std::optional<double> time, tiltX, tiltY, sampleTime;
    if (!Num(ctx, Arg(argc, argv, 0), x) || !Num(ctx, Arg(argc, argv, 1), y) ||
        !Num(ctx, Arg(argc, argv, 2), pressure) || !OptNum(ctx, Arg(argc, argv, 3), time) ||
        !OptNum(ctx, Arg(argc, argv, 4), tiltX) || !OptNum(ctx, Arg(argc, argv, 5), tiltY) ||
        !OptNum(ctx, Arg(argc, argv, 6), sampleTime)) {
        return JS_EXCEPTION;
    }
    return Guarded(ctx, h, "strokeTo", [&]() {
        h->coord->StrokeTo(x, y, pressure, time, tiltX, tiltY, sampleTime);
        return JS_UNDEFINED;
    });
}

::JSValue EndStroke(JSContext* ctx, ::JSValue thisVal, int, ::JSValue*) {
    Holder* h = Get(ctx, thisVal);
    if (!h) return JS_EXCEPTION;
    return Guarded(ctx, h, "endStroke", [&]() {
        h->coord->EndStroke();
        return JS_UNDEFINED;
    });
}

::JSValue TickCatchup(JSContext* ctx, ::JSValue thisVal, int argc, ::JSValue* argv) {
    Holder* h = Get(ctx, thisVal);
    if (!h) return JS_EXCEPTION;
    double nowMs = 0;
    if (!Num(ctx, Arg(argc, argv, 0), nowMs)) return JS_EXCEPTION;
    return Guarded(ctx, h, "tickCatchup", [&]() {
        h->coord->TickCatchup(nowMs);
        return JS_UNDEFINED;
    });
}

::JSValue SettleTick(JSContext* ctx, ::JSValue thisVal, int argc, ::JSValue* argv) {
    Holder* h = Get(ctx, thisVal);
    if (!h) return JS_EXCEPTION;
    double nowMs = 0;
    if (!Num(ctx, Arg(argc, argv, 0), nowMs)) return JS_EXCEPTION;
    return Guarded(ctx, h, "settleTick", [&]() { return JS_NewBool(ctx, h->coord->SettleTick(nowMs)); });
}

::JSValue FinishSettle(JSContext* ctx, ::JSValue thisVal, int, ::JSValue*) {
    Holder* h = Get(ctx, thisVal);
    if (!h) return JS_EXCEPTION;
    return Guarded(ctx, h, "finishSettle", [&]() {
        h->coord->FinishSettle();
        return JS_UNDEFINED;
    });
}

// suppressEndTaper emits under route B (it drains the release queue), so it
// is guarded like the other emitting methods: a callback calling it is
// refused. Its one caller is QuickShape's onSnap, a dwell timer, never a dab
// callback.
::JSValue SuppressEndTaper(JSContext* ctx, ::JSValue thisVal, int, ::JSValue*) {
    Holder* h = Get(ctx, thisVal);
    if (!h) return JS_EXCEPTION;
    return Guarded(ctx, h, "suppressEndTaper", [&]() {
        h->coord->SuppressEndTaper();
        return JS_UNDEFINED;
    });
}

// The flag setters fire no callback and touch no buffer, so a callback may
// call them.

::JSValue SetCatchupEnabled(JSContext* ctx, ::JSValue thisVal, int argc, ::JSValue* argv) {
    Holder* h = Get(ctx, thisVal);
    if (!h) return JS_EXCEPTION;
    const int b = JS_ToBool(ctx, Arg(argc, argv, 0));
    if (b < 0) return JS_EXCEPTION;
    h->coord->SetCatchupEnabled(b != 0);
    return JS_UNDEFINED;
}

::JSValue SetSettleEnabled(JSContext* ctx, ::JSValue thisVal, int argc, ::JSValue* argv) {
    Holder* h = Get(ctx, thisVal);
    if (!h) return JS_EXCEPTION;
    const int b = JS_ToBool(ctx, Arg(argc, argv, 0));
    if (b < 0) return JS_EXCEPTION;
    h->coord->SetSettleEnabled(b != 0);
    return JS_UNDEFINED;
}

::JSValue GetIsActive(JSContext* ctx, ::JSValue thisVal, int, ::JSValue*) {
    Holder* h = Get(ctx, thisVal);
    if (!h) return JS_EXCEPTION;
    return JS_NewBool(ctx, h->coord->isActive());
}

::JSValue GetIsSettling(JSContext* ctx, ::JSValue thisVal, int, ::JSValue*) {
    Holder* h = Get(ctx, thisVal);
    if (!h) return JS_EXCEPTION;
    return JS_NewBool(ctx, h->coord->isSettling());
}

::JSValue GetDeviceClass(JSContext* ctx, ::JSValue thisVal, int, ::JSValue*) {
    Holder* h = Get(ctx, thisVal);
    if (!h) return JS_EXCEPTION;
    return JS_NewString(ctx, DeviceClassName(h->coord->deviceClass()));
}

::JSValue GetCatchupBufferLength(JSContext* ctx, ::JSValue thisVal, int, ::JSValue*) {
    Holder* h = Get(ctx, thisVal);
    if (!h) return JS_EXCEPTION;
    return JS_NewFloat64(ctx, (double)h->coord->catchupBufferLength());
}

::JSValue LiveCount(JSContext* ctx, ::JSValue, int, ::JSValue*) {
    return JS_NewFloat64(ctx, (double)g_liveCount);
}

void Method(JSContext* ctx, ::JSValue proto, const char* name, JSCFunction* fn, int length) {
    JS_DefinePropertyValueStr(ctx, proto, name, NewGuardedCFunction(ctx, fn, name, length),
                              JS_PROP_WRITABLE | JS_PROP_CONFIGURABLE);
}

void Getter(JSContext* ctx, ::JSValue proto, const char* name, JSCFunction* fn) {
    JSAtom atom = JS_NewAtom(ctx, name);
    JS_DefinePropertyGetSet(ctx, proto, atom, NewGuardedCFunction(ctx, fn, name, 0),
                            JS_UNDEFINED, JS_PROP_CONFIGURABLE);
    JS_FreeAtom(ctx, atom);
}

}  // namespace

void StrokeCoordinatorBindings::Register(JSRuntime& runtime, JSValue& magerieNS) {
    JSContext* ctx = runtime.GetContext();
    ::JSRuntime* rt = JS_GetRuntime(ctx);
    if (g_classId == 0) JS_NewClassID(rt, &g_classId);
    if (!JS_IsRegisteredClass(rt, g_classId)) JS_NewClass(rt, g_classId, &g_classDef);

    // The shared magerie.stroke object: other pieces add to it too.
    JSValue strokeNS = magerieNS.GetProperty("stroke");
    if (!strokeNS.IsObject()) {
        strokeNS = runtime.NewObject();
        magerieNS.SetProperty("stroke", strokeNS.Dup());
    }

    ::JSValue proto = JS_NewObject(ctx);
    Method(ctx, proto, "beginStroke", BeginStroke, 10);
    Method(ctx, proto, "strokeTo", StrokeTo, 7);
    Method(ctx, proto, "endStroke", EndStroke, 0);
    Method(ctx, proto, "tickCatchup", TickCatchup, 1);
    Method(ctx, proto, "settleTick", SettleTick, 1);
    Method(ctx, proto, "finishSettle", FinishSettle, 0);
    Method(ctx, proto, "suppressEndTaper", SuppressEndTaper, 0);
    Method(ctx, proto, "setCatchupEnabled", SetCatchupEnabled, 1);
    Method(ctx, proto, "setSettleEnabled", SetSettleEnabled, 1);
    Getter(ctx, proto, "isActive", GetIsActive);
    Getter(ctx, proto, "isSettling", GetIsSettling);
    Getter(ctx, proto, "deviceClass", GetDeviceClass);
    Getter(ctx, proto, "catchupBufferLength", GetCatchupBufferLength);

    ::JSValue ctor = NewGuardedCFunction(ctx, Construct, "Coordinator", 3, JS_CFUNC_constructor);
    JS_SetConstructor(ctx, ctor, proto);
    JS_SetClassProto(ctx, g_classId, proto);  // takes the proto reference
    JS_DefinePropertyValueStr(ctx, ctor, "liveCount", NewGuardedCFunction(ctx, LiveCount, "liveCount", 0),
                              JS_PROP_WRITABLE | JS_PROP_CONFIGURABLE);
    // Route B is in this build's native coordinator (the oracle's native-routeb
    // engine reads it for available()).
    JS_DefinePropertyValueStr(ctx, ctor, "routeB", JS_TRUE, JS_PROP_CONFIGURABLE);
    strokeNS.SetProperty("Coordinator", JSValue(ctx, ctor));
}

} // namespace magerie
