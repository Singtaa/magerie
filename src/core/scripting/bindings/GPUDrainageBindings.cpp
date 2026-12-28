// magerie.gpu drainage for Fill Hollows and Flow: a priority flood and the
// water added up, exact, on the CPU (core/imaging ImagingDrainage, which says
// why it is not a GPU pass). The input is the packed height the nodes' pack
// pass writes (js/src/nodes/_drainage.ts); computeDrainageAsync runs off the
// main thread through PixelJob, computeDrainage in place for a read that
// leaves the board.
#include "scripting/bindings/GPUBindings.h"
#include "scripting/bindings/PixelJob.h"
#include "imaging/ImagingOps.h"
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <string>
#include <vector>

namespace magerie {

namespace {

// (src, seaLevel 0..1, edgesDrain)
bool ReadArgs(JSContext* c, ::JSValue* argv, std::string& src, DrainageOptions& options) {
    const char* s = JS_ToCString(c, argv[0]);
    if (!s) return false;
    src = s;
    JS_FreeCString(c, s);
    double sea = 0;
    if (JS_ToFloat64(c, &sea, argv[1]) != 0) return false;
    options.seaLevel = static_cast<uint16_t>(std::lround(std::clamp(sea, 0.0, 1.0) * 65535.0));
    options.edgesDrain = JS_ToBool(c, argv[2]) != 0;
    return true;
}

PixelWork DrainageWork(DrainageOptions options) {
    return [options](std::vector<uint8_t>& px, int w, int h, const std::atomic<bool>* cancel) {
        return ImagingDrainage(px.data(), w, h, options, cancel);
    };
}

} // namespace

void GPUBindings::RegisterDrainageOps(JSRuntime& runtime, JSValue& gpuNS) {
    gpuNS.SetProperty("computeDrainage", runtime.NewFunction("computeDrainage",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            std::string src;
            DrainageOptions options;
            if (argc < 3 || !ReadArgs(c, argv, src, options)) return JSValue(c, JS_NewString(c, ""));
            return JSValue(c, RunPixelJob(c, src, DrainageWork(options)));
        }));

    gpuNS.SetProperty("computeDrainageAsync", runtime.NewFunction("computeDrainageAsync",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            std::string src;
            DrainageOptions options;
            if (argc < 4 || !ReadArgs(c, argv, src, options)) return JSValue(c, JS_NewInt32(c, 0));
            const uint32_t id = StartPixelJob(c, src, DrainageWork(options), argv[3], "drainage");
            return JSValue(c, JS_NewInt32(c, static_cast<int32_t>(id)));
        }));

    gpuNS.SetProperty("cancelDrainage", runtime.NewFunction("cancelDrainage",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            int32_t id = 0;
            if (argc >= 1 && JS_ToInt32(c, &id, argv[0]) == 0) CancelPixelJob(static_cast<uint32_t>(id));
            return JSValue(c, JS_UNDEFINED);
        }));
}

} // namespace magerie
