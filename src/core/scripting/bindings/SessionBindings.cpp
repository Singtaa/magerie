#include "scripting/bindings/SessionBindings.h"
#include "scripting/bindings/TestOnlyBindings.h"
#include "scripting/JSBoundary.h"
#include "session/Session.h"
#include "runtime/AppDataDir.h"
#include "runtime/TestConfig.h"
#include "fs/FileSystem.h"
#include "scripting/bindings/BindingServices.h"
#include "async/TaskQueue.h"
#include "scripting/JSCallSafe.h"

#include <string>
#include <utility>
#include <vector>

namespace magerie {

// The context is still alive here (JSRuntime::DestroyStates), and what this
// state still holds has to go with it (#1092): a prototype's methods are C
// functions that keep the context, and so the whole heap, alive.
SessionBindingState::~SessionBindingState() {
    if (!ctx) return;
    JS_FreeValue(ctx, sessionProto);
    for (auto& kv : backupCallbacks) JS_FreeValue(ctx, kv.second);
    for (auto& kv : changeCallbacks) JS_FreeValue(ctx, kv.second);
    for (auto& kv : lockReleasedCallbacks) JS_FreeValue(ctx, kv.second);
}

// Helpers

static SessionManagerRegistry* GetRegistry(JSContext* ctx) {
    const BindingServices* svc = JSRuntime::Services(ctx);
    return svc ? svc->sessions : nullptr;
}

static SessionBindingState* GetState(JSContext* ctx) {
    return JSRuntime::FindState<SessionBindingState>(ctx);
}

static SessionManager* GetSession(JSContext* ctx, ::JSValue thisVal) {
    auto* reg = GetRegistry(ctx);
    if (!reg) return nullptr;
    ::JSValue idVal = JS_GetPropertyStr(ctx, thisVal, "_sessionId");
    if (JS_IsUndefined(idVal) || JS_IsNull(idVal)) {
        JS_FreeValue(ctx, idVal);
        return nullptr;
    }
    const char* idStr = JS_ToCString(ctx, idVal);
    JS_FreeValue(ctx, idVal);
    if (!idStr) return nullptr;
    SessionManager* m = reg->Get(idStr);
    JS_FreeCString(ctx, idStr);
    return m;
}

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

static bool ReadUint32Prop(JSContext* ctx, ::JSValue obj, const char* key, uint32_t& out) {
    ::JSValue v = JS_GetPropertyStr(ctx, obj, key);
    if (JS_IsNumber(v)) { JS_ToUint32(ctx, &out, v); JS_FreeValue(ctx, v); return true; }
    JS_FreeValue(ctx, v);
    return false;
}

static SessionDocument JSToSessionDocument(JSContext* ctx, ::JSValue obj) {
    SessionDocument d;
    if (!JS_IsObject(obj)) return d;
    ReadStringProp(ctx, obj, "id",           d.id);
    ReadStringProp(ctx, obj, "filePath",     d.filePath);
    ReadStringProp(ctx, obj, "backupPath",   d.backupPath);
    ReadStringProp(ctx, obj, "lastBackupAt", d.lastBackupAt);
    ReadStringProp(ctx, obj, "name",         d.name);
    bool b = false;
    if (ReadBoolProp(ctx, obj, "isDirty", b)) d.isDirty = b;
    ReadStringProp(ctx, obj, "viewportJson", d.viewportJson);
    return d;
}

static ::JSValue SessionDocumentToJS(JSContext* ctx, const SessionDocument& d) {
    ::JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "id",           JS_NewString(ctx, d.id.c_str()));
    JS_SetPropertyStr(ctx, obj, "filePath",     JS_NewString(ctx, d.filePath.c_str()));
    JS_SetPropertyStr(ctx, obj, "backupPath",   JS_NewString(ctx, d.backupPath.c_str()));
    JS_SetPropertyStr(ctx, obj, "lastBackupAt", JS_NewString(ctx, d.lastBackupAt.c_str()));
    JS_SetPropertyStr(ctx, obj, "name",         JS_NewString(ctx, d.name.c_str()));
    JS_SetPropertyStr(ctx, obj, "isDirty",      JS_NewBool(ctx, d.isDirty));
    JS_SetPropertyStr(ctx, obj, "viewportJson", JS_NewString(ctx, d.viewportJson.c_str()));
    return obj;
}

