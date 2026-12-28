#include "scripting/bindings/GraphBindings.h"
#include "scripting/bindings/RuntimeLedger.h"
#include "scripting/JSBoundary.h"
#include "graph/GraphCore.h"
#include "scripting/bindings/BindingServices.h"
#include "scripting/JSCallSafe.h"

#include <string>
#include <utility>

namespace magerie {

// The context is still alive here (JSRuntime::DestroyStates), and what this
// state still holds has to go with it (#1092): a prototype's methods are C
// functions that keep the context, and so the whole heap, alive.
GraphBindingState::~GraphBindingState() {
    if (!ctx) return;
    JS_FreeValue(ctx, graphProto);
    for (auto& kv : changeCallbacks) JS_FreeValue(ctx, kv.second);
}

// Helpers

static GraphRegistry* GetRegistry(JSContext* ctx) {
    const BindingServices* svc = JSRuntime::Services(ctx);
    return svc ? svc->graphs : nullptr;
}

static GraphBindingState* GetState(JSContext* ctx) {
    return JSRuntime::FindState<GraphBindingState>(ctx);
}

// Resolve `this._graphId` against the registry. Returns nullptr when
// the handle is stale (graph was released) or the registry isn't wired.
static GraphCore* GetGraph(JSContext* ctx, ::JSValue thisVal) {
    auto* reg = GetRegistry(ctx);
    if (!reg) return nullptr;
    ::JSValue idVal = JS_GetPropertyStr(ctx, thisVal, "_graphId");
    if (JS_IsUndefined(idVal) || JS_IsNull(idVal)) {
        JS_FreeValue(ctx, idVal);
        return nullptr;
    }
    const char* idStr = JS_ToCString(ctx, idVal);
    JS_FreeValue(ctx, idVal);
    if (!idStr) return nullptr;
    GraphCore* g = reg->Get(idStr);
    JS_FreeCString(ctx, idStr);
    return g;
}

// PortType ↔ string. Mirrors the JS-side `PortType` union.
static PortType StringToPortType(const std::string& s) {
    if (s == "image")      return PortType::Image;
    if (s == "number")     return PortType::Number;
    if (s == "vector2")    return PortType::Vector2;
    if (s == "vector3")    return PortType::Vector3;
    if (s == "vector4")    return PortType::Vector4;
    if (s == "color")      return PortType::Color;
    if (s == "text")       return PortType::Text;
    if (s == "video")      return PortType::Video;
    if (s == "renderer2d") return PortType::Renderer2D;
    if (s == "material")   return PortType::Material;
    if (s == "imageArray") return PortType::ImageArray;
    if (s == "signal")     return PortType::Signal;
    if (s == "mesh")       return PortType::Mesh;
    if (s == "skeleton")   return PortType::Skeleton;
    if (s == "effect")     return PortType::Effect;
    if (s == "path")       return PortType::Path;
    if (s == "table")      return PortType::Table;
    return PortType::Any;  // "any" + fallback
}

static const char* PortTypeToString(PortType t) {
    switch (t) {
        case PortType::Image:      return "image";
        case PortType::Number:     return "number";
        case PortType::Vector2:    return "vector2";
        case PortType::Vector3:    return "vector3";
        case PortType::Vector4:    return "vector4";
        case PortType::Color:      return "color";
        case PortType::Text:       return "text";
        case PortType::Video:      return "video";
        case PortType::Renderer2D: return "renderer2d";
        case PortType::Material:   return "material";
        case PortType::ImageArray: return "imageArray";
        case PortType::Signal:     return "signal";
        case PortType::Mesh:       return "mesh";
        case PortType::Skeleton:   return "skeleton";
        case PortType::Effect:     return "effect";
        case PortType::Path:       return "path";
        case PortType::Table:      return "table";
        case PortType::Any:        return "any";
    }
    return "any";
}

// Read helpers, mirroring CanvasBindings'.
static bool ReadStringProp(JSContext* ctx, ::JSValue obj, const char* key, std::string& out) {
    ::JSValue v = JS_GetPropertyStr(ctx, obj, key);
    if (JS_IsString(v)) {
        const char* s = JS_ToCString(ctx, v);
        if (s) { out = s; JS_FreeCString(ctx, s); JS_FreeValue(ctx, v); return true; }
    }
    JS_FreeValue(ctx, v);
    return false;
}

static bool ReadBoolProp(JSContext* ctx, ::JSValue obj, const char* key, bool& out) {
    ::JSValue v = JS_GetPropertyStr(ctx, obj, key);
    if (JS_IsBool(v)) { out = JS_ToBool(ctx, v); JS_FreeValue(ctx, v); return true; }
    JS_FreeValue(ctx, v);
    return false;
}

static bool ReadNumberProp(JSContext* ctx, ::JSValue obj, const char* key, double& out) {
    ::JSValue v = JS_GetPropertyStr(ctx, obj, key);
    if (JS_IsNumber(v)) { JS_ToFloat64(ctx, &out, v); JS_FreeValue(ctx, v); return true; }
    JS_FreeValue(ctx, v);
    return false;
}

// Serialize a JS value as JSON. Returns "" on failure. Caller owns the
// returned string. Used for params/ports passthrough: we accept JS
// objects in the binding layer and store the JSON serialization in the
// native NodeData.
static std::string JSValueToJsonString(JSContext* ctx, ::JSValue v) {
    if (JS_IsUndefined(v) || JS_IsNull(v)) return "";
    ::JSValue jsonStr = JS_JSONStringify(ctx, v, JS_UNDEFINED, JS_UNDEFINED);
    if (JS_IsException(jsonStr) || !JS_IsString(jsonStr)) {
        JS_FreeValue(ctx, jsonStr);
        return "";
    }
    const char* s = JS_ToCString(ctx, jsonStr);
    std::string out = s ? s : "";
    if (s) JS_FreeCString(ctx, s);
    JS_FreeValue(ctx, jsonStr);
    return out;
}

// Parse a JSON string back into a JS value. Returns JS_NULL on failure.
static ::JSValue JsonStringToJSValue(JSContext* ctx, const std::string& json) {
    if (json.empty()) return JS_NULL;
    return JS_ParseJSON(ctx, json.c_str(), json.size(), "<graph>");
}

// Convert NodeData → JS object. params/ports return as parsed JSON
// objects (consumers expect to read .params.foo directly).
static ::JSValue NodeDataToJS(JSContext* ctx, const NodeData& n) {
    ::JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "id",    JS_NewString(ctx, n.id.c_str()));
    JS_SetPropertyStr(ctx, obj, "type",  JS_NewString(ctx, n.type.c_str()));
    JS_SetPropertyStr(ctx, obj, "x",     JS_NewFloat64(ctx, n.x));
    JS_SetPropertyStr(ctx, obj, "y",     JS_NewFloat64(ctx, n.y));
    if (!n.label.empty()) {
        JS_SetPropertyStr(ctx, obj, "label", JS_NewString(ctx, n.label.c_str()));
    }
    if (n.width.has_value()) {
        JS_SetPropertyStr(ctx, obj, "width", JS_NewFloat64(ctx, *n.width));
    }
    if (n.height.has_value()) {
        JS_SetPropertyStr(ctx, obj, "height", JS_NewFloat64(ctx, *n.height));
    }
    if (n.rotation.has_value()) {
        JS_SetPropertyStr(ctx, obj, "rotation", JS_NewFloat64(ctx, *n.rotation));
    }
    // params: parse JSON back to object. Defaults to empty object if
    // round-trip fails or the stored value is empty.
    ::JSValue params = JsonStringToJSValue(ctx, n.paramsJson);
    if (JS_IsException(params) || JS_IsNull(params)) {
        JS_FreeValue(ctx, params);
        params = JS_NewObject(ctx);
    }
    JS_SetPropertyStr(ctx, obj, "params", params);
    // ports: same passthrough. The JS-side `Graph.nodes[].inputs/
    // outputs` arrays live here; the binding flattens them under a
    // `ports` key so consumers get `node.ports.inputs[i]` etc.
    ::JSValue ports = JsonStringToJSValue(ctx, n.portsJson);
    if (JS_IsException(ports) || JS_IsNull(ports)) {
        JS_FreeValue(ctx, ports);
        ports = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, ports, "inputs", JS_NewArray(ctx));
        JS_SetPropertyStr(ctx, ports, "outputs", JS_NewArray(ctx));
    }
    JS_SetPropertyStr(ctx, obj, "ports", ports);
    JS_SetPropertyStr(ctx, obj, "hidden",   JS_NewBool(ctx, n.hidden));
    JS_SetPropertyStr(ctx, obj, "minimal",  JS_NewBool(ctx, n.minimal));
    JS_SetPropertyStr(ctx, obj, "exported", JS_NewBool(ctx, n.exported));
    if (!n.instanceOf.empty()) {
        JS_SetPropertyStr(ctx, obj, "instanceOf", JS_NewString(ctx, n.instanceOf.c_str()));
    }
    if (!n.subgraph.empty()) {
        JS_SetPropertyStr(ctx, obj, "subgraph", JS_NewString(ctx, n.subgraph.c_str()));
    }
    if (!n.managedBy.empty()) {
        JS_SetPropertyStr(ctx, obj, "managedBy", JS_NewString(ctx, n.managedBy.c_str()));
    }
    return obj;
}

