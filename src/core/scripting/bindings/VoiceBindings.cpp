#include "scripting/bindings/VoiceBindings.h"

#include "async/MainThreadQueue.h"
#include "fs/FileSystem.h"
#include "os/Process.h"
#include "scripting/HeldCallback.h"
#include "scripting/bindings/TestOnlyBindings.h"
#include "runtime/TestConfig.h"
#include "voice/SpeechEngine.h"

#include <chrono>
#include <cstdlib>
#include <memory>
#include <string>
#include <variant>
#include <vector>

namespace magerie {

namespace {

// The running session's start on the steady clock. A result from an earlier
// session (one stopped, its last finals still on their way) goes to the
// callback it was started with (AppleSpeechEngine's slots), never a later
// one's. Main thread only.
struct VoiceClock {
    std::chrono::steady_clock::time_point start;
    bool running = false;
    int session = 0;
    // Its script's callback. A cancel releases it, so a result already queued
    // for the main thread is not given out: a late "done" would end the next
    // talk in the panel and leave the engine running with nobody to stop it.
    std::shared_ptr<HeldCallback> held;
};
VoiceClock g_clock;

// Drops the running talk if it is this session: another window's goes on.
void DropTalk(int session) {
    if (!g_clock.running || g_clock.session != session) return;
    GetSpeech().Cancel();
    g_clock.running = false;
    if (g_clock.held) g_clock.held->Release();
    g_clock.held.reset();
}

// One per runtime: the talk its script started and its notes' folders. A
// window closes, and a script reloads, with no word to the script
// (App::Shutdown never unmounts), and the app lives on with no window: the
// mic must not, nor the notes on disk. A folder that still holds note.json is
// a note no agent has read (js/src/voice/left.ts): it stays.
struct VoiceBindingState {
    static constexpr const char* kName = "VoiceBindingState";
    int session = 0;
    std::vector<std::string> notes;
    ~VoiceBindingState() {
        DropNotes();
        DropTalk(session);
    }
    void DropNotes() {
        IFileSystem& fs = GetFileSystem();
        for (const std::string& dir : notes) {
            if (!fs.Exists(dir) || fs.Exists(fs.Join({dir, "note.json"}))) continue;
            fs.DeleteRecursive(dir);
            // The window's own folder goes with its last note.
            const std::string run = fs.Dirname(dir);
            auto left = fs.ReadDir(run, ReadDirOptions{});
            const auto* entries = std::get_if<std::vector<FileStats>>(&left);
            if (entries && entries->empty()) fs.DeleteRecursive(run);
        }
    }
};

std::string ReadString(JSContext* c, ::JSValue obj, const char* key) {
    ::JSValue v = JS_GetPropertyStr(c, obj, key);
    std::string out;
    if (JS_IsString(v)) {
        if (const char* s = JS_ToCString(c, v)) {
            out = s;
            JS_FreeCString(c, s);
        }
    }
    JS_FreeValue(c, v);
    return out;
}

/** A dev build's MAGERIE_VOICE_SCRIPT, the test voice for the whole run; "" for none. */
std::string TestVoiceOfRun() {
    const char* path = IsDevBuild() ? std::getenv("MAGERIE_VOICE_SCRIPT") : nullptr;
    return path ? path : "";
}

/** The engine a plain start gets: with no talk on, the script the last start named is let go. */
ISpeechEngine& SpeechForNext() {
    if (!g_clock.running) SetTestVoice(TestVoiceOfRun());
    return GetSpeech();
}

} // namespace

void VoiceBindings::Register(JSRuntime& runtime, JSValue& magerieNS) {
    auto voice = runtime.NewObject();
    runtime.CreateState<VoiceBindingState>();
    if (!g_clock.running) SetTestVoice(TestVoiceOfRun());

    voice.SetProperty("availability", runtime.NewFunction("availability",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            return JSValue(c, JS_NewString(c, SpeechForNext().Availability().c_str()));
        }));

