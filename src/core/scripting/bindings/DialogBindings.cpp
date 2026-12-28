// DialogBindings - JavaScript bindings for native dialogs
#include "scripting/bindings/DialogBindings.h"
#include "scripting/bindings/TestOnlyBindings.h"
#include "scripting/bindings/BindingServices.h"
#include "runtime/RealDataGuard.h"
#include "runtime/TestConfig.h"
#include "runtime/TestTempDir.h"
#include "async/MainThreadQueue.h"
#include "dialogs/DialogProvider.h"
#include "fs/FileSystem.h"
#include "record/Record.h"
#include "scripting/JSCallSafe.h"
#include <algorithm>
#include <memory>
#include <string>
#include <variant>

namespace magerie {

void DialogBindingState::Track(const std::shared_ptr<PendingDialogCallback>& cb) {
    pending.erase(std::remove_if(pending.begin(), pending.end(),
        [](const std::weak_ptr<PendingDialogCallback>& w) {
            auto p = w.lock();
            return !p || !p->ctx;
        }), pending.end());
    pending.push_back(cb);
}

size_t DialogBindingState::ReleaseAll() {
    size_t released = 0;
    for (auto& w : pending) {
        auto p = w.lock();
        if (!p || !p->ctx) continue;
        JS_FreeValue(p->ctx, p->callback);
        p->ctx = nullptr;
        p->callback = JS_UNDEFINED;
        ++released;
    }
    pending.clear();
    return released;
}

namespace {

// Hold `fn` for the dialog's answer, tracked by the asking App so its
// teardown can release it. Null when `fn` is not a function or there is no
// App (no dialog answer can then outlive anything we track).
std::shared_ptr<PendingDialogCallback> HoldCallback(JSContext* c, ::JSValueConst fn) {
    if (!JS_IsFunction(c, fn)) return nullptr;
    DialogBindingState* state = JSRuntime::FindState<DialogBindingState>(c);
    if (!state) return nullptr;
    auto cb = std::make_shared<PendingDialogCallback>();
    cb->ctx = c;
    cb->callback = JS_DupValue(c, fn);
    state->Track(cb);
    return cb;
}

// Call a held callback once with the argument `makeArg` builds, then let it
// go. Nothing happens once it was released: the runtime that asked is gone
// or going. Main thread only (every provider answers there).
template <typename MakeArg>
void Answer(const std::shared_ptr<PendingDialogCallback>& cb, const char* what, MakeArg makeArg) {
    if (!cb || !cb->ctx) return;
    JSContext* c = cb->ctx;
    ::JSValue fn = cb->callback;
    cb->ctx = nullptr;
    cb->callback = JS_UNDEFINED;

    ::JSValue arg = makeArg(c);
    ::JSValue callResult = SafeJSCall(c, fn, JS_UNDEFINED, 1, &arg, what);
    JS_FreeValue(c, callResult);
    JS_FreeValue(c, arg);
    JS_FreeValue(c, fn);
}

// Under --test, the expectation this dialog meets (#922 M22); a dialog that
// meets none is recorded as unexpected and goes to the provider as before.
// Outside --test nothing is matched or recorded: a real run never sees an
// expectation, and an armed Save As answer (the golden path) is untouched.
std::optional<DialogExpectation> MeetExpectation(JSContext* c, DialogKind kind, const std::string& title, const std::string& message) {
    if (!g_testConfig.testMode) return std::nullopt;
    DialogBindingState* state = JSRuntime::FindState<DialogBindingState>(c);
    if (!state) return std::nullopt;
    return state->expectations.Meet(kind, title, message);
}

// Strings from a JS array; non-strings are skipped.
std::vector<std::string> StringArray(JSContext* c, ::JSValueConst arr) {
    std::vector<std::string> out;
    if (!JS_IsArray(arr)) return out;
    ::JSValue lenVal = JS_GetPropertyStr(c, arr, "length");
    int32_t len = 0;
    JS_ToInt32(c, &len, lenVal);
    JS_FreeValue(c, lenVal);
    for (int32_t i = 0; i < len; i++) {
        ::JSValue item = JS_GetPropertyUint32(c, arr, i);
        if (JS_IsString(item)) {
            const char* s = JS_ToCString(c, item);
            if (s) { out.push_back(s); JS_FreeCString(c, s); }
        }
        JS_FreeValue(c, item);
    }
    return out;
}

std::string StringProp(JSContext* c, ::JSValueConst obj, const char* name) {
    std::string out;
    ::JSValue v = JS_GetPropertyStr(c, obj, name);
    if (JS_IsString(v)) {
        const char* s = JS_ToCString(c, v);
        if (s) { out = s; JS_FreeCString(c, s); }
    }
    JS_FreeValue(c, v);
    return out;
}

// The asking App's native window (NSWindow* / HWND): its dialogs belong to
// it, not to whichever window is key.
void* AskingWindow(JSContext* c) {
    const BindingServices* svc = JSRuntime::Services(c);
    return svc ? svc->dialogParentWindow : nullptr;
}

// While a take plays, the take answers its dialogs (TakePlayer::AskDialog):
// none shows, in a replay or an export. Null otherwise.
TakePlayer* PlayingTake(JSContext* c) {
    const BindingServices* svc = JSRuntime::Services(c);
    return svc && svc->player && svc->player->AnswersDialogs() ? svc->player : nullptr;
}

// A take being recorded keeps the answer the app gets (TakeRecorder::
// OnDialog): a test's expectation's, a real dialog's or a playing take's.
// Before Answer, which lets the callback go.
void RecordAnswer(const std::shared_ptr<PendingDialogCallback>& cb, take::DialogRow row) {
    if (!cb || !cb->ctx) return;
    const BindingServices* svc = JSRuntime::Services(cb->ctx);
    if (svc && svc->takes) svc->takes->OnDialog(std::move(row));
}

take::DialogRow AlertRow(int button, const std::vector<std::string>& buttons) {
    take::DialogRow r;
    r.kind = "alert";
    r.button = button;
    if (button >= 0 && static_cast<size_t>(button) < buttons.size()) r.label = buttons[static_cast<size_t>(button)];
    return r;
}

take::DialogRow OpenRow(const std::vector<std::string>& paths) {
    take::DialogRow r;
    r.kind = "open";
    for (const auto& p : paths) r.files.push_back({p, 0, 0, false});
    return r;
}

take::DialogRow SaveRow(const std::string& path) {
    take::DialogRow r;
    r.kind = "save";
    r.path = path;
    return r;
}

take::DialogRow ColorRow(const std::string& hex) {
    take::DialogRow r;
    r.kind = "eyedropper";
    r.color = hex;
    return r;
}

::JSValue PathsArray(JSContext* ctx, const std::vector<std::string>& paths) {
    ::JSValue arr = JS_NewArray(ctx);
    for (size_t i = 0; i < paths.size(); i++) {
        JS_SetPropertyUint32(ctx, arr, (uint32_t)i, JS_NewString(ctx, paths[i].c_str()));
    }
    return arr;
}

::JSValue ColorObject(JSContext* ctx, const std::string& hex) {
    ::JSValue result = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, result, "color", JS_NewString(ctx, hex.c_str()));
    return result;
}

} // namespace