// Convert JS object → NodeData. Required: id, type. Defaults applied
// to all optional fields.
static NodeData JSToNodeData(JSContext* ctx, ::JSValue obj) {
    NodeData n;
    if (!JS_IsObject(obj)) return n;
    ReadStringProp(ctx, obj, "id",   n.id);
    ReadStringProp(ctx, obj, "type", n.type);
    double d;
    if (ReadNumberProp(ctx, obj, "x", d)) n.x = static_cast<float>(d);
    if (ReadNumberProp(ctx, obj, "y", d)) n.y = static_cast<float>(d);
    std::string s;
    if (ReadStringProp(ctx, obj, "label", s)) n.label = s;
    if (ReadNumberProp(ctx, obj, "width",    d)) n.width    = static_cast<float>(d);
    if (ReadNumberProp(ctx, obj, "height",   d)) n.height   = static_cast<float>(d);
    if (ReadNumberProp(ctx, obj, "rotation", d)) n.rotation = static_cast<float>(d);
    bool b;
    if (ReadBoolProp(ctx, obj, "hidden",   b)) n.hidden   = b;
    if (ReadBoolProp(ctx, obj, "minimal",  b)) n.minimal  = b;
    if (ReadBoolProp(ctx, obj, "exported", b)) n.exported = b;
    if (ReadStringProp(ctx, obj, "instanceOf", s)) n.instanceOf = s;
    if (ReadStringProp(ctx, obj, "subgraph",   s)) n.subgraph   = s;
    if (ReadStringProp(ctx, obj, "managedBy",  s)) n.managedBy  = s;
    // params: serialize whatever was passed (object, array, string).
    ::JSValue params = JS_GetPropertyStr(ctx, obj, "params");
    if (!JS_IsUndefined(params) && !JS_IsNull(params)) {
        std::string pj = JSValueToJsonString(ctx, params);
        if (!pj.empty()) n.paramsJson = pj;
    }
    JS_FreeValue(ctx, params);
    // ports: same.
    ::JSValue ports = JS_GetPropertyStr(ctx, obj, "ports");
    if (!JS_IsUndefined(ports) && !JS_IsNull(ports)) {
        std::string pj = JSValueToJsonString(ctx, ports);
        if (!pj.empty()) n.portsJson = pj;
    }
    JS_FreeValue(ctx, ports);
    return n;
}