    voice.SetProperty("micPermission", runtime.NewFunction("micPermission",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            return JSValue(c, JS_NewString(c, SpeechForNext().MicPermission().c_str()));
        }));

    voice.SetProperty("mics", runtime.NewFunction("mics",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            ::JSValue list = JS_NewArray(c);
            uint32_t n = 0;
            for (const SpeechMicInfo& mic : SpeechForNext().Mics()) {
                ::JSValue o = JS_NewObject(c);
                JS_SetPropertyStr(c, o, "id", JS_NewString(c, mic.id.c_str()));
                JS_SetPropertyStr(c, o, "name", JS_NewString(c, mic.name.c_str()));
                JS_SetPropertyStr(c, o, "isDefault", JS_NewBool(c, mic.isDefault));
                JS_SetPropertyStr(c, o, "isVirtual", JS_NewBool(c, mic.isVirtual));
                JS_SetPropertyStr(c, o, "muted", JS_NewBool(c, mic.muted));
                JS_SetPropertyStr(c, o, "volume", JS_NewFloat64(c, mic.volume));
                JS_SetPropertyUint32(c, list, n++, o);
            }
            return JSValue(c, list);
        }));

    voice.SetProperty("setMic", runtime.NewFunction("setMic",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const char* id = argc > 0 && JS_IsString(argv[0]) ? JS_ToCString(c, argv[0]) : nullptr;
            GetSpeech().SetMic(id ? id : "");
            if (id) JS_FreeCString(c, id);
            return JSValue(c, JS_UNDEFINED);
        }));

    voice.SetProperty("start", runtime.NewFunction("start",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 2 || !JS_IsFunction(c, argv[1])) return JSValue(c, JS_FALSE);
            SpeechRequest request;
            std::string scriptPath;
            if (JS_IsObject(argv[0])) {
                request.wavPath = ReadString(c, argv[0], "wavPath");
                request.modelDir = ReadString(c, argv[0], "modelDir");
                request.mic = ReadString(c, argv[0], "mic");
                if (IsDevBuild()) scriptPath = ReadString(c, argv[0], "scriptPath");
                ::JSValue rt = JS_GetPropertyStr(c, argv[0], "realtime");
                if (!JS_IsUndefined(rt)) request.realtime = JS_ToBool(c, rt) == 1;
                JS_FreeValue(c, rt);
                ::JSValue open = JS_GetPropertyStr(c, argv[0], "listening");
                if (!JS_IsUndefined(open)) request.listening = JS_ToBool(c, open) == 1;
                JS_FreeValue(c, open);
                ::JSValue list = JS_GetPropertyStr(c, argv[0], "names");
                if (JS_IsArray(list)) {
                    uint32_t n = 0;
                    ::JSValue len = JS_GetPropertyStr(c, list, "length");
                    JS_ToUint32(c, &n, len);
                    JS_FreeValue(c, len);
                    for (uint32_t i = 0; i < n && i < 200; ++i) {
                        ::JSValue item = JS_GetPropertyUint32(c, list, i);
                        if (const char* s = JS_IsString(item) ? JS_ToCString(c, item) : nullptr) {
                            request.names.emplace_back(s);
                            JS_FreeCString(c, s);
                        }
                        JS_FreeValue(c, item);
                    }
                }
                JS_FreeValue(c, list);
            }
            // A dev build drives the real app with a recorded line in place of
            // the mic (MAGERIE_VOICE_WAV), so an agent proves the whole path
            // with no person there to grant the mic.
            if (request.wavPath.empty() && IsDevBuild()) {
                if (const char* wav = std::getenv("MAGERIE_VOICE_WAV"); wav && *wav) {
                    request.wavPath = wav;
                    request.realtime = true;
                }
            }
            auto held = HoldJSCallback(c, JS_DupValue(c, argv[1]), "voice.start onResult");
            // One talk runs at a time, in any window: a second Record fails,
            // and the first one's clock goes on.
            const VoiceClock before = g_clock;
            if (!before.running) SetTestVoice(scriptPath.empty() ? TestVoiceOfRun() : scriptPath);
            g_clock = {std::chrono::steady_clock::now(), true, before.session + 1, held};
            const int session = g_clock.session;
            bool ok = GetSpeech().Start(request, [held, session](const std::string& json) {
                MainThreadQueue::Post([held, session, json]() {
                    JSContext* ctx = held->Context();
                    if (!ctx) return;
                    ::JSValue arg = JS_NewStringLen(ctx, json.data(), json.size());
                    ::JSValue r = held->Call(1, &arg);
                    JS_FreeValue(ctx, r);
                    JS_FreeValue(ctx, arg);
                    if (json.find("\"kind\":\"done\"") != std::string::npos) {
                        held->Release();
                        if (g_clock.session == session) g_clock.running = false;
                    }
                });
            });
            if (!ok) {
                g_clock = before;
                held->Release();
            } else if (JSRuntime* runtime = JSRuntime::From(c)) {
                runtime->CreateState<VoiceBindingState>().session = session;
            }
            return JSValue(c, JS_NewBool(c, ok));
        }));

    voice.SetProperty("stop", runtime.NewFunction("stop",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            GetSpeech().Stop();
            return JSValue(c, JS_UNDEFINED);
        }));

    voice.SetProperty("cancel", runtime.NewFunction("cancel",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            if (JSRuntime* runtime = JSRuntime::From(c)) DropTalk(runtime->CreateState<VoiceBindingState>().session);
            return JSValue(c, JS_UNDEFINED);
        }));

    voice.SetProperty("needsModel", runtime.NewFunction("needsModel",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            return JSValue(c, JS_NewBool(c, SpeechForNext().NeedsModel()));
        }));

    voice.SetProperty("holdsFiles", runtime.NewFunction("holdsFiles",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            return JSValue(c, JS_NewBool(c, GetSpeech().HoldsFiles()));
        }));

    voice.SetProperty("listen", runtime.NewFunction("listen",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            GetSpeech().Listen(argc > 0 && JS_ToBool(c, argv[0]) == 1);
            return JSValue(c, JS_UNDEFINED);
        }));

    voice.SetProperty("cut", runtime.NewFunction("cut",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            double at = 0;
            if (argc > 0 && JS_ToFloat64(c, &at, argv[0]) == 0) GetSpeech().Cut(at, argc > 1 && JS_ToBool(c, argv[1]) == 1);
            return JSValue(c, JS_UNDEFINED);
        }));

    voice.SetProperty("dropAtClose", runtime.NewFunction("dropAtClose",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            JSRuntime* runtime = JSRuntime::From(c);
            const char* dir = argc > 0 && JS_IsString(argv[0]) ? JS_ToCString(c, argv[0]) : nullptr;
            if (runtime && dir && *dir) runtime->CreateState<VoiceBindingState>().notes.emplace_back(dir);
            if (dir) JS_FreeCString(c, dir);
            return JSValue(c, JS_UNDEFINED);
        }));

    voice.SetProperty("runAlive", runtime.NewFunction("runAlive",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            int64_t pid = 0;
            if (argc > 0) JS_ToInt64(c, &pid, argv[0]);
            return JSValue(c, JS_NewBool(c, pid > 0 && os::IsOwnMagerieProcess(static_cast<long>(pid))));
        }));

    // Ms since the session started: the clock the results' times are on, so
    // a board act JS notes now sits on the words' timeline. -1 with none.
    voice.SetProperty("nowMs", runtime.NewFunction("nowMs",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            if (!g_clock.running) return JSValue(c, JS_NewFloat64(c, -1));
            double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - g_clock.start).count();
            return JSValue(c, JS_NewFloat64(c, ms));
        }));

    // A window whose script gave dropAtClose this folder closes: a scratch
    // runtime with these bindings, torn down as the app's is.
    SetTestOnlyProperty(voice, "_windowCloseProbeForTests", runtime.NewFunction("_windowCloseProbeForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const char* dir = argc > 0 ? JS_ToCString(c, argv[0]) : nullptr;
            if (!dir) return JSValue(c, JS_UNDEFINED);
            JSRuntime scratch;
            scratch.Initialize();
            JSValue ns = scratch.NewObject();
            Register(scratch, ns);
            scratch.SetGlobal("magerie", std::move(ns));
            scratch.SetGlobal("dir", JSValue(scratch.GetContext(), JS_NewString(scratch.GetContext(), dir)));
            JS_FreeCString(c, dir);
            scratch.Evaluate("magerie.voice.dropAtClose(dir)");
            scratch.Shutdown();
            return JSValue(c, JS_UNDEFINED);
        }));

    magerieNS.SetProperty("voice", std::move(voice));
}

} // namespace magerie
