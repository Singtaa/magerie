#include "scripting/bindings/PipelineBindings.h"
#include "scripting/bindings/RuntimeLedger.h"
#include "scripting/bindings/PipelineRegionBindings.h"
#include "scripting/bindings/PipelineSchedulerBindings.h"
#include "scripting/bindings/PipelineValuesJS.h"
#include "scripting/bindings/TestOnlyBindings.h"
#include "scripting/JSBoundary.h"
#include "pipeline/Pipeline.h"
#include "pipeline/ExecutorRegistry.h"
#include "renderer/TextureRegistry.h"
#include "async/MainThreadQueue.h"
#include "graph/GraphCore.h"
#include "scripting/bindings/BindingServices.h"
#include "async/TaskQueue.h"
#include "scripting/JSCallSafe.h"

#include <string>
#include <chrono>
#include <stdexcept>
#include <thread>
#include <utility>
#include <vector>

namespace magerie {

// The context is still alive here (JSRuntime::DestroyStates), and what this
// state still holds has to go with it (#1092): a prototype's methods are C
// functions that keep the context, and so the whole heap, alive.
PipelineBindingState::~PipelineBindingState() {
    if (!ctx) return;
    JS_FreeValue(ctx, pipelineProto);
    for (auto& kv : executorCallbacks) JS_FreeValue(ctx, kv.second);
    for (auto& kv : changeCallbacks) JS_FreeValue(ctx, kv.second);
    for (auto& kv : batchCallbacks) JS_FreeValue(ctx, kv.second);
    for (auto& kv : parkCallbacks) JS_FreeValue(ctx, kv.second);
    for (auto& kv : histogramSinks) JS_FreeValue(ctx, kv.second);
}

// Helpers

// A node-type list argument (setOwnStateTypes and its siblings): its
// strings, or none.
static std::vector<std::string> TypeNames(JSContext* c, int argc, ::JSValue* argv) {
    std::vector<std::string> types;
    uint32_t n = 0;
    if (argc >= 1 && JS_IsArray(argv[0])) {
        ::JSValue len = JS_GetPropertyStr(c, argv[0], "length");
        JS_ToUint32(c, &n, len);
        JS_FreeValue(c, len);
    }
    for (uint32_t i = 0; i < n; i++) {
        ::JSValue v = JS_GetPropertyUint32(c, argv[0], i);
        if (const char* str = JS_ToCString(c, v)) { types.emplace_back(str); JS_FreeCString(c, str); }
        JS_FreeValue(c, v);
    }
    return types;
}

static PipelineRegistry* GetRegistry(JSContext* ctx) {
    const BindingServices* svc = JSRuntime::Services(ctx);
    return svc ? svc->pipelines : nullptr;
}

static PipelineBindingState* GetState(JSContext* ctx) {
    return JSRuntime::FindState<PipelineBindingState>(ctx);
}

Pipeline* PipelineOfHandle(JSContext* ctx, ::JSValue thisVal) {
    auto* reg = GetRegistry(ctx);
    if (!reg) return nullptr;
    ::JSValue idVal = JS_GetPropertyStr(ctx, thisVal, "_pipelineId");
    if (JS_IsUndefined(idVal) || JS_IsNull(idVal)) {
        JS_FreeValue(ctx, idVal);
        return nullptr;
    }
    const char* idStr = JS_ToCString(ctx, idVal);
    JS_FreeValue(ctx, idVal);
    if (!idStr) return nullptr;
    Pipeline* p = reg->Get(idStr);
    JS_FreeCString(ctx, idStr);
    return p;
}

static Pipeline* GetPipeline(JSContext* ctx, ::JSValue thisVal) {
    return PipelineOfHandle(ctx, thisVal);
}


static ::JSValue CreatePipelineHandle(JSContext* ctx, const Pipeline& pipe) {
    auto* state = GetState(ctx);
    if (!state) return JS_NULL;
    ::JSValue obj = JS_NewObject(ctx);
    if (!JS_IsUndefined(state->pipelineProto)) {
        JS_SetPrototype(ctx, obj, state->pipelineProto);
    }
    JS_SetPropertyStr(ctx, obj, "_pipelineId", JS_NewString(ctx, pipe.Id().c_str()));
    JS_SetPropertyStr(ctx, obj, "id",          JS_NewString(ctx, pipe.Id().c_str()));
    return obj;
}

static void ClearChangeCallback(PipelineBindingState* state, const std::string& id) {
    if (!state) return;
    auto it = state->changeCallbacks.find(id);
    if (it == state->changeCallbacks.end()) return;
    if (state->ctx && !JS_IsUndefined(it->second)) {
        JS_FreeValue(state->ctx, it->second);
    }
    state->changeCallbacks.erase(it);
}

static void ClearExecutorCallback(PipelineBindingState* state, const std::string& id) {
    if (!state) return;
    auto it = state->executorCallbacks.find(id);
    if (it == state->executorCallbacks.end()) return;
    if (state->ctx && !JS_IsUndefined(it->second)) {
        JS_FreeValue(state->ctx, it->second);
    }
    state->executorCallbacks.erase(it);
}

static void ClearBatchCallback(PipelineBindingState* state, const std::string& id) {
    if (!state) return;
    auto it = state->batchCallbacks.find(id);
    if (it == state->batchCallbacks.end()) return;
    if (state->ctx && !JS_IsUndefined(it->second)) {
        JS_FreeValue(state->ctx, it->second);
    }
    state->batchCallbacks.erase(it);
}

// A released pipeline's histogram requests and sink: nothing of it lands.
static void ClearHistograms(JSContext* c, PipelineBindingState* state, const std::string& id) {
    const BindingServices* svc = JSRuntime::Services(c);
    if (svc && svc->textures) svc->textures->ReleaseHistogramOwner(id);
    auto it = state->histogramSinks.find(id);
    if (it == state->histogramSinks.end()) return;
    if (state->ctx) JS_FreeValue(state->ctx, it->second);
    state->histogramSinks.erase(it);
}

static void ClearParkCallback(PipelineBindingState* state, const std::string& id) {
    if (!state) return;
    auto it = state->parkCallbacks.find(id);
    if (it == state->parkCallbacks.end()) return;
    if (state->ctx && !JS_IsUndefined(it->second)) {
        JS_FreeValue(state->ctx, it->second);
    }
    state->parkCallbacks.erase(it);
}

static std::vector<std::string> ReadStringArray(JSContext* ctx, ::JSValue arr) {
    std::vector<std::string> out;
    if (!JS_IsArray(arr)) return out;
    ::JSValue lenVal = JS_GetPropertyStr(ctx, arr, "length");
    uint32_t len = 0;
    JS_ToUint32(ctx, &len, lenVal);
    JS_FreeValue(ctx, lenVal);
    out.reserve(len);
    for (uint32_t i = 0; i < len; ++i) {
        ::JSValue v = JS_GetPropertyUint32(ctx, arr, i);
        if (JS_IsString(v)) {
            const char* s = JS_ToCString(ctx, v);
            if (s) { out.emplace_back(s); JS_FreeCString(ctx, s); }
        }
        JS_FreeValue(ctx, v);
    }
    return out;
}

static ::JSValue StringVectorToJS(JSContext* ctx, const std::vector<std::string>& v) {
    ::JSValue arr = JS_NewArray(ctx);
    for (uint32_t i = 0; i < v.size(); ++i) {
        JS_SetPropertyUint32(ctx, arr, i, JS_NewString(ctx, v[i].c_str()));
    }
    return arr;
}

// Registration

void PipelineBindings::Register(JSRuntime& runtime, JSValue& magerie) {
    JSContext* ctx = runtime.GetContext();
    auto* state = GetState(ctx);
    if (!state) return;
    state->ctx = ctx;

    auto pipelineNS = runtime.NewObject();
    state->pipelineProto = JS_NewObject(ctx);

    // Topology binding

    JS_SetPropertyStr(ctx, state->pipelineProto, "bindGraph",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            const BindingServices* svc = JSRuntime::Services(c);
            if (!p || !svc || argc < 1) return JS_UNDEFINED;
            const char* s = JS_ToCString(c, argv[0]);
            if (!s) return JS_UNDEFINED;
            // Pass the App's GraphRegistry so the scheduler can
            // resolve the bound graph for topo walks.
            p->BindGraph(s, svc->graphs);
            JS_FreeCString(c, s);
            return JS_UNDEFINED;
        }, "bindGraph", 1));

    JS_SetPropertyStr(ctx, state->pipelineProto, "boundGraphId",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            return JS_NewString(c, p ? p->BoundGraphId().c_str() : "");
        }, "boundGraphId", 0));

    // Execution

    JS_SetPropertyStr(ctx, state->pipelineProto, "execute",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (p) p->Execute();
            return JS_UNDEFINED;
        }, "execute", 0));

    SetTestOnlyPropertyStr(ctx, state->pipelineProto, "executeNowForTests",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (p) p->ExecuteNowForTests();
            return JS_UNDEFINED;
        }, "executeNowForTests", 0));

    JS_SetPropertyStr(ctx, state->pipelineProto, "requestExecution",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (p) p->RequestExecution();
            return JS_UNDEFINED;
        }, "requestExecution", 0));

    // getSchedulerStats, getActivity and the test-only scheduler drivers.
    RegisterPipelineSchedulerAPIs(ctx, state->pipelineProto);   // PipelineSchedulerBindings.cpp

    JS_SetPropertyStr(ctx, state->pipelineProto, "executeSlice",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (!p) return JS_NewBool(c, true);
            double budgetMs = 4.0;
            if (argc >= 1) JS_ToFloat64(c, &budgetMs, argv[0]);
            return JS_NewBool(c, p->ExecuteSlice(budgetMs));
        }, "executeSlice", 1));

    JS_SetPropertyStr(ctx, state->pipelineProto, "abortEpoch",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (p) p->AbortEpoch();
            return JS_UNDEFINED;
        }, "abortEpoch", 0));

    JS_SetPropertyStr(ctx, state->pipelineProto, "cancel",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (p) p->Cancel();
            return JS_UNDEFINED;
        }, "cancel", 0));

    JS_SetPropertyStr(ctx, state->pipelineProto, "isCancelRequested",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            return JS_NewBool(c, p && p->IsCancelRequested());
        }, "isCancelRequested", 0));

    // A drag is on (#1314): the gesture fast lane holds it for the length of one.
    JS_SetPropertyStr(ctx, state->pipelineProto, "setGestureActive",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (p && argc >= 1) p->SetGestureActive(JS_ToBool(c, argv[0]));
            return JS_UNDEFINED;
        }, "setGestureActive", 1));
    JS_SetPropertyStr(ctx, state->pipelineProto, "isGestureActive",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            return JS_NewBool(c, p && p->IsGestureActive());
        }, "isGestureActive", 0));

    // Async-executor suspend/resume (AGR P2.3a)

    JS_SetPropertyStr(ctx, state->pipelineProto, "setBatchCallback",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            auto* st = GetState(c);
            if (!p || !st || argc < 1) return JS_UNDEFINED;
            std::string id = p->Id();
            ClearBatchCallback(st, id);
            if (JS_IsFunction(c, argv[0])) {
                st->batchCallbacks[id] = JS_DupValue(c, argv[0]);
                p->SetBatchSink([st, id](const std::vector<Pipeline::SettledNode>& batch) {
                    if (!st || !st->ctx) return;
                    auto it = st->batchCallbacks.find(id);
                    if (it == st->batchCallbacks.end() || JS_IsUndefined(it->second)) return;
                    ::JSValue arr = JS_NewArray(st->ctx);
                    for (uint32_t i = 0; i < batch.size(); i++) {
                        const auto& rec = batch[i];
                        ::JSValue obj = JS_NewObject(st->ctx);
                        JS_SetPropertyStr(st->ctx, obj, "nodeId",    JS_NewString(st->ctx, rec.nodeId.c_str()));
                        JS_SetPropertyStr(st->ctx, obj, "fromCache", JS_NewBool(st->ctx, rec.fromCache));
                        ::JSValue outs = JS_NewArray(st->ctx);
                        for (uint32_t j = 0; j < rec.outputs.size(); j++) {
                            JS_SetPropertyUint32(st->ctx, outs, j, NodePortOutputToJS(st->ctx, rec.outputs[j]));
                        }
                        JS_SetPropertyStr(st->ctx, obj, "outputs", outs);
                        JS_SetPropertyUint32(st->ctx, arr, i, obj);
                    }
                    ::JSValue r = SafeJSCall(st->ctx, it->second, JS_UNDEFINED, 1, &arr, "pipeline batch callback");
                    JS_FreeValue(st->ctx, r);
                    JS_FreeValue(st->ctx, arr);
                });
            } else {
                p->SetBatchSink({});
            }
            return JS_UNDEFINED;
        }, "setBatchCallback", 1));

    // The input histogram (#1308): ComputeHistogram's bins on a later frame,
    // with no wait for the GPU. The engine's own surface, not gpu.*, which a
    // JavaScript node's code can reach. Latest wins per key; a result for a
    // texture released before it landed is never delivered. Each frame's
    // landings reach the pipeline's sink in one call: [{ key, bins }], bins
    // null when the pass could not run.
    JS_SetPropertyStr(ctx, state->pipelineProto, "setHistogramSink",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            auto* st = GetState(c);
            const BindingServices* svc = JSRuntime::Services(c);
            if (!p || !st || !svc || !svc->textures) return JS_UNDEFINED;
            const std::string id = p->Id();
            auto old = st->histogramSinks.find(id);
            if (old != st->histogramSinks.end()) {
                JS_FreeValue(c, old->second);
                st->histogramSinks.erase(old);
            }
            if (argc < 1 || !JS_IsFunction(c, argv[0])) {
                svc->textures->SetHistogramSink(id, nullptr);
                return JS_UNDEFINED;
            }
            st->histogramSinks[id] = JS_DupValue(c, argv[0]);
            std::weak_ptr<char> alive = st->alive;
            svc->textures->SetHistogramSink(id,
                [st, alive, id](std::vector<TextureRegistry::HistogramLanding>& landed) {
                    if (alive.expired() || !st->ctx) return;
                    auto it = st->histogramSinks.find(id);
                    if (it == st->histogramSinks.end()) return;
                    JSContext* cx = st->ctx;
                    // Held across the call: the sink may replace itself.
                    ::JSValue sink = JS_DupValue(cx, it->second);
                    ::JSValue arr = JS_NewArray(cx);
                    for (uint32_t i = 0; i < landed.size(); i++) {
                        ::JSValue o = JS_NewObject(cx);
                        JS_SetPropertyStr(cx, o, "key", JS_NewStringLen(cx, landed[i].key.data(), landed[i].key.size()));
                        ::JSValue bins = JS_NULL;
                        if (landed[i].ok) {
                            bins = JS_NewArray(cx);
                            const auto& b = landed[i].bins;
                            for (uint32_t k = 0; k < b.size(); k++) {
                                JS_SetPropertyUint32(cx, bins, k, JS_NewFloat64(cx, (double)b[k]));
                            }
                        }
                        JS_SetPropertyStr(cx, o, "bins", bins);
                        JS_SetPropertyUint32(cx, arr, i, o);
                    }
                    ::JSValue r = SafeJSCall(cx, sink, JS_UNDEFINED, 1, &arr, "pipeline histogram sink");
                    JS_FreeValue(cx, r);
                    JS_FreeValue(cx, arr);
                    JS_FreeValue(cx, sink);
                });
            return JS_UNDEFINED;
        }, "setHistogramSink", 1));

    JS_SetPropertyStr(ctx, state->pipelineProto, "requestHistogram",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            const BindingServices* svc = JSRuntime::Services(c);
            if (!p || !svc || !svc->textures || argc < 3) return JS_UNDEFINED;
            const char* keyC = JS_ToCString(c, argv[0]);
            const char* texC = JS_ToCString(c, argv[1]);
            const std::string key = keyC ? keyC : "";
            const std::string textureId = texC ? texC : "";
            if (keyC) JS_FreeCString(c, keyC);
            if (texC) JS_FreeCString(c, texC);
            int channel = 0;
            JS_ToInt32(c, &channel, argv[2]);
            svc->textures->RequestHistogram(p->Id(), key, textureId, channel);
            return JS_UNDEFINED;
        }, "requestHistogram", 3));

    JS_SetPropertyStr(ctx, state->pipelineProto, "cancelHistogram",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            const BindingServices* svc = JSRuntime::Services(c);
            if (!p || !svc || !svc->textures || argc < 1) return JS_UNDEFINED;
            const char* keyC = JS_ToCString(c, argv[0]);
            if (!keyC) return JS_UNDEFINED;
            const std::string key = keyC;
            JS_FreeCString(c, keyC);
            svc->textures->CancelHistogram(p->Id(), key);
            return JS_UNDEFINED;
        }, "cancelHistogram", 1));

    // Histogram passes encoded since start (all owners), so a test can pin
    // that requests made while a pass is in flight encode only the newest.
    SetTestOnlyPropertyStr(ctx, state->pipelineProto, "histogramPassesBegunForTests",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue, int, ::JSValue*) -> ::JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            const uint64_t n = svc && svc->textures ? svc->textures->HistogramPassesBegun() : 0;
            return JS_NewFloat64(c, (double)n);
        }, "histogramPassesBegunForTests", 0));

    JS_SetPropertyStr(ctx, state->pipelineProto, "setExecutorParkCallback",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            auto* st = GetState(c);
            if (!p || !st || argc < 1) return JS_UNDEFINED;
            std::string id = p->Id();
            ClearParkCallback(st, id);
            if (JS_IsFunction(c, argv[0])) {
                st->parkCallbacks[id] = JS_DupValue(c, argv[0]);
            }
            return JS_UNDEFINED;
        }, "setExecutorParkCallback", 1));

    JS_SetPropertyStr(ctx, state->pipelineProto, "completeAsyncNode",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (!p || argc < 3) return JS_UNDEFINED;
            const char* nodeIdC = JS_ToCString(c, argv[0]);
            if (!nodeIdC) return JS_UNDEFINED;
            std::string nodeId(nodeIdC);
            JS_FreeCString(c, nodeIdC);
            int64_t seq = 0;
            JS_ToInt64(c, &seq, argv[1]);
            std::vector<NodePortOutput> outputs;
            if (JS_IsArray(argv[2])) {
                ::JSValue lenVal = JS_GetPropertyStr(c, argv[2], "length");
                uint32_t len = 0; JS_ToUint32(c, &len, lenVal); JS_FreeValue(c, lenVal);
                outputs.reserve(len);
                for (uint32_t i = 0; i < len; i++) {
                    ::JSValue elem = JS_GetPropertyUint32(c, argv[2], i);
                    outputs.push_back(JSToNodePortOutput(c, elem));
                    JS_FreeValue(c, elem);
                }
            }
            p->CompleteAsyncNode(nodeId, static_cast<uint64_t>(std::max<int64_t>(0, seq)), std::move(outputs));
            return JS_UNDEFINED;
        }, "completeAsyncNode", 3));

    JS_SetPropertyStr(ctx, state->pipelineProto, "failAsyncNode",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (!p || argc < 3) return JS_UNDEFINED;
            const char* nodeIdC = JS_ToCString(c, argv[0]);
            int64_t seq = 0;
            JS_ToInt64(c, &seq, argv[1]);
            const char* msgC    = JS_ToCString(c, argv[2]);
            if (nodeIdC && msgC) {
                p->FailAsyncNode(nodeIdC, static_cast<uint64_t>(std::max<int64_t>(0, seq)), msgC);
            }
            if (nodeIdC) JS_FreeCString(c, nodeIdC);
            if (msgC)    JS_FreeCString(c, msgC);
            return JS_UNDEFINED;
        }, "failAsyncNode", 3));

    JS_SetPropertyStr(ctx, state->pipelineProto, "setAutoExecute",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (p && argc >= 1) p->SetAutoExecute(JS_ToBool(c, argv[0]));
            return JS_UNDEFINED;
        }, "setAutoExecute", 1));

    JS_SetPropertyStr(ctx, state->pipelineProto, "setNativeExecutorsEnabled",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (p && argc >= 1) p->SetNativeExecutorsEnabled(JS_ToBool(c, argv[0]));
            return JS_UNDEFINED;
        }, "setNativeExecutorsEnabled", 1));

    JS_SetPropertyStr(ctx, state->pipelineProto, "setNativeSubgraphEnabled",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (p && argc >= 1) p->SetNativeSubgraphEnabled(JS_ToBool(c, argv[0]));
            return JS_UNDEFINED;
        }, "setNativeSubgraphEnabled", 1));

    // runFilterChildGraph(childGraphId, inputTextureId, width, height) ->
    // outputTextureId (AGR P5.1.x, #322). Runs a filter's child graph
    // (one image in / one image out) through the native scheduler and
    // returns the retained output texture id ("" on failure / pass-
    // through). Replaces the JS `executeFilterSubgraph` mini-scheduler.
    JS_SetPropertyStr(ctx, state->pipelineProto, "runFilterChildGraph",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            return p ? RunFilterChildGraphFromJS(c, *p, argc, argv) : JS_NewString(c, "");
        }, "runFilterChildGraph", 5));

    // runTransitionChildGraph(childGraphId, outTexId, inTexId, outNodeId,
    // inNodeId, progressNodeId, progress, width, height, timeOverride?) ->
    // outputTextureId (#456 / #419 V3b). Two image inputs + a progress
    // number bound to EXPLICIT interior node ids (JS resolves them from
    // the subgraph's portSlots manifest). Retained output; "" on failure
    // (caller degrades to the lowered dissolve pair).
    JS_SetPropertyStr(ctx, state->pipelineProto, "runTransitionChildGraph",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            return p ? RunTransitionChildGraphFromJS(c, *p, argc, argv) : JS_NewString(c, "");
        }, "runTransitionChildGraph", 10));

    // runRegion(graphId, bindings, exitNodeId, exitPortId, width, height, time)
    // -> outputTextureId (#1060, PipelineRegionBindings.h).
    JS_SetPropertyStr(ctx, state->pipelineProto, "runRegion",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            return p ? RunRegionFromJS(c, *p, argc, argv) : JS_NewString(c, "");
        }, "runRegion", 7));
    JS_SetPropertyStr(ctx, state->pipelineProto, "runRegionProbed",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            return p ? RunRegionProbedFromJS(c, *p, argc, argv) : JS_NULL;
        }, "runRegionProbed", 8));

    // runSignalChildGraph(childGraphId, inNodeId, inValueJson, outNodeId,
    // timeOverride?) -> outputValueJson (docs/signal-design.md). One value in,
    // one value out, no textures - the most general of the three child-graph
    // entry points. "" when the graph or the interiors are missing, or the
    // output carried no payload; the caller treats that as "no channel".
    JS_SetPropertyStr(ctx, state->pipelineProto, "runSignalChildGraph",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (!p || argc < 4) return JS_NewString(c, "");
            const char* gid = JS_ToCString(c, argv[0]);
            const char* nIn = JS_ToCString(c, argv[1]);
            const char* val = JS_ToCString(c, argv[2]);
            const char* nOut = JS_ToCString(c, argv[3]);
            double timeOverride = 0.0;
            const double* overridePtr = nullptr;
            if (argc >= 5 && JS_IsNumber(argv[4])) {
                JS_ToFloat64(c, &timeOverride, argv[4]);
                overridePtr = &timeOverride;
            }
            std::string out = p->RunSignalChildGraph(
                gid ? gid : "", nIn ? nIn : "", val ? val : "", nOut ? nOut : "", overridePtr);
            if (gid)  JS_FreeCString(c, gid);
            if (nIn)  JS_FreeCString(c, nIn);
            if (val)  JS_FreeCString(c, val);
            if (nOut) JS_FreeCString(c, nOut);
            return JS_NewString(c, out.c_str());
        }, "runSignalChildGraph", 5));

    JS_SetPropertyStr(ctx, state->pipelineProto, "setNodePaintSessionActive",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (!p || argc < 2) return JS_UNDEFINED;
            const char* n = JS_ToCString(c, argv[0]);
            if (!n) return JS_UNDEFINED;
            bool active = JS_ToBool(c, argv[1]);
            p->SetNodePaintSessionActive(n, active);
            JS_FreeCString(c, n);
            return JS_UNDEFINED;
        }, "setNodePaintSessionActive", 2));

    JS_SetPropertyStr(ctx, state->pipelineProto, "setDebounceMs",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (!p || argc < 1) return JS_UNDEFINED;
            uint32_t ms = 0; JS_ToUint32(c, &ms, argv[0]);
            p->SetDebounceMs(ms);
            return JS_UNDEFINED;
        }, "setDebounceMs", 1));

    // Dirty tracking

    JS_SetPropertyStr(ctx, state->pipelineProto, "markNodeDirty",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (!p || argc < 1) return JS_UNDEFINED;
            const char* s = JS_ToCString(c, argv[0]);
            if (!s) return JS_UNDEFINED;
            p->MarkNodeDirty(s);
            JS_FreeCString(c, s);
            return JS_UNDEFINED;
        }, "markNodeDirty", 1));

    JS_SetPropertyStr(ctx, state->pipelineProto, "markAllDirty",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (p) p->MarkAllDirty();
            return JS_UNDEFINED;
        }, "markAllDirty", 0));

    JS_SetPropertyStr(ctx, state->pipelineProto, "getNodeState",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (!p || argc < 1) return JS_NewString(c, "clean");
            const char* s = JS_ToCString(c, argv[0]);
            if (!s) return JS_NewString(c, "clean");
            const char* state = DirtyStateToString(p->GetNodeState(s));
            JS_FreeCString(c, s);
            return JS_NewString(c, state);
        }, "getNodeState", 1));

    JS_SetPropertyStr(ctx, state->pipelineProto, "getNodeError",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (!p || argc < 1) return JS_NewString(c, "");
            const char* s = JS_ToCString(c, argv[0]);
            if (!s) return JS_NewString(c, "");
            std::string e = p->GetNodeError(s);
            JS_FreeCString(c, s);
            return JS_NewString(c, e.c_str());
        }, "getNodeError", 1));

    JS_SetPropertyStr(ctx, state->pipelineProto, "getNodeWaiting",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            ::JSValue arr = JS_NewArray(c);
            if (!p || argc < 1) return arr;
            const char* s = JS_ToCString(c, argv[0]);
            if (!s) return arr;
            const auto ports = p->GetNodeWaiting(s);
            JS_FreeCString(c, s);
            for (uint32_t i = 0; i < ports.size(); i++) JS_SetPropertyUint32(c, arr, i, JS_NewString(c, ports[i].c_str()));
            return arr;
        }, "getNodeWaiting", 1));

    // Output access

    JS_SetPropertyStr(ctx, state->pipelineProto, "getNodeOutput",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (!p || argc < 2) return JS_NULL;
            const char* n = JS_ToCString(c, argv[0]);
            const char* port = JS_ToCString(c, argv[1]);
            if (!n || !port) { if (n) JS_FreeCString(c, n); if (port) JS_FreeCString(c, port); return JS_NULL; }
            auto out = p->GetNodeOutput(n, port);
            JS_FreeCString(c, n); JS_FreeCString(c, port);
            if (!out.has_value()) return JS_NULL;
            return NodePortOutputToJS(c, *out);
        }, "getNodeOutput", 2));

    // #874: a Subgraph interior node's output as the board's own pass made
    // it, by the wrapper path from the root board.
    JS_SetPropertyStr(ctx, state->pipelineProto, "getInteriorOutput",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (!p || argc < 3) return JS_NULL;
            const std::vector<std::string> path = ReadStringArray(c, argv[0]);
            const char* n = JS_ToCString(c, argv[1]);
            const char* port = JS_ToCString(c, argv[2]);
            if (!n || !port) { if (n) JS_FreeCString(c, n); if (port) JS_FreeCString(c, port); return JS_NULL; }
            auto out = p->GetInteriorOutput(path, n, port);
            JS_FreeCString(c, n); JS_FreeCString(c, port);
            if (!out.has_value()) return JS_NULL;
            return NodePortOutputToJS(c, *out);
        }, "getInteriorOutput", 3));

    JS_SetPropertyStr(ctx, state->pipelineProto, "getInteriorTableStats",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (!p) return JS_NULL;
            const auto st = p->GetInteriorTableStats();
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "paths", JS_NewFloat64(c, st.paths));
            JS_SetPropertyStr(c, obj, "retainedTextures", JS_NewFloat64(c, st.retainedTextures));
            return obj;
        }, "getInteriorTableStats", 0));

    // Output sizing

    JS_SetPropertyStr(ctx, state->pipelineProto, "setNodeOutputSize",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (!p || argc < 3) return JS_UNDEFINED;
            const char* n = JS_ToCString(c, argv[0]);
            if (!n) return JS_UNDEFINED;
            uint32_t w = 0; JS_ToUint32(c, &w, argv[1]);
            uint32_t h = 0; JS_ToUint32(c, &h, argv[2]);
            p->SetNodeOutputSize(n, w, h);
            JS_FreeCString(c, n);
            return JS_UNDEFINED;
        }, "setNodeOutputSize", 3));

    JS_SetPropertyStr(ctx, state->pipelineProto, "clearNodeOutputSize",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (!p || argc < 1) return JS_UNDEFINED;
            const char* n = JS_ToCString(c, argv[0]);
            if (!n) return JS_UNDEFINED;
            p->ClearNodeOutputSize(n);
            JS_FreeCString(c, n);
            return JS_UNDEFINED;
        }, "clearNodeOutputSize", 1));

    JS_SetPropertyStr(ctx, state->pipelineProto, "setWorkingScale",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (!p || argc < 1) return JS_UNDEFINED;
            double scale = 1.0;
            if (JS_ToFloat64(c, &scale, argv[0]) != 0) return JS_UNDEFINED;
            p->SetWorkingScale(scale);
            return JS_UNDEFINED;
        }, "setWorkingScale", 1));

    JS_SetPropertyStr(ctx, state->pipelineProto, "getWorkingScale",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            return JS_NewFloat64(c, p ? p->WorkingScale() : 1.0);
        }, "getWorkingScale", 0));

    // Instance state

    JS_SetPropertyStr(ctx, state->pipelineProto, "setNodeInstanceState",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (!p || argc < 3) return JS_UNDEFINED;
            const char* n = JS_ToCString(c, argv[0]);
            const char* k = JS_ToCString(c, argv[1]);
            const char* v = JS_ToCString(c, argv[2]);
            if (n && k && v) p->SetNodeInstanceState(n, k, v);
            if (n) JS_FreeCString(c, n);
            if (k) JS_FreeCString(c, k);
            if (v) JS_FreeCString(c, v);
            return JS_UNDEFINED;
        }, "setNodeInstanceState", 3));

    JS_SetPropertyStr(ctx, state->pipelineProto, "getNodeInstanceState",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (!p || argc < 2) return JS_NewString(c, "");
            const char* n = JS_ToCString(c, argv[0]);
            const char* k = JS_ToCString(c, argv[1]);
            if (!n || !k) { if (n) JS_FreeCString(c, n); if (k) JS_FreeCString(c, k); return JS_NewString(c, ""); }
            std::string val = p->GetNodeInstanceState(n, k);
            JS_FreeCString(c, n); JS_FreeCString(c, k);
            return JS_NewString(c, val.c_str());
        }, "getNodeInstanceState", 2));

    JS_SetPropertyStr(ctx, state->pipelineProto, "getNodeInstanceStateKeys",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (!p || argc < 1) return JS_NewArray(c);
            const char* n = JS_ToCString(c, argv[0]);
            if (!n) return JS_NewArray(c);
            auto keys = p->GetNodeInstanceStateKeys(n);
            JS_FreeCString(c, n);
            return StringVectorToJS(c, keys);
        }, "getNodeInstanceStateKeys", 1));

    JS_SetPropertyStr(ctx, state->pipelineProto, "purgeRemovedInstanceStates",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (p) p->PurgeRemovedInstanceStates();
            return JS_UNDEFINED;
        }, "purgeRemovedInstanceStates", 0));

    JS_SetPropertyStr(ctx, state->pipelineProto, "tombstoneNode",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (!p || argc < 1) return JS_NewArray(c);
            const char* n = JS_ToCString(c, argv[0]);
            if (!n) return JS_NewArray(c);
            auto dropped = p->TombstoneNode(n);
            JS_FreeCString(c, n);
            return StringVectorToJS(c, dropped);
        }, "tombstoneNode", 1));

    JS_SetPropertyStr(ctx, state->pipelineProto, "restoreTombstone",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (!p || argc < 1) return JS_NewBool(c, false);
            const char* n = JS_ToCString(c, argv[0]);
            if (!n) return JS_NewBool(c, false);
            bool ok = p->RestoreTombstone(n);
            JS_FreeCString(c, n);
            return JS_NewBool(c, ok);
        }, "restoreTombstone", 1));

    JS_SetPropertyStr(ctx, state->pipelineProto, "tombstoneCount",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            return JS_NewFloat64(c, p ? static_cast<double>(p->TombstoneCount()) : 0.0);
        }, "tombstoneCount", 0));

    // Cache

    // Production cache surface — P4 scheduler will be the main caller.
    // Exposed for JS callers + tests.

    JS_SetPropertyStr(ctx, state->pipelineProto, "cacheSet",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (!p || argc < 4) return JS_UNDEFINED;
            const char* k = JS_ToCString(c, argv[0]);
            const char* n = JS_ToCString(c, argv[1]);
            if (!k || !n) { if (k) JS_FreeCString(c, k); if (n) JS_FreeCString(c, n); return JS_UNDEFINED; }
            std::vector<NodePortOutput> outs;
            if (JS_IsArray(argv[2])) {
                ::JSValue lenVal = JS_GetPropertyStr(c, argv[2], "length");
                uint32_t len = 0; JS_ToUint32(c, &len, lenVal); JS_FreeValue(c, lenVal);
                outs.reserve(len);
                for (uint32_t i = 0; i < len; i++) {
                    ::JSValue elem = JS_GetPropertyUint32(c, argv[2], i);
                    outs.push_back(JSToNodePortOutput(c, elem));
                    JS_FreeValue(c, elem);
                }
            }
            int64_t bytes = 0; JS_ToInt64(c, &bytes, argv[3]);
            p->CacheSet(k, n, std::move(outs), static_cast<uint64_t>(std::max<int64_t>(0, bytes)));
            JS_FreeCString(c, k); JS_FreeCString(c, n);
            return JS_UNDEFINED;
        }, "cacheSet", 4));

    JS_SetPropertyStr(ctx, state->pipelineProto, "cacheHas",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (!p || argc < 1) return JS_NewBool(c, false);
            const char* k = JS_ToCString(c, argv[0]);
            if (!k) return JS_NewBool(c, false);
            bool has = p->CacheHas(k);
            JS_FreeCString(c, k);
            return JS_NewBool(c, has);
        }, "cacheHas", 1));

    JS_SetPropertyStr(ctx, state->pipelineProto, "cacheGetByKey",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (!p || argc < 1) return JS_NewArray(c);
            const char* k = JS_ToCString(c, argv[0]);
            if (!k) return JS_NewArray(c);
            auto outs = p->CacheGetByKey(k);
            JS_FreeCString(c, k);
            ::JSValue arr = JS_NewArray(c);
            for (uint32_t i = 0; i < outs.size(); i++) {
                JS_SetPropertyUint32(c, arr, i, NodePortOutputToJS(c, outs[i]));
            }
            return arr;
        }, "cacheGetByKey", 1));

    JS_SetPropertyStr(ctx, state->pipelineProto, "cacheEvict",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (!p || argc < 1) return JS_NewBool(c, false);
            const char* k = JS_ToCString(c, argv[0]);
            if (!k) return JS_NewBool(c, false);
            bool ok = p->CacheEvict(k);
            JS_FreeCString(c, k);
            return JS_NewBool(c, ok);
        }, "cacheEvict", 1));

    JS_SetPropertyStr(ctx, state->pipelineProto, "cacheEvictByNode",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (!p || argc < 1) return JS_UNDEFINED;
            const char* n = JS_ToCString(c, argv[0]);
            if (n) { p->CacheEvictByNode(n); JS_FreeCString(c, n); }
            return JS_UNDEFINED;
        }, "cacheEvictByNode", 1));

    // Static helper — exposed via the namespace, not the handle.
    // See `magerie.pipeline.buildCacheKey(...)` below.

    JS_SetPropertyStr(ctx, state->pipelineProto, "clearCache",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (p) p->ClearCache();
            return JS_UNDEFINED;
        }, "clearCache", 0));

    JS_SetPropertyStr(ctx, state->pipelineProto, "updateCacheConfig",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (!p || argc < 2) return JS_UNDEFINED;
            int64_t bytes = 0; JS_ToInt64(c, &bytes, argv[0]);
            uint32_t entries = 0; JS_ToUint32(c, &entries, argv[1]);
            p->UpdateCacheConfig(static_cast<uint64_t>(std::max<int64_t>(0, bytes)), entries);
            return JS_UNDEFINED;
        }, "updateCacheConfig", 2));

    JS_SetPropertyStr(ctx, state->pipelineProto, "getCacheStats",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (!p) return JS_NULL;
            return CacheStatsToJS(c, p->GetCacheStats());
        }, "getCacheStats", 0));

    JS_SetPropertyStr(ctx, state->pipelineProto, "retainTexture",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (!p || argc < 1) return JS_UNDEFINED;
            const char* s = JS_ToCString(c, argv[0]);
            if (s) { p->RetainTexture(s); NoteTextureRetained(c, s); JS_FreeCString(c, s); }
            return JS_UNDEFINED;
        }, "retainTexture", 1));

    JS_SetPropertyStr(ctx, state->pipelineProto, "releaseTexture",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (!p || argc < 1) return JS_UNDEFINED;
            const char* s = JS_ToCString(c, argv[0]);
            if (s) { p->ReleaseTexture(s); NoteTextureReleased(c, s); JS_FreeCString(c, s); }
            return JS_UNDEFINED;
        }, "releaseTexture", 1));

    SetTestOnlyPropertyStr(ctx, state->pipelineProto, "_keepaliveCountForTests",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (!p || argc < 1) return JS_NewFloat64(c, 0);
            const char* s = JS_ToCString(c, argv[0]);
            if (!s) return JS_NewFloat64(c, 0);
            double v = static_cast<double>(p->KeepaliveCountForTests(s));
            JS_FreeCString(c, s);
            return JS_NewFloat64(c, v);
        }, "_keepaliveCountForTests", 1));

    // Playback

    JS_SetPropertyStr(ctx, state->pipelineProto, "setTime",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (!p || argc < 1) return JS_UNDEFINED;
            double t = 0; JS_ToFloat64(c, &t, argv[0]);
            p->SetTime(t);
            return JS_UNDEFINED;
        }, "setTime", 1));

    JS_SetPropertyStr(ctx, state->pipelineProto, "setIsPlaying",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (p && argc >= 1) p->SetIsPlaying(JS_ToBool(c, argv[0]));
            return JS_UNDEFINED;
        }, "setIsPlaying", 1));

    JS_SetPropertyStr(ctx, state->pipelineProto, "getTime",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            return JS_NewFloat64(c, p ? p->GetTime() : 0.0);
        }, "getTime", 0));

    JS_SetPropertyStr(ctx, state->pipelineProto, "isPlaying",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            return JS_NewBool(c, p && p->IsPlaying());
        }, "isPlaying", 0));

    // Test seeds

    SetTestOnlyPropertyStr(ctx, state->pipelineProto, "_seedOutputForTests",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (!p || argc < 2) return JS_UNDEFINED;
            const char* n = JS_ToCString(c, argv[0]);
            if (!n) return JS_UNDEFINED;
            std::vector<NodePortOutput> outs;
            if (JS_IsArray(argv[1])) {
                ::JSValue lenVal = JS_GetPropertyStr(c, argv[1], "length");
                uint32_t len = 0; JS_ToUint32(c, &len, lenVal); JS_FreeValue(c, lenVal);
                outs.reserve(len);
                for (uint32_t i = 0; i < len; i++) {
                    ::JSValue elem = JS_GetPropertyUint32(c, argv[1], i);
                    outs.push_back(JSToNodePortOutput(c, elem));
                    JS_FreeValue(c, elem);
                }
            }
            p->SeedOutputForTests(n, std::move(outs));
            JS_FreeCString(c, n);
            return JS_UNDEFINED;
        }, "_seedOutputForTests", 2));

    SetTestOnlyPropertyStr(ctx, state->pipelineProto, "_seedErrorForTests",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            if (!p || argc < 2) return JS_UNDEFINED;
            const char* n = JS_ToCString(c, argv[0]);
            const char* m = JS_ToCString(c, argv[1]);
            if (n && m) p->SeedErrorForTests(n, m);
            if (n) JS_FreeCString(c, n);
            if (m) JS_FreeCString(c, m);
            return JS_UNDEFINED;
        }, "_seedErrorForTests", 2));

    // Subscription

    JS_SetPropertyStr(ctx, state->pipelineProto, "onChange",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            auto* st = GetState(c);
            if (!p || !st || argc < 1) return JS_UNDEFINED;
            std::string id = p->Id();
            ClearChangeCallback(st, id);
            if (JS_IsFunction(c, argv[0])) {
                st->changeCallbacks[id] = JS_DupValue(c, argv[0]);
                p->SetOnChange([st, id](const PipelineEvent& ev) {
                    if (!st || !st->ctx) return;
                    auto it = st->changeCallbacks.find(id);
                    if (it == st->changeCallbacks.end() || JS_IsUndefined(it->second)) return;
                    ::JSValue evObj = PipelineEventToJS(st->ctx, ev);
                    ::JSValue result = SafeJSCall(st->ctx, it->second, JS_UNDEFINED, 1, &evObj, "pipeline onChange");
                    JS_FreeValue(st->ctx, result);
                    JS_FreeValue(st->ctx, evObj);
                });
            } else {
                p->SetOnChange({});
            }
            return JS_UNDEFINED;
        }, "onChange", 1));

    // Executor (P4 surface, stored only in P1)

    JS_SetPropertyStr(ctx, state->pipelineProto, "setExecutorCallback",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = GetPipeline(c, thisVal);
            auto* st = GetState(c);
            if (!p || !st || argc < 1) return JS_UNDEFINED;
            std::string id = p->Id();
            ClearExecutorCallback(st, id);
            if (JS_IsFunction(c, argv[0])) {
                st->executorCallbacks[id] = JS_DupValue(c, argv[0]);
                // P4 wiring: invoke the JS callback via SafeJSCall on
                // every dispatched node. The JS side runs the node's
                // executor closure and returns `{ outputs, errorMessage }`.
                p->SetExecutorCallback([st, id, p](const ExecuteRequest& req) -> ExecutorResult {
                    ExecutorResult result;
                    if (!st || !st->ctx) return result;
                    // Native executor intercept (AGR P3.2, #305): a node
                    // type with a registered-and-enabled native executor
                    // runs entirely native — no QuickJS dispatch. JS keeps
                    // the definition; per-kernel revert via
                    // magerie.pipeline.setNativeExecutorEnabled, per-
                    // pipeline opt-out via setNativeExecutorsEnabled
                    // (tests that stub covered types' JS executors).
                    // A filter fed a video (#1060) lowers in JS: its native twin
                    // only knows a texture.
                    if (const BindingServices* svc = p->NativeExecutorsEnabled() && !req.videoFed ? JSRuntime::Services(st->ctx) : nullptr) {
                        ExecutorRegistry* xreg = svc->executors;
                        TextureRegistry*  treg = svc->textures;
                        if (xreg && treg) {
                            if (const NativeExecutor* native = xreg->FindEnabled(req.nodeType)) {
                                NativeExecutorContext nctx;
                                nctx.textures    = treg;
                                nctx.isCancelled = [p] { return p->IsCancelRequested(); };
                                return (*native)(req, nctx);
                            }
                        }
                    }
                    // A JS executor runs on what JS was told: every settle so far goes
                    // out first (off main, posted ahead of the dispatch below).
                    p->DeliverPendingSettles();
                    // Eval-thread JS trampoline (AGR P3.1): when called off-main, JS
                    // executors can't run here (QuickJS is single-threaded). Post the
                    // dispatch to main and return pending=true.
                    if (!p->IsOnMainThread()) {
                        ExecuteRequest reqCopy = req;
                        const std::string pid = id;
                        MainThreadQueue::Post([st, pid, reqCopy]() mutable {
                            if (!st || !st->ctx) return;
                            auto* reg = GetRegistry(st->ctx);
                            if (!reg) return;
                            Pipeline* p2 = reg->Get(pid);
                            if (!p2) return;
                            auto jit = st->executorCallbacks.find(pid);
                            if (jit == st->executorCallbacks.end() || JS_IsUndefined(jit->second)) {
                                p2->FailAsyncNode(reqCopy.nodeId, reqCopy.dispatchSeq, "no js executor");
                                return;
                            }
                            ::JSValue reqObj = JS_NewObject(st->ctx);
                            JS_SetPropertyStr(st->ctx, reqObj, "nodeId",       JS_NewString(st->ctx, reqCopy.nodeId.c_str()));
                            JS_SetPropertyStr(st->ctx, reqObj, "nodeType",     JS_NewString(st->ctx, reqCopy.nodeType.c_str()));
                            JS_SetPropertyStr(st->ctx, reqObj, "paramsJson",   JS_NewString(st->ctx, reqCopy.paramsJson.c_str()));
                            JS_SetPropertyStr(st->ctx, reqObj, "outputWidth",  JS_NewFloat64(st->ctx, reqCopy.outputWidth));
                            JS_SetPropertyStr(st->ctx, reqObj, "outputHeight", JS_NewFloat64(st->ctx, reqCopy.outputHeight));
                            JS_SetPropertyStr(st->ctx, reqObj, "workingScale", JS_NewFloat64(st->ctx, reqCopy.workingScale));
                            JS_SetPropertyStr(st->ctx, reqObj, "time",         JS_NewFloat64(st->ctx, reqCopy.time));
                            JS_SetPropertyStr(st->ctx, reqObj, "isPlaying",    JS_NewBool(st->ctx, reqCopy.isPlaying));
                            JS_SetPropertyStr(st->ctx, reqObj, "isFilterInterior", JS_NewBool(st->ctx, reqCopy.isFilterInterior));
                            SetVideoFedProps(st->ctx, reqObj, reqCopy);
                            SetInputSourceProps(st->ctx, reqObj, reqCopy);
                            ::JSValue inputsArr = JS_NewArray(st->ctx);
                            for (uint32_t i = 0; i < reqCopy.inputs.size(); i++) {
                                JS_SetPropertyUint32(st->ctx, inputsArr, i, NodePortOutputToJS(st->ctx, reqCopy.inputs[i]));
                            }
                            JS_SetPropertyStr(st->ctx, reqObj, "inputs", inputsArr);
                            JSCallFailure threw;
                            ::JSValue res = SafeJSCall(st->ctx, jit->second, JS_UNDEFINED, 1, &reqObj, "pipeline executor", &threw);
                            JS_FreeValue(st->ctx, reqObj);
                            if (JS_IsException(res)) {
                                p2->FailAsyncNode(reqCopy.nodeId, reqCopy.dispatchSeq, "executor threw: " + threw.message);
                                JS_FreeValue(st->ctx, res);
                                return;
                            }
                            if (JS_IsPromise(res)) {
                                ::JSRuntime* rt = JS_GetRuntime(st->ctx);
                                constexpr int MAX_DRAINS = 256;
                                for (int i = 0; i < MAX_DRAINS; i++) {
                                    if (JS_PromiseState(st->ctx, res) != JS_PROMISE_PENDING) break;
                                    ::JSContext* anonCtx = nullptr;
                                    if (JS_ExecutePendingJob(rt, &anonCtx) <= 0) break;
                                }
                                JSPromiseStateEnum settled = JS_PromiseState(st->ctx, res);
                                if (settled == JS_PROMISE_PENDING) {
                                    auto parkIt = st->parkCallbacks.find(pid);
                                    if (parkIt != st->parkCallbacks.end() && !JS_IsUndefined(parkIt->second)) {
                                        ::JSValue parkArgs[3] = {
                                            JS_NewString(st->ctx, reqCopy.nodeId.c_str()),
                                            JS_NewFloat64(st->ctx, static_cast<double>(reqCopy.dispatchSeq)),
                                            JS_DupValue(st->ctx, res),
                                        };
                                        ::JSValue parkRes = SafeJSCall(st->ctx, parkIt->second, JS_UNDEFINED, 3, parkArgs, "pipeline park handler");
                                        JS_FreeValue(st->ctx, parkRes);
                                        JS_FreeValue(st->ctx, parkArgs[0]);
                                        JS_FreeValue(st->ctx, parkArgs[1]);
                                        JS_FreeValue(st->ctx, parkArgs[2]);
                                        JS_FreeValue(st->ctx, res);
                                        return;
                                    }
                                    JS_FreeValue(st->ctx, res);
                                    p2->FailAsyncNode(reqCopy.nodeId, reqCopy.dispatchSeq,
                                        "executor returned a still-pending promise and no park handler is registered");
                                    return;
                                }
                                ::JSValue unwrapped = JS_PromiseResult(st->ctx, res);
                                JS_FreeValue(st->ctx, res);
                                if (settled == JS_PROMISE_REJECTED) {
                                    const char* es = JS_ToCString(st->ctx, unwrapped);
                                    std::string msg = es ? std::string("executor rejected: ") + es : "executor rejected";
                                    if (es) JS_FreeCString(st->ctx, es);
                                    JS_FreeValue(st->ctx, unwrapped);
                                    p2->FailAsyncNode(reqCopy.nodeId, reqCopy.dispatchSeq, msg);
                                    return;
                                }
                                res = unwrapped;
                            }
                            if (!JS_IsObject(res)) {
                                JS_FreeValue(st->ctx, res);
                                p2->FailAsyncNode(reqCopy.nodeId, reqCopy.dispatchSeq, "executor returned non-object");
                                return;
                            }
                            ExecutorResult trampolineResult;
                            ::JSValue errVal = JS_GetPropertyStr(st->ctx, res, "errorMessage");
                            if (JS_IsString(errVal)) {
                                const char* es = JS_ToCString(st->ctx, errVal);
                                if (es && *es) trampolineResult.errorMessage = es;
                                if (es) JS_FreeCString(st->ctx, es);
                            }
                            JS_FreeValue(st->ctx, errVal);
                            ::JSValue outsVal = JS_GetPropertyStr(st->ctx, res, "outputs");
                            if (JS_IsArray(outsVal)) {
                                ::JSValue lenVal = JS_GetPropertyStr(st->ctx, outsVal, "length");
                                uint32_t len = 0; JS_ToUint32(st->ctx, &len, lenVal); JS_FreeValue(st->ctx, lenVal);
                                for (uint32_t i = 0; i < len; i++) {
                                    ::JSValue elem = JS_GetPropertyUint32(st->ctx, outsVal, i);
                                    trampolineResult.outputs.push_back(JSToNodePortOutput(st->ctx, elem));
                                    JS_FreeValue(st->ctx, elem);
                                }
                            }
                            JS_FreeValue(st->ctx, outsVal);
                            JS_FreeValue(st->ctx, res);
                            if (!trampolineResult.errorMessage.empty()) {
                                p2->FailAsyncNode(reqCopy.nodeId, reqCopy.dispatchSeq, trampolineResult.errorMessage);
                            } else {
                                p2->CompleteAsyncNode(reqCopy.nodeId, reqCopy.dispatchSeq, std::move(trampolineResult.outputs));
                            }
                            // Unless a drag is on, the ready nodes below run now (#1314).
                            p2->RunReleaseHops(reqCopy.nodeId);
                            // Re-trigger the scheduler so remaining dirty downstream
                            // nodes get a new epoch. Mirrors the scheduleExecution()
                            // call in the JS park-callback resolution path.
                            p2->RequestResume();
                        });
                        result.pending = true;
                        return result;
                    }
                    auto it = st->executorCallbacks.find(id);
                    if (it == st->executorCallbacks.end() || JS_IsUndefined(it->second)) return result;
                    // Build the JS request object.
                    ::JSValue reqObj = JS_NewObject(st->ctx);
                    JS_SetPropertyStr(st->ctx, reqObj, "nodeId",       JS_NewString(st->ctx, req.nodeId.c_str()));
                    JS_SetPropertyStr(st->ctx, reqObj, "nodeType",     JS_NewString(st->ctx, req.nodeType.c_str()));
                    JS_SetPropertyStr(st->ctx, reqObj, "paramsJson",   JS_NewString(st->ctx, req.paramsJson.c_str()));
                    JS_SetPropertyStr(st->ctx, reqObj, "outputWidth",  JS_NewFloat64(st->ctx, req.outputWidth));
                    JS_SetPropertyStr(st->ctx, reqObj, "outputHeight", JS_NewFloat64(st->ctx, req.outputHeight));
                    JS_SetPropertyStr(st->ctx, reqObj, "workingScale", JS_NewFloat64(st->ctx, req.workingScale));
                    JS_SetPropertyStr(st->ctx, reqObj, "time",         JS_NewFloat64(st->ctx, req.time));
                    JS_SetPropertyStr(st->ctx, reqObj, "isPlaying",    JS_NewBool(st->ctx, req.isPlaying));
                    JS_SetPropertyStr(st->ctx, reqObj, "isFilterInterior", JS_NewBool(st->ctx, req.isFilterInterior));
                    SetVideoFedProps(st->ctx, reqObj, req);
                    SetInputSourceProps(st->ctx, reqObj, req);
                    ::JSValue inputsArr = JS_NewArray(st->ctx);
                    for (uint32_t i = 0; i < req.inputs.size(); i++) {
                        JS_SetPropertyUint32(st->ctx, inputsArr, i, NodePortOutputToJS(st->ctx, req.inputs[i]));
                    }
                    JS_SetPropertyStr(st->ctx, reqObj, "inputs", inputsArr);
                    // Dispatch.
                    JSCallFailure threw;
                    ::JSValue res = SafeJSCall(st->ctx, it->second, JS_UNDEFINED, 1, &reqObj, "pipeline executor", &threw);
                    JS_FreeValue(st->ctx, reqObj);
                    if (JS_IsException(res)) {
                        result.errorMessage = "executor threw: " + threw.message;
                        JS_FreeValue(st->ctx, res);
                        return result;
                    }
                    // Async-executor support: if the JS callback returned a
                    // Promise (an `async` node executor — JS PipelineEngine's
                    // PipelineNodeDefinition.execute returns Promise<PortOutput[]>),
                    // drain microtasks until it settles, then unwrap to the
                    // resolved value before decoding. Most node executors are
                    // semantically synchronous (no awaits on real I/O) so they
                    // settle within a handful of drains. A GENUINELY pending
                    // promise (real file/network/timer I/O) suspends the node
                    // (AGR P2.3a): the live promise is handed to the shim's
                    // park handler, the scheduler parks the node, and
                    // settlement returns via completeAsyncNode/failAsyncNode
                    // with a dispatch-key stale check.
                    if (JS_IsPromise(res)) {
                        ::JSRuntime* rt = JS_GetRuntime(st->ctx);
                        constexpr int MAX_DRAINS = 256;
                        for (int i = 0; i < MAX_DRAINS; i++) {
                            if (JS_PromiseState(st->ctx, res) != JS_PROMISE_PENDING) break;
                            ::JSContext* anonCtx = nullptr;
                            if (JS_ExecutePendingJob(rt, &anonCtx) <= 0) break;
                        }
                        JSPromiseStateEnum settled = JS_PromiseState(st->ctx, res);
                        if (settled == JS_PROMISE_PENDING) {
                            auto parkIt = st->parkCallbacks.find(id);
                            if (parkIt != st->parkCallbacks.end() && !JS_IsUndefined(parkIt->second)) {
                                ::JSValue parkArgs[3] = {
                                    JS_NewString(st->ctx, req.nodeId.c_str()),
                                    JS_NewFloat64(st->ctx, static_cast<double>(req.dispatchSeq)),
                                    JS_DupValue(st->ctx, res),
                                };
                                ::JSValue parkRes = SafeJSCall(st->ctx, parkIt->second, JS_UNDEFINED, 3, parkArgs, "pipeline park handler");
                                JS_FreeValue(st->ctx, parkRes);
                                JS_FreeValue(st->ctx, parkArgs[0]);
                                JS_FreeValue(st->ctx, parkArgs[1]);
                                JS_FreeValue(st->ctx, parkArgs[2]);
                                JS_FreeValue(st->ctx, res);
                                result.pending = true;
                                return result;
                            }
                            // No park handler registered (legacy embedder /
                            // bare-handle tests): keep the old hard error so
                            // the scheduler never hangs on a pending node.
                            JS_FreeValue(st->ctx, res);
                            result.errorMessage =
                                "executor returned a still-pending promise and no park handler is registered";
                            return result;
                        }
                        ::JSValue unwrapped = JS_PromiseResult(st->ctx, res);
                        JS_FreeValue(st->ctx, res);
                        if (settled == JS_PROMISE_REJECTED) {
                            const char* es = JS_ToCString(st->ctx, unwrapped);
                            result.errorMessage = es
                                ? std::string("executor rejected: ") + es
                                : std::string("executor rejected");
                            if (es) JS_FreeCString(st->ctx, es);
                            JS_FreeValue(st->ctx, unwrapped);
                            return result;
                        }
                        res = unwrapped;
                    }
                    if (!JS_IsObject(res)) {
                        JS_FreeValue(st->ctx, res);
                        return result;
                    }
                    // Decode { outputs, errorMessage }.
                    ::JSValue errVal = JS_GetPropertyStr(st->ctx, res, "errorMessage");
                    if (JS_IsString(errVal)) {
                        const char* es = JS_ToCString(st->ctx, errVal);
                        if (es && *es) { result.errorMessage = es; }
                        if (es) JS_FreeCString(st->ctx, es);
                    }
                    JS_FreeValue(st->ctx, errVal);
                    ::JSValue outsVal = JS_GetPropertyStr(st->ctx, res, "outputs");
                    if (JS_IsArray(outsVal)) {
                        ::JSValue lenVal = JS_GetPropertyStr(st->ctx, outsVal, "length");
                        uint32_t len = 0; JS_ToUint32(st->ctx, &len, lenVal); JS_FreeValue(st->ctx, lenVal);
                        for (uint32_t i = 0; i < len; i++) {
                            ::JSValue elem = JS_GetPropertyUint32(st->ctx, outsVal, i);
                            result.outputs.push_back(JSToNodePortOutput(st->ctx, elem));
                            JS_FreeValue(st->ctx, elem);
                        }
                    }
                    JS_FreeValue(st->ctx, outsVal);
                    JS_FreeValue(st->ctx, res);
                    return result;
                });
            } else {
                p->SetExecutorCallback({});
            }
            // Wire up texture registry + eval lane (AGR P3.1)
            if (const BindingServices* svc = JSRuntime::Services(c)) {
                p->SetTextureRegistry(svc->textures);
                p->SetEvalLane(svc->evalLane);
            }
            return JS_UNDEFINED;
        }, "setExecutorCallback", 1));

    // Release

    JS_SetPropertyStr(ctx, state->pipelineProto, "release",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            auto* reg = GetRegistry(c);
            auto* st  = GetState(c);
            if (!reg) return JS_UNDEFINED;
            ::JSValue idVal = JS_GetPropertyStr(c, thisVal, "_pipelineId");
            if (JS_IsUndefined(idVal) || JS_IsNull(idVal)) {
                JS_FreeValue(c, idVal);
                return JS_UNDEFINED;
            }
            const char* idStr = JS_ToCString(c, idVal);
            JS_FreeValue(c, idVal);
            if (!idStr) return JS_UNDEFINED;
            if (st) {
                ClearChangeCallback(st, idStr);
                ClearExecutorCallback(st, idStr);
                ClearParkCallback(st, idStr);
                ClearBatchCallback(st, idStr);
                ClearHistograms(c, st, idStr);
            }
            reg->Release(idStr);
            NoteReleased(c, LedgerKind::Pipeline, idStr);
            JS_FreeCString(c, idStr);
            JS_SetPropertyStr(c, thisVal, "_pipelineId", JS_UNDEFINED);
            return JS_UNDEFINED;
        }, "release", 0));

    // Namespace functions

    pipelineNS.SetProperty("setOwnStateTypes", runtime.NewFunction("setOwnStateTypes",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            Pipeline::SetOwnStateTypes(TypeNames(c, argc, argv));
            return JSValue(c, JS_UNDEFINED);
        }));

    pipelineNS.SetProperty("setSideEffectTypes", runtime.NewFunction("setSideEffectTypes",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            Pipeline::SetSideEffectTypes(TypeNames(c, argc, argv));
            return JSValue(c, JS_UNDEFINED);
        }));

    pipelineNS.SetProperty("setLabelReaderTypes", runtime.NewFunction("setLabelReaderTypes",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            Pipeline::SetLabelReaderTypes(TypeNames(c, argc, argv));
            return JSValue(c, JS_UNDEFINED);
        }));

    pipelineNS.SetProperty("create", runtime.NewFunction("create",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto* reg = GetRegistry(c);
            if (!reg) return JSValue(c, JS_NULL);
            PipelineConfig opts;
            if (argc >= 1 && JS_IsObject(argv[0])) {
                bool b = false;
                uint32_t u = 0;
                uint64_t u64 = 0;
                if (ReadBoolProp(c, argv[0],  "autoExecute",            b))    opts.autoExecute = b;
                if (ReadUint32Prop(c, argv[0], "debounceMs",             u))    opts.debounceMs = u;
                if (ReadUint32Prop(c, argv[0], "defaultOutputWidth",     u))    opts.defaultOutputWidth = u;
                if (ReadUint32Prop(c, argv[0], "defaultOutputHeight",    u))    opts.defaultOutputHeight = u;
                {
                    ::JSValue sb = JS_GetPropertyStr(c, argv[0], "sliceBudgetMs");
                    if (JS_IsNumber(sb)) {
                        double v = 4.0;
                        JS_ToFloat64(c, &v, sb);
                        opts.sliceBudgetMs = v < 0 ? 0.0 : v;
                    }
                    JS_FreeValue(c, sb);
                }
                if (ReadUint64Prop(c, argv[0], "maxCacheBytes",          u64))  opts.maxCacheBytes = u64;
                if (ReadUint32Prop(c, argv[0], "maxCacheEntries",        u))    opts.maxCacheEntries = u;
                if (ReadUint32Prop(c, argv[0], "maxRemovedInstanceStates", u))  opts.maxRemovedInstanceStates = u;
            }
            Pipeline* p = reg->Create(opts);
            if (!p) return JSValue(c, JS_NULL);
            NoteCreated(c, LedgerKind::Pipeline, p->Id());
            return JSValue(c, CreatePipelineHandle(c, *p));
        }));

    pipelineNS.SetProperty("get", runtime.NewFunction("get",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto* reg = GetRegistry(c);
            if (!reg || argc < 1) return JSValue(c, JS_NULL);
            const char* idStr = JS_ToCString(c, argv[0]);
            if (!idStr) return JSValue(c, JS_NULL);
            Pipeline* p = reg->Get(idStr);
            JS_FreeCString(c, idStr);
            if (!p) return JSValue(c, JS_NULL);
            return JSValue(c, CreatePipelineHandle(c, *p));
        }));

    pipelineNS.SetProperty("list", runtime.NewFunction("list",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            auto* reg = GetRegistry(c);
            ::JSValue arr = JS_NewArray(c);
            if (!reg) return JSValue(c, arr);
            uint32_t idx = 0;
            reg->ForEach([&](Pipeline& p) {
                JS_SetPropertyUint32(c, arr, idx++, JS_NewString(c, p.Id().c_str()));
            });
            return JSValue(c, arr);
        }));

    pipelineNS.SetProperty("buildCacheKey", runtime.NewFunction("buildCacheKey",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 5) return JSValue(c, JS_NewString(c, ""));
            const char* nt = JS_ToCString(c, argv[0]);
            const char* ph = JS_ToCString(c, argv[1]);
            const char* ih = JS_ToCString(c, argv[2]);
            uint32_t w = 0, h = 0;
            JS_ToUint32(c, &w, argv[3]);
            JS_ToUint32(c, &h, argv[4]);
            std::string k = Pipeline::BuildCacheKey(nt ? nt : "", ph ? ph : "", ih ? ih : "", w, h);
            if (nt) JS_FreeCString(c, nt);
            if (ph) JS_FreeCString(c, ph);
            if (ih) JS_FreeCString(c, ih);
            return JSValue(c, JS_NewString(c, k.c_str()));
        }));

    pipelineNS.SetProperty("release", runtime.NewFunction("release",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto* reg = GetRegistry(c);
            auto* st  = GetState(c);
            if (!reg || argc < 1) return JSValue(c, JS_UNDEFINED);
            const char* idStr = JS_ToCString(c, argv[0]);
            if (!idStr) return JSValue(c, JS_UNDEFINED);
            if (st) {
                ClearChangeCallback(st, idStr);
                ClearExecutorCallback(st, idStr);
                ClearParkCallback(st, idStr);
                ClearBatchCallback(st, idStr);
                ClearHistograms(c, st, idStr);
            }
            reg->Release(idStr);
            NoteReleased(c, LedgerKind::Pipeline, idStr);
            JS_FreeCString(c, idStr);
            return JSValue(c, JS_UNDEFINED);
        }));

    pipelineNS.SetProperty("hasNativeExecutor", runtime.NewFunction("hasNativeExecutor",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            ExecutorRegistry* xreg = svc ? svc->executors : nullptr;
            if (!xreg || argc < 1) return JSValue(c, JS_NewBool(c, false));
            const char* t = JS_ToCString(c, argv[0]);
            const bool has = t && xreg->Has(t);
            if (t) JS_FreeCString(c, t);
            return JSValue(c, JS_NewBool(c, has));
        }));

    pipelineNS.SetProperty("setNativeExecutorEnabled", runtime.NewFunction("setNativeExecutorEnabled",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            ExecutorRegistry* xreg = svc ? svc->executors : nullptr;
            if (!xreg || argc < 2) return JSValue(c, JS_UNDEFINED);
            const char* t = JS_ToCString(c, argv[0]);
            if (t) {
                xreg->SetEnabled(t, JS_ToBool(c, argv[1]));
                JS_FreeCString(c, t);
            }
            return JSValue(c, JS_UNDEFINED);
        }));

    SetTestOnlyProperty(pipelineNS, "_drainEvalLaneForTests", runtime.NewFunction("_drainEvalLaneForTests",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            TaskQueue* lane = svc ? svc->evalLane : nullptr;
            bool ran = false;
            std::string error;
            if (lane) {
                try {
                    ran = lane->ProcessCompletions(0);
                } catch (const std::exception& e) {
                    ran = true;
                    error = e.what();
                }
            }
            ::JSValue out = JS_NewObject(c);
            JS_SetPropertyStr(c, out, "ran", JS_NewBool(c, ran));
            JS_SetPropertyStr(c, out, "error", JS_NewString(c, error.c_str()));
            return JSValue(c, out);
        }));

    magerie.SetProperty("pipeline", std::move(pipelineNS));
}

}  // namespace magerie