static ::JSValue ConnectionDataToJS(JSContext* ctx, const ConnectionData& c) {
    ::JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "id",         JS_NewString(ctx, c.id.c_str()));
    JS_SetPropertyStr(ctx, obj, "fromNodeId", JS_NewString(ctx, c.fromNodeId.c_str()));
    JS_SetPropertyStr(ctx, obj, "fromPortId", JS_NewString(ctx, c.fromPortId.c_str()));
    JS_SetPropertyStr(ctx, obj, "toNodeId",   JS_NewString(ctx, c.toNodeId.c_str()));
    JS_SetPropertyStr(ctx, obj, "toPortId",   JS_NewString(ctx, c.toPortId.c_str()));
    JS_SetPropertyStr(ctx, obj, "managed",    JS_NewBool(ctx, c.managed));
    return obj;
}

static ConnectionData JSToConnectionData(JSContext* ctx, ::JSValue obj) {
    ConnectionData c;
    if (!JS_IsObject(obj)) return c;
    ReadStringProp(ctx, obj, "id",         c.id);
    ReadStringProp(ctx, obj, "fromNodeId", c.fromNodeId);
    ReadStringProp(ctx, obj, "fromPortId", c.fromPortId);
    ReadStringProp(ctx, obj, "toNodeId",   c.toNodeId);
    ReadStringProp(ctx, obj, "toPortId",   c.toPortId);
    bool b = false;
    if (ReadBoolProp(ctx, obj, "managed", b)) c.managed = b;
    return c;
}

static ::JSValue ConnectResultToJS(JSContext* ctx, const ConnectResult& r) {
    ::JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "success", JS_NewBool(ctx, r.success));
    if (!r.replacedConnectionId.empty()) {
        JS_SetPropertyStr(ctx, obj, "replacedConnectionId",
            JS_NewString(ctx, r.replacedConnectionId.c_str()));
    }
    if (!r.reason.empty()) {
        JS_SetPropertyStr(ctx, obj, "reason", JS_NewString(ctx, r.reason.c_str()));
    }
    return obj;
}

static ::JSValue CanConnectResultToJS(JSContext* ctx, const CanConnectResult& r) {
    ::JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "ok",            JS_NewBool(ctx, r.ok));
    JS_SetPropertyStr(ctx, obj, "needsCoercion", JS_NewBool(ctx, r.needsCoercion));
    if (!r.replacesConnectionId.empty()) {
        JS_SetPropertyStr(ctx, obj, "replacesConnectionId",
            JS_NewString(ctx, r.replacesConnectionId.c_str()));
    }
    if (!r.reason.empty()) {
        JS_SetPropertyStr(ctx, obj, "reason", JS_NewString(ctx, r.reason.c_str()));
    }
    return obj;
}

static const char* ChangeKindToString(GraphChangeEvent::Kind k) {
    using K = GraphChangeEvent::Kind;
    switch (k) {
        case K::NodeAdded:         return "nodeAdded";
        case K::NodeRemoved:       return "nodeRemoved";
        case K::NodeMoved:         return "nodeMoved";
        case K::NodeResized:       return "nodeResized";
        case K::NodeLabelChanged:  return "nodeLabelChanged";
        case K::NodeParamsChanged: return "nodeParamsChanged";
        case K::NodeFlagsChanged:  return "nodeFlagsChanged";
        case K::ConnectionAdded:   return "connectionAdded";
        case K::ConnectionRemoved: return "connectionRemoved";
        case K::BulkChange:        return "bulkChange";
    }
    return "unknown";
}

static ::JSValue GraphChangeEventToJS(JSContext* ctx, const GraphChangeEvent& ev) {
    ::JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "kind", JS_NewString(ctx, ChangeKindToString(ev.kind)));
    if (!ev.nodeId.empty()) {
        JS_SetPropertyStr(ctx, obj, "nodeId", JS_NewString(ctx, ev.nodeId.c_str()));
    }
    if (!ev.connectionId.empty()) {
        JS_SetPropertyStr(ctx, obj, "connectionId", JS_NewString(ctx, ev.connectionId.c_str()));
    }
    if (!ev.fromNodeId.empty()) {
        JS_SetPropertyStr(ctx, obj, "fromNodeId", JS_NewString(ctx, ev.fromNodeId.c_str()));
    }
    if (!ev.toNodeId.empty()) {
        JS_SetPropertyStr(ctx, obj, "toNodeId", JS_NewString(ctx, ev.toNodeId.c_str()));
    }
    // #155: changedKeys hint on NodeParamsChanged. Emitted only when
    // non-empty so consumers can branch on `"changedKeys" in event`
    // — undefined means "no hint, treat all keys as changed".
    if (!ev.changedKeys.empty()) {
        ::JSValue arr = JS_NewArray(ctx);
        for (uint32_t i = 0; i < ev.changedKeys.size(); ++i) {
            JS_SetPropertyUint32(ctx, arr, i, JS_NewString(ctx, ev.changedKeys[i].c_str()));
        }
        JS_SetPropertyStr(ctx, obj, "changedKeys", arr);
    }
    return obj;
}

// Build a JS handle object for a given graph id. Pulls in the
// per-graph methods via the shared prototype.
static ::JSValue CreateGraphHandle(JSContext* ctx, const GraphCore& graph) {
    auto* state = GetState(ctx);
    if (!state) return JS_NULL;
    ::JSValue obj = JS_NewObject(ctx);
    if (!JS_IsUndefined(state->graphProto)) {
        JS_SetPrototype(ctx, obj, state->graphProto);
    }
    JS_SetPropertyStr(ctx, obj, "_graphId", JS_NewString(ctx, graph.Id().c_str()));
    JS_SetPropertyStr(ctx, obj, "id",       JS_NewString(ctx, graph.Id().c_str()));
    return obj;
}

// Free any onChange callback for `id`. Called from `release()` and
// when overwriting an existing callback registration.
static void ClearCallback(GraphBindingState* state, const std::string& id) {
    if (!state) return;
    auto it = state->changeCallbacks.find(id);
    if (it == state->changeCallbacks.end()) return;
    if (state->ctx && !JS_IsUndefined(it->second)) {
        JS_FreeValue(state->ctx, it->second);
    }
    state->changeCallbacks.erase(it);
}

// Registration

