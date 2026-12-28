#include "scripting/bindings/UpdaterBindings.h"
#include "scripting/JSBoundary.h"

#include "async/MainThreadQueue.h"
#include "scripting/JSCallSafe.h"
#include "scripting/bindings/TestOnlyBindings.h"
#include "runtime/PlatformServices.h"
#include "updater/FeedToken.h"

#include <memory>
#include <stdexcept>
#include <string>

namespace magerie {

UpdaterBindingState::~UpdaterBindingState() {
    // Mirror the ProgressBindingState teardown contract: unhook every
    // subscriber from the IUpdater singleton first (so no further
    // notifications fire), then drop our JSValue refs while the JSContext
    // is still alive (JSRuntime::DestroyStates runs before the context goes).
    std::unique_lock<std::mutex> lk(subscribersMu);
    auto victims = std::move(subscribers);
    subscribers.clear();
    lk.unlock();

    for (auto& kv : victims) {
        GetUpdater().Unsubscribe(kv.first);
        auto& h = *kv.second;
        if (h.ctx) {
            JS_FreeValue(h.ctx, h.callback);
            h.ctx = nullptr;
            h.callback = JS_UNDEFINED;
        }
    }
}

namespace {

UpdaterBindingState* GetState(JSContext* ctx) {
    return JSRuntime::FindState<UpdaterBindingState>(ctx);
}

} // namespace

void UpdaterBindings::Register(JSRuntime& runtime, JSValue& magerieNS) {
    auto updaterNS = runtime.NewObject();

    updaterNS.SetProperty("checkForUpdates", runtime.NewFunction("checkForUpdates",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            GetUpdater().CheckForUpdates();
            return JSValue(c, JS_UNDEFINED);
        }));

    // magerie.updater.state: "idle" | "downloading" | "ready"  (read-only)
    JS_DefinePropertyGetSet(runtime.GetContext(), updaterNS.Raw(),
        JS_NewAtom(runtime.GetContext(), "state"),
        NewGuardedCFunction(runtime.GetContext(),
            [](JSContext* c, ::JSValue, int, ::JSValue*) -> ::JSValue {
                return JS_NewString(c, UpdaterStateToString(GetUpdater().GetState()));
            }, "getState", 0),
        JS_UNDEFINED,
        JS_PROP_HAS_GET);

