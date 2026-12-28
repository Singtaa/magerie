// magerie.gpu Color Drop map (#1392): the bottleneck map, exact, on the CPU
// (core/imaging ImagingBottleneckMap, which says why it is not a GPU pass).
// computeBottleneckMapAsync reads the layer back asynchronously, fills on a
// TaskQueue worker and uploads on the main thread; computeBottleneckMap is
// the same fill, synchronous, for the headless MCP flood fill. Both run
// through PixelJob, as Fill Hollows and Flow's drainage does.
#include "scripting/bindings/GPUBindings.h"
#include "scripting/bindings/PixelJob.h"
#include "imaging/ImagingOps.h"
#include <cstdint>
#include <string>
#include <vector>

namespace magerie {

namespace {

bool ReadArgs(JSContext* c, ::JSValue* argv, std::string& src, int32_t& seedX, int32_t& seedY) {
    const char* s = JS_ToCString(c, argv[0]);
    if (!s) return false;
    src = s;
    JS_FreeCString(c, s);
    return JS_ToInt32(c, &seedX, argv[1]) == 0 && JS_ToInt32(c, &seedY, argv[2]) == 0;
}

PixelWork BottleneckWork(int32_t seedX, int32_t seedY) {
    return [seedX, seedY](std::vector<uint8_t>& px, int w, int h, const std::atomic<bool>* cancel) {
        return ImagingBottleneckMap(px.data(), w, h, seedX, seedY, cancel);
    };
}

} // namespace

void GPUBindings::RegisterFillOps(JSRuntime& runtime, JSValue& gpuNS) {
    gpuNS.SetProperty("computeBottleneckMap", runtime.NewFunction("computeBottleneckMap",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            std::string src;
            int32_t seedX = 0, seedY = 0;
            if (argc < 3 || !ReadArgs(c, argv, src, seedX, seedY)) return JSValue(c, JS_NewString(c, ""));
            return JSValue(c, RunPixelJob(c, src, BottleneckWork(seedX, seedY)));
        }));

    gpuNS.SetProperty("computeBottleneckMapAsync", runtime.NewFunction("computeBottleneckMapAsync",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            std::string src;
            int32_t seedX = 0, seedY = 0;
            if (argc < 4 || !ReadArgs(c, argv, src, seedX, seedY)) return JSValue(c, JS_NewInt32(c, 0));
            const uint32_t id = StartPixelJob(c, src, BottleneckWork(seedX, seedY), argv[3], "colorDropBottleneck");
            return JSValue(c, JS_NewInt32(c, static_cast<int32_t>(id)));
        }));

    gpuNS.SetProperty("cancelBottleneckMap", runtime.NewFunction("cancelBottleneckMap",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            int32_t id = 0;
            if (argc >= 1 && JS_ToInt32(c, &id, argv[0]) == 0) CancelPixelJob(static_cast<uint32_t>(id));
            return JSValue(c, JS_UNDEFINED);
        }));
}

} // namespace magerie