static ::JSValue SessionStateToJS(JSContext* ctx, const SessionState& s) {
    ::JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "version",       JS_NewString(ctx, s.version.c_str()));
    JS_SetPropertyStr(ctx, obj, "startedAt",     JS_NewString(ctx, s.startedAt.c_str()));
    JS_SetPropertyStr(ctx, obj, "lastUpdatedAt", JS_NewString(ctx, s.lastUpdatedAt.c_str()));
    ::JSValue arr = JS_NewArray(ctx);
    for (uint32_t i = 0; i < s.documents.size(); i++) {
        JS_SetPropertyUint32(ctx, arr, i, SessionDocumentToJS(ctx, s.documents[i]));
    }
    JS_SetPropertyStr(ctx, obj, "documents", arr);
    return obj;
}

static ::JSValue CrashCheckResultToJS(JSContext* ctx, const CrashCheckResult& r) {
    ::JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "crashed", JS_NewBool(ctx, r.crashed));
    if (r.previousSession.has_value()) {
        JS_SetPropertyStr(ctx, obj, "previousSession", SessionStateToJS(ctx, *r.previousSession));
    } else {
        JS_SetPropertyStr(ctx, obj, "previousSession", JS_NULL);
    }
    ::JSValue arr = JS_NewArray(ctx);
    for (uint32_t i = 0; i < r.recoverableDocuments.size(); i++) {
        JS_SetPropertyUint32(ctx, arr, i, SessionDocumentToJS(ctx, r.recoverableDocuments[i]));
    }
    JS_SetPropertyStr(ctx, obj, "recoverableDocuments", arr);
    JS_SetPropertyStr(ctx, obj, "othersToRecover", JS_NewInt32(ctx, r.othersToRecover));
    JS_SetPropertyStr(ctx, obj, "stillLocked", JS_NewInt32(ctx, r.stillLocked));
    return obj;
}

static const char* TriggerToString(BackupTrigger t) {
    switch (t) {
        case BackupTrigger::AutoSave:     return "autoSave";
        case BackupTrigger::ForcedBackup: return "forcedBackup";
        case BackupTrigger::PreShutdown:  return "preShutdown";
    }
    return "unknown";
}

static BackupTrigger StringToTrigger(const std::string& s) {
    if (s == "preShutdown")  return BackupTrigger::PreShutdown;
    if (s == "autoSave")     return BackupTrigger::AutoSave;
    return BackupTrigger::ForcedBackup;
}

static const char* FailureToString(BackupFailureReason r) {
    switch (r) {
        case BackupFailureReason::CallbackReturnedNull: return "callbackReturnedNull";
        case BackupFailureReason::DocumentNotTracked:   return "documentNotTracked";
        case BackupFailureReason::FileWriteError:       return "fileWriteError";
        case BackupFailureReason::SerializationError:   return "serializationError";
    }
    return "unknown";
}

static const char* EventKindToString(SessionEventKind k) {
    switch (k) {
        case SessionEventKind::SessionStarted:       return "sessionStarted";
        case SessionEventKind::SessionEnded:         return "sessionEnded";
        case SessionEventKind::DocumentTracked:      return "documentTracked";
        case SessionEventKind::DocumentUntracked:    return "documentUntracked";
        case SessionEventKind::DocumentStateChanged: return "documentStateChanged";
        case SessionEventKind::BackupStarted:        return "backupStarted";
        case SessionEventKind::BackupComplete:       return "backupComplete";
        case SessionEventKind::BackupFailed:         return "backupFailed";
        case SessionEventKind::CrashDetected:        return "crashDetected";
    }
    return "unknown";
}

static ::JSValue SessionEventToJS(JSContext* ctx, const SessionEvent& ev) {
    ::JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "kind", JS_NewString(ctx, EventKindToString(ev.kind)));
    JS_SetPropertyStr(ctx, obj, "docId", JS_NewString(ctx, ev.docId.c_str()));
    if (!ev.backupPath.empty()) {
        JS_SetPropertyStr(ctx, obj, "backupPath", JS_NewString(ctx, ev.backupPath.c_str()));
    }
    if (ev.backupTrigger.has_value()) {
        JS_SetPropertyStr(ctx, obj, "backupTrigger",
            JS_NewString(ctx, TriggerToString(*ev.backupTrigger)));
    }
    if (ev.failureReason.has_value()) {
        JS_SetPropertyStr(ctx, obj, "failureReason",
            JS_NewString(ctx, FailureToString(*ev.failureReason)));
    }
    if (ev.crashCheckResult.has_value()) {
        JS_SetPropertyStr(ctx, obj, "crashCheckResult",
            CrashCheckResultToJS(ctx, *ev.crashCheckResult));
    }
    return obj;
}