    updaterNS.SetProperty("installPendingUpdate", runtime.NewFunction("installPendingUpdate",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            GetUpdater().InstallPendingUpdate();
            return JSValue(c, JS_UNDEFINED);
        }));

    // The platform updater (Sparkle on Mac) fires state callbacks on
    // whichever thread its delegate runs on — Sparkle internally uses
    // background queues for downloads / appcast fetches, so we cannot
    // assume the JS thread. Marshal via MainThreadQueue::Post before
    // invoking the JS callback.
    //
    // SubscriberHandle (shared_ptr) is held by both the updater lambda
    // and UpdaterBindingState::subscribers; unsubscribe() drops both.
    // Lifecycle mirrors ProgressBindings exactly.
    updaterNS.SetProperty("onStateChanged", runtime.NewFunction("onStateChanged",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1 || !JS_IsFunction(c, argv[0])) {
                return JSValue(c, JS_UNDEFINED);
            }
            auto* state = GetState(c);
            if (!state) return JSValue(c, JS_UNDEFINED);

            ::JSValue cb = JS_DupValue(c, argv[0]);
            auto handle = std::make_shared<UpdaterBindingState::SubscriberHandle>(c, cb, 0);

            uint64_t subId = GetUpdater().Subscribe(
                [handle](UpdaterState s) {
                    if (!handle->ctx) return; // unhooked
                    // Marshal to main thread — Sparkle delegates fire off
                    // background queues, but the JS context is main-only.
                    MainThreadQueue::Post([handle, s]() {
                        JSContext* ctx = handle->ctx;
                        if (!ctx) return; // teardown raced us
                        ::JSValue arg = JS_NewString(ctx, UpdaterStateToString(s));
                        ::JSValue result = SafeJSCall(ctx, handle->callback,
                                                      JS_UNDEFINED, 1, &arg, "updater onStateChanged");
                        JS_FreeValue(ctx, result);
                        JS_FreeValue(ctx, arg);
                    });
                });

            handle->updaterSubId = subId;
            {
                std::lock_guard<std::mutex> lk(state->subscribersMu);
                state->subscribers[subId] = handle;
            }

            ::JSValue resultObj = JS_NewObject(c);
            JS_SetPropertyStr(c, resultObj, "_subId",
                              JS_NewInt64(c, static_cast<int64_t>(subId)));
            JS_SetPropertyStr(c, resultObj, "unsubscribe",
                NewGuardedCFunction(c,
                    [](JSContext* ctx, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
                        ::JSValue subIdVal = JS_GetPropertyStr(ctx, thisVal, "_subId");
                        int64_t subId = 0;
                        JS_ToInt64(ctx, &subId, subIdVal);
                        JS_FreeValue(ctx, subIdVal);
                        if (subId <= 0) return JS_UNDEFINED;

                        auto* s = GetState(ctx);
                        if (!s) return JS_UNDEFINED;
                        uint64_t id = static_cast<uint64_t>(subId);
                        GetUpdater().Unsubscribe(id);
                        std::shared_ptr<UpdaterBindingState::SubscriberHandle> h;
                        {
                            std::lock_guard<std::mutex> lk(s->subscribersMu);
                            auto it = s->subscribers.find(id);
                            if (it != s->subscribers.end()) {
                                h = it->second;
                                s->subscribers.erase(it);
                            }
                        }
                        if (h) {
                            h->ctx = nullptr;
                            if (!JS_IsUndefined(h->callback)) {
                                JS_FreeValue(ctx, h->callback);
                                h->callback = JS_UNDEFINED;
                            }
                        }
                        return JS_UNDEFINED;
                    }, "unsubscribe", 0));
            return JSValue(c, resultObj);
        }));

    SetTestOnlyProperty(updaterNS, "_feedUrlForTests", runtime.NewFunction("_feedUrlForTests",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            const std::string url = GetUpdateFeedUrl("mac/appcast.xml");
            return JSValue(c, JS_NewStringLen(c, url.data(), url.size()));
        }));

    SetTestOnlyProperty(updaterNS, "_withoutFeedTokenForTests", runtime.NewFunction("_withoutFeedTokenForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            size_t length = 0;
            const char* text = argc >= 1 ? JS_ToCStringLen(c, &length, argv[0]) : nullptr;
            if (!text) return JSValue(c, JS_UNDEFINED);
            const std::string safe = WithoutFeedToken(std::string(text, length));
            JS_FreeCString(c, text);
            return JSValue(c, JS_NewStringLen(c, safe.data(), safe.size()));
        }));

    SetTestOnlyProperty(updaterNS, "_feedTokenForTests", runtime.NewFunction("_feedTokenForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const bool beforeInstall = argc >= 1 && JS_ToBool(c, argv[0]);
            if (beforeInstall) SetPlatformHiddenForTests(true);
            const std::string token = GetUpdateFeedToken();
            if (beforeInstall) SetPlatformHiddenForTests(false);
            return JSValue(c, JS_NewStringLen(c, token.data(), token.size()));
        }));

    SetTestOnlyProperty(updaterNS, "_lookupBeforeInstallForTests", runtime.NewFunction("_lookupBeforeInstallForTests",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            std::string error;
            SetPlatformHiddenForTests(true);
            try {
                (void)GetUpdater();
            } catch (const std::logic_error& e) {
                error = e.what();
            }
            SetPlatformHiddenForTests(false);
            return JSValue(c, JS_NewStringLen(c, error.data(), error.size()));
        }));

    SetTestOnlyProperty(updaterNS, "_commandForTests", runtime.NewFunction("_commandForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const char* s = argc >= 1 ? JS_ToCString(c, argv[0]) : nullptr;
            const std::string command = s ? s : "";
            if (s) JS_FreeCString(c, s);
            return JSValue(c, JS_NewBool(c, GetUpdater().CommandForTests(command)));
        }));

    magerieNS.SetProperty("updater", std::move(updaterNS));
}

} // namespace magerie
