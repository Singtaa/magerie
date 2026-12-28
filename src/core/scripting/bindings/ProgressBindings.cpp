#include "scripting/bindings/ProgressBindings.h"
#include "scripting/JSBoundary.h"

#include "async/MainThreadQueue.h"
#include "scripting/JSCallSafe.h"

#include <memory>
#include <string>

namespace magerie {

ProgressBindingState::~ProgressBindingState() {
    // Walk subscribers under the lock, freeing the stored JSValue while
    // ctx is still valid (JSRuntime::DestroyStates runs before the context
    // goes). Null out ctx so any in-flight MainThreadQueue
    // lambdas that still hold a shared_ptr ref see a "dead" handle and
    // bail out.
    std::unique_lock<std::mutex> lk(subscribersMu);
    auto victims = std::move(subscribers);
    subscribers.clear();
    lk.unlock();

    for (auto& kv : victims) {
        // Unhook from the registry first so no further notifications run.
        registry.Unsubscribe(kv.first);
        auto& h = *kv.second;
        if (h.ctx) {
            JS_FreeValue(h.ctx, h.callback);
            h.ctx = nullptr;
            h.callback = JS_UNDEFINED;
        }
    }
    // `victims` drops its shared_ptr refs here; any registry-side lambdas
    // were already unsubscribed above, so they hold no refs. Any
    // surviving shared_ptr in a queued MainThreadQueue lambda keeps the
    // SubscriberHandle alive — but with ctx==nullptr, the lambda's body
    // sees that and skips, and the handle's destructor also skips
    // JS_FreeValue. Safe past JSRuntime teardown.
}

namespace {

ProgressBindingState* GetState(JSContext* ctx) {
    return JSRuntime::FindState<ProgressBindingState>(ctx);
}

const char* StatusToString(ProgressStatus s) {
    switch (s) {
        case ProgressStatus::Active:    return "active";
        case ProgressStatus::Cancelled: return "cancelled";
        case ProgressStatus::Failed:    return "failed";
        case ProgressStatus::Done:      return "done";
    }
    return "active";
}

::JSValue EntryToJS(JSContext* ctx, const ProgressEntry& e) {
    ::JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "id",           JS_NewInt64(ctx, static_cast<int64_t>(e.id)));
    JS_SetPropertyStr(ctx, obj, "label",        JS_NewString(ctx, e.label.c_str()));
    JS_SetPropertyStr(ctx, obj, "current",      JS_NewInt64(ctx, static_cast<int64_t>(e.current)));
    JS_SetPropertyStr(ctx, obj, "total",        JS_NewInt64(ctx, static_cast<int64_t>(e.total)));
    JS_SetPropertyStr(ctx, obj, "startedAtMs",  JS_NewInt64(ctx, e.startedAtMs));
    JS_SetPropertyStr(ctx, obj, "status",       JS_NewString(ctx, StatusToString(e.status)));
    if (e.status == ProgressStatus::Failed && !e.error.empty()) {
        JS_SetPropertyStr(ctx, obj, "error", JS_NewString(ctx, e.error.c_str()));
    }
    return obj;
}

::JSValue SnapshotToJS(JSContext* ctx, const ProgressRegistry::Snapshot& snap) {
    ::JSValue arr = JS_NewArray(ctx);
    for (size_t i = 0; i < snap.size(); i++) {
        ::JSValue entry = EntryToJS(ctx, snap[i]);
        JS_SetPropertyUint32(ctx, arr, static_cast<uint32_t>(i), entry);
    }
    return arr;
}

// Read an unsigned id from a JS arg. Returns 0 if invalid/missing — every
// public method treats id==0 as a no-op, which matches the registry's
// "unknown id → no-op" semantics.
uint64_t ReadId(JSContext* ctx, ::JSValue v) {
    if (JS_IsUndefined(v) || JS_IsNull(v)) return 0;
    int64_t i = 0;
    if (JS_ToInt64(ctx, &i, v) != 0) return 0;
    return (i > 0) ? static_cast<uint64_t>(i) : 0;
}

uint64_t ReadOptionalU64(JSContext* ctx, ::JSValue v, uint64_t fallback) {
    if (JS_IsUndefined(v) || JS_IsNull(v)) return fallback;
    int64_t i = 0;
    if (JS_ToInt64(ctx, &i, v) != 0) return fallback;
    return (i >= 0) ? static_cast<uint64_t>(i) : fallback;
}

} // namespace

