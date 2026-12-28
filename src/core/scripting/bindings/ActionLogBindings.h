#pragma once

#include "scripting/JSRuntime.h"
#include <cstdint>
#include <string>
#include <unordered_map>

namespace magerie {

// Per-runtime state for action-log bindings, owned by the JSRuntime. Owns the shared
// JS-side handle prototype and the per-log onChange callback registry.
// The native ActionLog objects themselves live in `ActionLogRegistry`.
struct ActionLogBindingState {
    static constexpr const char* kName = "ActionLogBindingState";
    JSContext* ctx           = nullptr;
    ::JSValue  actionLogProto = JS_UNDEFINED;
    // Per-log onChange callbacks, keyed by ActionLogId so the C++ side
    // lambda can look up the JS function at fire time via SafeJSCall.
    // Cleared on `release()` / namespace `release(id)`.
    std::unordered_map<std::string, ::JSValue> changeCallbacks;
    ~ActionLogBindingState();
};

class ActionLogBindings {
public:
    // Register `magerie.actionLog.*` on the magerie object.
    static void Register(JSRuntime& runtime, JSValue& magerie);
};

}  // namespace magerie
