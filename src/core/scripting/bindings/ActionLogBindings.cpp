#include "scripting/bindings/ActionLogBindings.h"
#include "scripting/bindings/RuntimeLedger.h"
#include "scripting/JSBoundary.h"
#include "actions/ActionLog.h"
#include "scripting/bindings/BindingServices.h"
#include "scripting/JSCallSafe.h"

#include <string>
#include <utility>
#include <vector>

namespace magerie {

// The context is still alive here (JSRuntime::DestroyStates), and what this
// state still holds has to go with it (#1092): a prototype's methods are C
// functions that keep the context, and so the whole heap, alive.
ActionLogBindingState::~ActionLogBindingState() {
    if (!ctx) return;
    JS_FreeValue(ctx, actionLogProto);
    for (auto& kv : changeCallbacks) JS_FreeValue(ctx, kv.second);
}

// Helpers

static ActionLogRegistry* GetRegistry(JSContext* ctx) {
    const BindingServices* svc = JSRuntime::Services(ctx);
    return svc ? svc->actionLogs : nullptr;
}

static ActionLogBindingState* GetState(JSContext* ctx) {
    return JSRuntime::FindState<ActionLogBindingState>(ctx);
}

static ActionLog* GetLog(JSContext* ctx, ::JSValue thisVal) {
    auto* reg = GetRegistry(ctx);
    if (!reg) return nullptr;
    ::JSValue idVal = JS_GetPropertyStr(ctx, thisVal, "_logId");
    if (JS_IsUndefined(idVal) || JS_IsNull(idVal)) {
        JS_FreeValue(ctx, idVal);
        return nullptr;
    }
    const char* idStr = JS_ToCString(ctx, idVal);
    JS_FreeValue(ctx, idVal);
    if (!idStr) return nullptr;
    ActionLog* l = reg->Get(idStr);
    JS_FreeCString(ctx, idStr);
    return l;
}

// String property reader.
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

// Build an ActionRecord from a JS object.
static ActionRecord JSToActionRecord(JSContext* ctx, ::JSValue obj) {
    ActionRecord r;
    if (!JS_IsObject(obj)) return r;
    ReadStringProp(ctx, obj, "id",    r.id);
    ReadStringProp(ctx, obj, "scope", r.scope);
    ReadStringProp(ctx, obj, "kind",  r.kind);
    ReadStringProp(ctx, obj, "label", r.label);
    ReadNumberProp(ctx, obj, "timestamp", r.timestamp);
    bool b = false;
    if (ReadBoolProp(ctx, obj, "oneShot", b)) r.oneShot = b;
    return r;
}

static ::JSValue ActionRecordToJS(JSContext* ctx, const ActionRecord& r) {
    ::JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "id",        JS_NewString(ctx, r.id.c_str()));
    JS_SetPropertyStr(ctx, obj, "scope",     JS_NewString(ctx, r.scope.c_str()));
    JS_SetPropertyStr(ctx, obj, "kind",      JS_NewString(ctx, r.kind.c_str()));
    JS_SetPropertyStr(ctx, obj, "label",     JS_NewString(ctx, r.label.c_str()));
    JS_SetPropertyStr(ctx, obj, "timestamp", JS_NewFloat64(ctx, r.timestamp));
    JS_SetPropertyStr(ctx, obj, "oneShot",   JS_NewBool(ctx, r.oneShot));
    return obj;
}

static ::JSValue ActionLogStateToJS(JSContext* ctx, const ActionLogState& s) {
    ::JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "canUndo",   JS_NewBool(ctx, s.canUndo));
    JS_SetPropertyStr(ctx, obj, "canRedo",   JS_NewBool(ctx, s.canRedo));
    JS_SetPropertyStr(ctx, obj, "undoLabel", JS_NewString(ctx, s.undoLabel.c_str()));
    JS_SetPropertyStr(ctx, obj, "redoLabel", JS_NewString(ctx, s.redoLabel.c_str()));
    JS_SetPropertyStr(ctx, obj, "undoCount", JS_NewFloat64(ctx, static_cast<double>(s.undoCount)));
    JS_SetPropertyStr(ctx, obj, "redoCount", JS_NewFloat64(ctx, static_cast<double>(s.redoCount)));
    return obj;
}