static ::JSValue CreateSessionHandle(JSContext* ctx, const SessionManager& mgr) {
    auto* state = GetState(ctx);
    if (!state) return JS_NULL;
    ::JSValue obj = JS_NewObject(ctx);
    if (!JS_IsUndefined(state->sessionProto)) {
        JS_SetPrototype(ctx, obj, state->sessionProto);
    }
    JS_SetPropertyStr(ctx, obj, "_sessionId", JS_NewString(ctx, mgr.Id().c_str()));
    JS_SetPropertyStr(ctx, obj, "id",          JS_NewString(ctx, mgr.Id().c_str()));
    return obj;
}

static void ClearCallback(SessionBindingState* state,
                          std::unordered_map<std::string, ::JSValue>& callbacks,
                          const std::string& id) {
    auto it = callbacks.find(id);
    if (it == callbacks.end()) return;
    if (state->ctx && !JS_IsUndefined(it->second)) {
        JS_FreeValue(state->ctx, it->second);
    }
    callbacks.erase(it);
}

static void ClearChangeCallback(SessionBindingState* state, const std::string& id) {
    if (state) ClearCallback(state, state->changeCallbacks, id);
}

static void ClearBackupCallback(SessionBindingState* state, const std::string& id) {
    if (state) ClearCallback(state, state->backupCallbacks, id);
}

// Every callback a released manager held.
static void ClearCallbacks(SessionBindingState* state, const std::string& id) {
    if (!state) return;
    ClearCallback(state, state->changeCallbacks, id);
    ClearCallback(state, state->backupCallbacks, id);
    ClearCallback(state, state->lockReleasedCallbacks, id);
}

// Registration