void ProgressBindings::Register(JSRuntime& runtime, JSValue& magerieNS) {
    auto progressNS = runtime.NewObject();

    progressNS.SetProperty("start", runtime.NewFunction("start",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) return JSValue(c, JS_NewInt64(c, 0));
            auto* state = GetState(c);
            if (!state) return JSValue(c, JS_NewInt64(c, 0));

            const char* labelStr = JS_ToCString(c, argv[0]);
            std::string label = labelStr ? std::string(labelStr) : std::string();
            if (labelStr) JS_FreeCString(c, labelStr);

            uint64_t total = (argc >= 2) ? ReadOptionalU64(c, argv[1], 0) : 0;
            uint64_t id = state->registry.Start(std::move(label), total);
            return JSValue(c, JS_NewInt64(c, static_cast<int64_t>(id)));
        }));

    progressNS.SetProperty("update", runtime.NewFunction("update",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 2) return JSValue(c, JS_UNDEFINED);
            auto* state = GetState(c);
            if (!state) return JSValue(c, JS_UNDEFINED);
            uint64_t id = ReadId(c, argv[0]);
            uint64_t current = ReadOptionalU64(c, argv[1], 0);
            if (id) state->registry.Update(id, current);
            return JSValue(c, JS_UNDEFINED);
        }));

    progressNS.SetProperty("done", runtime.NewFunction("done",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) return JSValue(c, JS_UNDEFINED);
            auto* state = GetState(c);
            if (!state) return JSValue(c, JS_UNDEFINED);
            uint64_t id = ReadId(c, argv[0]);
            if (id) state->registry.Done(id);
            return JSValue(c, JS_UNDEFINED);
        }));

    progressNS.SetProperty("fail", runtime.NewFunction("fail",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) return JSValue(c, JS_UNDEFINED);
            auto* state = GetState(c);
            if (!state) return JSValue(c, JS_UNDEFINED);
            uint64_t id = ReadId(c, argv[0]);
            if (!id) return JSValue(c, JS_UNDEFINED);
            std::string err;
            if (argc >= 2 && !JS_IsUndefined(argv[1]) && !JS_IsNull(argv[1])) {
                const char* s = JS_ToCString(c, argv[1]);
                if (s) { err = s; JS_FreeCString(c, s); }
            }
            state->registry.Fail(id, std::move(err));
            return JSValue(c, JS_UNDEFINED);
        }));

    progressNS.SetProperty("cancel", runtime.NewFunction("cancel",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) return JSValue(c, JS_UNDEFINED);
            auto* state = GetState(c);
            if (!state) return JSValue(c, JS_UNDEFINED);
            uint64_t id = ReadId(c, argv[0]);
            if (id) state->registry.Cancel(id);
            return JSValue(c, JS_UNDEFINED);
        }));

    progressNS.SetProperty("isCancelled", runtime.NewFunction("isCancelled",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) return JSValue(c, JS_NewBool(c, false));
            auto* state = GetState(c);
            if (!state) return JSValue(c, JS_NewBool(c, false));
            uint64_t id = ReadId(c, argv[0]);
            bool out = id ? state->registry.IsCancelled(id) : false;
            return JSValue(c, JS_NewBool(c, out));
        }));

    progressNS.SetProperty("clear", runtime.NewFunction("clear",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) return JSValue(c, JS_UNDEFINED);
            auto* state = GetState(c);
            if (!state) return JSValue(c, JS_UNDEFINED);
            uint64_t id = ReadId(c, argv[0]);
            if (id) state->registry.Clear(id);
            return JSValue(c, JS_UNDEFINED);
        }));

    progressNS.SetProperty("getSnapshot", runtime.NewFunction("getSnapshot",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            (void)argc; (void)argv;
            auto* state = GetState(c);
            if (!state) return JSValue(c, JS_NewArray(c));
            auto snap = state->registry.GetSnapshot();
            return JSValue(c, SnapshotToJS(c, snap));
        }));

    // The subscriber fires synchronously on whichever thread mutates the
    // registry. All current consumers run on the JS thread, so the JS
    // callback does too.
    //
    // Future cross-thread producers (pipeline execute, image export on
    // worker threads) are expected to marshal back to the main thread
    // before calling Update — same convention as WebSocketBindings, where
    // the platform impl uses MainThreadQueue::Post (Windows) or
    // dispatch_async (Mac) on its end of the wire. Registry itself stays
    // thread-affinity-free.
    //
    // Lifetime: SubscriberHandle (shared_ptr) is held by the registry
    // lambda (captures by value) and by ProgressBindingState::subscribers.
    // unsubscribe() drops both refs; the destructor frees the JSValue.
    // Binding-state destructor explicitly unhooks any leftovers (see
    // ProgressBindingState::~ProgressBindingState in this file).
    //
    // unsubscribe identifies its target via a `_subId` property stamped on
    // the returned object — matches the FileSystem watch pattern so we
    // don't need to capture state pointers in a stateless JS_NewCFunction.
    progressNS.SetProperty("subscribe", runtime.NewFunction("subscribe",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1 || !JS_IsFunction(c, argv[0])) {
                return JSValue(c, JS_UNDEFINED);
            }
            auto* state = GetState(c);
            if (!state) return JSValue(c, JS_UNDEFINED);

            ::JSValue cb = JS_DupValue(c, argv[0]);
            auto handle = std::make_shared<ProgressBindingState::SubscriberHandle>(c, cb, 0);

            uint64_t subId = state->registry.Subscribe(
                [handle](const ProgressRegistry::Snapshot& snap) {
                    JSContext* ctx = handle->ctx;
                    if (!ctx) return; // unhooked
                    ::JSValue jsArr = SnapshotToJS(ctx, snap);
                    ::JSValue result = SafeJSCall(ctx, handle->callback, JS_UNDEFINED, 1, &jsArr, "progress subscriber");
                    JS_FreeValue(ctx, result);
                    JS_FreeValue(ctx, jsArr);
                });

            handle->registrySubId = subId;
            {
                std::lock_guard<std::mutex> lk(state->subscribersMu);
                state->subscribers[subId] = handle;
            }

            ::JSValue resultObj = JS_NewObject(c);
            JS_SetPropertyStr(c, resultObj, "_subId",
                              JS_NewInt64(c, static_cast<int64_t>(subId)));
            JS_SetPropertyStr(c, resultObj, "unsubscribe",
                NewGuardedCFunction(c, [](JSContext* ctx, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
                    ::JSValue subIdVal = JS_GetPropertyStr(ctx, thisVal, "_subId");
                    int64_t subId = 0;
                    JS_ToInt64(ctx, &subId, subIdVal);
                    JS_FreeValue(ctx, subIdVal);
                    if (subId <= 0) return JS_UNDEFINED;

                    auto* s = GetState(ctx);
                    if (!s) return JS_UNDEFINED;
                    uint64_t id = static_cast<uint64_t>(subId);
                    // Drop the registry subscription first so no further
                    // notifications run past this point.
                    s->registry.Unsubscribe(id);
                    std::shared_ptr<ProgressBindingState::SubscriberHandle> h;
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

    magerieNS.SetProperty("progress", std::move(progressNS));
}

} // namespace magerie