static const char* EventKindToString(ActionLogEventKind k) {
    switch (k) {
        case ActionLogEventKind::Appended:     return "appended";
        case ActionLogEventKind::Undone:       return "undone";
        case ActionLogEventKind::Redone:       return "redone";
        case ActionLogEventKind::Evicted:      return "evicted";
        case ActionLogEventKind::Merged:       return "merged";
        case ActionLogEventKind::StateChanged: return "stateChanged";
        case ActionLogEventKind::Cleared:      return "cleared";
    }
    return "unknown";
}

static const char* EvictReasonToString(EvictReason r) {
    switch (r) {
        case EvictReason::Capacity:    return "capacity";
        case EvictReason::Truncate:    return "truncate";
        case EvictReason::DropScope:   return "dropScope";
        case EvictReason::Clear:       return "clear";
        case EvictReason::RedoDiscard: return "redoDiscard";
        case EvictReason::OneShot:     return "oneShot";
    }
    return "unknown";
}

static ::JSValue ActionLogEventToJS(JSContext* ctx, const ActionLogEvent& ev) {
    ::JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "kind", JS_NewString(ctx, EventKindToString(ev.kind)));
    if (!ev.actionId.empty()) {
        JS_SetPropertyStr(ctx, obj, "actionId", JS_NewString(ctx, ev.actionId.c_str()));
    }
    if (ev.evictReason.has_value()) {
        JS_SetPropertyStr(ctx, obj, "evictReason",
            JS_NewString(ctx, EvictReasonToString(*ev.evictReason)));
    }
    if (!ev.mergedFromId.empty()) {
        JS_SetPropertyStr(ctx, obj, "mergedFromId",
            JS_NewString(ctx, ev.mergedFromId.c_str()));
    }
    return obj;
}

static ::JSValue CreateLogHandle(JSContext* ctx, const ActionLog& log) {
    auto* state = GetState(ctx);
    if (!state) return JS_NULL;
    ::JSValue obj = JS_NewObject(ctx);
    if (!JS_IsUndefined(state->actionLogProto)) {
        JS_SetPrototype(ctx, obj, state->actionLogProto);
    }
    JS_SetPropertyStr(ctx, obj, "_logId", JS_NewString(ctx, log.Id().c_str()));
    JS_SetPropertyStr(ctx, obj, "id",     JS_NewString(ctx, log.Id().c_str()));
    return obj;
}

static void ClearCallback(ActionLogBindingState* state, const std::string& id) {
    if (!state) return;
    auto it = state->changeCallbacks.find(id);
    if (it == state->changeCallbacks.end()) return;
    if (state->ctx && !JS_IsUndefined(it->second)) {
        JS_FreeValue(state->ctx, it->second);
    }
    state->changeCallbacks.erase(it);
}

// Convert a JS array of strings → std::vector<std::string>.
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

