#include "scripting/bindings/DocumentBindings.h"
#include "scripting/bindings/TestOnlyBindings.h"
#include "app/App.h"
#include "scripting/JSCallSafe.h"
#include "os/Process.h"
#include "runtime/BoardNames.h"
#include "runtime/AppDataDir.h"
#include "fs/FileSystem.h"
#include "storage/DocumentOwner.h"
#include "storage/WorkingCopy.h"

#include <atomic>
#include <cstdio>
#include <map>
#include <memory>

namespace magerie {

static DocumentBindingState* GetState(JSContext* ctx) {
    return JSRuntime::FindState<DocumentBindingState>(ctx);
}

// The state of the runtime `app` runs now: null once its teardown has
// destroyed the states, and the new runtime's after a reload. Completions
// that outlive a call reach the state this way (#926 A6).
static DocumentBindingState* StateOf(App* app) {
    JSRuntime* runtime = app ? app->GetJSRuntime() : nullptr;
    return runtime ? runtime->FindState<DocumentBindingState>() : nullptr;
}

// The holder a claim or a heartbeat found, for JS: { machine, pid, openedMs,
// sameMachine }, or null when its file could not be read.
// claimOwner / releaseOwner keep their callback on the binding state while
// the worker runs (DocumentBindingState::pendingCallbacks). Ids count for
// the process, not the state: a completion from before a reload must not
// find the new state's callback of the same number.
static std::atomic<uint64_t> gNextOwnerCallback{1};

static uint64_t KeepCallback(App* app, JSContext* c, ::JSValue fn) {
    DocumentBindingState* state = StateOf(app);
    if (!state) return 0;
    const uint64_t id = gNextOwnerCallback++;
    JSCallbackHandler handler;
    handler.Set(c, fn);
    state->pendingCallbacks.emplace(id, std::move(handler));
    return id;
}

// Calls and forgets callback `id` with the argument `makeArg` builds; nothing
// when it is gone (a reload) or was never kept.
template <typename MakeArg>
static void RunCallback(App* app, uint64_t id, MakeArg makeArg) {
    DocumentBindingState* state = StateOf(app);
    if (!state || id == 0) return;
    auto it = state->pendingCallbacks.find(id);
    if (it == state->pendingCallbacks.end()) return;
    JSCallbackHandler handler = std::move(it->second);
    state->pendingCallbacks.erase(it);
    if (!handler.Valid()) return;
    ::JSValue arg = makeArg(handler.ctx);
    JS_FreeValue(handler.ctx, SafeJSCall(handler.ctx, handler.callback, JS_UNDEFINED, 1, &arg, "document callback"));
    JS_FreeValue(handler.ctx, arg);
}

// Calls kept callback `id` and keeps it (progress); nothing when it is gone.
template <typename MakeArgs>
static void CallKeptCallback(App* app, uint64_t id, int argc, MakeArgs makeArgs) {
    DocumentBindingState* state = StateOf(app);
    if (!state || id == 0) return;
    auto it = state->pendingCallbacks.find(id);
    if (it == state->pendingCallbacks.end() || !it->second.Valid()) return;
    JSContext* cx = it->second.ctx;
    ::JSValue fn = JS_DupValue(cx, it->second.callback);
    ::JSValue args[4];
    makeArgs(cx, args);
    JS_FreeValue(cx, SafeJSCall(cx, fn, JS_UNDEFINED, argc, args, "document progress callback"));
    for (int i = 0; i < argc; i++) JS_FreeValue(cx, args[i]);
    JS_FreeValue(cx, fn);
}

static void DropKeptCallback(App* app, uint64_t id) {
    DocumentBindingState* state = StateOf(app);
    if (state && id != 0) state->pendingCallbacks.erase(id);
}

static ::JSValue FileIdentityToJs(JSContext* c, const FileIdentity& id) {
    ::JSValue obj = JS_NewObject(c);
    JS_SetPropertyStr(c, obj, "exists", JS_NewBool(c, id.exists));
    JS_SetPropertyStr(c, obj, "changeCounter", JS_NewFloat64(c, static_cast<double>(id.changeCounter)));
    JS_SetPropertyStr(c, obj, "size", JS_NewFloat64(c, static_cast<double>(id.size)));
    JS_SetPropertyStr(c, obj, "modifiedAt", JS_NewFloat64(c, static_cast<double>(id.modifiedAt)));
    return obj;
}

static const char* CopyBackOutcomeName(CopyBackOutcome o) {
    switch (o) {
        case CopyBackOutcome::Landed: return "landed";
        case CopyBackOutcome::Conflict: return "conflict";
        case CopyBackOutcome::Failed: break;
    }
    return "failed";
}

static ::JSValue CopyBackResultToJs(JSContext* c, const CopyBackResult& r) {
    ::JSValue obj = JS_NewObject(c);
    JS_SetPropertyStr(c, obj, "outcome", JS_NewString(c, CopyBackOutcomeName(r.outcome)));
    JS_SetPropertyStr(c, obj, "share", FileIdentityToJs(c, r.share));
    JS_SetPropertyStr(c, obj, "uploaded", JS_NewFloat64(c, static_cast<double>(r.uploaded)));
    JS_SetPropertyStr(c, obj, "reason", JS_NewString(c, r.reason.c_str()));
    ::JSValue steps = JS_NewObject(c);
    JS_SetPropertyStr(c, steps, "snapshot", JS_NewFloat64(c, static_cast<double>(r.snapshotMs)));
    JS_SetPropertyStr(c, steps, "write", JS_NewFloat64(c, static_cast<double>(r.writeMs)));
    JS_SetPropertyStr(c, steps, "check", JS_NewFloat64(c, static_cast<double>(r.checkMs)));
    JS_SetPropertyStr(c, steps, "rename", JS_NewFloat64(c, static_cast<double>(r.renameMs)));
    JS_SetPropertyStr(c, obj, "steps", steps);
    return obj;
}

static ::JSValue WorkingCopyOpenToJs(JSContext* c, const WorkingCopyOpen& r) {
    ::JSValue obj = JS_NewObject(c);
    JS_SetPropertyStr(c, obj, "ok", JS_NewBool(c, r.ok));
    JS_SetPropertyStr(c, obj, "inPlace", JS_NewBool(c, r.inPlace));
    JS_SetPropertyStr(c, obj, "storePath", JS_NewString(c, r.storePath.c_str()));
    JS_SetPropertyStr(c, obj, "folder", JS_NewString(c, r.folder.c_str()));
    JS_SetPropertyStr(c, obj, "share", FileIdentityToJs(c, r.share));
    JS_SetPropertyStr(c, obj, "reason", JS_NewString(c, r.reason.c_str()));
    return obj;
}

static std::string StringArg(JSContext* c, ::JSValue v) {
    const char* s = JS_ToCString(c, v);
    if (!s) return std::string{};
    std::string out = s;
    JS_FreeCString(c, s);
    return out;
}

static ::JSValue OwnerHolderToJs(JSContext* c, const std::optional<DocumentOwnerRecord>& holder, bool sameMachine) {
    if (!holder) return JS_NULL;
    ::JSValue obj = JS_NewObject(c);
    JS_SetPropertyStr(c, obj, "machine", JS_NewString(c, holder->machine.c_str()));
    JS_SetPropertyStr(c, obj, "pid", JS_NewFloat64(c, static_cast<double>(holder->pid)));
    JS_SetPropertyStr(c, obj, "openedMs", JS_NewFloat64(c, static_cast<double>(holder->openedMs)));
    JS_SetPropertyStr(c, obj, "sameMachine", JS_NewBool(c, sameMachine));
    return obj;
}

void DocumentBindings::NotifyOwnerLost(App& app, const std::string& docPath,
                                       const std::optional<DocumentOwnerRecord>& holder) {
    auto* st = StateOf(&app);
    if (!st || !st->ownerLostHandler.Valid()) return;
    JSContext* ctx = st->ownerLostHandler.ctx;
    const std::string& mine = app.GetDocumentOwners().Identity().machine;
    const bool sameMachine = holder && !mine.empty() && holder->machine == mine;
    ::JSValue args[2] = { JS_NewString(ctx, docPath.c_str()), OwnerHolderToJs(ctx, holder, sameMachine) };
    ::JSValue result = SafeJSCall(ctx, st->ownerLostHandler.callback, JS_UNDEFINED, 2, args, "document onOwnerLost");
    JS_FreeValue(ctx, result);
    JS_FreeValue(ctx, args[0]);
    JS_FreeValue(ctx, args[1]);
}

std::optional<std::string> DocumentBindings::CollectReloadHandoff(App& app) {
    auto* st = StateOf(&app);
    if (!st || !st->beforeReloadHandler.Valid()) return std::nullopt;
    JSContext* ctx = st->beforeReloadHandler.ctx;
    ::JSValue result = SafeJSCall(ctx, st->beforeReloadHandler.callback, JS_UNDEFINED, 0, nullptr, "document onBeforeReload");
    std::optional<std::string> handoff;
    if (JS_IsString(result)) {
        if (const char* s = JS_ToCString(ctx, result)) {
            handoff = s;
            JS_FreeCString(ctx, s);
        }
    }
    JS_FreeValue(ctx, result);
    return handoff;
}

void DocumentBindings::Register(JSRuntime& runtime, JSValue& magerie) {
    auto document = runtime.NewObject();

    document.SetProperty("setDirty", runtime.NewFunction("setDirty",
        [](JSContext* c, int argc, ::JSValue* argv) {
            bool edited = argc > 0 && JS_ToBool(c, argv[0]) != 0;
            App* app = static_cast<App*>(JSRuntime::GetAppContext(c));
            if (app) {
                app->SetDocumentEdited(edited);
            }
            return JSValue(c, JS_UNDEFINED);
        }));

    document.SetProperty("setName", runtime.NewFunction("setName",
        [](JSContext* c, int argc, ::JSValue* argv) {
            std::string name;
            if (argc > 0 && JS_IsString(argv[0])) {
                if (const char* s = JS_ToCString(c, argv[0])) {
                    name = s;
                    JS_FreeCString(c, s);
                }
            }
            App* app = static_cast<App*>(JSRuntime::GetAppContext(c));
            if (app) app->SetDocumentName(name);
            return JSValue(c, JS_UNDEFINED);
        }));

    document.SetProperty("setFilePath", runtime.NewFunction("setFilePath",
        [](JSContext* c, int argc, ::JSValue* argv) {
            std::string path;
            if (argc > 0 && !JS_IsNull(argv[0]) && !JS_IsUndefined(argv[0])) {
                const char* pathStr = JS_ToCString(c, argv[0]);
                if (pathStr) {
                    path = pathStr;
                    JS_FreeCString(c, pathStr);
                }
            }
            App* app = static_cast<App*>(JSRuntime::GetAppContext(c));
            if (app) {
                app->SetDocumentPath(path);
            }
            return JSValue(c, JS_UNDEFINED);
        }));

    // Storage model: the JS callback dup lives in DocumentBindingState (a
    // JSCallbackHandler), NOT captured in the C++ lambda we install on
    // App::SetDocumentSaveRequestCallback. Two bugs this avoids:
    //   1. Leak. The previous capture-in-lambda design never freed the
    //      dup when the lambda was replaced, so re-registering on every
    //      React render leaked one ref to the JS function per render.
    //   2. UAF. If the JS layer re-registers while a save is in flight,
    //      a captured-in-lambda dup's bytes become freed memory under
    //      the running JS_FreeValue calls. Reading from per-App state
    //      means the lambda only ever needs the App pointer, which we
    //      already keep alive for the lifetime of the JSRuntime.
    // The handler's Clear() runs during App::Shutdown (before the
    // JSContext is torn down) via _documentBindingState.reset(), so the
    // dup is released cleanly even on unclean window close.
    document.SetProperty("onSaveRequested", runtime.NewFunction("onSaveRequested",
        [](JSContext* c, int argc, ::JSValue* argv) {
            auto* state = GetState(c);
            App* app = static_cast<App*>(JSRuntime::GetAppContext(c));
            if (!state || !app) return JSValue(c, JS_UNDEFINED);

            // Re-registration is idempotent: Set() releases the previous
            // dup before storing the new one.
            if (argc >= 1 && JS_IsFunction(c, argv[0])) {
                state->saveRequestedHandler.Set(c, argv[0]);

                App* capturedApp = app;
                app->SetDocumentSaveRequestCallback([capturedApp](const std::string& savePath) {
                    auto* st = StateOf(capturedApp);
                    if (!st || !st->saveRequestedHandler.Valid()) return;

                    JSContext* ctx = st->saveRequestedHandler.ctx;
                    ::JSValue cb   = st->saveRequestedHandler.callback;

                    ::JSValue pathArg = savePath.empty()
                        ? JS_UNDEFINED
                        : JS_NewString(ctx, savePath.c_str());
                    ::JSValue callResult = SafeJSCall(ctx, cb, JS_UNDEFINED, 1, &pathArg, "document onSaveRequested");
                    if (!savePath.empty()) JS_FreeValue(ctx, pathArg);
                    JS_FreeValue(ctx, callResult);
                });
            } else {
                state->saveRequestedHandler.Clear();
                app->SetDocumentSaveRequestCallback(nullptr);
            }

            return JSValue(c, JS_UNDEFINED);
        }));

    document.SetProperty("completeSave", runtime.NewFunction("completeSave",
        [](JSContext* c, int argc, ::JSValue* argv) {
            bool success = argc > 0 && JS_ToBool(c, argv[0]) != 0;
            App* app = static_cast<App*>(JSRuntime::GetAppContext(c));
            if (app) {
                app->CompleteDocumentSave(success);
            }
            return JSValue(c, JS_UNDEFINED);
        }));

    document.SetProperty("getInitialFilePath", runtime.NewFunction("getInitialFilePath",
        [](JSContext* c, int /*argc*/, ::JSValue* /*argv*/) {
            App* app = static_cast<App*>(JSRuntime::GetAppContext(c));
            if (app) {
                const std::string& path = app->GetDocumentFilePath();
                if (!path.empty()) {
                    return JSValue(c, JS_NewString(c, path.c_str()));
                }
            }
            return JSValue(c, JS_NULL);
        }));

    document.SetProperty("claimOwner", runtime.NewFunction("claimOwner",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = static_cast<App*>(JSRuntime::GetAppContext(c));
            if (!app || argc < 3 || !JS_IsFunction(c, argv[2])) return JSValue(c, JS_UNDEFINED);
            const char* p = JS_ToCString(c, argv[0]);
            if (!p) return JSValue(c, JS_UNDEFINED);
            const std::string docPath = p;
            JS_FreeCString(c, p);
            const bool takeOver = JS_ToBool(c, argv[1]) != 0;
            DocumentOwnerRegistry& owners = app->GetDocumentOwners();
            const bool alreadyHeld = owners.Holds(docPath);
            const DocumentOwnerIdentity me = owners.Identity();
            const DocumentOwnerTiming timing = owners.Timing();
            const uint64_t ticket = owners.BeginClaim(docPath);
            const uint64_t callback = KeepCallback(app, c, argv[2]);
            app->GetTaskQueue().Submit<DocumentClaim>(
                [docPath, me, takeOver, timing]() {
                    return documentowner::Claim(docPath, me, takeOver, timing, &os::IsProcessAlive);
                },
                [app, docPath, alreadyHeld, ticket, callback, me](DocumentClaim claim) {
                    DocumentOwnerRegistry& reg = app->GetDocumentOwners();
                    const bool live = reg.EndClaim(ticket);
                    if (claim.outcome == DocumentClaimOutcome::Claimed) {
                        if (live) {
                            if (!reg.Holds(docPath)) reg.Hold(docPath, claim.mine, DocumentOwnerRegistry::Clock::now());
                        } else if (!reg.Holds(docPath) && !reg.HasPendingClaim(docPath)) {
                            // Released while this claim ran: what it made goes.
                            // (A newer claim of the same path keeps it.)
                            auto unheld = std::make_shared<DocumentOwnerRegistry::Slot>();
                            unheld->docPath = docPath;
                            app->GetTaskQueue().Submit<bool>(
                                [unheld, me]() { return DocumentOwnerRegistry::Release(*unheld, me); },
                                [](bool) {}, nullptr, "document-owner-release");
                        }
                    }
                    if (claim.outcome == DocumentClaimOutcome::Unavailable) {
                        fprintf(stderr, "[document-owner] no owner file for %s: %s\n",
                                docPath.c_str(), claim.reason.c_str());
                    }
                    RunCallback(app, callback, [&](JSContext* cx) {
                        ::JSValue arg = JS_NewObject(cx);
                        const char* outcome = claim.outcome == DocumentClaimOutcome::Claimed ? "claimed"
                                            : claim.outcome == DocumentClaimOutcome::Held    ? "held"
                                                                                             : "unavailable";
                        JS_SetPropertyStr(cx, arg, "outcome", JS_NewString(cx, outcome));
                        JS_SetPropertyStr(cx, arg, "holder", OwnerHolderToJs(cx, claim.holder, claim.sameMachine));
                        JS_SetPropertyStr(cx, arg, "sameMachine", JS_NewBool(cx, claim.sameMachine));
                        JS_SetPropertyStr(cx, arg, "tookOverStale", JS_NewBool(cx, claim.tookOverStale));
                        JS_SetPropertyStr(cx, arg, "alreadyHeld", JS_NewBool(cx, alreadyHeld));
                        JS_SetPropertyStr(cx, arg, "reason", JS_NewString(cx, claim.reason.c_str()));
                        return arg;
                    });
                },
                nullptr, "document-owner-claim");
            return JSValue(c, JS_UNDEFINED);
        }));

