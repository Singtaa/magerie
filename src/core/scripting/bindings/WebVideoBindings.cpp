// magerie.webVideo: live official players for YouTube and Vimeo links in a
// Webpage node. core/webvideo/README.md; js/src/magerie-webvideo.d.ts.
#include "scripting/bindings/WebVideoBindings.h"
#include "scripting/bindings/BindingServices.h"
#include "scripting/bindings/ElementBindings.h"
#include "scripting/bindings/TestOnlyBindings.h"
#include "scripting/JSCallSafe.h"
#include "webvideo/WebVideoHost.h"

#include <string>
#include <vector>

namespace magerie {

WebVideoBindingState::~WebVideoBindingState() {
    if (host) {
        host->SetEventSink(nullptr);
        host->SetLookup(nullptr);
        for (auto& [id, cb] : callbacks) host->Close(id);
    }
    if (ctx) {
        for (auto& [id, cb] : callbacks) JS_FreeValue(ctx, cb);
    }
    callbacks.clear();
}

namespace {

std::string StringProp(JSContext* c, ::JSValueConst obj, const char* name) {
    ::JSValue v = JS_GetPropertyStr(c, obj, name);
    std::string out;
    if (JS_IsString(v)) {
        size_t len = 0;
        if (const char* s = JS_ToCStringLen(c, &len, v)) {
            out.assign(s, len);
            JS_FreeCString(c, s);
        }
    }
    JS_FreeValue(c, v);
    return out;
}

int IdArg(JSContext* c, int argc, ::JSValue* argv) {
    if (argc < 1 || !JS_IsNumber(argv[0])) return 0;
    int32_t id = 0;
    JS_ToInt32(c, &id, argv[0]);
    return id;
}

double NumArg(JSContext* c, ::JSValue v) {
    double d = 0;
    JS_ToFloat64(c, &d, v);
    return d;
}

WebVideoHost* HostOf(JSContext* c) {
    const BindingServices* svc = JSRuntime::Services(c);
    return svc ? svc->webVideo : nullptr;
}

// Hook the host to this runtime once: the element lookup the follow uses,
// and the sink that turns player events into JS callbacks.
WebVideoBindingState* Attach(JSContext* c) {
    auto* state = JSRuntime::FindState<WebVideoBindingState>(c);
    WebVideoHost* host = HostOf(c);
    if (!state || !host) return nullptr;
    if (state->host == host) return state;
    state->ctx = c;
    state->host = host;
    host->SetLookup([c](const std::string& testId) { return ElementBindings::FindByTestId(c, testId); });
    host->SetEventSink([c](int id, const WebVideoEvent& e) {
        auto* st = JSRuntime::FindState<WebVideoBindingState>(c);
        if (!st) return;
        auto it = st->callbacks.find(id);
        if (it == st->callbacks.end()) return;
        ::JSValue fn = JS_DupValue(c, it->second);
        ::JSValue ev = JS_NewObject(c);
        JS_SetPropertyStr(c, ev, "type", JS_NewString(c, e.type.c_str()));
        if (e.type == "error" || e.type == "frameReport") JS_SetPropertyStr(c, ev, "message", JS_NewString(c, e.message.c_str()));
        if (e.type == "openExternal") JS_SetPropertyStr(c, ev, "url", JS_NewString(c, e.url.c_str()));
        ::JSValue ret = SafeJSCall(c, fn, JS_UNDEFINED, 1, &ev, "webVideo event callback");
        JS_FreeValue(c, ret);
        JS_FreeValue(c, ev);
        JS_FreeValue(c, fn);
    });
    return state;
}

}  // namespace

void WebVideoBindings::Register(JSRuntime& runtime, JSValue& magerieNS) {
    auto webVideo = runtime.NewObject();

    webVideo.SetProperty("maxLive", runtime.NewFunction("maxLive",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            WebVideoHost* host = HostOf(c);
            return JSValue(c, JS_NewInt32(c, host ? host->MaxLive() : 0));
        }));

