// magerie.gpu route for the Route node: the cheapest way across a cost
// picture, exact, on the CPU (core/imaging ImagingRoute, which says why it is
// not a GPU pass). The input is the packed cost the node's pack pass writes
// (R and G the cost in 16 bits); the answer is an ArrayBuffer of float32
// x, y pairs in pixels. computeRouteAsync runs off the main thread through
// PixelJob, computeRoute in place for a read that leaves the board.
#include "scripting/bindings/GPUBindings.h"
#include "scripting/bindings/PixelJob.h"
#include "imaging/ImagingOps.h"
#include <algorithm>
#include <cmath>
#include <string>
#include <vector>

namespace magerie {

namespace {

// (src, startX, startY, endX, endY in pixels, base, block 0..1 (above 1 none), smooth 0..1)
bool ReadArgs(JSContext* c, ::JSValue* argv, std::string& src, RouteOptions& options) {
    const char* s = JS_ToCString(c, argv[0]);
    if (!s) return false;
    src = s;
    JS_FreeCString(c, s);
    double v[7] = {};
    for (int i = 0; i < 7; i++) {
        if (JS_ToFloat64(c, &v[i], argv[i + 1]) != 0) return false;
    }
    options.startX = static_cast<int>(std::floor(v[0]));
    options.startY = static_cast<int>(std::floor(v[1]));
    options.endX = static_cast<int>(std::floor(v[2]));
    options.endY = static_cast<int>(std::floor(v[3]));
    options.base = static_cast<float>(std::max(v[4], 1e-4));
    options.block = v[5] > 1.0 ? 65536 : static_cast<int32_t>(std::lround(std::max(v[5], 0.0) * 65535.0));
    options.smooth = static_cast<float>(std::clamp(v[6], 0.0, 1.0));
    return true;
}

PixelRead RouteRead(RouteOptions options) {
    return [options](const std::vector<uint8_t>& px, int w, int h, std::vector<float>& out, const std::atomic<bool>* cancel) {
        return ImagingRoute(px.data(), w, h, options, out, cancel);
    };
}

} // namespace

void GPUBindings::RegisterRouteOps(JSRuntime& runtime, JSValue& gpuNS) {
    gpuNS.SetProperty("computeRoute", runtime.NewFunction("computeRoute",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            std::string src;
            RouteOptions options;
            if (argc < 8 || !ReadArgs(c, argv, src, options)) return JSValue(c, JS_NULL);
            return JSValue(c, RunPixelRead(c, src, RouteRead(options)));
        }));

    gpuNS.SetProperty("computeRouteAsync", runtime.NewFunction("computeRouteAsync",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            std::string src;
            RouteOptions options;
            if (argc < 9 || !ReadArgs(c, argv, src, options)) return JSValue(c, JS_NewInt32(c, 0));
            const uint32_t id = StartPixelRead(c, src, RouteRead(options), argv[8], "route");
            return JSValue(c, JS_NewInt32(c, static_cast<int32_t>(id)));
        }));

    gpuNS.SetProperty("cancelRoute", runtime.NewFunction("cancelRoute",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            int32_t id = 0;
            if (argc >= 1 && JS_ToInt32(c, &id, argv[0]) == 0) CancelPixelJob(static_cast<uint32_t>(id));
            return JSValue(c, JS_UNDEFINED);
        }));
}

} // namespace magerie
