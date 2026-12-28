// The frame loop's test hooks (test-only, magerie-testing.d.ts): the vsync
// source and the display's sleep, posts through the OS's main queue and
// MainThreadQueue, the frame-latency slot and its held wait (#824), the
// paused driver, stalls, and the loop's counts. RegisterTestInjectionAPIs
// calls it.

#include "scripting/bindings/ElementBindingsInternal.h"
#include "scripting/bindings/TestOnlyBindings.h"
#include "runtime/MainLoop.h"
#include "runtime/TestConfig.h"
#include "async/MainThreadQueue.h"
#include "renderer/IRenderer.h"
#include "runtime/PenLatencyStats.h"
#include <chrono>
#include <thread>

extern magerie::TestConfig g_testConfig;

namespace magerie {
namespace internal {

void RegisterFrameLoopTestAPIs(JSRuntime& runtime, JSValue& magerie) {
    SetTestOnlyProperty(magerie, "_frameVsyncStatsForTests", runtime.NewFunction("_frameVsyncStatsForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            const mainloop::VsyncStats st = mainloop::VsyncStatsForTests();
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "delivered", JS_NewFloat64(c, (double)st.delivered));
            JS_SetPropertyStr(c, obj, "binds", JS_NewFloat64(c, (double)st.binds));
            JS_SetPropertyStr(c, obj, "starts", JS_NewFloat64(c, (double)st.starts));
            JS_SetPropertyStr(c, obj, "watchdog", JS_NewFloat64(c, (double)st.watchdogRebuilds));
            JS_SetPropertyStr(c, obj, "sinceMs", JS_NewFloat64(c, st.sinceMs));
            return JSValue(c, obj);
        }));
    SetTestOnlyProperty(magerie, "_breakVsyncSourceForTests", runtime.NewFunction("_breakVsyncSourceForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            return JSValue(c, JS_NewBool(c, mainloop::BreakVsyncSourceForTests()));
        }));
    SetTestOnlyProperty(magerie, "_simulateDisplaySleepForTests", runtime.NewFunction("_simulateDisplaySleepForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            return JSValue(c, JS_NewBool(c, mainloop::SimulateDisplaySleepForTests()));
        }));
    SetTestOnlyProperty(magerie, "_simulateDisplayWakeForTests", runtime.NewFunction("_simulateDisplayWakeForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            return JSValue(c, JS_NewBool(c, mainloop::SimulateDisplayWakeForTests()));
        }));
    SetTestOnlyProperty(magerie, "_vsyncWatchdogForTests", runtime.NewFunction("_vsyncWatchdogForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            mainloop::SetVsyncWatchdogEnabledForTests(argc > 0 && JS_ToBool(c, argv[0]));
            return JSValue(c, JS_UNDEFINED);
        }));
    SetTestOnlyProperty(magerie, "_displayAsleepForTests", runtime.NewFunction("_displayAsleepForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            const int a = mainloop::DisplayAsleepForTests();
            return JSValue(c, a < 0 ? JS_NULL : JS_NewBool(c, a == 1));
        }));
    SetTestOnlyProperty(magerie, "_simulateScreenChangeForTests", runtime.NewFunction("_simulateScreenChangeForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            return JSValue(c, JS_NewBool(c, mainloop::SimulateScreenChangeForTests()));
        }));

    SetTestOnlyProperty(magerie, "_postToOSMainQueueForTests", runtime.NewFunction("_postToOSMainQueueForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1 || !JS_IsFunction(c, argv[0])) return JSValue(c, JS_FALSE);
            ::JSValue cb = JS_DupValue(c, argv[0]);
            const bool posted = mainloop::PostToOSMainQueueForTests([c, cb] {
                ::JSValue r = SafeJSCall(c, cb, JS_UNDEFINED, 0, nullptr, "_postToOSMainQueueForTests callback");
                JS_FreeValue(c, r);
                JS_FreeValue(c, cb);
            });
            if (!posted) JS_FreeValue(c, cb);
            return JSValue(c, JS_NewBool(c, posted));
        }));
    SetTestOnlyProperty(magerie, "_frameSlotStatsForTests", runtime.NewFunction("_frameSlotStatsForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            const IRenderer::FrameSlotStats st = app ? app->GetRenderer().GetFrameSlotStats() : IRenderer::FrameSlotStats{};
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "waits", JS_NewFloat64(c, (double)st.waits));
            JS_SetPropertyStr(c, obj, "unpairedWaits", JS_NewFloat64(c, (double)st.unpairedWaits));
            JS_SetPropertyStr(c, obj, "presents", JS_NewFloat64(c, (double)st.presents));
            return JSValue(c, obj);
        }));
    SetTestOnlyProperty(magerie, "_postToMainThreadQueueForTests", runtime.NewFunction("_postToMainThreadQueueForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1 || !JS_IsFunction(c, argv[0])) return JSValue(c, JS_FALSE);
            int32_t delayMs = 0;
            if (argc > 1) JS_ToInt32(c, &delayMs, argv[1]);
            ::JSValue cb = JS_DupValue(c, argv[0]);
            std::thread([c, cb, delayMs] {
                if (delayMs > 0) std::this_thread::sleep_for(std::chrono::milliseconds(delayMs));
                MainThreadQueue::Post([c, cb] {
                    ::JSValue r = SafeJSCall(c, cb, JS_UNDEFINED, 0, nullptr, "_postToMainThreadQueueForTests callback");
                    JS_FreeValue(c, r);
                    JS_FreeValue(c, cb);
                });
            }).detach();
            return JSValue(c, JS_TRUE);
        }));

    SetTestOnlyProperty(magerie, "_pointerCapturedForTests", runtime.NewFunction("_pointerCapturedForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            return JSValue(c, JS_NewBool(c, app && app->IsPointerCaptured()));
        }));

    SetTestOnlyProperty(magerie, "_frameDriverPausedForTests", runtime.NewFunction("_frameDriverPausedForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            const bool on = argc > 0 && JS_ToBool(c, argv[0]);
            // A test run keeps it on throughout (GCD main-queue probe).
            mainloop::EnableStallDetector(on || g_testConfig.testMode);
            mainloop::SetForcePausedForTests(on);
            return JSValue(c, JS_UNDEFINED);
        }));
    SetTestOnlyProperty(magerie, "_frameVsyncSuppressedForTests", runtime.NewFunction("_frameVsyncSuppressedForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            mainloop::SetSuppressVsyncForTests(argc > 0 && JS_ToBool(c, argv[0]));
            return JSValue(c, JS_UNDEFINED);
        }));
    SetTestOnlyProperty(magerie, "_holdFrameLatencyWaitForTests", runtime.NewFunction("_holdFrameLatencyWaitForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            int32_t ms = 0;
            if (argc > 0) JS_ToInt32(c, &ms, argv[0]);
            mainloop::HoldFrameLatencyWaitForTests(ms);
            return JSValue(c, JS_UNDEFINED);
        }));
    SetTestOnlyProperty(magerie, "_frameLatencyHeldStepsForTests", runtime.NewFunction("_frameLatencyHeldStepsForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            return JSValue(c, JS_NewFloat64(c, static_cast<double>(mainloop::FrameLatencyHeldStepsForTests())));
        }));
    SetTestOnlyProperty(magerie, "_frameStallsForTests", runtime.NewFunction("_frameStallsForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            const mainloop::StallReport r = mainloop::Stalls();
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "count", JS_NewInt32(c, r.count));
            JS_SetPropertyStr(c, obj, "lastName", r.lastName ? JS_NewString(c, r.lastName) : JS_NULL);
            JS_SetPropertyStr(c, obj, "lastMs", JS_NewInt32(c, r.lastMs));
            return JSValue(c, obj);
        }));
    SetTestOnlyProperty(magerie, "_runPendingJobsForTests", runtime.NewFunction("_runPendingJobsForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (app && app->GetJSRuntime()) app->GetJSRuntime()->ExecutePendingJobs();
            return JSValue(c, JS_UNDEFINED);
        }));
    SetTestOnlyProperty(magerie, "_frameLoopCountsForTests", runtime.NewFunction("_frameLoopCountsForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "updates", JS_NewFloat64(c, app ? (double)app->GetUpdateCount() : 0));
            JS_SetPropertyStr(c, obj, "services", JS_NewFloat64(c, app ? (double)app->GetServiceCount() : 0));
            JS_SetPropertyStr(c, obj, "renders", JS_NewFloat64(c, app ? (double)app->GetRenderCount() : 0));
            JS_SetPropertyStr(c, obj, "windowEvents", JS_NewFloat64(c, app ? (double)app->GetWindowEvents() : 0));
            return JSValue(c, obj);
        }));
    SetTestOnlyProperty(magerie, "_frameWantsReasonForTests", runtime.NewFunction("_frameWantsReasonForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            const char* why = app ? app->WantsFrameReason() : nullptr;
            return JSValue(c, why ? JS_NewString(c, why) : JS_NULL);
        }));
    // The pen-to-screen line (MAGERIE_PEN_LATENCY) of the frames given, each
    // [hasMove, arrival, oldest, os, build, commit, gpuEnd, shown] in seconds,
    // so its fields and its split are pinned without a frame on screen.
    SetTestOnlyProperty(magerie, "_penLatencyLineForTests", runtime.NewFunction("_penLatencyLineForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            penlat::Span span;
            uint32_t n = 0;
            if (argc > 0) {
                ::JSValue len = JS_GetPropertyStr(c, argv[0], "length");
                JS_ToUint32(c, &n, len);
                JS_FreeValue(c, len);
            }
            for (uint32_t i = 0; i < n; i++) {
                ::JSValue row = JS_GetPropertyUint32(c, argv[0], i);
                double v[8] = {};
                for (uint32_t k = 0; k < 8; k++) {
                    ::JSValue x = JS_GetPropertyUint32(c, row, k);
                    JS_ToFloat64(c, &v[k], x);
                    JS_FreeValue(c, x);
                }
                JS_FreeValue(c, row);
                penlat::FrameTimes f;
                f.hasMove = v[0] != 0;
                f.arrival = v[1]; f.oldest = v[2]; f.os = v[3]; f.build = v[4];
                f.commit = v[5]; f.gpuEnd = v[6]; f.shown = v[7];
                span.Add(f);
            }
            double refreshSec = 1.0 / 120.0;
            if (argc > 1) JS_ToFloat64(c, &refreshSec, argv[1]);
            return JSValue(c, JS_NewString(c, span.Line("[pen-lat] test", refreshSec).c_str()));
        }));
}

} // namespace internal
} // namespace magerie