void DialogBindings::Register(JSRuntime& runtime, JSValue& magerie) {
    JSContext* ctx = runtime.GetContext();

    // Create dialog namespace
    auto dialog = runtime.NewObject();

    dialog.SetProperty("showAlert", runtime.NewFunction("showAlert",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1 || !JS_IsObject(argv[0])) {
                return JSValue(c, JS_UNDEFINED);
            }

            ::JSValue options = argv[0];

            // Parse options
            AlertOptions opts;

            // title (required)
            ::JSValue titleVal = JS_GetPropertyStr(c, options, "title");
            if (JS_IsString(titleVal)) {
                const char* str = JS_ToCString(c, titleVal);
                if (str) {
                    opts.title = str;
                    JS_FreeCString(c, str);
                }
            }
            JS_FreeValue(c, titleVal);

            // message (required)
            ::JSValue messageVal = JS_GetPropertyStr(c, options, "message");
            if (JS_IsString(messageVal)) {
                const char* str = JS_ToCString(c, messageVal);
                if (str) {
                    opts.message = str;
                    JS_FreeCString(c, str);
                }
            }
            JS_FreeValue(c, messageVal);

            // buttons (array of strings)
            ::JSValue buttonsVal = JS_GetPropertyStr(c, options, "buttons");
            if (JS_IsArray(buttonsVal)) {
                ::JSValue lengthVal = JS_GetPropertyStr(c, buttonsVal, "length");
                int32_t length = 0;
                JS_ToInt32(c, &length, lengthVal);
                JS_FreeValue(c, lengthVal);

                for (int32_t i = 0; i < length; i++) {
                    ::JSValue item = JS_GetPropertyUint32(c, buttonsVal, i);
                    if (JS_IsString(item)) {
                        const char* str = JS_ToCString(c, item);
                        if (str) {
                            opts.buttons.push_back(str);
                            JS_FreeCString(c, str);
                        }
                    }
                    JS_FreeValue(c, item);
                }
            }
            JS_FreeValue(c, buttonsVal);

            // Default to OK button if no buttons specified
            if (opts.buttons.empty()) {
                opts.buttons.push_back("OK");
            }

            // defaultButtonIndex (optional, default 0)
            ::JSValue defaultVal = JS_GetPropertyStr(c, options, "defaultButtonIndex");
            if (JS_IsNumber(defaultVal)) {
                int32_t val = 0;
                JS_ToInt32(c, &val, defaultVal);
                opts.defaultButtonIndex = val;
            }
            JS_FreeValue(c, defaultVal);

            // cancelButtonIndex (optional, default -1)
            ::JSValue cancelVal = JS_GetPropertyStr(c, options, "cancelButtonIndex");
            if (JS_IsNumber(cancelVal)) {
                int32_t val = 0;
                JS_ToInt32(c, &val, cancelVal);
                opts.cancelButtonIndex = val;
            } else {
                opts.cancelButtonIndex = -1;
            }
            JS_FreeValue(c, cancelVal);

            // isDestructive (optional, default false)
            ::JSValue destructiveVal = JS_GetPropertyStr(c, options, "isDestructive");
            if (JS_IsBool(destructiveVal)) {
                opts.isDestructive = JS_ToBool(c, destructiveVal) != 0;
            }
            JS_FreeValue(c, destructiveVal);

            opts.parentWindow = AskingWindow(c);
            auto callback = argc >= 2 ? HoldCallback(c, argv[1]) : nullptr;
            auto answer = [callback, buttons = opts.buttons](int buttonIndex) {
                RecordAnswer(callback, AlertRow(buttonIndex, buttons));
                Answer(callback, "showAlert", [buttonIndex](JSContext* ctx) {
                    return JS_NewInt32(ctx, buttonIndex);
                });
            };
            if (TakePlayer* take = PlayingTake(c)) {
                take->AskDialog("alert", [answer, cancel = opts.cancelButtonIndex](const TakeDialogAnswer& a) {
                    answer(a.button >= 0 ? a.button : cancel);
                });
                return JSValue(c, JS_UNDEFINED);
            }
            auto met = MeetExpectation(c, DialogKind::Alert, opts.title, opts.message);
            if (met && met->answers) {
                // Answered later, like a real dialog's click.
                MainThreadQueue::Post([answer, buttonIndex = met->alertButton]() { answer(buttonIndex); });
                return JSValue(c, JS_UNDEFINED);
            }
            GetDialogs().ShowAlert(opts, answer);

            return JSValue(c, JS_UNDEFINED);
        }));

    dialog.SetProperty("showOpenDialog", runtime.NewFunction("showOpenDialog",
        [](JSContext* c, int argc, ::JSValue* argv) {
            OpenPanelOptions opts;

            // Parse options (first arg, optional)
            if (argc >= 1 && JS_IsObject(argv[0]) && !JS_IsFunction(c, argv[0])) {
                ::JSValue options = argv[0];

                // title
                ::JSValue titleVal = JS_GetPropertyStr(c, options, "title");
                if (JS_IsString(titleVal)) {
                    const char* str = JS_ToCString(c, titleVal);
                    if (str) { opts.title = str; JS_FreeCString(c, str); }
                }
                JS_FreeValue(c, titleVal);

                // directory
                ::JSValue dirVal = JS_GetPropertyStr(c, options, "directory");
                if (JS_IsBool(dirVal)) {
                    opts.directory = JS_ToBool(c, dirVal) != 0;
                }
                JS_FreeValue(c, dirVal);

                // multiple
                ::JSValue multiVal = JS_GetPropertyStr(c, options, "multiple");
                if (JS_IsBool(multiVal)) {
                    opts.multiple = JS_ToBool(c, multiVal) != 0;
                }
                JS_FreeValue(c, multiVal);

                // defaultPath — initial directory the picker opens at.
                ::JSValue defaultPathVal = JS_GetPropertyStr(c, options, "defaultPath");
                if (JS_IsString(defaultPathVal)) {
                    const char* str = JS_ToCString(c, defaultPathVal);
                    if (str) { opts.defaultPath = str; JS_FreeCString(c, str); }
                }
                JS_FreeValue(c, defaultPathVal);

                // filters - extract extensions from [{name, extensions: []}]
                ::JSValue filtersVal = JS_GetPropertyStr(c, options, "filters");
                if (JS_IsArray(filtersVal)) {
                    ::JSValue lenVal = JS_GetPropertyStr(c, filtersVal, "length");
                    int32_t len = 0;
                    JS_ToInt32(c, &len, lenVal);
                    JS_FreeValue(c, lenVal);

                    for (int32_t i = 0; i < len; i++) {
                        ::JSValue filter = JS_GetPropertyUint32(c, filtersVal, i);
                        ::JSValue extsVal = JS_GetPropertyStr(c, filter, "extensions");
                        if (JS_IsArray(extsVal)) {
                            ::JSValue extLenVal = JS_GetPropertyStr(c, extsVal, "length");
                            int32_t extLen = 0;
                            JS_ToInt32(c, &extLen, extLenVal);
                            JS_FreeValue(c, extLenVal);

                            for (int32_t j = 0; j < extLen; j++) {
                                ::JSValue ext = JS_GetPropertyUint32(c, extsVal, j);
                                if (JS_IsString(ext)) {
                                    const char* str = JS_ToCString(c, ext);
                                    if (str) {
                                        opts.allowedExtensions.push_back(str);
                                        JS_FreeCString(c, str);
                                    }
                                }
                                JS_FreeValue(c, ext);
                            }
                        }
                        JS_FreeValue(c, extsVal);
                        JS_FreeValue(c, filter);
                    }
                }
                JS_FreeValue(c, filtersVal);
            }

            // Callback: the first function arg
            std::shared_ptr<PendingDialogCallback> callback;
            for (int i = 0; i < argc && !callback; i++) callback = HoldCallback(c, argv[i]);

            opts.parentWindow = AskingWindow(c);
            auto answer = [callback](const std::vector<std::string>& paths) {
                RecordAnswer(callback, OpenRow(paths));
                Answer(callback, "showOpenDialog", [&paths](JSContext* ctx) { return PathsArray(ctx, paths); });
            };
            if (TakePlayer* take = PlayingTake(c)) {
                take->AskDialog("open", [answer](const TakeDialogAnswer& a) { answer(a.paths); });
                return JSValue(c, JS_UNDEFINED);
            }
            auto met = MeetExpectation(c, DialogKind::Open, opts.title, "");
            if (met && met->answers) {
                MainThreadQueue::Post([answer, paths = met->openPaths]() { answer(paths); });
                return JSValue(c, JS_UNDEFINED);
            }
            GetDialogs().ShowOpenPanel(opts, [answer](std::vector<std::string> paths) { answer(paths); });

            return JSValue(c, JS_UNDEFINED);
        }));

    dialog.SetProperty("showSaveDialog", runtime.NewFunction("showSaveDialog",
        [](JSContext* c, int argc, ::JSValue* argv) {
            SavePanelOptions opts;

            // Parse options (first arg, optional)
            if (argc >= 1 && JS_IsObject(argv[0]) && !JS_IsFunction(c, argv[0])) {
                ::JSValue options = argv[0];

                // title
                ::JSValue titleVal = JS_GetPropertyStr(c, options, "title");
                if (JS_IsString(titleVal)) {
                    const char* str = JS_ToCString(c, titleVal);
                    if (str) { opts.title = str; JS_FreeCString(c, str); }
                }
                JS_FreeValue(c, titleVal);

                // defaultName
                ::JSValue nameVal = JS_GetPropertyStr(c, options, "defaultName");
                if (JS_IsString(nameVal)) {
                    const char* str = JS_ToCString(c, nameVal);
                    if (str) { opts.defaultFileName = str; JS_FreeCString(c, str); }
                }
                JS_FreeValue(c, nameVal);

                // defaultPath: the folder the panel opens in, as the open panel's.
                ::JSValue saveDirVal = JS_GetPropertyStr(c, options, "defaultPath");
                if (JS_IsString(saveDirVal)) {
                    const char* str = JS_ToCString(c, saveDirVal);
                    if (str) { opts.defaultPath = str; JS_FreeCString(c, str); }
                }
                JS_FreeValue(c, saveDirVal);

                // filters - extract extensions from [{name, extensions: []}]
                ::JSValue filtersVal = JS_GetPropertyStr(c, options, "filters");
                if (JS_IsArray(filtersVal)) {
                    ::JSValue lenVal = JS_GetPropertyStr(c, filtersVal, "length");
                    int32_t len = 0;
                    JS_ToInt32(c, &len, lenVal);
                    JS_FreeValue(c, lenVal);

                    for (int32_t i = 0; i < len; i++) {
                        ::JSValue filter = JS_GetPropertyUint32(c, filtersVal, i);
                        ::JSValue extsVal = JS_GetPropertyStr(c, filter, "extensions");
                        if (JS_IsArray(extsVal)) {
                            ::JSValue extLenVal = JS_GetPropertyStr(c, extsVal, "length");
                            int32_t extLen = 0;
                            JS_ToInt32(c, &extLen, extLenVal);
                            JS_FreeValue(c, extLenVal);

                            for (int32_t j = 0; j < extLen; j++) {
                                ::JSValue ext = JS_GetPropertyUint32(c, extsVal, j);
                                if (JS_IsString(ext)) {
                                    const char* str = JS_ToCString(c, ext);
                                    if (str) {
                                        opts.allowedExtensions.push_back(str);
                                        JS_FreeCString(c, str);
                                    }
                                }
                                JS_FreeValue(c, ext);
                            }
                        }
                        JS_FreeValue(c, extsVal);
                        JS_FreeValue(c, filter);
                    }
                }
                JS_FreeValue(c, filtersVal);
            }

            // Callback: the first function arg
            std::shared_ptr<PendingDialogCallback> callback;
            for (int i = 0; i < argc && !callback; i++) callback = HoldCallback(c, argv[i]);

            opts.parentWindow = AskingWindow(c);
            auto answer = [callback](const std::string& path) {
                RecordAnswer(callback, SaveRow(path));
                Answer(callback, "showSaveDialog", [&path](JSContext* ctx) { return JS_NewString(ctx, path.c_str()); });
            };
            // A replay's save goes to the work folder, never where the
            // take's did (TakePlayer::Load).
            if (TakePlayer* take = PlayingTake(c)) {
                take->AskDialog("save", [answer](const TakeDialogAnswer& a) { answer(a.path); });
                return JSValue(c, JS_UNDEFINED);
            }
            auto met = MeetExpectation(c, DialogKind::Save, opts.title, "");
            if (met && met->answers) {
                MainThreadQueue::Post([answer, path = met->savePath]() { answer(path); });
                return JSValue(c, JS_UNDEFINED);
            }
            GetDialogs().ShowSavePanel(opts, [answer](std::string path) { answer(path); });

            return JSValue(c, JS_UNDEFINED);
        }));

    dialog.SetProperty("showEyedropper", runtime.NewFunction("showEyedropper",
        [](JSContext* c, int argc, ::JSValue* argv) {
            // Callback: the first function arg. The sampler is not a sheet:
            // nothing stops the asking window closing while it samples.
            std::shared_ptr<PendingDialogCallback> callback;
            for (int i = 0; i < argc && !callback; i++) callback = HoldCallback(c, argv[i]);

            auto answer = [callback](const std::string& hexColor) {
                RecordAnswer(callback, ColorRow(hexColor));
                Answer(callback, "showEyedropper", [&hexColor](JSContext* ctx) { return ColorObject(ctx, hexColor); });
            };
            if (TakePlayer* take = PlayingTake(c)) {
                take->AskDialog("eyedropper", [answer](const TakeDialogAnswer& a) { answer(a.color); });
                return JSValue(c, JS_UNDEFINED);
            }
            GetDialogs().ShowEyedropper(answer);

            return JSValue(c, JS_UNDEFINED);
        }));

    SetTestOnlyProperty(dialog, "_presentProbeForTests", runtime.NewFunction("_presentProbeForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            const char* op = argc >= 1 ? JS_ToCString(c, argv[0]) : nullptr;
            const DialogProvider::PresentProbeState s = GetDialogs().PresentProbeForTests(op ? op : "");
            if (op) JS_FreeCString(c, op);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "supported", JS_NewBool(c, s.supported));
            JS_SetPropertyStr(c, obj, "alerts", JS_NewBool(c, s.alerts));
            JS_SetPropertyStr(c, obj, "presented", JS_NewInt32(c, s.presented));
            JS_SetPropertyStr(c, obj, "alive", JS_NewBool(c, s.alive));
            if (!s.sheet.empty()) JS_SetPropertyStr(c, obj, "sheet", JS_NewString(c, s.sheet.c_str()));
            return JSValue(c, obj);
        }));

    SetTestOnlyProperty(dialog, "_expect", runtime.NewFunction("_expect",
        [](JSContext* c, int argc, ::JSValue* argv) {
            DialogBindingState* state = JSRuntime::FindState<DialogBindingState>(c);
            if (!state || argc < 1 || !JS_IsObject(argv[0])) return JSValue(c, JS_FALSE);
            DialogExpectation e;
            if (!ParseDialogKind(StringProp(c, argv[0], "kind"), e.kind)) return JSValue(c, JS_FALSE);
            e.titleMatch = StringProp(c, argv[0], "titleMatch");
            ::JSValue answer = JS_GetPropertyStr(c, argv[0], "answer");
            bool ok = true;
            if (!JS_IsUndefined(answer)) {
                e.answers = true;
                if (e.kind == DialogKind::Alert && JS_IsNumber(answer)) {
                    JS_ToInt32(c, &e.alertButton, answer);
                } else if (e.kind == DialogKind::Open && JS_IsArray(answer)) {
                    e.openPaths = StringArray(c, answer);
                } else if (e.kind == DialogKind::Save && JS_IsString(answer)) {
                    const char* s = JS_ToCString(c, answer);
                    if (s) { e.savePath = s; JS_FreeCString(c, s); }
                } else {
                    ok = false;
                }
            }
            JS_FreeValue(c, answer);
            if (!ok) return JSValue(c, JS_FALSE);
            state->expectations.Expect(std::move(e));
            return JSValue(c, JS_TRUE);
        }));

    // Every request the app made for the person's attention (an inactive app
    // showing a sheet makes one), and how many were declined (TestConfig.h
    // MayRequestAttention: all of them under --test).
    SetTestOnlyProperty(dialog, "_attentionRequestsForTests", runtime.NewFunction("_attentionRequestsForTests",
        [](JSContext* c, int, ::JSValue*) {
            const AttentionRequests r = AttentionRequestsForTests();
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "asked", JS_NewInt32(c, r.asked));
            JS_SetPropertyStr(c, obj, "declined", JS_NewInt32(c, r.declined));
            return JSValue(c, obj);
        }));

    SetTestOnlyProperty(dialog, "_takeUnexpected", runtime.NewFunction("_takeUnexpected",
        [](JSContext* c, int, ::JSValue*) {
            DialogBindingState* state = JSRuntime::FindState<DialogBindingState>(c);
            ::JSValue arr = JS_NewArray(c);
            if (!state) return JSValue(c, arr);
            // The native windows shown without magerie.dialog since the last
            // take (an NSDocument sheet, a system panel): each meets a
            // "native" expectation or is unexpected, and an unexpected one is
            // closed, so nothing stands on the screen after its test.
            DialogProvider& dialogs = GetDialogs();
            for (const DialogProvider::ForeignWindow& w : dialogs.TakeForeignWindowsForTests()) {
                if (!state->expectations.Meet(DialogKind::Native, w.title, w.message)) dialogs.DismissForeignWindowForTests(w.id);
            }
            uint32_t i = 0;
            for (const RaisedDialog& d : state->expectations.TakeUnexpected()) {
                ::JSValue o = JS_NewObject(c);
                JS_SetPropertyStr(c, o, "kind", JS_NewString(c, DialogKindName(d.kind)));
                JS_SetPropertyStr(c, o, "title", JS_NewString(c, d.title.c_str()));
                JS_SetPropertyStr(c, o, "message", JS_NewString(c, d.message.c_str()));
                JS_SetPropertyStr(c, o, "atMs", JS_NewFloat64(c, d.atMs));
                JS_SetPropertyUint32(c, arr, i++, o);
            }
            return JSValue(c, arr);
        }));
    SetTestOnlyProperty(dialog, "_takeUnmet", runtime.NewFunction("_takeUnmet",
        [](JSContext* c, int, ::JSValue*) {
            DialogBindingState* state = JSRuntime::FindState<DialogBindingState>(c);
            ::JSValue arr = JS_NewArray(c);
            if (!state) return JSValue(c, arr);
            uint32_t i = 0;
            for (const DialogExpectation& e : state->expectations.TakeUnmet()) {
                ::JSValue o = JS_NewObject(c);
                JS_SetPropertyStr(c, o, "kind", JS_NewString(c, DialogKindName(e.kind)));
                JS_SetPropertyStr(c, o, "titleMatch", JS_NewString(c, e.titleMatch.c_str()));
                JS_SetPropertyUint32(c, arr, i++, o);
            }
            return JSValue(c, arr);
        }));

    SetTestOnlyProperty(dialog, "_releasePendingForTests", runtime.NewFunction("_releasePendingForTests",
        [](JSContext* c, int, ::JSValue*) {
            DialogBindingState* state = JSRuntime::FindState<DialogBindingState>(c);
            const size_t released = state ? state->ReleaseAll() : 0;
            return JSValue(c, JS_NewInt32(c, static_cast<int32_t>(released)));
        }));

    magerie.SetProperty("dialog", std::move(dialog));

    auto shell = runtime.NewObject();
    shell.SetProperty("openUrl", runtime.NewFunction("openUrl",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1 || !JS_IsString(argv[0])) {
                return JSValue(c, JS_UNDEFINED);
            }
            const char* url = JS_ToCString(c, argv[0]);
            if (url) {
                GetDialogs().OpenUrl(url);
                JS_FreeCString(c, url);
            }
            return JSValue(c, JS_UNDEFINED);
        }));
    // Under --test the person's folders are never touched: the videos folder
    // is one in the temp folder, a reveal is only noted (the last path, for
    // _lastRevealedForTests), and Move to Trash moves into a test trash
    // (<magerie.fs.tempDir>/magerie-test-trash).
    static std::string lastRevealed;
    static int trashed = 0;

    // The videos folder for a mode: the person's (Movies on the Mac, Videos
    // on Windows; "" when the system names none), or under --test one in
    // the temp folder. Names a path only: nothing is opened or made.
    static const auto videosFolderFor = [](bool testMode) -> std::string {
        if (!testMode) return GetDialogs().VideosFolder();
        IFileSystem& fs = GetFileSystem();
        return fs.Join({fs.TempDir(), "magerie-test-videos"});
    };

    // The person's takes folder joins the native guard's folders (#1405).
    if (g_testConfig.testMode) {
        const std::string videos = videosFolderFor(false);
        if (!videos.empty()) RealDataGuard::AddRoot(GetFileSystem().Join({videos, "Magerie Takes"}));
    }

    // videosFolder() -> string: the videos folder for this process's mode.
    shell.SetProperty("videosFolder", runtime.NewFunction("videosFolder",
        [](JSContext* c, int, ::JSValue*) {
            const std::string out = videosFolderFor(g_testConfig.testMode);
            return JSValue(c, JS_NewString(c, out.c_str()));
        }));

    // _videosFolderForTests(testMode) -> string: the rule with the mode named,
    // so the test framework's guard knows the person's own folder without
    // anything opening it (#1403).
    SetTestOnlyProperty(shell, "_videosFolderForTests", runtime.NewFunction("_videosFolderForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            const bool testMode = argc < 1 || JS_ToBool(c, argv[0]);
            const std::string out = videosFolderFor(testMode);
            return JSValue(c, JS_NewString(c, out.c_str()));
        }));

    // revealInFolder(path) -> boolean: the file shown, selected, in Finder /
    // Explorer; false when it is not there.
    shell.SetProperty("revealInFolder", runtime.NewFunction("revealInFolder",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1 || !JS_IsString(argv[0])) return JSValue(c, JS_FALSE);
            const char* p = JS_ToCString(c, argv[0]);
            const std::string path = p ? p : "";
            if (p) JS_FreeCString(c, p);
            bool ok = false;
            if (g_testConfig.testMode) {
                ok = GetFileSystem().Exists(path);
                if (ok) lastRevealed = path;
            } else {
                ok = GetDialogs().RevealInFileManager(path);
            }
            return JSValue(c, JS_NewBool(c, ok));
        }));

    // moveToTrash(path) -> { ok: true } | { ok: false, error }: into the
    // Trash / Recycle Bin, where Put Back / Restore brings it back.
    shell.SetProperty("moveToTrash", runtime.NewFunction("moveToTrash",
        [](JSContext* c, int argc, ::JSValue* argv) {
            ::JSValue result = JS_NewObject(c);
            std::string path;
            if (argc > 0 && JS_IsString(argv[0])) {
                const char* p = JS_ToCString(c, argv[0]);
                if (p) path = p;
                if (p) JS_FreeCString(c, p);
            }
            std::string error;
            bool ok = false;
            if (path.empty()) {
                error = "no file";
            } else if (g_testConfig.testMode) {
                IFileSystem& fs = GetFileSystem();
                // In this process's own temp folder (#697), as magerie.fs.tempDir
                // is, so two test binaries never trash onto one name.
                const std::string trash = fs.Join({TestTempDir::ForProcess(), "magerie-test-trash"});
                fs.Mkdir(trash);
                const std::string dest = fs.Join({trash, std::to_string(++trashed) + "-" + fs.Basename(path)});
                const auto moved = fs.Rename(path, dest);
                ok = !std::get_if<FSError>(&moved);
                if (!ok) error = fs.Exists(path) ? "it could not be moved" : "it is not there";
            } else {
                ok = GetDialogs().MoveToTrash(path, error);
            }
            JS_SetPropertyStr(c, result, "ok", JS_NewBool(c, ok));
            if (!ok) JS_SetPropertyStr(c, result, "error", JS_NewString(c, error.c_str()));
            return JSValue(c, result);
        }));

    // _lastRevealedForTests() -> string: the last path revealInFolder showed
    // under --test. Test mode only.
    SetTestOnlyProperty(shell, "_lastRevealedForTests", runtime.NewFunction("_lastRevealedForTests",
        [](JSContext* c, int, ::JSValue*) { return JSValue(c, JS_NewString(c, lastRevealed.c_str())); }));
    magerie.SetProperty("shell", std::move(shell));
}

} // namespace magerie
