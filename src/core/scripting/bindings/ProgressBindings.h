#pragma once

#include "progress/Progress.h"
#include "scripting/JSRuntime.h"

#include <memory>
#include <mutex>
#include <unordered_map>

namespace magerie {

// Per-runtime state for magerie.progress bindings, owned by the JSRuntime. Holds:
// - the ProgressRegistry instance (the actual system of record)
// - bookkeeping for JS subscribers (id -> stored callback JSValue, plus the
//   registry-side subscription id we'll need to call Unsubscribe with)
//
// Owned by App as a unique_ptr; destructor frees the stored callbacks via
// JS_FreeValue while the JSContext is still alive (JSRuntime::DestroyStates
// runs before the context goes).
struct ProgressBindingState {
    static constexpr const char* kName = "ProgressBindingState";
    ProgressRegistry registry;

    struct SubscriberHandle {
        JSContext* ctx = nullptr;
        ::JSValue callback = JS_UNDEFINED;
        uint64_t registrySubId = 0;

        SubscriberHandle() = default;
        SubscriberHandle(JSContext* c, ::JSValue cb, uint64_t regId)
            : ctx(c), callback(cb), registrySubId(regId) {}
        ~SubscriberHandle() {
            if (ctx) JS_FreeValue(ctx, callback);
        }
        SubscriberHandle(const SubscriberHandle&) = delete;
        SubscriberHandle& operator=(const SubscriberHandle&) = delete;
    };

    // Keyed by the same id we hand back to JS (which IS the registrySubId
    // — one-to-one with the registry).
    std::unordered_map<uint64_t, std::shared_ptr<SubscriberHandle>> subscribers;
    std::mutex subscribersMu;

    ProgressBindingState() = default;
    // Destructor explicitly unhooks subscribers so in-flight MainThreadQueue
    // lambdas (which captured shared_ptr<SubscriberHandle>) skip the JS path
    // after the JSContext goes down. See ProgressBindings.cpp for detail.
    ~ProgressBindingState();
    ProgressBindingState(const ProgressBindingState&) = delete;
    ProgressBindingState& operator=(const ProgressBindingState&) = delete;
};

class ProgressBindings {
public:
    // Register magerie.progress.* on the magerie namespace.
    static void Register(JSRuntime& runtime, JSValue& magerieNS);
};

} // namespace magerie
