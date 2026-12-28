#include "scripting/bindings/PipelineRegionBindings.h"
#include "scripting/bindings/RuntimeLedger.h"
#include "pipeline/Pipeline.h"

#include <string>
#include <utility>
#include <vector>

namespace magerie {

static void ReadStringProp(JSContext* ctx, ::JSValue obj, const char* key, std::string& out) {
    ::JSValue v = JS_GetPropertyStr(ctx, obj, key);
    if (JS_IsString(v)) {
        if (const char* s = JS_ToCString(ctx, v)) { out = s; JS_FreeCString(ctx, s); }
    }
    JS_FreeValue(ctx, v);
}

static void ReadNumberProp(JSContext* ctx, ::JSValue obj, const char* key, double& out) {
    ::JSValue v = JS_GetPropertyStr(ctx, obj, key);
    if (JS_IsNumber(v)) JS_ToFloat64(ctx, &out, v);
    JS_FreeValue(ctx, v);
}

static std::string ToString(JSContext* ctx, ::JSValue v) {
    std::string out;
    if (const char* s = JS_ToCString(ctx, v)) { out = s; JS_FreeCString(ctx, s); }
    return out;
}

void SetVideoFedProps(JSContext* ctx, ::JSValue reqObj, const ExecuteRequest& req) {
    if (!req.videoFed) return;
    JS_SetPropertyStr(ctx, reqObj, "videoFed", JS_TRUE);
    JS_SetPropertyStr(ctx, reqObj, "graphId", JS_NewString(ctx, req.graphId.c_str()));
    ::JSValue arr = JS_NewArray(ctx);
    for (uint32_t i = 0; i < req.videoInputs.size(); i++) {
        const auto& v = req.videoInputs[i];
        ::JSValue o = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, o, "toPortId",   JS_NewString(ctx, v.toPortId.c_str()));
        JS_SetPropertyStr(ctx, o, "fromNodeId", JS_NewString(ctx, v.fromNodeId.c_str()));
        JS_SetPropertyStr(ctx, o, "fromPortId", JS_NewString(ctx, v.fromPortId.c_str()));
        JS_SetPropertyUint32(ctx, arr, i, o);
    }
    JS_SetPropertyStr(ctx, reqObj, "videoInputs", arr);
}

void SetInputSourceProps(JSContext* ctx, ::JSValue reqObj, const ExecuteRequest& req) {
    if (req.inputSources.empty()) return;
    ::JSValue arr = JS_NewArray(ctx);
    for (uint32_t i = 0; i < req.inputSources.size(); i++) {
        const auto& s = req.inputSources[i];
        ::JSValue o = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, o, "toPortId", JS_NewString(ctx, s.toPortId.c_str()));
        JS_SetPropertyStr(ctx, o, "label",    JS_NewString(ctx, s.label.c_str()));
        JS_SetPropertyStr(ctx, o, "type",     JS_NewString(ctx, s.type.c_str()));
        JS_SetPropertyUint32(ctx, arr, i, o);
    }
    JS_SetPropertyStr(ctx, reqObj, "inputSources", arr);
}

static uint32_t ArrayLength(JSContext* ctx, ::JSValue arr) {
    uint32_t len = 0;
    ::JSValue lenVal = JS_GetPropertyStr(ctx, arr, "length");
    JS_ToUint32(ctx, &len, lenVal);
    JS_FreeValue(ctx, lenVal);
    return len;
}

// The seven arguments runRegion and runRegionProbed share.
struct RegionArgs {
    std::string graphId, exitNodeId, exitPortId;
    std::vector<Pipeline::RegionBinding> bindings;
    uint32_t width = 0, height = 0;
    double time = 0.0;
};

static RegionArgs ReadRegionArgs(JSContext* ctx, ::JSValue* argv) {
    RegionArgs a;
    a.graphId = ToString(ctx, argv[0]);
    a.exitNodeId = ToString(ctx, argv[2]);
    a.exitPortId = ToString(ctx, argv[3]);
    JS_ToUint32(ctx, &a.width, argv[4]);
    JS_ToUint32(ctx, &a.height, argv[5]);
    JS_ToFloat64(ctx, &a.time, argv[6]);
    std::vector<Pipeline::RegionBinding>& bindings = a.bindings;
    const uint32_t len = ArrayLength(ctx, argv[1]);
    for (uint32_t i = 0; i < len; i++) {
        ::JSValue b = JS_GetPropertyUint32(ctx, argv[1], i);
        Pipeline::RegionBinding rb;
        double width = 0, height = 0;
        ReadStringProp(ctx, b, "nodeId", rb.nodeId);
        ReadStringProp(ctx, b, "portId", rb.portId);
        ReadStringProp(ctx, b, "textureId", rb.textureId);
        ReadNumberProp(ctx, b, "width", width);
        ReadNumberProp(ctx, b, "height", height);
        ReadNumberProp(ctx, b, "number", rb.number);
        JS_FreeValue(ctx, b);
        rb.width = width > 0 ? static_cast<uint32_t>(width) : 0;
        rb.height = height > 0 ? static_cast<uint32_t>(height) : 0;
        if (!rb.nodeId.empty() && !rb.portId.empty()) bindings.push_back(std::move(rb));
    }
    return a;
}

