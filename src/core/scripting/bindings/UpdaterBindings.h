#pragma once

#include "scripting/JSRuntime.h"
#include "updater/Updater.h"

#include <memory>
#include <mutex>
#include <unordered_map>

namespace magerie {

// Per-runtime state for magerie.updater bindings, owned by the JSRuntime.
// Tracks JS subscribers so we can free their stored JSValue and unhook from
// the global IUpdater when the runtime tears down: the IUpdater singleton
// lives past App, so without this we'd dangle JS callbacks that fire into a
// dead QuickJS context.
//
// Same shape as ProgressBindingState, by convention.
struct UpdaterBindingState {
    static constexpr const char* kName = "UpdaterBindingState";
    struct SubscriberHandle {
        JSContext* ctx = nullptr;
        ::JSValue callback = JS_UNDEFINED;
        uint64_t updaterSubId = 0;

        SubscriberHandle() = default;
        SubscriberHandle(JSContext* c, ::JSValue cb, uint64_t id)
            : ctx(c), callback(cb), updaterSubId(id) {}
        ~SubscriberHandle() {
            if (ctx) JS_FreeValue(ctx, callback);
        }
        SubscriberHandle(const SubscriberHandle&) = delete;
        SubscriberHandle& operator=(const SubscriberHandle&) = delete;
    };

    std::unordered_map<uint64_t, std::shared_ptr<SubscriberHandle>> subscribers;
    std::mutex subscribersMu;

    UpdaterBindingState() = default;
    ~UpdaterBindingState();
    UpdaterBindingState(const UpdaterBindingState&) = delete;
    UpdaterBindingState& operator=(const UpdaterBindingState&) = delete;
};

class UpdaterBindings {
public:
    static void Register(JSRuntime& runtime, JSValue& magerieNS);
};

} // namespace magerie