void ActionLogBindings::Register(JSRuntime& runtime, JSValue& magerie) {
    JSContext* ctx = runtime.GetContext();
    auto* state = GetState(ctx);
    if (!state) return;
    state->ctx = ctx;

    auto logNS = runtime.NewObject();
    state->actionLogProto = JS_NewObject(ctx);

    // Append / Undo / Redo

    JS_SetPropertyStr(ctx, state->actionLogProto, "append",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            ActionLog* log = GetLog(c, thisVal);
            if (!log || argc < 1 || !JS_IsObject(argv[0])) return JS_NewBool(c, false);
            ActionRecord rec = JSToActionRecord(c, argv[0]);
            AppendOptions opts;
            if (argc >= 2 && JS_IsObject(argv[1])) {
                bool b = false;
                if (ReadBoolProp(c, argv[1], "merge", b)) opts.merge = b;
                if (opts.merge) {
                    ::JSValue mergedVal = JS_GetPropertyStr(c, argv[1], "mergedRecord");
                    if (JS_IsObject(mergedVal)) {
                        opts.mergedRecord = JSToActionRecord(c, mergedVal);
                    }
                    JS_FreeValue(c, mergedVal);
                }
            }
            return JS_NewBool(c, log->Append(rec, opts));
        }, "append", 2));

    JS_SetPropertyStr(ctx, state->actionLogProto, "undo",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            ActionLog* log = GetLog(c, thisVal);
            if (!log) return JS_NULL;
            ActionId id = log->Undo();
            if (id.empty()) return JS_NULL;
            return JS_NewString(c, id.c_str());
        }, "undo", 0));

    JS_SetPropertyStr(ctx, state->actionLogProto, "redo",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            ActionLog* log = GetLog(c, thisVal);
            if (!log) return JS_NULL;
            ActionId id = log->Redo();
            if (id.empty()) return JS_NULL;
            return JS_NewString(c, id.c_str());
        }, "redo", 0));

    JS_SetPropertyStr(ctx, state->actionLogProto, "canUndo",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            ActionLog* log = GetLog(c, thisVal);
            return JS_NewBool(c, log && log->CanUndo());
        }, "canUndo", 0));

    JS_SetPropertyStr(ctx, state->actionLogProto, "canRedo",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            ActionLog* log = GetLog(c, thisVal);
            return JS_NewBool(c, log && log->CanRedo());
        }, "canRedo", 0));

    JS_SetPropertyStr(ctx, state->actionLogProto, "cursor",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            ActionLog* log = GetLog(c, thisVal);
            return JS_NewFloat64(c, log ? static_cast<double>(log->Cursor()) : 0.0);
        }, "cursor", 0));

    JS_SetPropertyStr(ctx, state->actionLogProto, "size",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            ActionLog* log = GetLog(c, thisVal);
            return JS_NewFloat64(c, log ? static_cast<double>(log->Size()) : 0.0);
        }, "size", 0));

    JS_SetPropertyStr(ctx, state->actionLogProto, "get",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            ActionLog* log = GetLog(c, thisVal);
            if (!log || argc < 1) return JS_NULL;
            const char* id = JS_ToCString(c, argv[0]);
            if (!id) return JS_NULL;
            const ActionRecord* rec = log->Get(id);
            JS_FreeCString(c, id);
            if (!rec) return JS_NULL;
            return ActionRecordToJS(c, *rec);
        }, "get", 1));

    JS_SetPropertyStr(ctx, state->actionLogProto, "undoTop",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            ActionLog* log = GetLog(c, thisVal);
            if (!log) return JS_NULL;
            const ActionRecord* rec = log->UndoTop();
            if (!rec) return JS_NULL;
            return ActionRecordToJS(c, *rec);
        }, "undoTop", 0));

    JS_SetPropertyStr(ctx, state->actionLogProto, "redoTop",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            ActionLog* log = GetLog(c, thisVal);
            if (!log) return JS_NULL;
            const ActionRecord* rec = log->RedoTop();
            if (!rec) return JS_NULL;
            return ActionRecordToJS(c, *rec);
        }, "redoTop", 0));

    JS_SetPropertyStr(ctx, state->actionLogProto, "listIds",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            ActionLog* log = GetLog(c, thisVal);
            if (!log) return JS_NewArray(c);
            return StringVectorToJS(c, log->ListIds());
        }, "listIds", 0));

    JS_SetPropertyStr(ctx, state->actionLogProto, "listIdsByScope",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            ActionLog* log = GetLog(c, thisVal);
            if (!log || argc < 1) return JS_NewArray(c);
            const char* s = JS_ToCString(c, argv[0]);
            if (!s) return JS_NewArray(c);
            auto ids = log->ListIdsByScope(s);
            JS_FreeCString(c, s);
            return StringVectorToJS(c, ids);
        }, "listIdsByScope", 1));

    JS_SetPropertyStr(ctx, state->actionLogProto, "cursorByScope",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            ActionLog* log = GetLog(c, thisVal);
            if (!log || argc < 1) return JS_NewFloat64(c, 0);
            const char* s = JS_ToCString(c, argv[0]);
            if (!s) return JS_NewFloat64(c, 0);
            size_t n = log->CursorByScope(s);
            JS_FreeCString(c, s);
            return JS_NewFloat64(c, static_cast<double>(n));
        }, "cursorByScope", 1));

    JS_SetPropertyStr(ctx, state->actionLogProto, "getState",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            ActionLog* log = GetLog(c, thisVal);
            if (!log) return JS_NULL;
            return ActionLogStateToJS(c, log->GetState());
        }, "getState", 0));

    JS_SetPropertyStr(ctx, state->actionLogProto, "truncate",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            ActionLog* log = GetLog(c, thisVal);
            if (!log || argc < 1) return JS_NewArray(c);
            auto ids = ReadStringArray(c, argv[0]);
            auto dropped = log->Truncate(ids);
            return StringVectorToJS(c, dropped);
        }, "truncate", 1));

    JS_SetPropertyStr(ctx, state->actionLogProto, "truncateScopeAfter",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            ActionLog* log = GetLog(c, thisVal);
            if (!log || argc < 2) return JS_NewArray(c);
            const char* s = JS_ToCString(c, argv[0]);
            if (!s) return JS_NewArray(c);
            double idx = 0;
            JS_ToFloat64(c, &idx, argv[1]);
            bool skip = false;
            if (argc >= 3) skip = JS_ToBool(c, argv[2]);
            auto dropped = log->TruncateScopeAfter(s, static_cast<size_t>(idx), skip);
            JS_FreeCString(c, s);
            return StringVectorToJS(c, dropped);
        }, "truncateScopeAfter", 3));

    JS_SetPropertyStr(ctx, state->actionLogProto, "dropScope",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            ActionLog* log = GetLog(c, thisVal);
            if (!log || argc < 1) return JS_NewArray(c);
            const char* s = JS_ToCString(c, argv[0]);
            if (!s) return JS_NewArray(c);
            auto dropped = log->DropScope(s);
            JS_FreeCString(c, s);
            return StringVectorToJS(c, dropped);
        }, "dropScope", 1));

    JS_SetPropertyStr(ctx, state->actionLogProto, "clear",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            ActionLog* log = GetLog(c, thisVal);
            if (log) log->Clear();
            return JS_UNDEFINED;
        }, "clear", 0));

    JS_SetPropertyStr(ctx, state->actionLogProto, "setScopeCap",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            ActionLog* log = GetLog(c, thisVal);
            if (!log || argc < 2) return JS_UNDEFINED;
            const char* s = JS_ToCString(c, argv[0]);
            if (!s) return JS_UNDEFINED;
            double cap = 0;
            JS_ToFloat64(c, &cap, argv[1]);
            log->SetScopeCap(s, static_cast<size_t>(cap));
            JS_FreeCString(c, s);
            return JS_UNDEFINED;
        }, "setScopeCap", 2));

    JS_SetPropertyStr(ctx, state->actionLogProto, "getScopeCap",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            ActionLog* log = GetLog(c, thisVal);
            if (!log || argc < 1) return JS_NewFloat64(c, 0);
            const char* s = JS_ToCString(c, argv[0]);
            if (!s) return JS_NewFloat64(c, 0);
            size_t cap = log->GetScopeCap(s);
            JS_FreeCString(c, s);
            return JS_NewFloat64(c, static_cast<double>(cap));
        }, "getScopeCap", 1));

    JS_SetPropertyStr(ctx, state->actionLogProto, "setDefaultScopeCap",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            ActionLog* log = GetLog(c, thisVal);
            if (!log || argc < 1) return JS_UNDEFINED;
            double cap = 0;
            JS_ToFloat64(c, &cap, argv[0]);
            log->SetDefaultScopeCap(static_cast<size_t>(cap));
            return JS_UNDEFINED;
        }, "setDefaultScopeCap", 1));

    JS_SetPropertyStr(ctx, state->actionLogProto, "getDefaultScopeCap",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            ActionLog* log = GetLog(c, thisVal);
            return JS_NewFloat64(c, log ? static_cast<double>(log->GetDefaultScopeCap()) : 0.0);
        }, "getDefaultScopeCap", 0));

    JS_SetPropertyStr(ctx, state->actionLogProto, "onChange",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            ActionLog* log = GetLog(c, thisVal);
            auto* st = GetState(c);
            if (!log || !st || argc < 1) return JS_UNDEFINED;
            std::string id = log->Id();
            ClearCallback(st, id);
            if (JS_IsFunction(c, argv[0])) {
                st->changeCallbacks[id] = JS_DupValue(c, argv[0]);
                log->SetOnChange([st, id](const ActionLogEvent& ev) {
                    if (!st || !st->ctx) return;
                    auto it = st->changeCallbacks.find(id);
                    if (it == st->changeCallbacks.end() || JS_IsUndefined(it->second)) return;
                    ::JSValue evObj = ActionLogEventToJS(st->ctx, ev);
                    ::JSValue result = SafeJSCall(st->ctx, it->second, JS_UNDEFINED, 1, &evObj, "actionLog onChange");
                    JS_FreeValue(st->ctx, result);
                    JS_FreeValue(st->ctx, evObj);
                });
            } else {
                log->SetOnChange({});
            }
            return JS_UNDEFINED;
        }, "onChange", 1));

    JS_SetPropertyStr(ctx, state->actionLogProto, "release",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            auto* reg = GetRegistry(c);
            auto* st  = GetState(c);
            if (!reg) return JS_UNDEFINED;
            ::JSValue idVal = JS_GetPropertyStr(c, thisVal, "_logId");
            if (JS_IsUndefined(idVal) || JS_IsNull(idVal)) {
                JS_FreeValue(c, idVal);
                return JS_UNDEFINED;
            }
            const char* idStr = JS_ToCString(c, idVal);
            JS_FreeValue(c, idVal);
            if (!idStr) return JS_UNDEFINED;
            if (st) ClearCallback(st, idStr);
            reg->Release(idStr);
            NoteReleased(c, LedgerKind::ActionLog, idStr);
            JS_FreeCString(c, idStr);
            JS_SetPropertyStr(c, thisVal, "_logId", JS_UNDEFINED);
            return JS_UNDEFINED;
        }, "release", 0));

    // Namespace functions

    logNS.SetProperty("create", runtime.NewFunction("create",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            auto* reg = GetRegistry(c);
            if (!reg) return JSValue(c, JS_NULL);
            ActionLog* l = reg->Create();
            if (!l) return JSValue(c, JS_NULL);
            NoteCreated(c, LedgerKind::ActionLog, l->Id());
            return JSValue(c, CreateLogHandle(c, *l));
        }));

    logNS.SetProperty("get", runtime.NewFunction("get",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto* reg = GetRegistry(c);
            if (!reg || argc < 1) return JSValue(c, JS_NULL);
            const char* idStr = JS_ToCString(c, argv[0]);
            if (!idStr) return JSValue(c, JS_NULL);
            ActionLog* l = reg->Get(idStr);
            JS_FreeCString(c, idStr);
            if (!l) return JSValue(c, JS_NULL);
            return JSValue(c, CreateLogHandle(c, *l));
        }));

    logNS.SetProperty("list", runtime.NewFunction("list",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            auto* reg = GetRegistry(c);
            ::JSValue arr = JS_NewArray(c);
            if (!reg) return JSValue(c, arr);
            uint32_t idx = 0;
            reg->ForEach([&](ActionLog& l) {
                JS_SetPropertyUint32(c, arr, idx++, JS_NewString(c, l.Id().c_str()));
            });
            return JSValue(c, arr);
        }));

    logNS.SetProperty("release", runtime.NewFunction("release",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto* reg = GetRegistry(c);
            auto* st  = GetState(c);
            if (!reg || argc < 1) return JSValue(c, JS_UNDEFINED);
            const char* idStr = JS_ToCString(c, argv[0]);
            if (!idStr) return JSValue(c, JS_UNDEFINED);
            if (st) ClearCallback(st, idStr);
            reg->Release(idStr);
            NoteReleased(c, LedgerKind::ActionLog, idStr);
            JS_FreeCString(c, idStr);
            return JSValue(c, JS_UNDEFINED);
        }));

    magerie.SetProperty("actionLog", std::move(logNS));
}

}  // namespace magerie
