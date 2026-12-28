#pragma once

#include "scripting/JSRuntime.h"
#include <cstdint>
#include <memory>
#include <string>
#include <unordered_map>

namespace magerie {

// Per-runtime state for pipeline bindings, owned by the JSRuntime. Owns the shared
// JS-side handle prototype + per-pipeline executor and onChange
// callback registries. The native Pipeline objects themselves live
// in `PipelineRegistry`.
struct PipelineBindingState {
    static constexpr const char* kName = "PipelineBindingState";
    JSContext* ctx              = nullptr;
    ::JSValue  pipelineProto    = JS_UNDEFINED;
    // Per-pipeline executor callbacks, keyed by PipelineId. Invoked
    // from the native scheduler via SafeJSCall once per node per
    // execute pass; the JS side runs the node-type's compute closure
    // and returns the port outputs.
    std::unordered_map<std::string, ::JSValue> executorCallbacks;
    // Per-pipeline onChange callbacks (NodeExecuted / OutputEvicted /
    // ExecutionStarted / etc.). Mirrors the ActionLog / Session
    // / Canvas pattern.
    std::unordered_map<std::string, ::JSValue> changeCallbacks;
    // Per-pipeline batch sinks (AGR P2.4): invoked once per slice /
    // pass end / async settle with all settled nodes + inline outputs.
    std::unordered_map<std::string, ::JSValue> batchCallbacks;
    // Per-pipeline park handlers (AGR P2.3a): invoked with
    // (nodeId, pendingPromise) when an executor suspends, so the JS
    // shim can attach settlement → completeAsyncNode/failAsyncNode.
    std::unordered_map<std::string, ::JSValue> parkCallbacks;
    // setHistogramSink's sinks (#1308), by pipeline id: each frame's landed
    // histograms in one call.
    std::unordered_map<std::string, ::JSValue> histogramSinks;
    // Expires with this state, so a delivery after it is dropped.
    std::shared_ptr<char> alive = std::make_shared<char>(0);
    ~PipelineBindingState();
};

class PipelineBindings {
public:
    // Register `magerie.pipeline.*` on the magerie object.
    static void Register(JSRuntime& runtime, JSValue& magerie);
};

}  // namespace magerie
