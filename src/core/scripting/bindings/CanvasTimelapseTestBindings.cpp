// magerie.canvas timelapse capture test hooks (#766, #1141): the recorder's
// and the readback staging pool's counters, and the process-wide switches the
// twins compare against. Split out of CanvasBindings.cpp by feature (size cap).
#include "scripting/bindings/CanvasBindings.h"
#include "scripting/bindings/BindingServices.h"
#include "canvas/CanvasRecorder.h"
#include "canvas/CanvasRegistry.h"
#include "renderer/ReadbackStagingPool.h"
#include <cstdint>

namespace magerie {

static CanvasRegistry* GetRegistry(JSContext* ctx) {
    const BindingServices* svc = JSRuntime::Services(ctx);
    return svc ? svc->canvases : nullptr;
}

void CanvasBindings::RegisterTimelapseTestHooks(JSRuntime& runtime, JSValue& canvasNS) {
    canvasNS.SetProperty("timelapseCaptureStats", runtime.NewFunction("timelapseCaptureStats",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            const CanvasRecorder::CaptureStats s = CanvasRecorder::StatsForTests();
            auto* reg = GetRegistry(c);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "syncReadbacks", JS_NewFloat64(c, static_cast<double>(s.syncReadbacks)));
            JS_SetPropertyStr(c, obj, "asyncReadbacks", JS_NewFloat64(c, static_cast<double>(s.asyncReadbacks)));
            JS_SetPropertyStr(c, obj, "failedReadbacks", JS_NewFloat64(c, static_cast<double>(s.failedReadbacks)));
            JS_SetPropertyStr(c, obj, "waitedReadbacks", JS_NewFloat64(c, static_cast<double>(s.waitedReadbacks)));
            JS_SetPropertyStr(c, obj, "ceilingWaits", JS_NewFloat64(c, static_cast<double>(s.ceilingWaits)));
            JS_SetPropertyStr(c, obj, "ceilingSheds", JS_NewFloat64(c, static_cast<double>(s.ceilingSheds)));
            JS_SetPropertyStr(c, obj, "peakCaptureBytes", JS_NewFloat64(c, static_cast<double>(s.peakCaptureBytes)));
            JS_SetPropertyStr(c, obj, "inlineEncodes", JS_NewFloat64(c, static_cast<double>(s.inlineEncodes)));
            JS_SetPropertyStr(c, obj, "mainTileHashes", JS_NewFloat64(c, static_cast<double>(s.mainTileHashes)));
            JS_SetPropertyStr(c, obj, "refusedTileSeeds", JS_NewFloat64(c, static_cast<double>(s.refusedTileSeeds)));
            JS_SetPropertyStr(c, obj, "tileCopies", JS_NewFloat64(c, static_cast<double>(s.tileCopies)));
            JS_SetPropertyStr(c, obj, "tileCopyBytes", JS_NewFloat64(c, static_cast<double>(s.tileCopyBytes)));
            JS_SetPropertyStr(c, obj, "mainMirrorWrites", JS_NewFloat64(c, static_cast<double>(s.mainMirrorWrites)));
            JS_SetPropertyStr(c, obj, "mainMirrorBytes", JS_NewFloat64(c, static_cast<double>(s.mainMirrorBytes)));
            JS_SetPropertyStr(c, obj, "captureCeiling", JS_NewFloat64(c, static_cast<double>(CanvasRecorder::CaptureCeiling())));
            const ReadbackStagingStats staging = ReadbackStagingStatsForTests();
            JS_SetPropertyStr(c, obj, "stagingCreated", JS_NewFloat64(c, static_cast<double>(staging.created)));
            JS_SetPropertyStr(c, obj, "stagingReused", JS_NewFloat64(c, static_cast<double>(staging.reused)));
            JS_SetPropertyStr(c, obj, "stagingReusedLarger", JS_NewFloat64(c, static_cast<double>(staging.reusedLarger)));
            JS_SetPropertyStr(c, obj, "stagingReturned", JS_NewFloat64(c, static_cast<double>(staging.returned)));
            JS_SetPropertyStr(c, obj, "stagingEvicted", JS_NewFloat64(c, static_cast<double>(staging.evicted)));
            JS_SetPropertyStr(c, obj, "stagingRefused", JS_NewFloat64(c, static_cast<double>(staging.refused)));
            JS_SetPropertyStr(c, obj, "pendingWork", JS_NewBool(c, reg && reg->HasPendingTimelapseWork()));
            JS_SetPropertyStr(c, obj, "asyncReadback", JS_NewBool(c, CanvasRecorder::AsyncReadbackEnabled()));
            return JSValue(c, obj);
        }));

    canvasNS.SetProperty("resetTimelapseCaptureStats", runtime.NewFunction("resetTimelapseCaptureStats",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            CanvasRecorder::ResetStatsForTests();
            ResetReadbackStagingStatsForTests();
            return JSValue(c, JS_UNDEFINED);
        }));

    canvasNS.SetProperty("setTimelapseAsyncReadback", runtime.NewFunction("setTimelapseAsyncReadback",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            CanvasRecorder::SetAsyncReadbackForTests(argc < 1 || JS_ToBool(c, argv[0]) != 0);
            return JSValue(c, JS_UNDEFINED);
        }));

    canvasNS.SetProperty("setTimelapseCaptureCeiling", runtime.NewFunction("setTimelapseCaptureCeiling",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            double bytes = 0;
            if (argc >= 1 && !JS_IsNull(argv[0]) && !JS_IsUndefined(argv[0])) JS_ToFloat64(c, &bytes, argv[0]);
            CanvasRecorder::SetCaptureCeilingForTests(bytes > 0 ? static_cast<size_t>(bytes) : 0);
            return JSValue(c, JS_UNDEFINED);
        }));

    canvasNS.SetProperty("setTimelapseMaskedPatches", runtime.NewFunction("setTimelapseMaskedPatches",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            CanvasRecorder::SetMaskedPatchesForTests(argc < 1 || JS_ToBool(c, argv[0]) != 0);
            return JSValue(c, JS_UNDEFINED);
        }));

    canvasNS.SetProperty("setTimelapseMirrorOffMain", runtime.NewFunction("setTimelapseMirrorOffMain",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            CanvasRecorder::SetMirrorOffMainForTests(argc < 1 || JS_ToBool(c, argv[0]) != 0);
            return JSValue(c, JS_UNDEFINED);
        }));

    canvasNS.SetProperty("setReadbackStagingLegacy", runtime.NewFunction("setReadbackStagingLegacy",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SetReadbackStagingLegacyForTests(argc >= 1 && JS_ToBool(c, argv[0]) != 0);
            return JSValue(c, JS_UNDEFINED);
        }));

    canvasNS.SetProperty("drainReadbackStaging", runtime.NewFunction("drainReadbackStaging",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            DrainReadbackStagingForTests();
            return JSValue(c, JS_UNDEFINED);
        }));

    canvasNS.SetProperty("setTimelapseLastFrameHash", runtime.NewFunction("setTimelapseLastFrameHash",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            CanvasRecorder::SetLastFrameHashForTests(argc < 1 || JS_ToBool(c, argv[0]) != 0);
            return JSValue(c, JS_UNDEFINED);
        }));

    canvasNS.SetProperty("failTimelapseReadbacks", runtime.NewFunction("failTimelapseReadbacks",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            int32_t n = 0;
            if (argc >= 1) JS_ToInt32(c, &n, argv[0]);
            CanvasRecorder::FailReadbacksForTests(n);
            return JSValue(c, JS_UNDEFINED);
        }));
}

} // namespace magerie