    document.SetProperty("releaseOwner", runtime.NewFunction("releaseOwner",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = static_cast<App*>(JSRuntime::GetAppContext(c));
            if (!app || argc < 1) return JSValue(c, JS_UNDEFINED);
            const char* p = JS_ToCString(c, argv[0]);
            if (!p) return JSValue(c, JS_UNDEFINED);
            const std::string docPath = p;
            JS_FreeCString(c, p);
            std::shared_ptr<DocumentOwnerRegistry::Slot> slot = app->GetDocumentOwners().Drop(docPath);
            const bool hasCb = argc >= 2 && JS_IsFunction(c, argv[1]);
            if (!slot) {
                if (hasCb) {
                    ::JSValue arg = JS_FALSE;
                    JS_FreeValue(c, SafeJSCall(c, argv[1], JS_UNDEFINED, 1, &arg, "document releaseOwner callback"));
                }
                return JSValue(c, JS_UNDEFINED);
            }
            const DocumentOwnerIdentity me = app->GetDocumentOwners().Identity();
            const uint64_t callback = hasCb ? KeepCallback(app, c, argv[1]) : 0;
            app->GetTaskQueue().Submit<bool>(
                [slot, me]() { return DocumentOwnerRegistry::Release(*slot, me); },
                [app, callback](bool released) {
                    RunCallback(app, callback, [&](JSContext* cx) { return JS_NewBool(cx, released); });
                },
                nullptr, "document-owner-release");
            return JSValue(c, JS_UNDEFINED);
        }));

    document.SetProperty("onOwnerLost", runtime.NewFunction("onOwnerLost",
        [](JSContext* c, int argc, ::JSValue* argv) {
            auto* state = GetState(c);
            if (!state) return JSValue(c, JS_UNDEFINED);
            if (argc >= 1 && JS_IsFunction(c, argv[0])) state->ownerLostHandler.Set(c, argv[0]);
            else state->ownerLostHandler.Clear();
            return JSValue(c, JS_UNDEFINED);
        }));

    document.SetProperty("onBeforeReload", runtime.NewFunction("onBeforeReload",
        [](JSContext* c, int argc, ::JSValue* argv) {
            auto* state = GetState(c);
            if (!state) return JSValue(c, JS_UNDEFINED);
            if (argc >= 1 && JS_IsFunction(c, argv[0])) state->beforeReloadHandler.Set(c, argv[0]);
            else state->beforeReloadHandler.Clear();
            return JSValue(c, JS_UNDEFINED);
        }));

    document.SetProperty("takeReloadHandoff", runtime.NewFunction("takeReloadHandoff",
        [](JSContext* c, int, ::JSValue*) {
            App* app = static_cast<App*>(JSRuntime::GetAppContext(c));
            auto handoff = app ? app->TakeReloadHandoff() : std::nullopt;
            if (!handoff) return JSValue(c, JS_NULL);
            return JSValue(c, JS_NewStringLen(c, handoff->data(), handoff->size()));
        }));

    SetTestOnlyProperty(document, "_simulateReloadHandoffForTests", runtime.NewFunction("_simulateReloadHandoffForTests",
        [](JSContext* c, int, ::JSValue*) {
            App* app = static_cast<App*>(JSRuntime::GetAppContext(c));
            if (app) app->SetReloadHandoff(CollectReloadHandoff(*app));
            return JSValue(c, JS_UNDEFINED);
        }));

    SetTestOnlyProperty(document, "_requestReloadForTests", runtime.NewFunction("_requestReloadForTests",
        [](JSContext* c, int, ::JSValue*) {
            if (App* app = static_cast<App*>(JSRuntime::GetAppContext(c))) app->RequestScriptReload();
            return JSValue(c, JS_UNDEFINED);
        }));

    // A new, empty window's default name: the lowest "<prefix> N" no board
    // open on this machine has, claimed for this window (runtime/BoardNames.h).
    document.SetProperty("claimBoardName", runtime.NewFunction("claimBoardName",
        [](JSContext* c, int argc, ::JSValue* argv) {
            std::string prefix = "Board";
            if (argc > 0 && JS_IsString(argv[0])) {
                if (const char* s = JS_ToCString(c, argv[0])) { prefix = s; JS_FreeCString(c, s); }
            }
            const void* board = JSRuntime::GetAppContext(c);
            const std::string name = BoardNames::Claim(board, prefix);
            return JSValue(c, JS_NewStringLen(c, name.data(), name.size()));
        }));

    // Tests: other boards of this process, by a small key (0-15), as a
    // second window's App would be: "claim" (returns the name), "name"
    // (its name is now `arg`), "forget"; "held" lists the claimed numbers.
    // "hold" / "unhold" take or drop number `key`'s lock on a handle of its
    // own, as another process would ("hold" returns whether it got it).
    SetTestOnlyProperty(document, "_boardNamesForTests", runtime.NewFunction("_boardNamesForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            static char boards[16];
            auto str = [&](int i) {
                std::string v;
                if (argc > i && JS_IsString(argv[i])) {
                    if (const char* s = JS_ToCString(c, argv[i])) { v = s; JS_FreeCString(c, s); }
                }
                return v;
            };
            const std::string op = str(0);
            int32_t key = 0;
            if (argc > 1) JS_ToInt32(c, &key, argv[1]);
            const void* board = &boards[key & 15];
            if (op == "claim") {
                const std::string name = BoardNames::Claim(board, "Board");
                return JSValue(c, JS_NewStringLen(c, name.data(), name.size()));
            }
            static std::map<int, std::unique_ptr<FileLock>> others;
            if (op == "hold") {
                IFileSystem& fs = GetFileSystem();
                auto lock = fs.TryLockFile(fs.Join({AppData::AgentDir(fs), "board-names", std::to_string(key) + ".lock"}));
                const bool got = lock != nullptr;
                if (got) others[key] = std::move(lock);
                return JSValue(c, JS_NewBool(c, got));
            }
            if (op == "unhold") others.erase(key);
            if (op == "name") BoardNames::NoteName(board, str(2));
            else if (op == "forget") BoardNames::Forget(board);
            ::JSValue held = JS_NewArray(c);
            uint32_t i = 0;
            for (int n : BoardNames::HeldForTests()) JS_SetPropertyUint32(c, held, i++, JS_NewInt32(c, n));
            return JSValue(c, held);
        }));

    document.SetProperty("ownerFilePath", runtime.NewFunction("ownerFilePath",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) return JSValue(c, JS_NULL);
            const char* p = JS_ToCString(c, argv[0]);
            if (!p) return JSValue(c, JS_NULL);
            const std::string owner = documentowner::OwnerFilePath(p);
            JS_FreeCString(c, p);
            return JSValue(c, JS_NewString(c, owner.c_str()));
        }));

    SetTestOnlyProperty(document, "_ownersForTests", runtime.NewFunction("_ownersForTests",
        [](JSContext* c, int /*argc*/, ::JSValue* /*argv*/) {
            App* app = static_cast<App*>(JSRuntime::GetAppContext(c));
            if (!app) return JSValue(c, JS_NULL);
            DocumentOwnerRegistry& owners = app->GetDocumentOwners();
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "machine", JS_NewString(c, owners.Identity().machine.c_str()));
            JS_SetPropertyStr(c, obj, "pid", JS_NewFloat64(c, static_cast<double>(owners.Identity().pid)));
            JS_SetPropertyStr(c, obj, "window", JS_NewString(c, owners.Identity().window.c_str()));
            ::JSValue held = JS_NewArray(c);
            uint32_t i = 0;
            for (const std::string& path : owners.HeldPaths()) {
                JS_SetPropertyUint32(c, held, i++, JS_NewString(c, path.c_str()));
            }
            JS_SetPropertyStr(c, obj, "held", held);
            ::JSValue claiming = JS_NewArray(c);
            uint32_t k = 0;
            for (const std::string& path : owners.PendingClaimPaths()) {
                JS_SetPropertyUint32(c, claiming, k++, JS_NewString(c, path.c_str()));
            }
            JS_SetPropertyStr(c, obj, "claiming", claiming);
            JS_SetPropertyStr(c, obj, "beatsPaused", JS_NewInt32(c, DocumentOwnerRegistry::BeatsPausedForTests()));
            return JSValue(c, obj);
        }));

    SetTestOnlyProperty(document, "_writeOwnerFileForTests", runtime.NewFunction("_writeOwnerFileForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = static_cast<App*>(JSRuntime::GetAppContext(c));
            if (!app || argc < 2) return JSValue(c, JS_FALSE);
            const char* p = JS_ToCString(c, argv[0]);
            if (!p) return JSValue(c, JS_FALSE);
            const std::string docPath = p;
            JS_FreeCString(c, p);
            size_t len = 0;
            const char* bytes = JS_ToCStringLen(c, &len, argv[1]);
            if (!bytes) return JSValue(c, JS_FALSE);
            const std::string contents(bytes, len);
            JS_FreeCString(c, bytes);
            return JSValue(c, app->GetDocumentOwners().WriteOwnerFileForTests(docPath, contents) ? JS_TRUE : JS_FALSE);
        }));

    SetTestOnlyProperty(document, "_setOwnerBeatPauseForTests", runtime.NewFunction("_setOwnerBeatPauseForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            int32_t ms = 0;
            if (argc >= 1) JS_ToInt32(c, &ms, argv[0]);
            DocumentOwnerRegistry::SetBeatPauseForTests(ms);
            return JSValue(c, JS_UNDEFINED);
        }));

    SetTestOnlyProperty(document, "_setOwnerTimingForTests", runtime.NewFunction("_setOwnerTimingForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = static_cast<App*>(JSRuntime::GetAppContext(c));
            if (!app) return JSValue(c, JS_UNDEFINED);
            DocumentOwnerTiming timing;
            if (argc >= 1 && JS_IsObject(argv[0])) {
                auto read = [&](const char* key, int64_t& out) {
                    ::JSValue v = JS_GetPropertyStr(c, argv[0], key);
                    double d = 0;
                    if (JS_IsNumber(v) && JS_ToFloat64(c, &d, v) == 0) out = static_cast<int64_t>(d);
                    JS_FreeValue(c, v);
                };
                read("heartbeatMs", timing.heartbeatMs);
                read("staleMs", timing.staleMs);
                read("retryMs", timing.retryMs);
                read("retryStepMs", timing.retryStepMs);
            }
            app->GetDocumentOwners().SetTiming(timing);
            return JSValue(c, JS_UNDEFINED);
        }));

    SetTestOnlyProperty(document, "_setOwnerMachineForTests", runtime.NewFunction("_setOwnerMachineForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = static_cast<App*>(JSRuntime::GetAppContext(c));
            if (!app) return JSValue(c, JS_FALSE);
            std::string machine;
            if (argc >= 1 && JS_IsString(argv[0])) {
                const char* s = JS_ToCString(c, argv[0]);
                if (s) {
                    machine = s;
                    JS_FreeCString(c, s);
                }
            } else {
                machine = GetFileSystem().MachineName();
            }
            return JSValue(c, app->GetDocumentOwners().SetMachineForTests(std::move(machine)) ? JS_TRUE : JS_FALSE);
        }));

    // Set document namespace on magerie
    // The working copy (B1, docs/working-copy-design.md)
    // A document on a network volume is copied to a local working folder at
    // open; SQLite opens the copy (the store path) and a save copies it back.
    auto workingCopy = runtime.NewObject();

    workingCopy.SetProperty("wanted", runtime.NewFunction("wanted",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = static_cast<App*>(JSRuntime::GetAppContext(c));
            if (!app || argc < 1) return JSValue(c, JS_NewBool(c, false));
            return JSValue(c, JS_NewBool(c, app->GetWorkingCopies().Wanted(StringArg(c, argv[0]))));
        }));

    workingCopy.SetProperty("open", runtime.NewFunction("open",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = static_cast<App*>(JSRuntime::GetAppContext(c));
            if (!app || argc < 3 || !JS_IsFunction(c, argv[2])) return JSValue(c, JS_UNDEFINED);
            const std::string documentPath = StringArg(c, argv[0]);
            const uint64_t progress = JS_IsFunction(c, argv[1]) ? KeepCallback(app, c, argv[1]) : 0;
            const uint64_t callback = KeepCallback(app, c, argv[2]);
            app->GetWorkingCopies().Open(documentPath,
                [app, progress](uint64_t done, uint64_t total) {
                    CallKeptCallback(app, progress, 2, [&](JSContext* cx, ::JSValue* args) {
                        args[0] = JS_NewFloat64(cx, static_cast<double>(done));
                        args[1] = JS_NewFloat64(cx, static_cast<double>(total));
                    });
                },
                [app, progress, callback](const WorkingCopyOpen& r) {
                    DropKeptCallback(app, progress);
                    if (!r.ok) fprintf(stderr, "[working-copy] open failed: %s\n", r.reason.c_str());
                    RunCallback(app, callback, [&](JSContext* cx) { return WorkingCopyOpenToJs(cx, r); });
                });
            return JSValue(c, JS_UNDEFINED);
        }));

    workingCopy.SetProperty("create", runtime.NewFunction("create",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = static_cast<App*>(JSRuntime::GetAppContext(c));
            if (!app || argc < 2 || !JS_IsFunction(c, argv[1])) return JSValue(c, JS_UNDEFINED);
            const std::string documentPath = StringArg(c, argv[0]);
            const uint64_t callback = KeepCallback(app, c, argv[1]);
            app->GetWorkingCopies().Create(documentPath, [app, callback](const WorkingCopyOpen& r) {
                if (!r.ok) fprintf(stderr, "[working-copy] create failed: %s\n", r.reason.c_str());
                RunCallback(app, callback, [&](JSContext* cx) { return WorkingCopyOpenToJs(cx, r); });
            });
            return JSValue(c, JS_UNDEFINED);
        }));

    workingCopy.SetProperty("copyBack", runtime.NewFunction("copyBack",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = static_cast<App*>(JSRuntime::GetAppContext(c));
            if (!app || argc < 1) return JSValue(c, JS_UNDEFINED);
            const std::string storePath = StringArg(c, argv[0]);
            const bool force = argc > 1 && JS_ToBool(c, argv[1]) == 1;
            const uint64_t callback = argc > 2 && JS_IsFunction(c, argv[2]) ? KeepCallback(app, c, argv[2]) : 0;
            app->GetWorkingCopies().CopyBack(storePath, force, [app, callback](const CopyBackResult& r) {
                if (r.outcome == CopyBackOutcome::Failed) fprintf(stderr, "[working-copy] copy-back failed: %s\n", r.reason.c_str());
                RunCallback(app, callback, [&](JSContext* cx) { return CopyBackResultToJs(cx, r); });
            });
            return JSValue(c, JS_UNDEFINED);
        }));

    workingCopy.SetProperty("close", runtime.NewFunction("close",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = static_cast<App*>(JSRuntime::GetAppContext(c));
            if (!app || argc < 1) return JSValue(c, JS_UNDEFINED);
            const std::string storePath = StringArg(c, argv[0]);
            const bool discard = argc > 1 && JS_ToBool(c, argv[1]) == 1;
            const uint64_t callback = argc > 2 && JS_IsFunction(c, argv[2]) ? KeepCallback(app, c, argv[2]) : 0;
            app->GetWorkingCopies().Close(storePath, discard, [app, callback](const WorkingCopyClose& r) {
                RunCallback(app, callback, [&](JSContext* cx) {
                    ::JSValue obj = JS_NewObject(cx);
                    JS_SetPropertyStr(cx, obj, "deleted", JS_NewBool(cx, r.deleted));
                    JS_SetPropertyStr(cx, obj, "synced", JS_NewBool(cx, r.synced));
                    JS_SetPropertyStr(cx, obj, "copyBack", r.copyBack ? CopyBackResultToJs(cx, *r.copyBack) : JS_NULL);
                    return obj;
                });
            });
            return JSValue(c, JS_UNDEFINED);
        }));

    workingCopy.SetProperty("isWorkingCopy", runtime.NewFunction("isWorkingCopy",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = static_cast<App*>(JSRuntime::GetAppContext(c));
            if (!app || argc < 1) return JSValue(c, JS_NewBool(c, false));
            return JSValue(c, JS_NewBool(c, app->GetWorkingCopies().IsWorkingCopy(StringArg(c, argv[0]))));
        }));

    workingCopy.SetProperty("documentPathOf", runtime.NewFunction("documentPathOf",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = static_cast<App*>(JSRuntime::GetAppContext(c));
            if (!app || argc < 1) return JSValue(c, JS_NewString(c, ""));
            return JSValue(c, JS_NewString(c, app->GetWorkingCopies().DocumentPathOf(StringArg(c, argv[0])).c_str()));
        }));

    workingCopy.SetProperty("busy", runtime.NewFunction("busy",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = static_cast<App*>(JSRuntime::GetAppContext(c));
            if (!app || argc < 1) return JSValue(c, JS_NewBool(c, false));
            return JSValue(c, JS_NewBool(c, app->GetWorkingCopies().Busy(StringArg(c, argv[0]))));
        }));

    workingCopy.SetProperty("root", runtime.NewFunction("root",
        [](JSContext* c, int, ::JSValue*) {
            App* app = static_cast<App*>(JSRuntime::GetAppContext(c));
            return JSValue(c, JS_NewString(c, app ? app->GetWorkingCopies().Root().c_str() : ""));
        }));

    SetTestOnlyProperty(workingCopy, "_setForcedForTests", runtime.NewFunction("_setForcedForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = static_cast<App*>(JSRuntime::GetAppContext(c));
            if (!app) return JSValue(c, JS_UNDEFINED);
            if (argc < 1 || JS_IsNull(argv[0]) || JS_IsUndefined(argv[0])) app->GetWorkingCopies().SetForcedForTests(std::nullopt);
            else app->GetWorkingCopies().SetForcedForTests(JS_ToBool(c, argv[0]) == 1);
            return JSValue(c, JS_UNDEFINED);
        }));

    SetTestOnlyProperty(workingCopy, "_setRootForTests", runtime.NewFunction("_setRootForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = static_cast<App*>(JSRuntime::GetAppContext(c));
            if (app && argc >= 1) app->GetWorkingCopies().SetRootForTests(StringArg(c, argv[0]));
            return JSValue(c, JS_UNDEFINED);
        }));

    SetTestOnlyProperty(workingCopy, "_setSnapshotDelayForTests", runtime.NewFunction("_setSnapshotDelayForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = static_cast<App*>(JSRuntime::GetAppContext(c));
            int32_t ms = 0;
            if (app && argc >= 1 && JS_ToInt32(c, &ms, argv[0]) == 0) app->GetWorkingCopies().SetSnapshotDelayForTests(ms);
            return JSValue(c, JS_UNDEFINED);
        }));

    SetTestOnlyProperty(workingCopy, "_snapshotHeldForTests", runtime.NewFunction("_snapshotHeldForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) return JSValue(c, JS_FALSE);
            return JSValue(c, WorkingCopies::SnapshotHeldForTests(StringArg(c, argv[0])) ? JS_TRUE : JS_FALSE);
        }));

    SetTestOnlyProperty(workingCopy, "_gateSnapshotsForTests", runtime.NewFunction("_gateSnapshotsForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            WorkingCopies::GateSnapshotsForTests(argc >= 1 && JS_IsString(argv[0]) ? StringArg(c, argv[0]) : std::string{});
            return JSValue(c, JS_UNDEFINED);
        }));

    SetTestOnlyProperty(workingCopy, "_forgetAllForTests", runtime.NewFunction("_forgetAllForTests",
        [](JSContext* c, int, ::JSValue*) {
            if (App* app = static_cast<App*>(JSRuntime::GetAppContext(c))) app->GetWorkingCopies().ForgetAll();
            return JSValue(c, JS_UNDEFINED);
        }));

    document.SetProperty("workingCopy", std::move(workingCopy));

    magerie.SetProperty("document", std::move(document));
}

} // namespace magerie
