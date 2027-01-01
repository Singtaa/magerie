#include "scripting/bindings/VideoBindings.h"
#include "scripting/bindings/TestOnlyBindings.h"

#include "app/App.h"   // the two engine test hooks call App (#926 A6 step 5)
#include "scripting/bindings/BindingServices.h"
#include "scripting/JSCallSafe.h"
#include "scripting/HeldCallback.h"
#include "fs/FileSystem.h"
#include "power/LongJob.h"
#include "video/Descriptor.h"
#include "video/IVideoEngine.h"
#include "video/IVideoEngineTestHooks.h"
#include "video/EditListStamps.h"
#include "video/AudioReadLimit.h"
#include "video/FrameReadLimit.h"
#include "video/LiveRetryClock.h"
#include "video/ProxyCache.h"
#include "async/MainThreadQueue.h"
#include "scripting/bindings/RuntimeLedger.h"

#include <atomic>
#include <cstdint>
#include <memory>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>

namespace magerie {

namespace {

App* GetApp(JSContext* ctx) {
    return static_cast<App*>(JSRuntime::GetAppContext(ctx));
}

IVideoEngine* GetEngine(JSContext* ctx) {
    const BindingServices* svc = JSRuntime::Services(ctx);
    return svc ? svc->video : nullptr;
}

// The engine's test hooks (#819 item 7), or the defaults of an engine that has
// none, so every _*ForTests binding answers the way it did on IVideoEngine.
IVideoEngineTestHooks& Hooks(IVideoEngine* engine) {
    static IVideoEngineTestHooks none;
    IVideoEngineTestHooks* hooks = engine ? engine->TestHooks() : nullptr;
    return hooks ? *hooks : none;
}

std::string ReadString(JSContext* c, ::JSValue v) {
    const char* s = JS_ToCString(c, v);
    std::string out = s ? s : "";
    if (s) JS_FreeCString(c, s);
    return out;
}

// LoweredComposition as a plain JS object (_lowerDescriptorForTests, #819):
// the field names of video/LoweredComposition.h, transformKeys as arrays of 6
// and volumeRamps as [t, gain] pairs.
::JSValue LoweredToJS(JSContext* c, const LoweredComposition& comp) {
    auto numbers = [c](const double* v, size_t n) {
        ::JSValue arr = JS_NewArray(c);
        for (size_t i = 0; i < n; i++) JS_SetPropertyUint32(c, arr, (uint32_t)i, JS_NewFloat64(c, v[i]));
        return arr;
    };
    ::JSValue obj = JS_NewObject(c);
    JS_SetPropertyStr(c, obj, "ok", JS_NewBool(c, comp.ok));
    JS_SetPropertyStr(c, obj, "error", JS_NewString(c, comp.error.c_str()));
    JS_SetPropertyStr(c, obj, "width", JS_NewInt32(c, comp.width));
    JS_SetPropertyStr(c, obj, "height", JS_NewInt32(c, comp.height));
    JS_SetPropertyStr(c, obj, "fps", JS_NewFloat64(c, comp.fps));
    JS_SetPropertyStr(c, obj, "duration", JS_NewFloat64(c, comp.duration));
    JS_SetPropertyStr(c, obj, "previewTransparent", JS_NewBool(c, comp.previewTransparent));
    JS_SetPropertyStr(c, obj, "droppedMissingSource", JS_NewBool(c, comp.droppedMissingSource));
    ::JSValue video = JS_NewArray(c);
    for (size_t i = 0; i < comp.video.size(); i++) {
        const LoweredVideoClip& v = comp.video[i];
        ::JSValue o = JS_NewObject(c);
        JS_SetPropertyStr(c, o, "lane", JS_NewInt32(c, v.lane));
        JS_SetPropertyStr(c, o, "path", JS_NewString(c, v.path.c_str()));
        JS_SetPropertyStr(c, o, "mattePath", JS_NewString(c, v.mattePath.c_str()));
        JS_SetPropertyStr(c, o, "timelineStart", JS_NewFloat64(c, v.timelineStart));
        JS_SetPropertyStr(c, o, "duration", JS_NewFloat64(c, v.duration));
        JS_SetPropertyStr(c, o, "sourceIn", JS_NewFloat64(c, v.sourceIn));
        JS_SetPropertyStr(c, o, "speed", JS_NewFloat64(c, v.speed));
        JS_SetPropertyStr(c, o, "fit", JS_NewString(c, v.fit.c_str()));
        JS_SetPropertyStr(c, o, "tx", JS_NewFloat64(c, v.tx));
        JS_SetPropertyStr(c, o, "ty", JS_NewFloat64(c, v.ty));
        JS_SetPropertyStr(c, o, "scale", JS_NewFloat64(c, v.scale));
        JS_SetPropertyStr(c, o, "rotation", JS_NewFloat64(c, v.rotation));
        JS_SetPropertyStr(c, o, "opacity", JS_NewFloat64(c, v.opacity));
        JS_SetPropertyStr(c, o, "fadeInSec", JS_NewFloat64(c, v.fadeInSec));
        JS_SetPropertyStr(c, o, "fadeOutSec", JS_NewFloat64(c, v.fadeOutSec));
        ::JSValue keys = JS_NewArray(c);
        for (size_t k = 0; k < v.transformKeys.size(); k++)
            JS_SetPropertyUint32(c, keys, (uint32_t)k, numbers(v.transformKeys[k].data(), 6));
        JS_SetPropertyStr(c, o, "transformKeys", keys);
        JS_SetPropertyStr(c, o, "liveFilter", JS_NewString(c, v.liveFilter.c_str()));
        JS_SetPropertyStr(c, o, "transitionGraphRef", JS_NewString(c, v.transitionGraphRef.c_str()));
        JS_SetPropertyStr(c, o, "transitionStart", JS_NewFloat64(c, v.transitionStart));
        JS_SetPropertyStr(c, o, "transitionDur", JS_NewFloat64(c, v.transitionDur));
        JS_SetPropertyStr(c, o, "transitionIncoming", JS_NewInt32(c, v.transitionIncoming));
        JS_SetPropertyUint32(c, video, (uint32_t)i, o);
    }
    JS_SetPropertyStr(c, obj, "video", video);
    ::JSValue audio = JS_NewArray(c);
    for (size_t i = 0; i < comp.audio.size(); i++) {
        const LoweredAudioClip& a = comp.audio[i];
        ::JSValue o = JS_NewObject(c);
        JS_SetPropertyStr(c, o, "path", JS_NewString(c, a.path.c_str()));
        JS_SetPropertyStr(c, o, "timelineStart", JS_NewFloat64(c, a.timelineStart));
        JS_SetPropertyStr(c, o, "duration", JS_NewFloat64(c, a.duration));
        JS_SetPropertyStr(c, o, "sourceIn", JS_NewFloat64(c, a.sourceIn));
        JS_SetPropertyStr(c, o, "speed", JS_NewFloat64(c, a.speed));
        JS_SetPropertyStr(c, o, "gain", JS_NewFloat64(c, a.gain));
        JS_SetPropertyStr(c, o, "fadeInSec", JS_NewFloat64(c, a.fadeInSec));
        JS_SetPropertyStr(c, o, "fadeOutSec", JS_NewFloat64(c, a.fadeOutSec));
        ::JSValue ramps = JS_NewArray(c);
        for (size_t k = 0; k < a.volumeRamps.size(); k++) {
            const double pt[2] = { a.volumeRamps[k].first, a.volumeRamps[k].second };
            JS_SetPropertyUint32(c, ramps, (uint32_t)k, numbers(pt, 2));
        }
        JS_SetPropertyStr(c, o, "volumeRamps", ramps);
        JS_SetPropertyUint32(c, audio, (uint32_t)i, o);
    }
    JS_SetPropertyStr(c, obj, "audio", audio);
    return obj;
}

// Async reads issued through these bindings and not yet delivered (#708). A
// take waits for this to reach 0 before it captures a frame, so a filmstrip or
// poster lands on the same frame on every run. One count at the boundary
// covers every read the view layer makes, including ones added later.
std::atomic<int> g_pendingReads{0};
// Reads ever finished (delivered or dropped), monotonic. A read can land
// between two looks at g_pendingReads that both read 0; a change here is what
// tells a take one did.
std::atomic<int64_t> g_readsDone{0};

// One per read. The callback that delivers the read finishes it; when the
// engine drops the callback instead (engine torn down, a cancelled TaskQueue
// task, a queue destroyed with work still pending), the last copy's destructor
// does, so no read stays counted once its callback is gone. Shared because
// std::function copies its captures.
class PendingRead {
public:
    PendingRead() { g_pendingReads.fetch_add(1, std::memory_order_acq_rel); }
    ~PendingRead() { Finish(); }
    PendingRead(const PendingRead&) = delete;
    PendingRead& operator=(const PendingRead&) = delete;
    void Finish() {
        if (!_done.exchange(true, std::memory_order_acq_rel)) {
            g_readsDone.fetch_add(1, std::memory_order_acq_rel);
            g_pendingReads.fetch_sub(1, std::memory_order_acq_rel);
        }
    }
private:
    std::atomic<bool> _done{false};
};

std::shared_ptr<PendingRead> BeginRead() { return std::make_shared<PendingRead>(); }

// Answer a one-shot string callback and release it (main thread). A throw is
// taken and logged by the call itself (#1096).
void AnswerString(HeldCallback& cb, const std::string& value) {
    if (JSContext* c = cb.Context()) {
        ::JSValue arg = JS_NewString(c, value.c_str());
        ::JSValue r = cb.Call(1, &arg);
        JS_FreeValue(c, r);
        JS_FreeValue(c, arg);
    }
    cb.Release();
}

// A JS array of strings; anything else is empty.
std::vector<std::string> ReadStringList(JSContext* c, ::JSValue arr) {
    std::vector<std::string> out;
    if (!JS_IsArray(arr)) return out;
    ::JSValue lenVal = JS_GetPropertyStr(c, arr, "length");
    uint32_t len = 0;
    JS_ToUint32(c, &len, lenVal);
    JS_FreeValue(c, lenVal);
    for (uint32_t i = 0; i < len; ++i) {
        ::JSValue v = JS_GetPropertyUint32(c, arr, i);
        if (JS_IsString(v)) {
            if (const char* t = JS_ToCString(c, v)) { out.emplace_back(t); JS_FreeCString(c, t); }
        }
        JS_FreeValue(c, v);
    }
    return out;
}

// Deliver a read: invoke its one-shot callback, release it, and finish the
// read. Errors are reported to stderr; the arg is consumed. The caller built
// arg in cb.Context(), so the runtime is alive here.
void CallAndRelease(HeldCallback& cb, ::JSValue arg, const char* label, PendingRead& read) {
    JSContext* c = cb.Context();
    ::JSValue result = cb.Call(1, &arg);
    JS_FreeValue(c, result);
    JS_FreeValue(c, arg);
    cb.Release();
    read.Finish();
}

// An audio read for JS: the samples, [] for no audio track, null for a failed
// decode (#901).
::JSValue AudioReadToJS(JSContext* c, const IVideoEngine::AudioRead& read) {
    if (!read) return JS_NULL;
    ::JSValue arr = JS_NewArray(c);
    for (uint32_t i = 0; i < (uint32_t)read->size(); i++) {
        JS_SetPropertyUint32(c, arr, i, JS_NewFloat64(c, (*read)[i]));
    }
    return arr;
}

::JSValue SourceInfoToJS(JSContext* c, const VideoSourceInfo& info) {
    if (!info.ok) return JS_NULL;
    ::JSValue obj = JS_NewObject(c);
    JS_SetPropertyStr(c, obj, "duration", JS_NewFloat64(c, info.duration));
    JS_SetPropertyStr(c, obj, "fps",      JS_NewFloat64(c, info.fps));
    JS_SetPropertyStr(c, obj, "width",    JS_NewInt32(c, info.width));
    JS_SetPropertyStr(c, obj, "height",   JS_NewInt32(c, info.height));
    JS_SetPropertyStr(c, obj, "rotation", JS_NewInt32(c, info.rotation));
    JS_SetPropertyStr(c, obj, "hasAudio", JS_NewBool(c, info.hasAudio));
    JS_SetPropertyStr(c, obj, "codec",    JS_NewString(c, info.codec.c_str()));
    return obj;
}

// The long-job holds of the open frame exports (#941), by exportId. Main
// thread: JS drives Create, Finish and Cancel. Never destroyed, so no hold is
// released during static teardown, after the main loop is gone.
std::unordered_map<std::string, std::shared_ptr<longjob::Hold>>& FrameExportHolds() {
    static auto* holds = new std::unordered_map<std::string, std::shared_ptr<longjob::Hold>>();
    return *holds;
}

// The export's hold, out of the table (null for an id that has none).
std::shared_ptr<longjob::Hold> TakeFrameExportHold(const std::string& exportId) {
    auto& holds = FrameExportHolds();
    auto it = holds.find(exportId);
    if (it == holds.end()) return nullptr;
    std::shared_ptr<longjob::Hold> hold = std::move(it->second);
    holds.erase(it);
    return hold;
}

void ReleaseLongJob(const std::shared_ptr<longjob::Hold>& hold) {
    if (!hold) return;
    hold->Release();
    longjob::Tick();
}

} // namespace

void VideoBindings::Register(JSRuntime& runtime, JSValue& magerieNS) {
    auto videoNS = runtime.NewObject();

    videoNS.SetProperty("isAvailable", runtime.NewFunction("isAvailable",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            IVideoEngine* engine = GetEngine(c);
            return JSValue(c, JS_NewBool(c, engine && engine->IsAvailable()));
        }));