void SessionBindings::Register(JSRuntime& runtime, JSValue& magerie) {
    JSContext* ctx = runtime.GetContext();
    auto* state = GetState(ctx);
    if (!state) return;
    state->ctx = ctx;

    auto sessionNS = runtime.NewObject();
    state->sessionProto = JS_NewObject(ctx);

    // Initialization

    JS_SetPropertyStr(ctx, state->sessionProto, "initialize",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            SessionManager* m = GetSession(c, thisVal);
            return JS_NewBool(c, m && m->Initialize());
        }, "initialize", 0));

    JS_SetPropertyStr(ctx, state->sessionProto, "getSessionDir",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            SessionManager* m = GetSession(c, thisVal);
            return JS_NewString(c, m ? m->GetSessionDir().c_str() : "");
        }, "getSessionDir", 0));

    JS_SetPropertyStr(ctx, state->sessionProto, "getBackupsDir",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            SessionManager* m = GetSession(c, thisVal);
            return JS_NewString(c, m ? m->GetBackupsDir().c_str() : "");
        }, "getBackupsDir", 0));

    JS_SetPropertyStr(ctx, state->sessionProto, "getDraftsDir",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            SessionManager* m = GetSession(c, thisVal);
            return JS_NewString(c, m ? m->GetDraftsDir().c_str() : "");
        }, "getDraftsDir", 0));

    // Crash detection

    JS_SetPropertyStr(ctx, state->sessionProto, "checkForCrash",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            SessionManager* m = GetSession(c, thisVal);
            CrashCheckResult r;
            if (m) r = m->CheckForCrash();
            return CrashCheckResultToJS(c, r);
        }, "checkForCrash", 0));

    JS_SetPropertyStr(ctx, state->sessionProto, "readBackup",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            SessionManager* m = GetSession(c, thisVal);
            if (!m || argc < 1) return JS_NewString(c, "");
            const char* p = JS_ToCString(c, argv[0]);
            if (!p) return JS_NewString(c, "");
            std::string content = m->ReadBackup(p);
            JS_FreeCString(c, p);
            return JS_NewString(c, content.c_str());
        }, "readBackup", 1));

    JS_SetPropertyStr(ctx, state->sessionProto, "clearCrashState",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            SessionManager* m = GetSession(c, thisVal);
            if (m) m->ClearCrashState();
            return JS_UNDEFINED;
        }, "clearCrashState", 0));

    JS_SetPropertyStr(ctx, state->sessionProto, "clearCrashStateOnBackup",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            SessionManager* m = GetSession(c, thisVal);
            if (m) m->ClearCrashStateOnBackup();
            return JS_UNDEFINED;
        }, "clearCrashStateOnBackup", 0));

    // Lifecycle

    JS_SetPropertyStr(ctx, state->sessionProto, "start",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            SessionManager* m = GetSession(c, thisVal);
            return JS_NewBool(c, m && m->Start());
        }, "start", 0));

    JS_SetPropertyStr(ctx, state->sessionProto, "stop",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            SessionManager* m = GetSession(c, thisVal);
            return JS_NewBool(c, m && m->Stop());
        }, "stop", 0));

    JS_SetPropertyStr(ctx, state->sessionProto, "isRunning",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            SessionManager* m = GetSession(c, thisVal);
            return JS_NewBool(c, m && m->IsRunning());
        }, "isRunning", 0));

    JS_SetPropertyStr(ctx, state->sessionProto, "getSessionState",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            SessionManager* m = GetSession(c, thisVal);
            if (!m) return JS_NULL;
            return SessionStateToJS(c, m->GetSessionState());
        }, "getSessionState", 0));

    // Document tracking

    JS_SetPropertyStr(ctx, state->sessionProto, "setBackupCallback",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            SessionManager* m = GetSession(c, thisVal);
            auto* st = GetState(c);
            if (!m || !st || argc < 1) return JS_UNDEFINED;
            std::string id = m->Id();
            ClearBackupCallback(st, id);
            if (JS_IsFunction(c, argv[0])) {
                st->backupCallbacks[id] = JS_DupValue(c, argv[0]);
                m->SetBackupCallback([st, id](const SessionDocId& docId, const std::string& backupStem) -> std::string {
                    if (!st || !st->ctx) return {};
                    auto it = st->backupCallbacks.find(id);
                    if (it == st->backupCallbacks.end() || JS_IsUndefined(it->second)) return {};
                    ::JSValue args[2] = {
                        JS_NewString(st->ctx, docId.c_str()),
                        JS_NewString(st->ctx, backupStem.c_str()),
                    };
                    ::JSValue result = SafeJSCall(st->ctx, it->second, JS_UNDEFINED, 2, args, "session backup callback");
                    JS_FreeValue(st->ctx, args[0]);
                    JS_FreeValue(st->ctx, args[1]);
                    std::string payload;
                    if (JS_IsString(result)) {
                        const char* s = JS_ToCString(st->ctx, result);
                        if (s) { payload = s; JS_FreeCString(st->ctx, s); }
                    }
                    JS_FreeValue(st->ctx, result);
                    return payload;
                });
            } else {
                m->SetBackupCallback({});
            }
            return JS_UNDEFINED;
        }, "setBackupCallback", 1));

    JS_SetPropertyStr(ctx, state->sessionProto, "registerDocument",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            SessionManager* m = GetSession(c, thisVal);
            if (!m || argc < 1 || !JS_IsObject(argv[0])) return JS_UNDEFINED;
            m->RegisterDocument(JSToSessionDocument(c, argv[0]));
            return JS_UNDEFINED;
        }, "registerDocument", 1));

    JS_SetPropertyStr(ctx, state->sessionProto, "updateDocumentState",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            SessionManager* m = GetSession(c, thisVal);
            if (!m || argc < 2) return JS_UNDEFINED;
            const char* id = JS_ToCString(c, argv[0]);
            if (!id) return JS_UNDEFINED;
            SessionManager::DocumentUpdate u;
            if (JS_IsObject(argv[1])) {
                std::string s;
                bool b = false;
                if (ReadStringProp(c, argv[1], "filePath", s))     u.filePath = s;
                if (ReadStringProp(c, argv[1], "name", s))         u.name = s;
                if (ReadBoolProp(c, argv[1], "isDirty", b))        u.isDirty = b;
                if (ReadStringProp(c, argv[1], "viewportJson", s)) u.viewportJson = s;
            }
            m->UpdateDocumentState(id, u);
            JS_FreeCString(c, id);
            return JS_UNDEFINED;
        }, "updateDocumentState", 2));

    JS_SetPropertyStr(ctx, state->sessionProto, "unregisterDocument",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            SessionManager* m = GetSession(c, thisVal);
            if (!m || argc < 1) return JS_UNDEFINED;
            const char* id = JS_ToCString(c, argv[0]);
            if (!id) return JS_UNDEFINED;
            m->UnregisterDocument(id);
            JS_FreeCString(c, id);
            return JS_UNDEFINED;
        }, "unregisterDocument", 1));

    JS_SetPropertyStr(ctx, state->sessionProto, "getTrackedDocuments",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            SessionManager* m = GetSession(c, thisVal);
            ::JSValue arr = JS_NewArray(c);
            if (!m) return arr;
            auto docs = m->GetTrackedDocuments();
            for (uint32_t i = 0; i < docs.size(); i++) {
                JS_SetPropertyUint32(c, arr, i, SessionDocumentToJS(c, docs[i]));
            }
            return arr;
        }, "getTrackedDocuments", 0));

    JS_SetPropertyStr(ctx, state->sessionProto, "getDocument",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            SessionManager* m = GetSession(c, thisVal);
            if (!m || argc < 1) return JS_NULL;
            const char* id = JS_ToCString(c, argv[0]);
            if (!id) return JS_NULL;
            const SessionDocument* d = m->GetDocument(id);
            JS_FreeCString(c, id);
            if (!d) return JS_NULL;
            return SessionDocumentToJS(c, *d);
        }, "getDocument", 1));

    // Backups

    SetTestOnlyPropertyStr(ctx, state->sessionProto, "_triggerAutoSaveTickForTests",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            SessionManager* m = GetSession(c, thisVal);
            if (m) m->TriggerAutoSaveTickForTests();
            return JS_UNDEFINED;
        }, "_triggerAutoSaveTickForTests", 0));

    SetTestOnlyPropertyStr(ctx, state->sessionProto, "_pinBackupClockForTests",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            SessionManager* m = GetSession(c, thisVal);
            int64_t ms = 0;
            if (argc >= 1) JS_ToInt64(c, &ms, argv[0]);
            if (m) m->PinBackupClockForTests(ms);
            return JS_UNDEFINED;
        }, "_pinBackupClockForTests", 1));

    SetTestOnlyPropertyStr(ctx, state->sessionProto, "_onLockReleasedForTests",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            SessionManager* m = GetSession(c, thisVal);
            auto* st = GetState(c);
            if (!m || !st || argc < 1) return JS_UNDEFINED;
            std::string id = m->Id();
            ClearCallback(st, st->lockReleasedCallbacks, id);
            if (JS_IsFunction(c, argv[0])) {
                st->lockReleasedCallbacks[id] = JS_DupValue(c, argv[0]);
                m->SetLockReleasedHookForTests([st, id]() {
                    if (!st || !st->ctx) return;
                    auto it = st->lockReleasedCallbacks.find(id);
                    if (it == st->lockReleasedCallbacks.end() || JS_IsUndefined(it->second)) return;
                    ::JSValue result = SafeJSCall(st->ctx, it->second, JS_UNDEFINED, 0, nullptr, "session lock-released hook");
                    JS_FreeValue(st->ctx, result);
                });
            } else {
                m->SetLockReleasedHookForTests({});
            }
            return JS_UNDEFINED;
        }, "_onLockReleasedForTests", 1));

    JS_SetPropertyStr(ctx, state->sessionProto, "requestBackup",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            SessionManager* m = GetSession(c, thisVal);
            if (!m || argc < 1) return JS_NewBool(c, false);
            const char* id = JS_ToCString(c, argv[0]);
            if (!id) return JS_NewBool(c, false);
            BackupTrigger trigger = BackupTrigger::ForcedBackup;
            if (argc >= 2 && JS_IsString(argv[1])) {
                const char* tStr = JS_ToCString(c, argv[1]);
                if (tStr) { trigger = StringToTrigger(tStr); JS_FreeCString(c, tStr); }
            }
            bool ok = m->RequestBackup(id, trigger);
            JS_FreeCString(c, id);
            return JS_NewBool(c, ok);
        }, "requestBackup", 2));

    // Subscription

    JS_SetPropertyStr(ctx, state->sessionProto, "onChange",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            SessionManager* m = GetSession(c, thisVal);
            auto* st = GetState(c);
            if (!m || !st || argc < 1) return JS_UNDEFINED;
            std::string id = m->Id();
            ClearChangeCallback(st, id);
            if (JS_IsFunction(c, argv[0])) {
                st->changeCallbacks[id] = JS_DupValue(c, argv[0]);
                m->SetOnChange([st, id](const SessionEvent& ev) {
                    if (!st || !st->ctx) return;
                    auto it = st->changeCallbacks.find(id);
                    if (it == st->changeCallbacks.end() || JS_IsUndefined(it->second)) return;
                    ::JSValue evObj = SessionEventToJS(st->ctx, ev);
                    ::JSValue result = SafeJSCall(st->ctx, it->second, JS_UNDEFINED, 1, &evObj, "session onChange");
                    JS_FreeValue(st->ctx, result);
                    JS_FreeValue(st->ctx, evObj);
                });
            } else {
                m->SetOnChange({});
            }
            return JS_UNDEFINED;
        }, "onChange", 1));

    // Release

    JS_SetPropertyStr(ctx, state->sessionProto, "release",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            auto* reg = GetRegistry(c);
            auto* st  = GetState(c);
            if (!reg) return JS_UNDEFINED;
            ::JSValue idVal = JS_GetPropertyStr(c, thisVal, "_sessionId");
            if (JS_IsUndefined(idVal) || JS_IsNull(idVal)) {
                JS_FreeValue(c, idVal);
                return JS_UNDEFINED;
            }
            const char* idStr = JS_ToCString(c, idVal);
            JS_FreeValue(c, idVal);
            if (!idStr) return JS_UNDEFINED;
            ClearCallbacks(st, idStr);
            reg->Release(idStr);
            JS_FreeCString(c, idStr);
            JS_SetPropertyStr(c, thisVal, "_sessionId", JS_UNDEFINED);
            return JS_UNDEFINED;
        }, "release", 0));

    // Namespace functions

    sessionNS.SetProperty("create", runtime.NewFunction("create",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto* reg = GetRegistry(c);
            if (!reg) return JSValue(c, JS_NULL);
            SessionManagerOptions opts;
            opts.headless = g_testConfig.HeadlessApp();   // #1254
            if (argc >= 1 && JS_IsObject(argv[0])) {
                bool b = false;
                if (ReadBoolProp(c, argv[0], "headless", b)) opts.headless = b;
                uint32_t u = 0;
                if (ReadUint32Prop(c, argv[0], "autoSaveIntervalMs", u))   opts.autoSaveIntervalMs = u;
                if (ReadUint32Prop(c, argv[0], "maxBackupsPerDocument", u)) opts.maxBackupsPerDocument = u;
                ReadStringProp(c, argv[0], "rootDir", opts.rootDir);   // #734; empty = the default root
                ReadStringProp(c, argv[0], "oldRootDir", opts.oldRootDir);   // #956
            }
            const BindingServices* svc = JSRuntime::Services(c);
            TaskQueue* tq = svc ? svc->tasks : nullptr;
            SessionManager* m = reg->Create(opts, tq);
            if (!m) return JSValue(c, JS_NULL);
            return JSValue(c, CreateSessionHandle(c, *m));
        }));

    sessionNS.SetProperty("get", runtime.NewFunction("get",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto* reg = GetRegistry(c);
            if (!reg || argc < 1) return JSValue(c, JS_NULL);
            const char* idStr = JS_ToCString(c, argv[0]);
            if (!idStr) return JSValue(c, JS_NULL);
            SessionManager* m = reg->Get(idStr);
            JS_FreeCString(c, idStr);
            if (!m) return JSValue(c, JS_NULL);
            return JSValue(c, CreateSessionHandle(c, *m));
        }));

    sessionNS.SetProperty("list", runtime.NewFunction("list",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            auto* reg = GetRegistry(c);
            ::JSValue arr = JS_NewArray(c);
            if (!reg) return JSValue(c, arr);
            uint32_t idx = 0;
            reg->ForEach([&](SessionManager& m) {
                JS_SetPropertyUint32(c, arr, idx++, JS_NewString(c, m.Id().c_str()));
            });
            return JSValue(c, arr);
        }));

    sessionNS.SetProperty("release", runtime.NewFunction("release",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto* reg = GetRegistry(c);
            auto* st  = GetState(c);
            if (!reg || argc < 1) return JSValue(c, JS_UNDEFINED);
            const char* idStr = JS_ToCString(c, argv[0]);
            if (!idStr) return JSValue(c, JS_UNDEFINED);
            ClearCallbacks(st, idStr);
            reg->Release(idStr);
            JS_FreeCString(c, idStr);
            return JSValue(c, JS_UNDEFINED);
        }));

    SetTestOnlyProperty(sessionNS, "_defaultRootForTests", runtime.NewFunction("_defaultRootForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const bool testMode = argc >= 1 && JS_ToBool(c, argv[0]) != 0;
            const std::string root = AppData::SessionRootFor(GetFileSystem(), testMode);
            return JSValue(c, JS_NewStringLen(c, root.c_str(), root.size()));
        }));

    magerie.SetProperty("session", std::move(sessionNS));
}

}  // namespace magerie