    // open({ anchorTestId, html, baseUrl, ownerTestId?, frameStyle? }, onEvent) -> id (0 = refused)
    webVideo.SetProperty("open", runtime.NewFunction("open",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 2 || !JS_IsObject(argv[0]) || !JS_IsFunction(c, argv[1])) return JSValue(c, JS_NewInt32(c, 0));
            auto* state = Attach(c);
            if (!state) return JSValue(c, JS_NewInt32(c, 0));
            const int id = state->host->Open(StringProp(c, argv[0], "anchorTestId"), StringProp(c, argv[0], "html"),
                                             StringProp(c, argv[0], "baseUrl"), StringProp(c, argv[0], "ownerTestId"),
                                             StringProp(c, argv[0], "frameStyle"));
            if (id > 0) state->callbacks[id] = JS_DupValue(c, argv[1]);
            return JSValue(c, JS_NewInt32(c, id));
        }));

    webVideo.SetProperty("setShown", runtime.NewFunction("setShown",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const int id = IdArg(c, argc, argv);
            if (WebVideoHost* host = HostOf(c); host && id > 0 && argc >= 2) host->SetShown(id, JS_ToBool(c, argv[1]) == 1);
            return JSValue(c, JS_UNDEFINED);
        }));

    webVideo.SetProperty("pause", runtime.NewFunction("pause",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const int id = IdArg(c, argc, argv);
            if (WebVideoHost* host = HostOf(c); host && id > 0) host->Pause(id);
            return JSValue(c, JS_UNDEFINED);
        }));

    webVideo.SetProperty("setPassthroughBottom", runtime.NewFunction("setPassthroughBottom",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const int id = IdArg(c, argc, argv);
            if (WebVideoHost* host = HostOf(c); host && id > 0) host->SetPassthroughBottom(id, (float)(argc > 1 && JS_IsNumber(argv[1]) ? NumArg(c, argv[1]) : 0.0));
            return JSValue(c, JS_UNDEFINED);
        }));

    webVideo.SetProperty("click", runtime.NewFunction("click",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const int id = IdArg(c, argc, argv);
            WebVideoHost* host = HostOf(c);
            if (!host || id <= 0 || argc < 3) return JSValue(c, JS_FALSE);
            const bool ok = host->Click(id, (float)(argc > 1 && JS_IsNumber(argv[1]) ? NumArg(c, argv[1]) : 0.0), (float)(argc > 2 && JS_IsNumber(argv[2]) ? NumArg(c, argv[2]) : 0.0), (int)(argc > 3 && JS_IsNumber(argv[3]) ? NumArg(c, argv[3]) : 1.0));
            return JSValue(c, JS_NewBool(c, ok));
        }));

    webVideo.SetProperty("close", runtime.NewFunction("close",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const int id = IdArg(c, argc, argv);
            auto* state = JSRuntime::FindState<WebVideoBindingState>(c);
            if (WebVideoHost* host = HostOf(c); host && id > 0) host->Close(id);
            if (state) {
                auto it = state->callbacks.find(id);
                if (it != state->callbacks.end()) {
                    JS_FreeValue(c, it->second);
                    state->callbacks.erase(it);
                }
            }
            return JSValue(c, JS_UNDEFINED);
        }));

    SetTestOnlyProperty(webVideo, "_followCostUsForTests", runtime.NewFunction("_followCostUsForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            int32_t runs = 100;
            if (argc >= 1 && JS_IsNumber(argv[0])) JS_ToInt32(c, &runs, argv[0]);
            WebVideoHost* host = HostOf(c);
            return JSValue(c, JS_NewFloat64(c, host ? host->FollowCostUsForTests(runs) : 0.0));
        }));

    SetTestOnlyProperty(webVideo, "_takesPressAtForTests", runtime.NewFunction("_takesPressAtForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            WebVideoHost* host = HostOf(c);
            const bool takes = host && argc >= 2 && host->TakesPressAtForTests((float)(argc > 0 && JS_IsNumber(argv[0]) ? NumArg(c, argv[0]) : 0.0), (float)(argc > 1 && JS_IsNumber(argv[1]) ? NumArg(c, argv[1]) : 0.0));
            return JSValue(c, JS_NewBool(c, takes));
        }));

    SetTestOnlyProperty(webVideo, "_eventForTests", runtime.NewFunction("_eventForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            int32_t id = 0;
            if (argc < 2 || JS_ToInt32(c, &id, argv[0]) < 0) return JSValue(c, JS_UNDEFINED);
            WebVideoHost* host = HostOf(c);
            const char* type = JS_ToCString(c, argv[1]);
            if (host && type) host->EventForTests(id, WebVideoEvent{type, "", ""});
            if (type) JS_FreeCString(c, type);
            return JSValue(c, JS_UNDEFINED);
        }));

    SetTestOnlyProperty(webVideo, "_liveForTests", runtime.NewFunction("_liveForTests",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            ::JSValue arr = JS_NewArray(c);
            WebVideoHost* host = HostOf(c);
            if (!host) return JSValue(c, arr);
            uint32_t i = 0;
            for (const auto& p : host->LiveForTests()) {
                ::JSValue o = JS_NewObject(c);
                JS_SetPropertyStr(c, o, "id", JS_NewInt32(c, p.id));
                JS_SetPropertyStr(c, o, "anchorTestId", JS_NewString(c, p.anchorTestId.c_str()));
                JS_SetPropertyStr(c, o, "x", JS_NewFloat64(c, p.rect.x));
                JS_SetPropertyStr(c, o, "y", JS_NewFloat64(c, p.rect.y));
                JS_SetPropertyStr(c, o, "width", JS_NewFloat64(c, p.rect.width));
                JS_SetPropertyStr(c, o, "height", JS_NewFloat64(c, p.rect.height));
                JS_SetPropertyStr(c, o, "shown", JS_NewBool(c, p.shown));
                JS_SetPropertyStr(c, o, "resumes", JS_NewInt32(c, p.resumes));
                JS_SetPropertyStr(c, o, "clicks", JS_NewInt32(c, p.clicks));
                JS_SetPropertyStr(c, o, "passthroughBottom", JS_NewFloat64(c, p.passthroughBottom));
                JS_SetPropertyStr(c, o, "loaded", JS_NewBool(c, p.loaded));
                JS_SetPropertyUint32(c, arr, i++, o);
            }
            return JSValue(c, arr);
        }));

    magerieNS.SetProperty("webVideo", std::move(webVideo));
}

} // namespace magerie
