// magerie.webpage (#1089): the Webpage node's renders. core/webpage/README.md.
#include "scripting/bindings/WebpageBindings.h"
#include "scripting/bindings/TestOnlyBindings.h"
#include "scripting/JSCallSafe.h"
#include "webpage/WebpageRenderer.h"
#include "record/Record.h"
#include "scripting/bindings/BindingServices.h"
#include "fs/LongPath.h"

#include <filesystem>

#include <string>
#include <vector>

namespace magerie {

WebpageBindingState::~WebpageBindingState() {
    *alive = false;
    std::vector<uint64_t> ids;
    for (auto& [id, cb] : callbacks) {
        ids.push_back(id);
        if (ctx) JS_FreeValue(ctx, cb);
    }
    callbacks.clear();
    for (uint64_t id : ids) {
        if (id < TakePlayer::kAskIdBase) GetWebpageRenderer().Cancel(id);
    }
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

double NumberProp(JSContext* c, ::JSValueConst obj, const char* name, double fallback) {
    ::JSValue v = JS_GetPropertyStr(c, obj, name);
    double out = fallback;
    if (JS_IsNumber(v)) JS_ToFloat64(c, &out, v);
    JS_FreeValue(c, v);
    return out;
}

// The callback held under `key`, called once with `r`, then let go. Nothing
// when it is gone (answered, or the state ended).
void Deliver(JSContext* c, uint64_t key, const WebpageRenderResult& r) {
    auto* st = JSRuntime::FindState<WebpageBindingState>(c);
    if (!st) return;
    auto it = st->callbacks.find(key);
    if (it == st->callbacks.end()) return;
    ::JSValue fn = it->second;
    st->callbacks.erase(it);
    ::JSValue res = JS_NewObject(c);
    JS_SetPropertyStr(c, res, "ok", JS_NewBool(c, r.ok));
    if (!r.error.empty()) JS_SetPropertyStr(c, res, "error", JS_NewString(c, r.error.c_str()));
    if (!r.path.empty()) JS_SetPropertyStr(c, res, "path", JS_NewString(c, r.path.c_str()));
    JS_SetPropertyStr(c, res, "pixelWidth", JS_NewInt32(c, r.pixelWidth));
    JS_SetPropertyStr(c, res, "pixelHeight", JS_NewInt32(c, r.pixelHeight));
    JS_SetPropertyStr(c, res, "cssHeight", JS_NewInt32(c, r.cssHeight));
    JS_SetPropertyStr(c, res, "capped", JS_NewBool(c, r.capped));
    JS_SetPropertyStr(c, res, "finalUrl", JS_NewString(c, r.finalUrl.c_str()));
    JS_SetPropertyStr(c, res, "title", JS_NewString(c, r.title.c_str()));
    JS_SetPropertyStr(c, res, "timedOut", JS_NewBool(c, r.timedOut));
    ::JSValue ret = SafeJSCall(c, fn, JS_UNDEFINED, 1, &res, "webpage capture callback");
    JS_FreeValue(c, ret);
    JS_FreeValue(c, res);
    JS_FreeValue(c, fn);
}

// While a take plays, the take's render answers (TakePlayer::AskWebRender):
// the page is never loaded. Its PNG is copied to the request's outPath, as a
// render writes it. Null otherwise.
TakePlayer* PlayingTake(JSContext* c) {
    const BindingServices* svc = JSRuntime::Services(c);
    return svc && svc->player && svc->player->AnswersWebRenders() ? svc->player : nullptr;
}

}  // namespace

void WebpageBindings::Register(JSRuntime& runtime, JSValue& magerieNS) {
    auto webpage = runtime.NewObject();

    // render({ url, width, height, scale?, timeoutMs?, fullPage?, outPath, html? }, cb) -> id
    // cb({ ok, error?, path?, pixelWidth, pixelHeight, cssHeight, capped, finalUrl, title, timedOut })
    // on the main thread, once. `html` renders markup instead of fetching
    // (test mode only).
    webpage.SetProperty("render", runtime.NewFunction("render",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 2 || !JS_IsObject(argv[0]) || !JS_IsFunction(c, argv[1])) return JSValue(c, JS_NewInt32(c, 0));
            auto* state = JSRuntime::FindState<WebpageBindingState>(c);
            if (!state) return JSValue(c, JS_NewInt32(c, 0));
            state->ctx = c;
            WebpageRenderRequest req;
            req.url = StringProp(c, argv[0], "url");
            req.cssWidth = (int)NumberProp(c, argv[0], "width", 0);
            req.cssHeight = (int)NumberProp(c, argv[0], "height", 0);
            req.scale = (float)NumberProp(c, argv[0], "scale", 2.0);
            req.timeoutMs = (int)NumberProp(c, argv[0], "timeoutMs", 15000);
            {
                ::JSValue fp = JS_GetPropertyStr(c, argv[0], "fullPage");
                req.fullPage = JS_ToBool(c, fp) == 1;
                JS_FreeValue(c, fp);
            }
            req.outPath = StringProp(c, argv[0], "outPath");
            req.html = StringProp(c, argv[0], "html");
            if (req.cssWidth < 16 || req.cssHeight < 16 || req.cssWidth > 8192 || req.cssHeight > 8192
                || req.scale <= 0 || req.scale > 4 || req.outPath.empty())
                return JSValue(c, JS_NewInt32(c, 0));
            ::JSValue cb = JS_DupValue(c, argv[1]);
            // The id is known only once Render returns, and a refusal answers
            // inside it: hold the callback under a provisional key first.
            static uint64_t provisional = 0;
            const uint64_t key = (1ull << 63) | ++provisional;
            state->callbacks[key] = cb;
            if (TakePlayer* take = PlayingTake(c)) {
                auto slot = std::make_shared<uint64_t>(key);
                const std::string outPath = req.outPath, url = req.url;
                const uint64_t id = take->AskWebRender(req.url, [c, slot, alive = std::weak_ptr<bool>(state->alive), outPath, url](const TakeDialogAnswer& a) {
                    auto live = alive.lock();
                    if (!live || !*live) return;
                    WebpageRenderResult r;
                    r.ok = a.ok;
                    r.error = a.error;
                    r.cssHeight = a.cssHeight;
                    r.title = a.title;
                    r.timedOut = a.timedOut;
                    r.capped = a.capped;
                    r.finalUrl = url;
                    if (a.ok) {
                        std::error_code ec;
                        std::filesystem::copy_file(OsFsPath(a.path), OsFsPath(outPath), std::filesystem::copy_options::overwrite_existing, ec);
                        if (ec) {
                            r.ok = false;
                            r.error = "The take's render of this page could not be copied";
                        } else {
                            r.path = outPath;
                        }
                    }
                    Deliver(c, *slot, r);
                });
                // Still waiting: under the id the take gave.
                auto it = state->callbacks.find(key);
                if (it != state->callbacks.end() && id) {
                    state->callbacks[id] = it->second;
                    state->callbacks.erase(it);
                    *slot = id;
                }
                return JSValue(c, JS_NewFloat64(c, (double)id));
            }
            uint64_t* idSlot = new uint64_t(key);
            const uint64_t id = GetWebpageRenderer().Render(req, [c, idSlot](const WebpageRenderResult& r) {
                const uint64_t k = *idSlot;
                delete idSlot;
                Deliver(c, k, r);
            });
            // Still pending (not answered inside Render): re-key under the real id.
            auto it = state->callbacks.find(key);
            if (it != state->callbacks.end()) {
                state->callbacks[id] = it->second;
                state->callbacks.erase(it);
                *idSlot = id;
            }
            return JSValue(c, JS_NewFloat64(c, (double)id));
        }));

    webpage.SetProperty("cancel", runtime.NewFunction("cancel",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1 || !JS_IsNumber(argv[0])) return JSValue(c, JS_UNDEFINED);
            double id = 0;
            JS_ToFloat64(c, &id, argv[0]);
            if (id >= (double)TakePlayer::kAskIdBase) {
                // A playing take's render: answered "Cancelled" by the take.
                const BindingServices* svc = JSRuntime::Services(c);
                if (svc && svc->player) svc->player->CancelAsk((uint64_t)id);
            } else if (id > 0) {
                GetWebpageRenderer().Cancel((uint64_t)id);
            }
            return JSValue(c, JS_UNDEFINED);
        }));

    SetTestOnlyProperty(webpage, "_isRenderableUrlForTests", runtime.NewFunction("_isRenderableUrlForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) return JSValue(c, JS_NULL);
            const char* s = JS_ToCString(c, argv[0]);
            if (!s) return JSValue(c, JS_NULL);
            std::string why;
            const bool ok = IsRenderableWebUrl(s, &why);
            JS_FreeCString(c, s);
            return JSValue(c, ok ? JS_NewString(c, "") : JS_NewString(c, why.c_str()));
        }));

    RegisterWebProxyTestAPIs(runtime, webpage);

    magerieNS.SetProperty("webpage", std::move(webpage));
}

} // namespace magerie
