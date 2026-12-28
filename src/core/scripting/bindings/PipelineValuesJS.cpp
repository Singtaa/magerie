#include "scripting/bindings/PipelineValuesJS.h"

// The pipeline's values to and from JS (split out of PipelineBindings.cpp):
// property readers, the port output and event shapes, cache stats.

namespace magerie {

bool ReadStringProp(JSContext* ctx, ::JSValue obj, const char* key, std::string& out) {
    ::JSValue v = JS_GetPropertyStr(ctx, obj, key);
    if (JS_IsString(v)) {
        const char* s = JS_ToCString(ctx, v);
        if (s) { out = s; JS_FreeCString(ctx, s); JS_FreeValue(ctx, v); return true; }
    }
    JS_FreeValue(ctx, v);
    return false;
}

bool ReadBoolProp(JSContext* ctx, ::JSValue obj, const char* key, bool& out) {
    ::JSValue v = JS_GetPropertyStr(ctx, obj, key);
    if (JS_IsBool(v)) { out = JS_ToBool(ctx, v); JS_FreeValue(ctx, v); return true; }
    JS_FreeValue(ctx, v);
    return false;
}

bool ReadUint32Prop(JSContext* ctx, ::JSValue obj, const char* key, uint32_t& out) {
    ::JSValue v = JS_GetPropertyStr(ctx, obj, key);
    if (JS_IsNumber(v)) { JS_ToUint32(ctx, &out, v); JS_FreeValue(ctx, v); return true; }
    JS_FreeValue(ctx, v);
    return false;
}

bool ReadUint64Prop(JSContext* ctx, ::JSValue obj, const char* key, uint64_t& out) {
    ::JSValue v = JS_GetPropertyStr(ctx, obj, key);
    if (JS_IsNumber(v)) {
        int64_t s = 0;
        JS_ToInt64(ctx, &s, v);
        JS_FreeValue(ctx, v);
        if (s < 0) return false;
        out = static_cast<uint64_t>(s);
        return true;
    }
    JS_FreeValue(ctx, v);
    return false;
}

const char* DirtyStateToString(NodeDirtyState s) {
    switch (s) {
        case NodeDirtyState::Clean:     return "clean";
        case NodeDirtyState::Dirty:     return "dirty";
        case NodeDirtyState::Executing: return "executing";
        case NodeDirtyState::Errored:   return "errored";
    }
    return "unknown";
}

const char* EventKindToString(PipelineEventKind k) {
    switch (k) {
        case PipelineEventKind::NodeAdded:            return "nodeAdded";
        case PipelineEventKind::NodeRemoved:          return "nodeRemoved";
        case PipelineEventKind::NodeDirty:            return "nodeDirty";
        case PipelineEventKind::NodeExecuting:        return "nodeExecuting";
        case PipelineEventKind::NodeExecuted:         return "nodeExecuted";
        case PipelineEventKind::NodeErrored:          return "nodeErrored";
        case PipelineEventKind::NodeCacheHit:         return "nodeCacheHit";
        case PipelineEventKind::OutputEvicted:        return "outputEvicted";
        case PipelineEventKind::ExecutionStarted:     return "executionStarted";
        case PipelineEventKind::ExecutionCompleted:   return "executionCompleted";
        case PipelineEventKind::ExecutionAborted:     return "executionAborted";
        case PipelineEventKind::InstanceStateChanged: return "instanceStateChanged";
    }
    return "unknown";
}

::JSValue NodePortOutputToJS(JSContext* ctx, const NodePortOutput& o) {
    ::JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "portId",    JS_NewString(ctx, o.portId.c_str()));
    JS_SetPropertyStr(ctx, obj, "textureId", JS_NewString(ctx, o.textureId.c_str()));
    JS_SetPropertyStr(ctx, obj, "valueJson", JS_NewString(ctx, o.valueJson.c_str()));
    JS_SetPropertyStr(ctx, obj, "byteSize",  JS_NewFloat64(ctx, static_cast<double>(o.byteSize)));
    if (o.transient) JS_SetPropertyStr(ctx, obj, "transient", JS_TRUE);
    if (!o.handleId.empty()) {
        JS_SetPropertyStr(ctx, obj, "handleKind", JS_NewString(ctx, o.handleKind.c_str()));
        JS_SetPropertyStr(ctx, obj, "handleId",   JS_NewString(ctx, o.handleId.c_str()));
    }
    return obj;
}

NodePortOutput JSToNodePortOutput(JSContext* ctx, ::JSValue obj) {
    NodePortOutput o;
    if (!JS_IsObject(obj)) return o;
    ReadStringProp(ctx, obj, "portId",    o.portId);
    ReadStringProp(ctx, obj, "textureId", o.textureId);
    ReadStringProp(ctx, obj, "valueJson", o.valueJson);
    ReadStringProp(ctx, obj, "handleKind", o.handleKind);
    ReadStringProp(ctx, obj, "handleId",   o.handleId);
    uint32_t bs = 0;
    if (ReadUint32Prop(ctx, obj, "byteSize", bs)) o.byteSize = bs;
    ReadBoolProp(ctx, obj, "transient", o.transient);
    return o;
}

::JSValue CacheStatsToJS(JSContext* ctx, const Pipeline::CacheStats& s) {
    ::JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "entries", JS_NewFloat64(ctx, s.entries));
    JS_SetPropertyStr(ctx, obj, "bytes",   JS_NewFloat64(ctx, static_cast<double>(s.bytes)));
    JS_SetPropertyStr(ctx, obj, "hits",    JS_NewFloat64(ctx, s.hits));
    JS_SetPropertyStr(ctx, obj, "misses",  JS_NewFloat64(ctx, s.misses));
    return obj;
}

::JSValue PipelineEventToJS(JSContext* ctx, const PipelineEvent& ev) {
    ::JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "kind",   JS_NewString(ctx, EventKindToString(ev.kind)));
    JS_SetPropertyStr(ctx, obj, "nodeId", JS_NewString(ctx, ev.nodeId.c_str()));
    if (!ev.textureId.empty())
        JS_SetPropertyStr(ctx, obj, "textureId", JS_NewString(ctx, ev.textureId.c_str()));
    if (!ev.handleId.empty()) {
        JS_SetPropertyStr(ctx, obj, "handleKind", JS_NewString(ctx, ev.handleKind.c_str()));
        JS_SetPropertyStr(ctx, obj, "handleId",   JS_NewString(ctx, ev.handleId.c_str()));
    }
    if (!ev.errorMessage.empty())
        JS_SetPropertyStr(ctx, obj, "errorMessage", JS_NewString(ctx, ev.errorMessage.c_str()));
    if (!ev.stateKey.empty())
        JS_SetPropertyStr(ctx, obj, "stateKey", JS_NewString(ctx, ev.stateKey.c_str()));
    return obj;
}

} // namespace magerie
