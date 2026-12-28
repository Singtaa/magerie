#pragma once

#include "scripting/JSRuntime.h"
#include <cstdint>
#include <string>
#include <unordered_map>

namespace magerie {

// Per-runtime state for graph bindings, owned by the JSRuntime
// (BindingStates.cpp).
// The native GraphCore objects themselves live in `GraphRegistry`;
// this state owns only the JS-side prototype shared by every handle
// and the per-graph callback registry.
struct GraphBindingState {
    static constexpr const char* kName = "GraphBindingState";
    JSContext*  ctx        = nullptr;
    ::JSValue   graphProto = JS_UNDEFINED;
    // Per-graph onChange callbacks. Stored by GraphId so the C++
    // side ChangeCallback lambda can look up the JS function at fire
    // time via SafeJSCall. Releasing a handle via `release()` or via
    // the `magerie.graph.release(id)` namespace function frees the
    // callback here.
    std::unordered_map<std::string, ::JSValue> changeCallbacks;
    ~GraphBindingState();
};

class GraphBindings {
public:
    // Register the `magerie.graph` namespace on the magerie object.
    static void Register(JSRuntime& runtime, JSValue& magerie);
};

}  // namespace magerie