::JSValue RunRegionFromJS(JSContext* ctx, Pipeline& p, int argc, ::JSValue* argv) {
    if (argc < 7 || !JS_IsArray(argv[1])) return JS_NewString(ctx, "");
    const RegionArgs a = ReadRegionArgs(ctx, argv);
    const std::string out = p.RunRegion(a.graphId, a.bindings, a.exitNodeId, a.exitPortId, a.width, a.height, a.time);
    return HandOutTexture(ctx, out);
}

::JSValue RunRegionProbedFromJS(JSContext* ctx, Pipeline& p, int argc, ::JSValue* argv) {
    ::JSValue result = JS_NewObject(ctx);
    std::string out;
    std::vector<std::string> probed;
    if (argc >= 8 && JS_IsArray(argv[1]) && JS_IsArray(argv[7])) {
        const RegionArgs a = ReadRegionArgs(ctx, argv);
        std::vector<Pipeline::RegionProbe> probes;
        const uint32_t len = ArrayLength(ctx, argv[7]);
        for (uint32_t i = 0; i < len; i++) {
            ::JSValue v = JS_GetPropertyUint32(ctx, argv[7], i);
            Pipeline::RegionProbe probe;
            ReadStringProp(ctx, v, "nodeId", probe.nodeId);
            ReadStringProp(ctx, v, "portId", probe.portId);
            JS_FreeValue(ctx, v);
            probes.push_back(std::move(probe));
        }
        out = p.RunRegion(a.graphId, a.bindings, a.exitNodeId, a.exitPortId, a.width, a.height, a.time, probes, probed);
    }
    JS_SetPropertyStr(ctx, result, "textureId", HandOutTexture(ctx, out));
    ::JSValue arr = JS_NewArray(ctx);
    for (uint32_t i = 0; i < probed.size(); i++) JS_SetPropertyUint32(ctx, arr, i, HandOutTexture(ctx, probed[i]));
    JS_SetPropertyStr(ctx, result, "probes", arr);
    return result;
}

::JSValue RunFilterChildGraphFromJS(JSContext* c, Pipeline& p, int argc, ::JSValue* argv) {
    if (argc < 4) return JS_NewString(c, "");
    const char* gid = JS_ToCString(c, argv[0]);
    const char* tid = JS_ToCString(c, argv[1]);
    uint32_t w = 0; JS_ToUint32(c, &w, argv[2]);
    uint32_t h = 0; JS_ToUint32(c, &h, argv[3]);
    // Optional 5th arg (#455): interior time override (the ClipClock).
    double timeOverride = 0.0;
    const double* overridePtr = nullptr;
    if (argc >= 5 && JS_IsNumber(argv[4])) {
        JS_ToFloat64(c, &timeOverride, argv[4]);
        overridePtr = &timeOverride;
    }
    std::string out = p.RunFilterChildGraph(
        gid ? gid : "", tid ? tid : "", w, h, overridePtr);
    if (gid) JS_FreeCString(c, gid);
    if (tid) JS_FreeCString(c, tid);
    return HandOutTexture(c, out);
}

::JSValue RunTransitionChildGraphFromJS(JSContext* c, Pipeline& p, int argc, ::JSValue* argv) {
    if (argc < 9) return JS_NewString(c, "");
    const char* gid  = JS_ToCString(c, argv[0]);
    const char* texA = JS_ToCString(c, argv[1]);
    const char* texB = JS_ToCString(c, argv[2]);
    const char* nA   = JS_ToCString(c, argv[3]);
    const char* nB   = JS_ToCString(c, argv[4]);
    const char* nP   = JS_ToCString(c, argv[5]);
    double progress = 0.0; JS_ToFloat64(c, &progress, argv[6]);
    uint32_t w = 0; JS_ToUint32(c, &w, argv[7]);
    uint32_t h = 0; JS_ToUint32(c, &h, argv[8]);
    double timeOverride = 0.0;
    const double* overridePtr = nullptr;
    if (argc >= 10 && JS_IsNumber(argv[9])) {
        JS_ToFloat64(c, &timeOverride, argv[9]);
        overridePtr = &timeOverride;
    }
    std::string out = p.RunTransitionChildGraph(
        gid ? gid : "", texA ? texA : "", texB ? texB : "",
        nA ? nA : "", nB ? nB : "", nP ? nP : "",
        progress, w, h, overridePtr);
    if (gid)  JS_FreeCString(c, gid);
    if (texA) JS_FreeCString(c, texA);
    if (texB) JS_FreeCString(c, texB);
    if (nA)   JS_FreeCString(c, nA);
    if (nB)   JS_FreeCString(c, nB);
    if (nP)   JS_FreeCString(c, nP);
    return HandOutTexture(c, out);
}

}  // namespace magerie