    videoNS.SetProperty("capabilities", runtime.NewFunction("capabilities",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            IVideoEngine* engine = GetEngine(c);
            VideoCapabilities caps = engine ? engine->Capabilities() : VideoCapabilities{};
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "playback",  JS_NewBool(c, caps.playback));
            JS_SetPropertyStr(c, obj, "proxy",     JS_NewBool(c, caps.proxy));
            JS_SetPropertyStr(c, obj, "export",    JS_NewBool(c, caps.exportMedia));
            JS_SetPropertyStr(c, obj, "filmstrip", JS_NewBool(c, caps.filmstrip));
            return JSValue(c, obj);
        }));

    videoNS.SetProperty("probe", runtime.NewFunction("probe",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 2 || !JS_IsFunction(c, argv[1])) return JSValue(c, JS_UNDEFINED);
            const BindingServices* svc = JSRuntime::Services(c);
            IVideoEngine* engine = svc ? svc->video : nullptr;
            if (!engine) return JSValue(c, JS_UNDEFINED);
            std::string path = ReadString(c, argv[0]);
            auto cb = HoldJSCallback(c, JS_DupValue(c, argv[1]), "video.probe callback");
            engine->Probe(path, *svc->tasks,
                [cb, read = BeginRead()](VideoSourceInfo info) {
                    JSContext* c = cb->Context();
                    if (!c) { read->Finish(); return; }   // the runtime went in a reload (#828)
                    CallAndRelease(*cb, SourceInfoToJS(c, info), "probe", *read);
                });
            return JSValue(c, JS_UNDEFINED);
        }));

    videoNS.SetProperty("thumbnail", runtime.NewFunction("thumbnail",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 4 || !JS_IsFunction(c, argv[3])) return JSValue(c, JS_UNDEFINED);
            const BindingServices* svc = JSRuntime::Services(c);
            IVideoEngine* engine = svc ? svc->video : nullptr;
            if (!engine) return JSValue(c, JS_UNDEFINED);
            std::string path = ReadString(c, argv[0]);
            double timeSec = 0;
            JS_ToFloat64(c, &timeSec, argv[1]);
            int32_t maxDim = 256;
            JS_ToInt32(c, &maxDim, argv[2]);
            auto cb = HoldJSCallback(c, JS_DupValue(c, argv[3]), "video.thumbnail callback");
            engine->GenerateThumbnail(path, timeSec, maxDim, *svc->tasks,
                [cb, read = BeginRead(), textures = svc->textures](const std::string& textureId, int w, int h) {
                    JSContext* c = cb->Context();
                    if (!c) { DropUnclaimedTexture(textures, textureId); read->Finish(); return; }   // the runtime went in a reload (#828)
                    if (textureId.empty()) {
                        CallAndRelease(*cb, JS_NULL, "thumbnail", *read);
                        return;
                    }
                    ::JSValue obj = JS_NewObject(c);
                    JS_SetPropertyStr(c, obj, "textureId", HandOutTexture(c, textureId));
                    JS_SetPropertyStr(c, obj, "width",  JS_NewInt32(c, w));
                    JS_SetPropertyStr(c, obj, "height", JS_NewInt32(c, h));
                    CallAndRelease(*cb, obj, "thumbnail", *read);
                });
            return JSValue(c, JS_UNDEFINED);
        }));

    // Live frame service (#419 V3a spike)
    // A new provider replaces the prior one, whose JS function stays held
    // until the runtime goes (spike-accepted); after a reload the old one
    // calls nothing (#828).
    videoNS.SetProperty("setLiveFrameProvider", runtime.NewFunction("setLiveFrameProvider",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1 || !JS_IsFunction(c, argv[0])) return JSValue(c, JS_UNDEFINED);
            const BindingServices* svc = JSRuntime::Services(c);
            IVideoEngine* engine = svc ? svc->video : nullptr;
            if (!engine) return JSValue(c, JS_UNDEFINED);
            auto cb = HoldJSCallback(c, JS_DupValue(c, argv[0]), "video live frame provider");
            engine->SetLiveFrameProvider(
                [cb](uint64_t requestId, const std::string& ref,
                        const std::string& srcId, double clipTime, int fw, int fh) {
                    JSContext* c = cb->Context();
                    if (!c) return;   // the runtime went in a reload (#828)
                    ::JSValue args[6] = {
                        JS_NewFloat64(c, (double)requestId),
                        JS_NewString(c, ref.c_str()),
                        JS_NewString(c, srcId.c_str()),
                        JS_NewFloat64(c, clipTime),
                        JS_NewInt32(c, fw),
                        JS_NewInt32(c, fh),
                    };
                    ::JSValue result = cb->Call(6, args);
                    if (JS_IsException(result)) {
                        fprintf(stderr, "[video] live frame provider threw\n");
                    }
                    JS_FreeValue(c, result);
                    for (auto& a : args) JS_FreeValue(c, a);
                });
            return JSValue(c, JS_UNDEFINED);
        }));

    videoNS.SetProperty("setLivePreviewBudgetMs", runtime.NewFunction("setLivePreviewBudgetMs",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1 || JS_IsNull(argv[0]) || JS_IsUndefined(argv[0])) {
                LivePreviewBudgetOverrideMs().store(-1, std::memory_order_relaxed);
                return JSValue(c, JS_TRUE);
            }
            double ms = 0;
            if (JS_ToFloat64(c, &ms, argv[0]) < 0) return JSValue(c, JS_FALSE);
            LivePreviewBudgetOverrideMs().store(
                ms < 0 ? -1 : static_cast<int>(ms), std::memory_order_relaxed);
            return JSValue(c, JS_TRUE);
        }));

    videoNS.SetProperty("setLivePausedBudgetMs", runtime.NewFunction("setLivePausedBudgetMs",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1 || JS_IsNull(argv[0]) || JS_IsUndefined(argv[0])) {
                LivePausedBudgetOverrideMs().store(-1, std::memory_order_relaxed);
                return JSValue(c, JS_TRUE);
            }
            double ms = 0;
            if (JS_ToFloat64(c, &ms, argv[0]) < 0) return JSValue(c, JS_FALSE);
            LivePausedBudgetOverrideMs().store(
                ms < 0 ? -1 : static_cast<int>(ms), std::memory_order_relaxed);
            return JSValue(c, JS_TRUE);
        }));

    videoNS.SetProperty("setPlaybackClockMs", runtime.NewFunction("setPlaybackClockMs",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1 || JS_IsNull(argv[0]) || JS_IsUndefined(argv[0])) {
                PlaybackClockOverrideMs().store(-1.0, std::memory_order_relaxed);
                return JSValue(c, JS_TRUE);
            }
            double ms = 0;
            if (JS_ToFloat64(c, &ms, argv[0]) < 0 || !(ms >= 0.0)) return JSValue(c, JS_FALSE);
            PlaybackClockOverrideMs().store(ms, std::memory_order_relaxed);
            return JSValue(c, JS_TRUE);
        }));

    videoNS.SetProperty("pendingReads", runtime.NewFunction("pendingReads",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            return JSValue(c, JS_NewInt32(c, g_pendingReads.load(std::memory_order_acquire)));
        }));
    videoNS.SetProperty("readsDone", runtime.NewFunction("readsDone",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            return JSValue(c, JS_NewFloat64(c, (double)g_readsDone.load(std::memory_order_acquire)));
        }));

    SetTestOnlyProperty(videoNS, "_cancelledReadForTests", runtime.NewFunction("_cancelledReadForTests",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->tasks) return JSValue(c, JS_NewInt32(c, -1));
            CancelToken cancel = MakeCancelToken();
            cancel->store(true);
            svc->tasks->Submit<int>(
                []() { return 0; },
                [read = BeginRead()](int) {
                    fprintf(stderr, "[video._cancelledReadForTests] a cancelled task completed\n");
                    read->Finish();
                },
                cancel, "video-cancelled-read-test");
            return JSValue(c, JS_NewInt32(c, g_pendingReads.load(std::memory_order_acquire)));
        }));

    videoNS.SetProperty("anyClockPending", runtime.NewFunction("anyClockPending",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            IVideoEngine* engine = GetEngine(c);
            return JSValue(c, JS_NewBool(c, engine && engine->AnyClockPending()));
        }));
    videoNS.SetProperty("clockPendingSessions", runtime.NewFunction("clockPendingSessions",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            IVideoEngine* engine = GetEngine(c);
            ::JSValue arr = JS_NewArray(c);
            if (!engine) return JSValue(c, arr);
            const std::vector<IVideoEngine::ClockPendingSession> pending = engine->ClockPendingSessions();
            for (size_t i = 0; i < pending.size(); i++) {
                ::JSValue obj = JS_NewObject(c);
                JS_SetPropertyStr(c, obj, "id", JS_NewString(c, pending[i].id.c_str()));
                JS_SetPropertyStr(c, obj, "opening", JS_NewBool(c, pending[i].opening));
                JS_SetPropertyStr(c, obj, "decoded", JS_NewFloat64(c, (double)pending[i].decoded));
                JS_SetPropertyUint32(c, arr, (uint32_t)i, obj);
            }
            return JSValue(c, arr);
        }));

    videoNS.SetProperty("setLiveTransitionProvider", runtime.NewFunction("setLiveTransitionProvider",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1 || !JS_IsFunction(c, argv[0])) return JSValue(c, JS_UNDEFINED);
            const BindingServices* svc = JSRuntime::Services(c);
            IVideoEngine* engine = svc ? svc->video : nullptr;
            if (!engine) return JSValue(c, JS_UNDEFINED);
            auto cb = HoldJSCallback(c, JS_DupValue(c, argv[0]), "video live transition provider");
            engine->SetLiveTransitionProvider(
                [cb](uint64_t requestId, const std::string& ref,
                        const std::string& srcAId, const std::string& srcBId,
                        double progress, double durationSec, int fw, int fh) {
                    JSContext* c = cb->Context();
                    if (!c) return;   // the runtime went in a reload (#828)
                    ::JSValue args[8] = {
                        JS_NewFloat64(c, (double)requestId),
                        JS_NewString(c, ref.c_str()),
                        JS_NewString(c, srcAId.c_str()),
                        JS_NewString(c, srcBId.c_str()),
                        JS_NewFloat64(c, progress),
                        JS_NewFloat64(c, durationSec),
                        JS_NewInt32(c, fw),
                        JS_NewInt32(c, fh),
                    };
                    ::JSValue result = cb->Call(8, args);
                    if (JS_IsException(result)) {
                        fprintf(stderr, "[video] live transition provider threw\n");
                    }
                    JS_FreeValue(c, result);
                    for (auto& a : args) JS_FreeValue(c, a);
                });
            return JSValue(c, JS_UNDEFINED);
        }));

    videoNS.SetProperty("getLiveDegradedRefs", runtime.NewFunction("getLiveDegradedRefs",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            (void)argc; (void)argv;
            const BindingServices* svc = JSRuntime::Services(c);
            IVideoEngine* engine = svc ? svc->video : nullptr;
            ::JSValue arr = JS_NewArray(c);
            if (!engine) return JSValue(c, arr);
            const auto refs = engine->GetLiveDegradedRefs(2.0);
            for (size_t i = 0; i < refs.size(); i++) {
                JS_SetPropertyUint32(c, arr, (uint32_t)i, JS_NewString(c, refs[i].c_str()));
            }
            return JSValue(c, arr);
        }));

    SetTestOnlyProperty(videoNS, "_postLiveRequestForTests", runtime.NewFunction("_postLiveRequestForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            IVideoEngine* engine = svc ? svc->video : nullptr;
            if (!engine || argc < 3) return JSValue(c, JS_FALSE);
            double budget = 0;
            JS_ToFloat64(c, &budget, argv[1]);
            const bool alive = JS_ToBool(c, argv[2]) == 1;
            return JSValue(c, JS_NewBool(c, Hooks(engine).PostLiveRequestForTests(ReadString(c, argv[0]), (int)budget, alive)));
        }));
    SetTestOnlyProperty(videoNS, "_liveRequestsQueuedForTests", runtime.NewFunction("_liveRequestsQueuedForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            IVideoEngine* engine = svc ? svc->video : nullptr;
            if (!engine || argc < 1) return JSValue(c, JS_NewInt32(c, 0));
            return JSValue(c, JS_NewInt32(c, Hooks(engine).LiveRequestsQueuedForTests(ReadString(c, argv[0]))));
        }));
    // The refs whose paused retries gave up (LiveFailedRefs, both engines):
    // the give-up itself, which GetLiveDegradedRefs cannot tell from a miss.
    SetTestOnlyProperty(videoNS, "_liveFailedRefsForTests", runtime.NewFunction("_liveFailedRefsForTests",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            std::vector<std::string> refs;
            LiveFailedRefs::Get().AppendTo(refs);
            ::JSValue arr = JS_NewArray(c);
            for (size_t i = 0; i < refs.size(); i++) JS_SetPropertyUint32(c, arr, (uint32_t)i, JS_NewString(c, refs[i].c_str()));
            return JSValue(c, arr);
        }));
    SetTestOnlyProperty(videoNS, "_liveRequestsDroppedForTests", runtime.NewFunction("_liveRequestsDroppedForTests",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            IVideoEngine* engine = svc ? svc->video : nullptr;
            return JSValue(c, JS_NewFloat64(c, engine ? (double)Hooks(engine).LiveRequestsDroppedForTests() : 0.0));
        }));

    // A live filter's graph changed (#1060): paused live sessions show their
    // frame again (IVideoEngine::RecomposeLive).
    videoNS.SetProperty("recomposeLive", runtime.NewFunction("recomposeLive",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            (void)argc; (void)argv;
            const BindingServices* svc = JSRuntime::Services(c);
            if (IVideoEngine* engine = svc ? svc->video : nullptr) engine->RecomposeLive();
            return JSValue(c, JS_UNDEFINED);
        }));

    videoNS.SetProperty("completeLiveFrame", runtime.NewFunction("completeLiveFrame",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 2) return JSValue(c, JS_UNDEFINED);
            const BindingServices* svc = JSRuntime::Services(c);
            IVideoEngine* engine = svc ? svc->video : nullptr;
            if (!engine) return JSValue(c, JS_UNDEFINED);
            double reqId = 0;
            JS_ToFloat64(c, &reqId, argv[0]);
            engine->CompleteLiveFrame((uint64_t)reqId, ReadString(c, argv[1]));
            return JSValue(c, JS_UNDEFINED);
        }));

    videoNS.SetProperty("createFrameReader", runtime.NewFunction("createFrameReader",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) return JSValue(c, JS_NewString(c, ""));
            IVideoEngine* engine = GetEngine(c);
            if (!engine) return JSValue(c, JS_NewString(c, ""));
            std::string path = ReadString(c, argv[0]);
            int32_t maxDim = 0;
            if (argc >= 2) JS_ToInt32(c, &maxDim, argv[1]);
            std::string id = engine->CreateFrameReader(path, maxDim);
            return JSValue(c, JS_NewString(c, id.c_str()));
        }));

    videoNS.SetProperty("readFrameUpTo", runtime.NewFunction("readFrameUpTo",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 3 || !JS_IsFunction(c, argv[2])) return JSValue(c, JS_UNDEFINED);
            const BindingServices* svc = JSRuntime::Services(c);
            IVideoEngine* engine = svc ? svc->video : nullptr;
            if (!engine) return JSValue(c, JS_UNDEFINED);
            std::string readerId = ReadString(c, argv[0]);
            double timeSec = 0;
            JS_ToFloat64(c, &timeSec, argv[1]);
            auto cb = HoldJSCallback(c, JS_DupValue(c, argv[2]), "video.readFrameUpTo callback");
            engine->ReadFrameUpTo(readerId, timeSec, *svc->tasks,
                [cb, read = BeginRead(), textures = svc->textures](const std::string& textureId, int w, int h) {
                    JSContext* c = cb->Context();
                    if (!c) { DropUnclaimedTexture(textures, textureId); read->Finish(); return; }   // the runtime went in a reload (#828)
                    if (textureId.empty()) {
                        CallAndRelease(*cb, JS_NULL, "readFrameUpTo", *read);
                        return;
                    }
                    ::JSValue obj = JS_NewObject(c);
                    JS_SetPropertyStr(c, obj, "textureId", HandOutTexture(c, textureId));
                    JS_SetPropertyStr(c, obj, "width",  JS_NewInt32(c, w));
                    JS_SetPropertyStr(c, obj, "height", JS_NewInt32(c, h));
                    CallAndRelease(*cb, obj, "readFrameUpTo", *read);
                });
            return JSValue(c, JS_UNDEFINED);
        }));

    videoNS.SetProperty("closeFrameReader", runtime.NewFunction("closeFrameReader",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc >= 1) {
                if (IVideoEngine* engine = GetEngine(c)) engine->CloseFrameReader(ReadString(c, argv[0]));
            }
            return JSValue(c, JS_UNDEFINED);
        }));

    videoNS.SetProperty("frameReaderFailure", runtime.NewFunction("frameReaderFailure",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            IVideoEngine* engine = GetEngine(c);
            const std::string why = engine && argc >= 1 ? engine->FrameReaderFailure(ReadString(c, argv[0])) : "";
            return JSValue(c, JS_NewString(c, why.c_str()));
        }));

    videoNS.SetProperty("filmstrip", runtime.NewFunction("filmstrip",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 4 || !JS_IsFunction(c, argv[3])) return JSValue(c, JS_UNDEFINED);
            const BindingServices* svc = JSRuntime::Services(c);
            IVideoEngine* engine = svc ? svc->video : nullptr;
            if (!engine) return JSValue(c, JS_UNDEFINED);
            std::string path = ReadString(c, argv[0]);
            int32_t count = 0;
            JS_ToInt32(c, &count, argv[1]);
            int32_t tileHeight = 0;
            JS_ToInt32(c, &tileHeight, argv[2]);
            auto cb = HoldJSCallback(c, JS_DupValue(c, argv[3]), "video.filmstrip callback");
            engine->GenerateFilmstrip(path, count, tileHeight, *svc->tasks,
                [cb, read = BeginRead(), textures = svc->textures](const std::string& textureId, int w, int h, int tileW, int tiles) {
                    JSContext* c = cb->Context();
                    if (!c) { DropUnclaimedTexture(textures, textureId); read->Finish(); return; }   // the runtime went in a reload (#828)
                    if (textureId.empty()) {
                        CallAndRelease(*cb, JS_NULL, "filmstrip", *read);
                        return;
                    }
                    ::JSValue obj = JS_NewObject(c);
                    JS_SetPropertyStr(c, obj, "textureId", HandOutTexture(c, textureId));
                    JS_SetPropertyStr(c, obj, "width",  JS_NewInt32(c, w));
                    JS_SetPropertyStr(c, obj, "height", JS_NewInt32(c, h));
                    JS_SetPropertyStr(c, obj, "tileWidth",  JS_NewInt32(c, tileW));
                    JS_SetPropertyStr(c, obj, "tileCount", JS_NewInt32(c, tiles));
                    CallAndRelease(*cb, obj, "filmstrip", *read);
                });
            return JSValue(c, JS_UNDEFINED);
        }));

    videoNS.SetProperty("audioPeaks", runtime.NewFunction("audioPeaks",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 3 || !JS_IsFunction(c, argv[2])) return JSValue(c, JS_UNDEFINED);
            const BindingServices* svc = JSRuntime::Services(c);
            IVideoEngine* engine = svc ? svc->video : nullptr;
            if (!engine) return JSValue(c, JS_UNDEFINED);
            std::string path = ReadString(c, argv[0]);
            int32_t maxBins = 512;
            JS_ToInt32(c, &maxBins, argv[1]);
            auto cb = HoldJSCallback(c, JS_DupValue(c, argv[2]), "video.audioPeaks callback");
            engine->GetAudioPeaks(path, maxBins, *svc->tasks,
                [cb, read = BeginRead()](IVideoEngine::AudioRead peaks) {
                    JSContext* c = cb->Context();
                    if (!c) { read->Finish(); return; }   // the runtime went in a reload (#828)
                    CallAndRelease(*cb, AudioReadToJS(c, peaks), "audioPeaks", *read);
                });
            return JSValue(c, JS_UNDEFINED);
        }));

    videoNS.SetProperty("audioEnvelope", runtime.NewFunction("audioEnvelope",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 6 || !JS_IsFunction(c, argv[5])) return JSValue(c, JS_UNDEFINED);
            const BindingServices* svc = JSRuntime::Services(c);
            IVideoEngine* engine = svc ? svc->video : nullptr;
            if (!engine) return JSValue(c, JS_UNDEFINED);
            std::string path = ReadString(c, argv[0]);
            double startSec = 0, durationSec = 0, hz = 30;
            JS_ToFloat64(c, &startSec, argv[1]);
            JS_ToFloat64(c, &durationSec, argv[2]);
            JS_ToFloat64(c, &hz, argv[3]);
            const std::string modeStr = ReadString(c, argv[4]);
            const int mode = (modeStr == "rms") ? 1 : 0;
            auto cb = HoldJSCallback(c, JS_DupValue(c, argv[5]), "video.audioEnvelope callback");
            engine->GetAudioEnvelope(path, startSec, durationSec, hz, mode, *svc->tasks,
                [cb, read = BeginRead()](IVideoEngine::AudioRead samples) {
                    JSContext* c = cb->Context();
                    if (!c) { read->Finish(); return; }   // the runtime went in a reload (#828)
                    CallAndRelease(*cb, AudioReadToJS(c, samples), "audioEnvelope", *read);
                });
            return JSValue(c, JS_UNDEFINED);
        }));

    videoNS.SetProperty("createSession", runtime.NewFunction("createSession",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) return JSValue(c, JS_NewString(c, ""));
            IVideoEngine* engine = GetEngine(c);
            if (!engine) return JSValue(c, JS_NewString(c, ""));
            std::string id = engine->CreateSession(ReadString(c, argv[0]));
            return JSValue(c, JS_NewString(c, id.c_str()));
        }));

    videoNS.SetProperty("setDescriptor", runtime.NewFunction("setDescriptor",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 2) return JSValue(c, JS_NewBool(c, false));
            IVideoEngine* engine = GetEngine(c);
            if (!engine) return JSValue(c, JS_NewBool(c, false));
            bool ok = engine->SetDescriptor(ReadString(c, argv[0]), ReadString(c, argv[1]));
            return JSValue(c, JS_NewBool(c, ok));
        }));

    videoNS.SetProperty("destroySession", runtime.NewFunction("destroySession",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc >= 1) {
                if (IVideoEngine* engine = GetEngine(c)) {
                    engine->DestroySession(ReadString(c, argv[0]));
                }
            }
            return JSValue(c, JS_UNDEFINED);
        }));

    videoNS.SetProperty("play", runtime.NewFunction("play",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc >= 1) {
                if (IVideoEngine* engine = GetEngine(c)) engine->Play(ReadString(c, argv[0]));
            }
            return JSValue(c, JS_UNDEFINED);
        }));
    videoNS.SetProperty("pause", runtime.NewFunction("pause",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc >= 1) {
                if (IVideoEngine* engine = GetEngine(c)) engine->Pause(ReadString(c, argv[0]));
            }
            return JSValue(c, JS_UNDEFINED);
        }));
    videoNS.SetProperty("setLooping", runtime.NewFunction("setLooping",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc >= 2) {
                if (IVideoEngine* engine = GetEngine(c))
                    engine->SetLooping(ReadString(c, argv[0]), JS_ToBool(c, argv[1]) != 0);
            }
            return JSValue(c, JS_UNDEFINED);
        }));
    videoNS.SetProperty("seekAndPlay", runtime.NewFunction("seekAndPlay",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc >= 2) {
                if (IVideoEngine* engine = GetEngine(c)) {
                    double t = 0;
                    JS_ToFloat64(c, &t, argv[1]);
                    engine->SeekAndPlay(ReadString(c, argv[0]), t);
                }
            }
            return JSValue(c, JS_UNDEFINED);
        }));
    videoNS.SetProperty("seek", runtime.NewFunction("seek",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc >= 2) {
                if (IVideoEngine* engine = GetEngine(c)) {
                    double t = 0;
                    JS_ToFloat64(c, &t, argv[1]);
                    engine->Seek(ReadString(c, argv[0]), t);
                }
            }
            return JSValue(c, JS_UNDEFINED);
        }));
    videoNS.SetProperty("setSessionVolume", runtime.NewFunction("setSessionVolume",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc >= 2) {
                if (IVideoEngine* engine = GetEngine(c)) {
                    double v = 1.0;
                    JS_ToFloat64(c, &v, argv[1]);
                    engine->SetSessionVolume(ReadString(c, argv[0]), (float)v);
                }
            }
            return JSValue(c, JS_UNDEFINED);
        }));

    videoNS.SetProperty("getStatus", runtime.NewFunction("getStatus",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) return JSValue(c, JS_NULL);
            IVideoEngine* engine = GetEngine(c);
            if (!engine) return JSValue(c, JS_NULL);
            VideoSessionStatus st = engine->GetStatus(ReadString(c, argv[0]));
            if (!st.ok) return JSValue(c, JS_NULL);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "time",      JS_NewFloat64(c, st.time));
            JS_SetPropertyStr(c, obj, "duration",  JS_NewFloat64(c, st.duration));
            JS_SetPropertyStr(c, obj, "playing",   JS_NewBool(c, st.playing));
            JS_SetPropertyStr(c, obj, "width",     JS_NewInt32(c, st.width));
            JS_SetPropertyStr(c, obj, "height",    JS_NewInt32(c, st.height));
            JS_SetPropertyStr(c, obj, "textureId", JS_NewString(c, st.textureId.c_str()));
            if (st.composeCount >= 0)
                JS_SetPropertyStr(c, obj, "composeCount", JS_NewFloat64(c, (double)st.composeCount));
            if (st.outputVolume >= 0)
                JS_SetPropertyStr(c, obj, "outputVolume", JS_NewFloat64(c, st.outputVolume));
            JS_SetPropertyStr(c, obj, "clockPending", JS_NewBool(c, st.clockPending));
            if (!st.soundFailure.empty())
                JS_SetPropertyStr(c, obj, "soundFailure", JS_NewStringLen(c, st.soundFailure.data(), st.soundFailure.size()));
            if (!st.frameFailure.empty())
                JS_SetPropertyStr(c, obj, "frameFailure", JS_NewStringLen(c, st.frameFailure.data(), st.frameFailure.size()));
            if (st.reading) JS_SetPropertyStr(c, obj, "reading", JS_NewBool(c, true));
            return JSValue(c, obj);
        }));

    // Editing proxies (Phase 2, #410)

    videoNS.SetProperty("setProxyCacheDir", runtime.NewFunction("setProxyCacheDir",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc >= 1) {
                if (IVideoEngine* engine = GetEngine(c)) engine->SetProxyCacheDir(ReadString(c, argv[0]));
            }
            return JSValue(c, JS_UNDEFINED);
        }));

    // The proxy cache (#1086): video/ProxyCache.h against the engine's folder.
    // The key and the adoption read files, so they run on a thread of their
    // own and answer on the main thread, never inside the call.
    videoNS.SetProperty("proxyKey", runtime.NewFunction("proxyKey",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 3 || !JS_IsFunction(c, argv[2])) return JSValue(c, JS_UNDEFINED);
            std::string source = ReadString(c, argv[0]);
            int32_t height = 540;
            JS_ToInt32(c, &height, argv[1]);
            auto cb = HoldJSCallback(c, JS_DupValue(c, argv[2]), "video.proxyKey callback");
            std::thread([cb, source, height]() {
                std::string key = proxycache::KeyForSource(source, height);
                MainThreadQueue::Post([cb, key]() { AnswerString(*cb, key); });
            }).detach();
            return JSValue(c, JS_UNDEFINED);
        }));

    videoNS.SetProperty("findProxyByKey", runtime.NewFunction("findProxyByKey",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            IVideoEngine* engine = GetEngine(c);
            if (argc < 1 || !engine) return JSValue(c, JS_NewString(c, ""));
            std::string source = argc >= 2 ? ReadString(c, argv[1]) : std::string();
            std::string p = proxycache::Find(engine->ProxyCacheDir(), ReadString(c, argv[0]), source);
            return JSValue(c, JS_NewString(c, p.c_str()));
        }));

    videoNS.SetProperty("proxyRecipe", runtime.NewFunction("proxyRecipe",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            return JSValue(c, JS_NewInt32(c, proxycache::ProxyRecipe()));
        }));

    SetTestOnlyProperty(videoNS, "_setProxyRecipeForTests", runtime.NewFunction("_setProxyRecipeForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            int32_t recipe = 0;
            if (argc >= 1) JS_ToInt32(c, &recipe, argv[0]);
            proxycache::SetProxyRecipeForTests(recipe);
            return JSValue(c, JS_UNDEFINED);
        }));

    videoNS.SetProperty("adoptProxy", runtime.NewFunction("adoptProxy",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 3 || !JS_IsFunction(c, argv[2])) return JSValue(c, JS_UNDEFINED);
            IVideoEngine* engine = GetEngine(c);
            std::string dir = engine ? engine->ProxyCacheDir() : std::string();
            std::string key = ReadString(c, argv[0]);
            std::string from = ReadString(c, argv[1]);
            auto cb = HoldJSCallback(c, JS_DupValue(c, argv[2]), "video.adoptProxy callback");
            std::thread([cb, dir, key, from]() {
                std::string path = proxycache::Adopt(dir, key, from);
                MainThreadQueue::Post([cb, path]() { AnswerString(*cb, path); });
            }).detach();
            return JSValue(c, JS_UNDEFINED);
        }));

    // A video the document holds (the Video node), out to the cache for the
    // engine: ProxyCache.h ExtractEmbedded, on a thread of its own.
    videoNS.SetProperty("extractEmbedded", runtime.NewFunction("extractEmbedded",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 4 || !JS_IsFunction(c, argv[3])) return JSValue(c, JS_UNDEFINED);
            IVideoEngine* engine = GetEngine(c);
            std::string dir = engine ? engine->ProxyCacheDir() : std::string();
            std::string storePath = ReadString(c, argv[0]);
            std::string assetId = ReadString(c, argv[1]);
            std::string hash = ReadString(c, argv[2]);
            auto cb = HoldJSCallback(c, JS_DupValue(c, argv[3]), "video.extractEmbedded callback");
            std::thread([cb, dir, storePath, assetId, hash]() {
                std::string path = proxycache::ExtractEmbedded(dir, storePath, assetId, hash);
                MainThreadQueue::Post([cb, path]() { AnswerString(*cb, path); });
            }).detach();
            return JSValue(c, JS_UNDEFINED);
        }));

    videoNS.SetProperty("trimProxyCache", runtime.NewFunction("trimProxyCache",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            IVideoEngine* engine = GetEngine(c);
            proxycache::TrimResult r;
            if (engine && argc >= 1) {
                double cap = 0;
                JS_ToFloat64(c, &cap, argv[0]);
                std::vector<std::string> keep;
                if (argc >= 2) keep = ReadStringList(c, argv[1]);
                r = proxycache::Trim(engine->ProxyCacheDir(), cap > 0 ? (uint64_t)cap : 0, keep);
            }
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "removedFiles", JS_NewInt32(c, r.removedFiles));
            JS_SetPropertyStr(c, obj, "removedBytes", JS_NewFloat64(c, (double)r.removedBytes));
            JS_SetPropertyStr(c, obj, "keptBytes", JS_NewFloat64(c, (double)r.keptBytes));
            return JSValue(c, obj);
        }));

    // onDone releases BOTH rooted callbacks: the main queue is FIFO, so every
    // onProgress has run before it and none is stranded.
    videoNS.SetProperty("createProxy", runtime.NewFunction("createProxy",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 4 || !JS_IsFunction(c, argv[2]) || !JS_IsFunction(c, argv[3])) {
                return JSValue(c, JS_NewInt64(c, 0));
            }
            IVideoEngine* engine = GetEngine(c);
            if (!engine) return JSValue(c, JS_NewInt64(c, 0));
            std::string path = ReadString(c, argv[0]);
            int32_t height = 540;
            JS_ToInt32(c, &height, argv[1]);
            auto progressCb = HoldJSCallback(c, JS_DupValue(c, argv[2]), "video.createProxy progress");
            auto doneCb = HoldJSCallback(c, JS_DupValue(c, argv[3]), "video.createProxy done");
            // Make proxy transcodes the whole clip: awake until onDone (#941).
            std::shared_ptr<longjob::Hold> hold = longjob::Take(longjob::Kind::Proxy);
            longjob::Tick();
            uint64_t jobId = engine->CreateProxy(path, height,
                [progressCb](double fraction) {
                    JSContext* c = progressCb->Context();
                    if (!c) return;   // the runtime went in a reload (#828)
                    ::JSValue arg = JS_NewFloat64(c, fraction);
                    ::JSValue r = progressCb->Call(1, &arg);
                    JS_FreeValue(c, r);
                    JS_FreeValue(c, arg);
                },
                [progressCb, doneCb, hold](const std::string& proxyPath) {
                    if (JSContext* c = doneCb->Context()) {
                        // The file's name holds its key (#1086): answer it too.
                        const std::string key = proxycache::KeyOfFile(proxyPath);
                        ::JSValue args[2] = { JS_NewString(c, proxyPath.c_str()), JS_NewString(c, key.c_str()) };
                        ::JSValue r = doneCb->Call(2, args);
                        JS_FreeValue(c, r);
                        JS_FreeValue(c, args[0]);
                        JS_FreeValue(c, args[1]);
                    }
                    doneCb->Release();      // one-shot: release both now
                    progressCb->Release();
                    ReleaseLongJob(hold);
                });
            if (jobId == 0) ReleaseLongJob(hold);
            return JSValue(c, JS_NewInt64(c, (int64_t)jobId));
        }));

    videoNS.SetProperty("cancelProxy", runtime.NewFunction("cancelProxy",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc >= 1) {
                if (IVideoEngine* engine = GetEngine(c)) {
                    int64_t id = 0;
                    JS_ToInt64(c, &id, argv[0]);
                    engine->CancelProxy((uint64_t)id);
                }
            }
            return JSValue(c, JS_UNDEFINED);
        }));

    // Composition export (Phase 4, #410)

    // Rooted like createProxy: onDone releases both callbacks.
    videoNS.SetProperty("exportComposition", runtime.NewFunction("exportComposition",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 5 || !JS_IsFunction(c, argv[3]) || !JS_IsFunction(c, argv[4])) {
                return JSValue(c, JS_NewInt64(c, 0));
            }
            IVideoEngine* engine = GetEngine(c);
            if (!engine) return JSValue(c, JS_NewInt64(c, 0));
            std::string descJson = ReadString(c, argv[0]);
            std::string settingsJson = ReadString(c, argv[1]);
            std::string outPath = ReadString(c, argv[2]);
            auto progressCb = HoldJSCallback(c, JS_DupValue(c, argv[3]), "video.exportComposition progress");
            auto doneCb = HoldJSCallback(c, JS_DupValue(c, argv[4]), "video.exportComposition done");
            // The machine stays awake until onDone (#941). The hold rides in
            // the callback, so an engine that drops the job without calling
            // it still lets go.
            std::shared_ptr<longjob::Hold> hold = longjob::Take(longjob::Kind::VideoExport);
            longjob::Tick();
            uint64_t jobId = engine->ExportComposition(descJson, settingsJson, outPath,
                [progressCb](double fraction) {
                    JSContext* c = progressCb->Context();
                    if (!c) return;   // the runtime went in a reload (#828)
                    ::JSValue arg = JS_NewFloat64(c, fraction);
                    ::JSValue r = progressCb->Call(1, &arg);
                    JS_FreeValue(c, r);
                    JS_FreeValue(c, arg);
                },
                [progressCb, doneCb, hold](const std::string& outPath, const std::string& error) {
                    if (JSContext* c = doneCb->Context()) {
                        ::JSValue args[2] = { JS_NewString(c, outPath.c_str()),
                                              JS_NewString(c, error.c_str()) };
                        ::JSValue r = doneCb->Call(2, args);
                        JS_FreeValue(c, r);
                        JS_FreeValue(c, args[0]);
                        JS_FreeValue(c, args[1]);
                    }
                    doneCb->Release();      // one-shot: release both now
                    progressCb->Release();
                    // After onDone, so a job it starts overlaps this one.
                    ReleaseLongJob(hold);
                });
            if (jobId == 0) ReleaseLongJob(hold);
            return JSValue(c, JS_NewInt64(c, (int64_t)jobId));
        }));

    videoNS.SetProperty("cancelExport", runtime.NewFunction("cancelExport",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc >= 1) {
                if (IVideoEngine* engine = GetEngine(c)) {
                    int64_t id = 0;
                    JS_ToInt64(c, &id, argv[0]);
                    engine->CancelExport((uint64_t)id);
                }
            }
            return JSValue(c, JS_UNDEFINED);
        }));

    // Frame-by-frame export (Phase V2, #419)

    videoNS.SetProperty("createFrameExport", runtime.NewFunction("createFrameExport",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 4) return JSValue(c, JS_NewString(c, ""));
            IVideoEngine* engine = GetEngine(c);
            if (!engine) return JSValue(c, JS_NewString(c, ""));
            std::string outPath = ReadString(c, argv[0]);
            int32_t w = 0, h = 0; double fps = 0;
            JS_ToInt32(c, &w, argv[1]);
            JS_ToInt32(c, &h, argv[2]);
            JS_ToFloat64(c, &fps, argv[3]);
            std::string id = engine->CreateFrameExport(outPath, w, h, fps);
            // Awake from here until Finish's onDone or Cancel (#941).
            if (!id.empty()) {
                FrameExportHolds()[id] = longjob::Take(longjob::Kind::FrameExport);
                longjob::Tick();
            }
            return JSValue(c, JS_NewString(c, id.c_str()));
        }));

    videoNS.SetProperty("appendFrameExport", runtime.NewFunction("appendFrameExport",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 2) return JSValue(c, JS_NewBool(c, false));
            IVideoEngine* engine = GetEngine(c);
            if (!engine) return JSValue(c, JS_NewBool(c, false));
            int32_t frames = 1;
            if (argc >= 3 && !JS_IsUndefined(argv[2])) JS_ToInt32(c, &frames, argv[2]);
            if (frames < 1) return JSValue(c, JS_NewBool(c, false));
            bool ok = engine->AppendFrameExport(ReadString(c, argv[0]), ReadString(c, argv[1]), frames);
            return JSValue(c, JS_NewBool(c, ok));
        }));

    videoNS.SetProperty("appendFrameExportSplit", runtime.NewFunction("appendFrameExportSplit",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 3) return JSValue(c, JS_NewBool(c, false));
            IVideoEngine* engine = GetEngine(c);
            if (!engine) return JSValue(c, JS_NewBool(c, false));
            bool ok = engine->AppendFrameExportSplit(ReadString(c, argv[0]), ReadString(c, argv[1]), ReadString(c, argv[2]));
            return JSValue(c, JS_NewBool(c, ok));
        }));

    videoNS.SetProperty("finishFrameExport", runtime.NewFunction("finishFrameExport",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 2 || !JS_IsFunction(c, argv[1])) return JSValue(c, JS_UNDEFINED);
            IVideoEngine* engine = GetEngine(c);
            std::string exportId = ReadString(c, argv[0]);
            ::JSValue doneFn = JS_DupValue(c, argv[1]);
            // The writer drains on a worker after this returns: the hold moves
            // into onDone, which ends the job (#941).
            std::shared_ptr<longjob::Hold> hold = TakeFrameExportHold(exportId);
            if (!engine) {
                ::JSValue arg = JS_NewString(c, "");
                ::JSValue r = SafeJSCall(c, doneFn, JS_UNDEFINED, 1, &arg, "video finishFrameExport callback");
                JS_FreeValue(c, r); JS_FreeValue(c, arg); JS_FreeValue(c, doneFn);
                ReleaseLongJob(hold);
                return JSValue(c, JS_UNDEFINED);
            }
            engine->FinishFrameExport(exportId,
                [doneCb = HoldJSCallback(c, doneFn, "video.finishFrameExport callback"), hold](const std::string& outPath) {
                    if (JSContext* c = doneCb->Context()) {
                        ::JSValue arg = JS_NewString(c, outPath.c_str());
                        ::JSValue r = doneCb->Call(1, &arg);
                        JS_FreeValue(c, r);
                        JS_FreeValue(c, arg);
                    }
                    doneCb->Release();   // one-shot: release it now
                    // After onDone, so a matte Finish it starts overlaps this one.
                    ReleaseLongJob(hold);
                });
            return JSValue(c, JS_UNDEFINED);
        }));

    videoNS.SetProperty("cancelFrameExport", runtime.NewFunction("cancelFrameExport",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc >= 1) {
                const std::string exportId = ReadString(c, argv[0]);
                if (IVideoEngine* engine = GetEngine(c)) engine->CancelFrameExport(exportId);
                ReleaseLongJob(TakeFrameExportHold(exportId));
            }
            return JSValue(c, JS_UNDEFINED);
        }));

    videoNS.SetProperty("frameExportBytes", runtime.NewFunction("frameExportBytes",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            IVideoEngine* engine = argc >= 1 ? GetEngine(c) : nullptr;
            const uint64_t bytes = engine ? engine->FrameExportBytes(ReadString(c, argv[0])) : 0;
            return JSValue(c, JS_NewFloat64(c, static_cast<double>(bytes)));
        }));

    videoNS.SetProperty("frameExportRoom", runtime.NewFunction("frameExportRoom",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            IVideoEngine* engine = argc >= 1 ? GetEngine(c) : nullptr;
            if (!engine) return JSValue(c, JS_NewString(c, "failed"));
            switch (engine->FrameExportRoomFor(ReadString(c, argv[0]))) {
                case IVideoEngine::FrameExportRoom::Room: return JSValue(c, JS_NewString(c, "room"));
                case IVideoEngine::FrameExportRoom::Full: return JSValue(c, JS_NewString(c, "full"));
                case IVideoEngine::FrameExportRoom::Failed: break;
            }
            return JSValue(c, JS_NewString(c, "failed"));
        }));

    SetTestOnlyProperty(videoNS, "_lowerDescriptorForTests", runtime.NewFunction("_lowerDescriptorForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            IVideoEngine* engine = GetEngine(c);
            if (!engine || argc < 1) return JSValue(c, JS_NULL);
            const bool useProxies = argc >= 2 && JS_ToBool(c, argv[1]) > 0;
            LoweredComposition comp;
            if (!Hooks(engine).LowerDescriptorForTests(ReadString(c, argv[0]), useProxies, comp)) return JSValue(c, JS_NULL);
            return JSValue(c, LoweredToJS(c, comp));
        }));

    SetTestOnlyProperty(videoNS, "_lowerDescriptorCoreForTests", runtime.NewFunction("_lowerDescriptorCoreForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) return JSValue(c, JS_NULL);
            const bool useProxies = argc >= 2 && JS_ToBool(c, argv[1]) > 0;
            Descriptor desc;
            LoweredComposition comp;
            if (ReadDescriptor(ReadString(c, argv[0]), desc, comp.error)) {
                comp = LowerDescriptor(desc, useProxies, [](const std::string& p) { return GetFileSystem().Exists(p); });
            }
            return JSValue(c, LoweredToJS(c, comp));
        }));

    SetTestOnlyProperty(videoNS, "_failFrameExportForTests", runtime.NewFunction("_failFrameExportForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) return JSValue(c, JS_NewBool(c, false));
            IVideoEngine* engine = GetEngine(c);
            bool ok = engine && Hooks(engine).FailFrameExportForTests(ReadString(c, argv[0]));
            return JSValue(c, JS_NewBool(c, ok));
        }));

    SetTestOnlyProperty(videoNS, "_failDurationScansForTests", runtime.NewFunction("_failDurationScansForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            IVideoEngine* engine = GetEngine(c);
            int32_t n = 0;
            if (argc >= 1) JS_ToInt32(c, &n, argv[0]);
            return JSValue(c, JS_NewBool(c, engine && Hooks(engine).FailDurationScansForTests(n)));
        }));

    SetTestOnlyProperty(videoNS, "_stallFrameExportWritersForTests", runtime.NewFunction("_stallFrameExportWritersForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            IVideoEngine* engine = GetEngine(c);
            int32_t delayMs = 0;
            if (argc >= 1) JS_ToInt32(c, &delayMs, argv[0]);
            return JSValue(c, JS_NewBool(c, engine && Hooks(engine).StallFrameExportWritersForTests(delayMs)));
        }));

    // #1091: frame reads slow or stuck the way a stalled decoder is, the
    // bound they answer within, and the reads that gave up at it.
    SetTestOnlyProperty(videoNS, "_stallFrameReadsForTests", runtime.NewFunction("_stallFrameReadsForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            int32_t ms = 0;
            if (argc >= 1) JS_ToInt32(c, &ms, argv[0]);
            frameread::SetStallForTests(ms);
            return JSValue(c, JS_NewBool(c, GetEngine(c) != nullptr));
        }));
    SetTestOnlyProperty(videoNS, "_failFrameReadsForTests", runtime.NewFunction("_failFrameReadsForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            IVideoEngine* engine = GetEngine(c);
            int32_t afterFrames = -1;
            if (argc >= 1) JS_ToInt32(c, &afterFrames, argv[0]);
            return JSValue(c, JS_NewBool(c, engine && Hooks(engine).FailFrameReadsForTests(afterFrames)));
        }));
    SetTestOnlyProperty(videoNS, "_setFrameReadLimitForTests", runtime.NewFunction("_setFrameReadLimitForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            int32_t ms = 0;
            if (argc >= 1) JS_ToInt32(c, &ms, argv[0]);
            frameread::SetLimitForTests(ms);
            return JSValue(c, JS_UNDEFINED);
        }));
    SetTestOnlyProperty(videoNS, "_frameReadsTimedOutForTests", runtime.NewFunction("_frameReadsTimedOutForTests",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            return JSValue(c, JS_NewFloat64(c, (double)frameread::TimedOutCount()));
        }));

    // #1094: a playing session's audio reads slow or stuck the way a stalled
    // decoder is, the bound they answer within, and the reads that gave up.
    SetTestOnlyProperty(videoNS, "_stallAudioReadsForTests", runtime.NewFunction("_stallAudioReadsForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            int32_t ms = 0;
            if (argc >= 1) JS_ToInt32(c, &ms, argv[0]);
            audioread::SetStallForTests(ms);
            return JSValue(c, JS_NewBool(c, GetEngine(c) != nullptr));
        }));
    SetTestOnlyProperty(videoNS, "_setAudioReadLimitForTests", runtime.NewFunction("_setAudioReadLimitForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            int32_t ms = 0;
            if (argc >= 1) JS_ToInt32(c, &ms, argv[0]);
            audioread::SetLimitForTests(ms);
            return JSValue(c, JS_UNDEFINED);
        }));
    SetTestOnlyProperty(videoNS, "_audioReadsStalledForTests", runtime.NewFunction("_audioReadsStalledForTests",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            return JSValue(c, JS_NewInt32(c, audioread::StalledNowForTests()));
        }));
    SetTestOnlyProperty(videoNS, "_audioReadsTimedOutForTests", runtime.NewFunction("_audioReadsTimedOutForTests",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            return JSValue(c, JS_NewFloat64(c, (double)audioread::TimedOutCount()));
        }));

    SetTestOnlyProperty(videoNS, "_frameReaderDecodeCountsForTests", runtime.NewFunction("_frameReaderDecodeCountsForTests",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            ::JSValue o = JS_NewObject(c);
            JS_SetPropertyStr(c, o, "framesDecoded", JS_NewFloat64(c, (double)frameread::FramesDecodedCount()));
            JS_SetPropertyStr(c, o, "stallsEnded", JS_NewFloat64(c, (double)frameread::StallsEndedCount()));
            return JSValue(c, o);
        }));

    SetTestOnlyProperty(videoNS, "_stallSessionOpenForTests", runtime.NewFunction("_stallSessionOpenForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            IVideoEngine* engine = GetEngine(c);
            int32_t ms = 0;
            if (argc >= 1) JS_ToInt32(c, &ms, argv[0]);
            return JSValue(c, JS_NewBool(c, engine && Hooks(engine).StallSessionOpenForTests(ms)));
        }));

    SetTestOnlyProperty(videoNS, "_failSessionReadsForTests", runtime.NewFunction("_failSessionReadsForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            IVideoEngine* engine = GetEngine(c);
            int32_t n = 0;
            if (argc >= 1) JS_ToInt32(c, &n, argv[0]);
            return JSValue(c, JS_NewBool(c, engine && Hooks(engine).FailSessionReadsForTests(n)));
        }));

    SetTestOnlyProperty(videoNS, "_liveAudioFeedsForTests", runtime.NewFunction("_liveAudioFeedsForTests",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            IVideoEngine* engine = GetEngine(c);
            return JSValue(c, JS_NewInt32(c, engine ? Hooks(engine).LiveAudioFeedsForTests() : -1));
        }));

    SetTestOnlyProperty(videoNS, "_setFrameExportStallLimitForTests", runtime.NewFunction("_setFrameExportStallLimitForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            IVideoEngine* engine = GetEngine(c);
            int32_t ms = 0;
            if (argc >= 1) JS_ToInt32(c, &ms, argv[0]);
            return JSValue(c, JS_NewBool(c, engine && Hooks(engine).SetFrameExportStallLimitForTests(ms)));
        }));

    SetTestOnlyProperty(videoNS, "_recreateEngineForTests", runtime.NewFunction("_recreateEngineForTests",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            App* app = GetApp(c);
            // The old engine's open frame exports go with it, and their holds too.
            FrameExportHolds().clear();
            longjob::Tick();
            return JSValue(c, JS_NewBool(c, app && app->RecreateVideoEngineForTests()));
        }));

    SetTestOnlyProperty(videoNS, "_postSystemSleepForTests", runtime.NewFunction("_postSystemSleepForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            App* app = GetApp(c);
            const bool sleep = argc > 0 && JS_ToBool(c, argv[0]);
            return JSValue(c, JS_NewBool(c, app && app->PostSystemSleepForTests(sleep)));
        }));

    SetTestOnlyProperty(videoNS, "_teardownStatsForTests", runtime.NewFunction("_teardownStatsForTests",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            IVideoEngine* engine = GetEngine(c);
            if (!engine) return JSValue(c, JS_NULL);
            const IVideoEngineTestHooks::TeardownStatsForTests s = Hooks(engine).GetTeardownStatsForTests();
            if (!s.supported) return JSValue(c, JS_NULL);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "teardowns", JS_NewInt32(c, s.teardowns));
            JS_SetPropertyStr(c, obj, "lastInFlightAtStart", JS_NewInt32(c, s.lastInFlightAtStart));
            JS_SetPropertyStr(c, obj, "shutdownsWhileBusy", JS_NewInt32(c, s.shutdownsWhileBusy));
            JS_SetPropertyStr(c, obj, "shutdownsSkipped", JS_NewInt32(c, s.shutdownsSkipped));
            JS_SetPropertyStr(c, obj, "lastWaitMs", JS_NewFloat64(c, s.lastWaitMs));
            JS_SetPropertyStr(c, obj, "sessionsLeft", JS_NewInt32(c, s.sessionsLeft));
            return JSValue(c, obj);
        }));

    SetTestOnlyProperty(videoNS, "_holdOutputMixAtFadeForTests", runtime.NewFunction("_holdOutputMixAtFadeForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            IVideoEngine* engine = GetEngine(c);
            if (!engine || argc < 1) return JSValue(c, JS_FALSE);
            double frames = -1;
            JS_ToFloat64(c, &frames, argv[0]);
            return JSValue(c, JS_NewBool(c, Hooks(engine).HoldOutputMixAtFadeForTests((int)frames)));
        }));
    SetTestOnlyProperty(videoNS, "_lastOutputFadeForTests", runtime.NewFunction("_lastOutputFadeForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            IVideoEngine* engine = GetEngine(c);
            if (!engine || argc < 1) return JSValue(c, JS_NULL);
            const IVideoEngineTestHooks::OutputFadeForTests f = Hooks(engine).GetLastOutputFadeForTests(ReadString(c, argv[0]));
            if (!f.supported) return JSValue(c, JS_NULL);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "frames", JS_NewInt32(c, f.frames));
            JS_SetPropertyStr(c, obj, "fadeFrames", JS_NewInt32(c, f.fadeFrames));
            JS_SetPropertyStr(c, obj, "rate", JS_NewInt32(c, f.rate));
            JS_SetPropertyStr(c, obj, "mixedAtFade", JS_NewInt32(c, f.mixedAtFade));
            JS_SetPropertyStr(c, obj, "queuedMs", JS_NewInt32(c, f.queuedMs));
            JS_SetPropertyStr(c, obj, "seq", JS_NewInt32(c, f.seq));
            ::JSValue samples = JS_NewArray(c);
            for (size_t i = 0; i < f.samples.size(); i++) {
                JS_SetPropertyUint32(c, samples, (uint32_t)i, JS_NewFloat64(c, f.samples[i]));
            }
            JS_SetPropertyStr(c, obj, "samples", samples);
            return JSValue(c, obj);
        }));
    SetTestOnlyProperty(videoNS, "_clockDiagForTests", runtime.NewFunction("_clockDiagForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            IVideoEngine* engine = GetEngine(c);
            if (!engine || argc < 1) return JSValue(c, JS_NULL);
            IVideoEngineTestHooks::ClockDiagForTests diag;
            if (!Hooks(engine).GetClockDiagForTests(ReadString(c, argv[0]), diag)) return JSValue(c, JS_NULL);
            ::JSValue obj = JS_NewObject(c);
            for (const auto& [name, value] : diag) JS_SetPropertyStr(c, obj, name.c_str(), JS_NewFloat64(c, value));
            return JSValue(c, obj);
        }));
    SetTestOnlyProperty(videoNS, "_laneCostForTests", runtime.NewFunction("_laneCostForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            IVideoEngine* engine = GetEngine(c);
            if (!engine || argc < 1) return JSValue(c, JS_NULL);
            const bool reset = argc >= 2 && JS_ToBool(c, argv[1]) == 1;
            IVideoEngineTestHooks::ComposeCostForTests cost;
            if (!Hooks(engine).GetLaneCostForTests(ReadString(c, argv[0]), reset, cost)) return JSValue(c, JS_NULL);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "composites", JS_NewFloat64(c, (double)cost.composites));
            JS_SetPropertyStr(c, obj, "gpuComposites", JS_NewFloat64(c, (double)cost.gpuComposites));
            JS_SetPropertyStr(c, obj, "composeMs", JS_NewFloat64(c, cost.composeMs));
            JS_SetPropertyStr(c, obj, "liveCpuHops", JS_NewFloat64(c, (double)cost.liveCpuHops));
            JS_SetPropertyStr(c, obj, "shows", JS_NewFloat64(c, (double)cost.shows));
            JS_SetPropertyStr(c, obj, "cpuShows", JS_NewFloat64(c, (double)cost.cpuShows));
            JS_SetPropertyStr(c, obj, "showMs", JS_NewFloat64(c, cost.showMs));
            JS_SetPropertyStr(c, obj, "hotFrames", JS_NewFloat64(c, (double)cost.hotFrames));
            JS_SetPropertyStr(c, obj, "gpuWaits", JS_NewFloat64(c, (double)cost.gpuWaits));
            ::JSValue lanes = JS_NewArray(c);
            for (size_t i = 0; i < cost.lanes.size(); i++) {
                const auto& l = cost.lanes[i];
                ::JSValue lane = JS_NewObject(c);
                JS_SetPropertyStr(c, lane, "track", JS_NewInt32(c, l.track));
                JS_SetPropertyStr(c, lane, "reads", JS_NewFloat64(c, (double)l.reads));
                JS_SetPropertyStr(c, lane, "copies", JS_NewFloat64(c, (double)l.copies));
                JS_SetPropertyStr(c, lane, "readMs", JS_NewFloat64(c, l.readMs));
                JS_SetPropertyStr(c, lane, "blitMs", JS_NewFloat64(c, l.blitMs));
                JS_SetPropertyUint32(c, lanes, (uint32_t)i, lane);
            }
            JS_SetPropertyStr(c, obj, "lanes", lanes);
            return JSValue(c, obj);
        }));
    SetTestOnlyProperty(videoNS, "_outputStatsForTests", runtime.NewFunction("_outputStatsForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            IVideoEngine* engine = GetEngine(c);
            if (!engine || argc < 1) return JSValue(c, JS_NULL);
            const bool reset = argc >= 2 && JS_ToBool(c, argv[1]) == 1;
            const IVideoEngineTestHooks::OutputStatsForTests s = Hooks(engine).GetOutputStatsForTests(ReadString(c, argv[0]), reset);
            if (!s.supported) return JSValue(c, JS_NULL);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "wakes", JS_NewFloat64(c, (double)s.wakes));
            JS_SetPropertyStr(c, obj, "dryWakes", JS_NewFloat64(c, (double)s.dryWakes));
            JS_SetPropertyStr(c, obj, "lateWakes", JS_NewFloat64(c, (double)s.lateWakes));
            JS_SetPropertyStr(c, obj, "shortWrites", JS_NewFloat64(c, (double)s.shortWrites));
            JS_SetPropertyStr(c, obj, "maxGapMs", JS_NewFloat64(c, s.maxGapUs / 1000.0));
            JS_SetPropertyStr(c, obj, "minQueuedMs", JS_NewFloat64(c, s.minQueuedUs < 0 ? -1.0 : s.minQueuedUs / 1000.0));
            JS_SetPropertyStr(c, obj, "periodMs", JS_NewFloat64(c, s.periodUs / 1000.0));
            JS_SetPropertyStr(c, obj, "mixChunkMaxMs", JS_NewFloat64(c, s.mixChunkMaxUs / 1000.0));
            JS_SetPropertyStr(c, obj, "mixChunksSlow", JS_NewFloat64(c, (double)s.mixChunksSlow));
            JS_SetPropertyStr(c, obj, "mmcssOutput", JS_NewBool(c, s.mmcssOutput));
            JS_SetPropertyStr(c, obj, "mmcssMix", JS_NewBool(c, s.mmcssMix));
            JS_SetPropertyStr(c, obj, "mmcssMediaQueues", JS_NewBool(c, s.mmcssMediaQueues));
            return JSValue(c, obj);
        }));
    SetTestOnlyProperty(videoNS, "_clipDecodeSeeksForTests", runtime.NewFunction("_clipDecodeSeeksForTests",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            IVideoEngine* engine = GetEngine(c);
            return JSValue(c, JS_NewFloat64(c, engine ? (double)Hooks(engine).ClipDecodeSeeksForTests() : -1.0));
        }));
    SetTestOnlyProperty(videoNS, "_clipReaderOpensForTests", runtime.NewFunction("_clipReaderOpensForTests",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            IVideoEngine* engine = GetEngine(c);
            return JSValue(c, JS_NewFloat64(c, engine ? (double)Hooks(engine).ClipReaderOpensForTests() : -1.0));
        }));
    SetTestOnlyProperty(videoNS, "_setExportMemoryInputForTests", runtime.NewFunction("_setExportMemoryInputForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (IVideoEngine* engine = GetEngine(c)) Hooks(engine).SetExportMemoryInputForTests(argc >= 1 && JS_ToBool(c, argv[0]) == 1);
            return JSValue(c, JS_UNDEFINED);
        }));
    SetTestOnlyProperty(videoNS, "_exportSurfaceFramesForTests", runtime.NewFunction("_exportSurfaceFramesForTests",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            IVideoEngine* engine = GetEngine(c);
            return JSValue(c, JS_NewFloat64(c, engine ? (double)Hooks(engine).ExportSurfaceFramesForTests() : -1.0));
        }));
    SetTestOnlyProperty(videoNS, "_exportGpuFramesForTests", runtime.NewFunction("_exportGpuFramesForTests",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            IVideoEngine* engine = GetEngine(c);
            return JSValue(c, JS_NewFloat64(c, engine ? (double)Hooks(engine).ExportGpuFramesForTests() : -1.0));
        }));
    SetTestOnlyProperty(videoNS, "_joinHeadStatsForTests", runtime.NewFunction("_joinHeadStatsForTests",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            IVideoEngine* engine = GetEngine(c);
            if (!engine) return JSValue(c, JS_NULL);
            const IVideoEngineTestHooks::JoinHeadStatsForTests s = Hooks(engine).GetJoinHeadStatsForTests();
            if (!s.supported) return JSValue(c, JS_NULL);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "loadsAtOpen", JS_NewFloat64(c, (double)s.loadsAtOpen));
            JS_SetPropertyStr(c, obj, "loadsInMix", JS_NewFloat64(c, (double)s.loadsInMix));
            JS_SetPropertyStr(c, obj, "preloadLastMs", JS_NewFloat64(c, s.preloadLastUs < 0 ? -1.0 : s.preloadLastUs / 1000.0));
            JS_SetPropertyStr(c, obj, "preloadMaxMs", JS_NewFloat64(c, s.preloadMaxUs < 0 ? -1.0 : s.preloadMaxUs / 1000.0));
            JS_SetPropertyStr(c, obj, "wrapChunkMaxMs", JS_NewFloat64(c, s.wrapChunkMaxUs < 0 ? -1.0 : s.wrapChunkMaxUs / 1000.0));
            JS_SetPropertyStr(c, obj, "clipTailSeeks", JS_NewFloat64(c, (double)s.clipTailSeeks));
            return JSValue(c, obj);
        }));
    SetTestOnlyProperty(videoNS, "_proxyJobsForTests", runtime.NewFunction("_proxyJobsForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const auto s = Hooks(GetEngine(c)).GetProxyJobsForTests(argc > 0 && JS_ToBool(c, argv[0]));
            if (!s.supported) return JSValue(c, JS_NULL);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "working", JS_NewInt32(c, s.working));
            JS_SetPropertyStr(c, obj, "peak", JS_NewInt32(c, s.peak));
            JS_SetPropertyStr(c, obj, "waiting", JS_NewInt32(c, s.waiting));
            return JSValue(c, obj);
        }));
    // The rule of video/EditListStamps.h on a given stamp.
    SetTestOnlyProperty(videoNS, "_editListStampOffsetForTests", runtime.NewFunction("_editListStampOffsetForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            double v[4] = {};
            for (int i = 0; i < 4 && i < argc; i++) JS_ToFloat64(c, &v[i], argv[i]);
            const std::optional<double> off = editlist::StampOffsetSec(v[0], { v[1], v[2], v[3] });
            return JSValue(c, off ? JS_NewFloat64(c, *off) : JS_NULL);
        }));
    SetTestOnlyProperty(videoNS, "_clipSoundForTests", runtime.NewFunction("_clipSoundForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            IVideoEngine* engine = GetEngine(c);
            if (!engine || argc < 4) return JSValue(c, JS_NULL);
            double rate = 0, fromSec = 0, frames = 0;
            JS_ToFloat64(c, &rate, argv[1]);
            JS_ToFloat64(c, &fromSec, argv[2]);
            JS_ToFloat64(c, &frames, argv[3]);
            const bool reference = argc >= 5 && JS_ToBool(c, argv[4]) > 0;
            const std::vector<float> s = Hooks(engine).ClipSoundForTests(ReadString(c, argv[0]), (int)rate, fromSec, (int)frames, reference);
            if (s.empty()) return JSValue(c, JS_NULL);
            ::JSValue arr = JS_NewArray(c);
            for (size_t i = 0; i < s.size(); i++) JS_SetPropertyUint32(c, arr, (uint32_t)i, JS_NewFloat64(c, s[i]));
            return JSValue(c, arr);
        }));
    SetTestOnlyProperty(videoNS, "_mixSoundForTests", runtime.NewFunction("_mixSoundForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            IVideoEngine* engine = GetEngine(c);
            if (!engine || argc < 6) return JSValue(c, JS_NULL);
            double rate = 0, clipSec = 0, fromSec = 0, frames = 0;
            JS_ToFloat64(c, &rate, argv[1]);
            JS_ToFloat64(c, &clipSec, argv[2]);
            JS_ToFloat64(c, &fromSec, argv[3]);
            JS_ToFloat64(c, &frames, argv[4]);
            const bool loop = JS_ToBool(c, argv[5]) > 0;
            const std::vector<float> s = Hooks(engine).MixSoundForTests(ReadString(c, argv[0]), (int)rate, clipSec, fromSec, (int)frames, loop);
            if (s.empty()) return JSValue(c, JS_NULL);
            ::JSValue arr = JS_NewArray(c);
            for (size_t i = 0; i < s.size(); i++) JS_SetPropertyUint32(c, arr, (uint32_t)i, JS_NewFloat64(c, s[i]));
            return JSValue(c, arr);
        }));

    magerieNS.SetProperty("video", std::move(videoNS));
}

} // namespace magerie