void GraphBindings::Register(JSRuntime& runtime, JSValue& magerie) {
    JSContext* ctx = runtime.GetContext();
    auto* state = GetState(ctx);
    if (!state) return;
    state->ctx = ctx;

    auto graphNS = runtime.NewObject();
    state->graphProto = JS_NewObject(ctx);

    // Schema

    JS_SetPropertyStr(ctx, state->graphProto, "registerNodeType",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            GraphCore* g = GetGraph(c, thisVal);
            if (!g || argc < 1 || !JS_IsObject(argv[0])) return JS_NewBool(c, false);
            NodeTypeSchema schema;
            std::string s;
            if (!ReadStringProp(c, argv[0], "type", s) || s.empty()) return JS_NewBool(c, false);
            schema.type = s;
            bool b = false;
            if (ReadBoolProp(c, argv[0], "isTimeDependent", b)) schema.isTimeDependent = b;
            if (ReadBoolProp(c, argv[0], "followsInput", b)) schema.followsInput = b;
            if (ReadBoolProp(c, argv[0], "takesCharacter", b)) schema.takesCharacter = b;
            if (ReadStringProp(c, argv[0], "displayName", s)) schema.displayName = s;
            // Inputs / outputs are arrays of { id, type, alignWithParam? }.
            auto readPorts = [&](const char* key, std::vector<PortDef>& out) {
                ::JSValue arr = JS_GetPropertyStr(c, argv[0], key);
                if (JS_IsArray(arr)) {
                    ::JSValue lenVal = JS_GetPropertyStr(c, arr, "length");
                    uint32_t len = 0;
                    JS_ToUint32(c, &len, lenVal);
                    JS_FreeValue(c, lenVal);
                    for (uint32_t i = 0; i < len; ++i) {
                        ::JSValue p = JS_GetPropertyUint32(c, arr, i);
                        if (JS_IsObject(p)) {
                            PortDef pd;
                            std::string ps;
                            if (ReadStringProp(c, p, "id", ps)) pd.id = ps;
                            if (ReadStringProp(c, p, "type", ps)) pd.type = StringToPortType(ps);
                            if (ReadStringProp(c, p, "alignWithParam", ps)) pd.alignWithParam = ps;
                            if (!pd.id.empty()) out.push_back(pd);
                        }
                        JS_FreeValue(c, p);
                    }
                }
                JS_FreeValue(c, arr);
            };
            readPorts("inputs",  schema.inputs);
            readPorts("outputs", schema.outputs);
            g->RegisterNodeType(schema);
            return JS_NewBool(c, true);
        }, "registerNodeType", 1));

    JS_SetPropertyStr(ctx, state->graphProto, "unregisterNodeType",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            GraphCore* g = GetGraph(c, thisVal);
            if (!g || argc < 1) return JS_UNDEFINED;
            const char* type = JS_ToCString(c, argv[0]);
            if (type) {
                g->UnregisterNodeType(type);
                JS_FreeCString(c, type);
            }
            return JS_UNDEFINED;
        }, "unregisterNodeType", 1));

    // Node mutations

    JS_SetPropertyStr(ctx, state->graphProto, "addNode",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            GraphCore* g = GetGraph(c, thisVal);
            if (!g || argc < 1 || !JS_IsObject(argv[0])) return JS_NewBool(c, false);
            NodeData n = JSToNodeData(c, argv[0]);
            return JS_NewBool(c, g->AddNode(n));
        }, "addNode", 1));

    JS_SetPropertyStr(ctx, state->graphProto, "removeNode",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            GraphCore* g = GetGraph(c, thisVal);
            if (!g || argc < 1) return JS_NewBool(c, false);
            const char* id = JS_ToCString(c, argv[0]);
            if (!id) return JS_NewBool(c, false);
            bool ok = g->RemoveNode(id);
            JS_FreeCString(c, id);
            return JS_NewBool(c, ok);
        }, "removeNode", 1));

    JS_SetPropertyStr(ctx, state->graphProto, "moveNode",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            GraphCore* g = GetGraph(c, thisVal);
            if (!g || argc < 3) return JS_NewBool(c, false);
            const char* id = JS_ToCString(c, argv[0]);
            if (!id) return JS_NewBool(c, false);
            double x, y;
            JS_ToFloat64(c, &x, argv[1]);
            JS_ToFloat64(c, &y, argv[2]);
            bool ok = g->MoveNode(id, static_cast<float>(x), static_cast<float>(y));
            JS_FreeCString(c, id);
            return JS_NewBool(c, ok);
        }, "moveNode", 3));

    JS_SetPropertyStr(ctx, state->graphProto, "resizeNode",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            GraphCore* g = GetGraph(c, thisVal);
            if (!g || argc < 1) return JS_NewBool(c, false);
            const char* id = JS_ToCString(c, argv[0]);
            if (!id) return JS_NewBool(c, false);
            std::optional<float> w, h, r;
            double d;
            if (argc >= 2 && JS_IsNumber(argv[1])) { JS_ToFloat64(c, &d, argv[1]); w = static_cast<float>(d); }
            if (argc >= 3 && JS_IsNumber(argv[2])) { JS_ToFloat64(c, &d, argv[2]); h = static_cast<float>(d); }
            if (argc >= 4 && JS_IsNumber(argv[3])) { JS_ToFloat64(c, &d, argv[3]); r = static_cast<float>(d); }
            bool ok = g->ResizeNode(id, w, h, r);
            JS_FreeCString(c, id);
            return JS_NewBool(c, ok);
        }, "resizeNode", 4));

    JS_SetPropertyStr(ctx, state->graphProto, "setNodeLabel",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            GraphCore* g = GetGraph(c, thisVal);
            if (!g || argc < 2) return JS_NewBool(c, false);
            const char* id    = JS_ToCString(c, argv[0]);
            const char* label = JS_ToCString(c, argv[1]);
            bool ok = false;
            if (id && label) ok = g->SetNodeLabel(id, label);
            if (id) JS_FreeCString(c, id);
            if (label) JS_FreeCString(c, label);
            return JS_NewBool(c, ok);
        }, "setNodeLabel", 2));

    JS_SetPropertyStr(ctx, state->graphProto, "setNodeParams",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            GraphCore* g = GetGraph(c, thisVal);
            if (!g || argc < 2) return JS_NewBool(c, false);
            const char* id = JS_ToCString(c, argv[0]);
            if (!id) return JS_NewBool(c, false);
            std::string json = JSValueToJsonString(c, argv[1]);
            // Optional 3rd arg: array of changed param keys (#155).
            // When supplied, the emitted NodeParamsChanged event
            // carries the list so subscribers can be selective about
            // invalidation. When omitted, the event's changedKeys
            // stays empty (consumers treat as "everything changed").
            std::vector<std::string> changedKeys;
            if (argc >= 3 && JS_IsArray(argv[2])) {
                ::JSValue lenVal = JS_GetPropertyStr(c, argv[2], "length");
                uint32_t len = 0;
                JS_ToUint32(c, &len, lenVal);
                JS_FreeValue(c, lenVal);
                changedKeys.reserve(len);
                for (uint32_t i = 0; i < len; ++i) {
                    ::JSValue v = JS_GetPropertyUint32(c, argv[2], i);
                    if (JS_IsString(v)) {
                        const char* s = JS_ToCString(c, v);
                        if (s) { changedKeys.emplace_back(s); JS_FreeCString(c, s); }
                    }
                    JS_FreeValue(c, v);
                }
            }
            bool ok = g->SetNodeParams(id, json.empty() ? std::string("{}") : json,
                                       std::move(changedKeys));
            JS_FreeCString(c, id);
            return JS_NewBool(c, ok);
        }, "setNodeParams", 3));

    JS_SetPropertyStr(ctx, state->graphProto, "setNodePorts",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            GraphCore* g = GetGraph(c, thisVal);
            if (!g || argc < 2) return JS_NewBool(c, false);
            const char* id = JS_ToCString(c, argv[0]);
            if (!id) return JS_NewBool(c, false);
            std::string json = JSValueToJsonString(c, argv[1]);
            bool ok = g->SetNodePorts(id, json);
            JS_FreeCString(c, id);
            return JS_NewBool(c, ok);
        }, "setNodePorts", 2));

    JS_SetPropertyStr(ctx, state->graphProto, "setNodeFlags",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            GraphCore* g = GetGraph(c, thisVal);
            if (!g || argc < 4) return JS_NewBool(c, false);
            const char* id = JS_ToCString(c, argv[0]);
            if (!id) return JS_NewBool(c, false);
            bool hidden   = JS_ToBool(c, argv[1]);
            bool minimal  = JS_ToBool(c, argv[2]);
            bool exported = JS_ToBool(c, argv[3]);
            bool ok = g->SetNodeFlags(id, hidden, minimal, exported);
            JS_FreeCString(c, id);
            return JS_NewBool(c, ok);
        }, "setNodeFlags", 4));

    JS_SetPropertyStr(ctx, state->graphProto, "setNodeManagedBy",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            GraphCore* g = GetGraph(c, thisVal);
            if (!g || argc < 2) return JS_NewBool(c, false);
            const char* id  = JS_ToCString(c, argv[0]);
            const char* mgr = JS_ToCString(c, argv[1]);
            bool ok = false;
            if (id) ok = g->SetNodeManagedBy(id, mgr ? mgr : "");
            if (id)  JS_FreeCString(c, id);
            if (mgr) JS_FreeCString(c, mgr);
            return JS_NewBool(c, ok);
        }, "setNodeManagedBy", 2));

    JS_SetPropertyStr(ctx, state->graphProto, "setGraph",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            GraphCore* g = GetGraph(c, thisVal);
            if (!g || argc < 2 || !JS_IsArray(argv[0]) || !JS_IsArray(argv[1])) return JS_NewBool(c, false);
            // Decode nodes array
            std::vector<NodeData> nodes;
            ::JSValue lenVal = JS_GetPropertyStr(c, argv[0], "length");
            uint32_t len = 0;
            JS_ToUint32(c, &len, lenVal);
            JS_FreeValue(c, lenVal);
            nodes.reserve(len);
            for (uint32_t i = 0; i < len; ++i) {
                ::JSValue n = JS_GetPropertyUint32(c, argv[0], i);
                if (JS_IsObject(n)) nodes.push_back(JSToNodeData(c, n));
                JS_FreeValue(c, n);
            }
            std::vector<ConnectionData> conns;
            ::JSValue clenVal = JS_GetPropertyStr(c, argv[1], "length");
            JS_ToUint32(c, &len, clenVal);
            JS_FreeValue(c, clenVal);
            conns.reserve(len);
            for (uint32_t i = 0; i < len; ++i) {
                ::JSValue conn = JS_GetPropertyUint32(c, argv[1], i);
                if (JS_IsObject(conn)) conns.push_back(JSToConnectionData(c, conn));
                JS_FreeValue(c, conn);
            }
            // setGraph(nodes, connections, { keepView }?): keepView leaves
            // the view fields of nodes already here as they are.
            bool keepView = false;
            if (argc > 2 && JS_IsObject(argv[2])) {
                ::JSValue kv = JS_GetPropertyStr(c, argv[2], "keepView");
                keepView = JS_ToBool(c, kv) == 1;
                JS_FreeValue(c, kv);
            }
            return JS_NewBool(c, g->SetGraph(nodes, conns, keepView));
        }, "setGraph", 3));

    // Connection mutations

    JS_SetPropertyStr(ctx, state->graphProto, "connect",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            GraphCore* g = GetGraph(c, thisVal);
            if (!g || argc < 1 || !JS_IsObject(argv[0])) {
                ConnectResult r;
                r.reason = "invalid args";
                return ConnectResultToJS(c, r);
            }
            ConnectionData conn = JSToConnectionData(c, argv[0]);
            return ConnectResultToJS(c, g->Connect(conn));
        }, "connect", 1));

    JS_SetPropertyStr(ctx, state->graphProto, "disconnect",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            GraphCore* g = GetGraph(c, thisVal);
            if (!g || argc < 1) return JS_NewBool(c, false);
            const char* id = JS_ToCString(c, argv[0]);
            if (!id) return JS_NewBool(c, false);
            bool ok = g->Disconnect(id);
            JS_FreeCString(c, id);
            return JS_NewBool(c, ok);
        }, "disconnect", 1));

    JS_SetPropertyStr(ctx, state->graphProto, "replaceConnection",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            GraphCore* g = GetGraph(c, thisVal);
            if (!g || argc < 2 || !JS_IsObject(argv[1])) {
                ConnectResult r;
                r.reason = "invalid args";
                return ConnectResultToJS(c, r);
            }
            const char* oldId = JS_ToCString(c, argv[0]);
            if (!oldId) {
                ConnectResult r;
                r.reason = "invalid old id";
                return ConnectResultToJS(c, r);
            }
            ConnectionData conn = JSToConnectionData(c, argv[1]);
            ConnectResult r = g->ReplaceConnection(oldId, conn);
            JS_FreeCString(c, oldId);
            return ConnectResultToJS(c, r);
        }, "replaceConnection", 2));

    // Queries

    JS_SetPropertyStr(ctx, state->graphProto, "getNode",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            GraphCore* g = GetGraph(c, thisVal);
            if (!g || argc < 1) return JS_NULL;
            const char* id = JS_ToCString(c, argv[0]);
            if (!id) return JS_NULL;
            auto n = g->GetNode(id);
            JS_FreeCString(c, id);
            return n ? NodeDataToJS(c, *n) : JS_NULL;
        }, "getNode", 1));

    JS_SetPropertyStr(ctx, state->graphProto, "getConnection",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            GraphCore* g = GetGraph(c, thisVal);
            if (!g || argc < 1) return JS_NULL;
            const char* id = JS_ToCString(c, argv[0]);
            if (!id) return JS_NULL;
            auto cn = g->GetConnection(id);
            JS_FreeCString(c, id);
            return cn ? ConnectionDataToJS(c, *cn) : JS_NULL;
        }, "getConnection", 1));

    JS_SetPropertyStr(ctx, state->graphProto, "listNodeIds",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            GraphCore* g = GetGraph(c, thisVal);
            ::JSValue arr = JS_NewArray(c);
            if (!g) return arr;
            auto ids = g->ListNodeIds();
            for (uint32_t i = 0; i < ids.size(); ++i) {
                JS_SetPropertyUint32(c, arr, i, JS_NewString(c, ids[i].c_str()));
            }
            return arr;
        }, "listNodeIds", 0));

    JS_SetPropertyStr(ctx, state->graphProto, "listConnectionIds",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            GraphCore* g = GetGraph(c, thisVal);
            ::JSValue arr = JS_NewArray(c);
            if (!g) return arr;
            auto ids = g->ListConnectionIds();
            for (uint32_t i = 0; i < ids.size(); ++i) {
                JS_SetPropertyUint32(c, arr, i, JS_NewString(c, ids[i].c_str()));
            }
            return arr;
        }, "listConnectionIds", 0));

    JS_SetPropertyStr(ctx, state->graphProto, "nodeCount",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            GraphCore* g = GetGraph(c, thisVal);
            return JS_NewInt32(c, g ? static_cast<int32_t>(g->NodeCount()) : 0);
        }, "nodeCount", 0));

    JS_SetPropertyStr(ctx, state->graphProto, "connectionCount",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            GraphCore* g = GetGraph(c, thisVal);
            return JS_NewInt32(c, g ? static_cast<int32_t>(g->ConnectionCount()) : 0);
        }, "connectionCount", 0));

    JS_SetPropertyStr(ctx, state->graphProto, "hasNode",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            GraphCore* g = GetGraph(c, thisVal);
            if (!g || argc < 1) return JS_NewBool(c, false);
            const char* id = JS_ToCString(c, argv[0]);
            if (!id) return JS_NewBool(c, false);
            bool ok = g->HasNode(id);
            JS_FreeCString(c, id);
            return JS_NewBool(c, ok);
        }, "hasNode", 1));

    JS_SetPropertyStr(ctx, state->graphProto, "hasConnection",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            GraphCore* g = GetGraph(c, thisVal);
            if (!g || argc < 1) return JS_NewBool(c, false);
            const char* id = JS_ToCString(c, argv[0]);
            if (!id) return JS_NewBool(c, false);
            bool ok = g->HasConnection(id);
            JS_FreeCString(c, id);
            return JS_NewBool(c, ok);
        }, "hasConnection", 1));

    // Indexed queries

    JS_SetPropertyStr(ctx, state->graphProto, "connectionsToNode",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            ::JSValue arr = JS_NewArray(c);
            GraphCore* g = GetGraph(c, thisVal);
            if (!g || argc < 1) return arr;
            const char* id = JS_ToCString(c, argv[0]);
            if (!id) return arr;
            auto ids = g->ConnectionsToNode(id);
            JS_FreeCString(c, id);
            for (uint32_t i = 0; i < ids.size(); ++i) {
                JS_SetPropertyUint32(c, arr, i, JS_NewString(c, ids[i].c_str()));
            }
            return arr;
        }, "connectionsToNode", 1));

    JS_SetPropertyStr(ctx, state->graphProto, "connectionsFromNode",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            ::JSValue arr = JS_NewArray(c);
            GraphCore* g = GetGraph(c, thisVal);
            if (!g || argc < 1) return arr;
            const char* id = JS_ToCString(c, argv[0]);
            if (!id) return arr;
            auto ids = g->ConnectionsFromNode(id);
            JS_FreeCString(c, id);
            for (uint32_t i = 0; i < ids.size(); ++i) {
                JS_SetPropertyUint32(c, arr, i, JS_NewString(c, ids[i].c_str()));
            }
            return arr;
        }, "connectionsFromNode", 1));

    JS_SetPropertyStr(ctx, state->graphProto, "connectionsToPort",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            ::JSValue arr = JS_NewArray(c);
            GraphCore* g = GetGraph(c, thisVal);
            if (!g || argc < 2) return arr;
            const char* nid = JS_ToCString(c, argv[0]);
            const char* pid = JS_ToCString(c, argv[1]);
            if (nid && pid) {
                auto ids = g->ConnectionsToPort(nid, pid);
                for (uint32_t i = 0; i < ids.size(); ++i) {
                    JS_SetPropertyUint32(c, arr, i, JS_NewString(c, ids[i].c_str()));
                }
            }
            if (nid) JS_FreeCString(c, nid);
            if (pid) JS_FreeCString(c, pid);
            return arr;
        }, "connectionsToPort", 2));

    JS_SetPropertyStr(ctx, state->graphProto, "connectionsFromPort",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            ::JSValue arr = JS_NewArray(c);
            GraphCore* g = GetGraph(c, thisVal);
            if (!g || argc < 2) return arr;
            const char* nid = JS_ToCString(c, argv[0]);
            const char* pid = JS_ToCString(c, argv[1]);
            if (nid && pid) {
                auto ids = g->ConnectionsFromPort(nid, pid);
                for (uint32_t i = 0; i < ids.size(); ++i) {
                    JS_SetPropertyUint32(c, arr, i, JS_NewString(c, ids[i].c_str()));
                }
            }
            if (nid) JS_FreeCString(c, nid);
            if (pid) JS_FreeCString(c, pid);
            return arr;
        }, "connectionsFromPort", 2));

    // Topology (G2)

    JS_SetPropertyStr(ctx, state->graphProto, "downstreamNodes",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            ::JSValue arr = JS_NewArray(c);
            GraphCore* g = GetGraph(c, thisVal);
            if (!g || argc < 1) return arr;
            const char* id = JS_ToCString(c, argv[0]);
            if (!id) return arr;
            bool transitive = true;
            if (argc >= 2 && JS_IsBool(argv[1])) transitive = JS_ToBool(c, argv[1]);
            auto ids = g->DownstreamNodes(id, transitive);
            JS_FreeCString(c, id);
            for (uint32_t i = 0; i < ids.size(); ++i) {
                JS_SetPropertyUint32(c, arr, i, JS_NewString(c, ids[i].c_str()));
            }
            return arr;
        }, "downstreamNodes", 2));

    JS_SetPropertyStr(ctx, state->graphProto, "upstreamNodes",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            ::JSValue arr = JS_NewArray(c);
            GraphCore* g = GetGraph(c, thisVal);
            if (!g || argc < 1) return arr;
            const char* id = JS_ToCString(c, argv[0]);
            if (!id) return arr;
            bool transitive = true;
            if (argc >= 2 && JS_IsBool(argv[1])) transitive = JS_ToBool(c, argv[1]);
            auto ids = g->UpstreamNodes(id, transitive);
            JS_FreeCString(c, id);
            for (uint32_t i = 0; i < ids.size(); ++i) {
                JS_SetPropertyUint32(c, arr, i, JS_NewString(c, ids[i].c_str()));
            }
            return arr;
        }, "upstreamNodes", 2));

    JS_SetPropertyStr(ctx, state->graphProto, "topologicalOrder",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            ::JSValue arr = JS_NewArray(c);
            GraphCore* g = GetGraph(c, thisVal);
            if (!g) return arr;
            auto ids = g->TopologicalOrder();
            for (uint32_t i = 0; i < ids.size(); ++i) {
                JS_SetPropertyUint32(c, arr, i, JS_NewString(c, ids[i].c_str()));
            }
            return arr;
        }, "topologicalOrder", 0));

    JS_SetPropertyStr(ctx, state->graphProto, "isTimeNode",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            GraphCore* g = GetGraph(c, thisVal);
            if (!g || argc < 1) return JS_NewBool(c, false);
            const char* id = JS_ToCString(c, argv[0]);
            if (!id) return JS_NewBool(c, false);
            bool ok = g->IsTimeNode(id);
            JS_FreeCString(c, id);
            return JS_NewBool(c, ok);
        }, "isTimeNode", 1));

    JS_SetPropertyStr(ctx, state->graphProto, "hasUpstreamTimeDependent",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            GraphCore* g = GetGraph(c, thisVal);
            if (!g || argc < 1) return JS_NewBool(c, false);
            const char* id = JS_ToCString(c, argv[0]);
            if (!id) return JS_NewBool(c, false);
            bool ok = g->HasUpstreamTimeDependent(id);
            JS_FreeCString(c, id);
            return JS_NewBool(c, ok);
        }, "hasUpstreamTimeDependent", 1));

    // Validation (G3)

    JS_SetPropertyStr(ctx, state->graphProto, "arePortTypesCompatible",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            GraphCore* g = GetGraph(c, thisVal);
            if (!g || argc < 2) return JS_NewBool(c, false);
            const char* s = JS_ToCString(c, argv[0]);
            const char* t = JS_ToCString(c, argv[1]);
            bool ok = false;
            if (s && t) ok = g->ArePortTypesCompatible(StringToPortType(s), StringToPortType(t));
            if (s) JS_FreeCString(c, s);
            if (t) JS_FreeCString(c, t);
            return JS_NewBool(c, ok);
        }, "arePortTypesCompatible", 2));

    JS_SetPropertyStr(ctx, state->graphProto, "canConnect",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            GraphCore* g = GetGraph(c, thisVal);
            if (!g || argc < 4) {
                CanConnectResult r;
                r.reason = "invalid args";
                return CanConnectResultToJS(c, r);
            }
            const char* fn = JS_ToCString(c, argv[0]);
            const char* fp = JS_ToCString(c, argv[1]);
            const char* tn = JS_ToCString(c, argv[2]);
            const char* tp = JS_ToCString(c, argv[3]);
            CanConnectResult r;
            if (fn && fp && tn && tp) r = g->CanConnect(fn, fp, tn, tp);
            else r.reason = "invalid args";
            if (fn) JS_FreeCString(c, fn);
            if (fp) JS_FreeCString(c, fp);
            if (tn) JS_FreeCString(c, tn);
            if (tp) JS_FreeCString(c, tp);
            return CanConnectResultToJS(c, r);
        }, "canConnect", 4));

    JS_SetPropertyStr(ctx, state->graphProto, "wouldCreateCycle",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            GraphCore* g = GetGraph(c, thisVal);
            if (!g || argc < 2) return JS_NewBool(c, false);
            const char* f = JS_ToCString(c, argv[0]);
            const char* t = JS_ToCString(c, argv[1]);
            bool ok = false;
            if (f && t) ok = g->WouldCreateCycle(f, t);
            if (f) JS_FreeCString(c, f);
            if (t) JS_FreeCString(c, t);
            return JS_NewBool(c, ok);
        }, "wouldCreateCycle", 2));

    // Subscriptions (G4)

    JS_SetPropertyStr(ctx, state->graphProto, "onChange",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            GraphCore* g = GetGraph(c, thisVal);
            auto* st = GetState(c);
            if (!g || !st || argc < 1) return JS_UNDEFINED;
            std::string id = g->Id();
            // Free any prior callback for this graph.
            ClearCallback(st, id);
            if (JS_IsFunction(c, argv[0])) {
                st->changeCallbacks[id] = JS_DupValue(c, argv[0]);
                g->SetChangeCallback([st, id](const GraphChangeEvent& ev) {
                    if (!st || !st->ctx) return;
                    auto it = st->changeCallbacks.find(id);
                    if (it == st->changeCallbacks.end() || JS_IsUndefined(it->second)) return;
                    ::JSValue evObj = GraphChangeEventToJS(st->ctx, ev);
                    ::JSValue result = SafeJSCall(st->ctx, it->second, JS_UNDEFINED, 1, &evObj, "graph onChange");
                    JS_FreeValue(st->ctx, result);
                    JS_FreeValue(st->ctx, evObj);
                });
            } else {
                g->ClearChangeCallback();
            }
            return JS_UNDEFINED;
        }, "onChange", 1));

    // Snapshots

    JS_SetPropertyStr(ctx, state->graphProto, "snapshotNodes",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            ::JSValue arr = JS_NewArray(c);
            GraphCore* g = GetGraph(c, thisVal);
            if (!g) return arr;
            auto nodes = g->SnapshotNodes();
            for (uint32_t i = 0; i < nodes.size(); ++i) {
                JS_SetPropertyUint32(c, arr, i, NodeDataToJS(c, nodes[i]));
            }
            return arr;
        }, "snapshotNodes", 0));

    JS_SetPropertyStr(ctx, state->graphProto, "snapshotConnections",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            ::JSValue arr = JS_NewArray(c);
            GraphCore* g = GetGraph(c, thisVal);
            if (!g) return arr;
            auto conns = g->SnapshotConnections();
            for (uint32_t i = 0; i < conns.size(); ++i) {
                JS_SetPropertyUint32(c, arr, i, ConnectionDataToJS(c, conns[i]));
            }
            return arr;
        }, "snapshotConnections", 0));

    JS_SetPropertyStr(ctx, state->graphProto, "release",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            auto* reg = GetRegistry(c);
            auto* st  = GetState(c);
            if (!reg) return JS_UNDEFINED;
            ::JSValue idVal = JS_GetPropertyStr(c, thisVal, "_graphId");
            if (JS_IsUndefined(idVal) || JS_IsNull(idVal)) {
                JS_FreeValue(c, idVal);
                return JS_UNDEFINED;
            }
            const char* idStr = JS_ToCString(c, idVal);
            JS_FreeValue(c, idVal);
            if (!idStr) return JS_UNDEFINED;
            if (st) ClearCallback(st, idStr);
            reg->Release(idStr);
            NoteReleased(c, LedgerKind::Graph, idStr);
            JS_FreeCString(c, idStr);
            JS_SetPropertyStr(c, thisVal, "_graphId", JS_UNDEFINED);
            return JS_UNDEFINED;
        }, "release", 0));

    // Namespace functions

    graphNS.SetProperty("create", runtime.NewFunction("create",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            auto* reg = GetRegistry(c);
            if (!reg) return JSValue(c, JS_NULL);
            GraphCore* g = reg->Create();
            if (!g) return JSValue(c, JS_NULL);
            NoteCreated(c, LedgerKind::Graph, g->Id());
            return JSValue(c, CreateGraphHandle(c, *g));
        }));

    graphNS.SetProperty("get", runtime.NewFunction("get",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto* reg = GetRegistry(c);
            if (!reg || argc < 1) return JSValue(c, JS_NULL);
            const char* idStr = JS_ToCString(c, argv[0]);
            if (!idStr) return JSValue(c, JS_NULL);
            GraphCore* g = reg->Get(idStr);
            JS_FreeCString(c, idStr);
            if (!g) return JSValue(c, JS_NULL);
            return JSValue(c, CreateGraphHandle(c, *g));
        }));

    graphNS.SetProperty("list", runtime.NewFunction("list",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            auto* reg = GetRegistry(c);
            ::JSValue arr = JS_NewArray(c);
            if (!reg) return JSValue(c, arr);
            reg->ForEach([&](GraphCore& g) {
                uint32_t idx = 0;
                ::JSValue lenVal = JS_GetPropertyStr(c, arr, "length");
                JS_ToUint32(c, &idx, lenVal);
                JS_FreeValue(c, lenVal);
                JS_SetPropertyUint32(c, arr, idx, JS_NewString(c, g.Id().c_str()));
            });
            return JSValue(c, arr);
        }));

    graphNS.SetProperty("release", runtime.NewFunction("release",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto* reg = GetRegistry(c);
            auto* st  = GetState(c);
            if (!reg || argc < 1) return JSValue(c, JS_UNDEFINED);
            const char* idStr = JS_ToCString(c, argv[0]);
            if (!idStr) return JSValue(c, JS_UNDEFINED);
            if (st) ClearCallback(st, idStr);
            reg->Release(idStr);
            NoteReleased(c, LedgerKind::Graph, idStr);
            JS_FreeCString(c, idStr);
            return JSValue(c, JS_UNDEFINED);
        }));

    magerie.SetProperty("graph", std::move(graphNS));
}

}  // namespace magerie
