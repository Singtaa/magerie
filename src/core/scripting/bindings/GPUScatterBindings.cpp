// magerie.gpu.applyScatter and applyParticles, the instance compositors: N
// copies of a stamp (Scatter, Splatter Circular) or N analytic particles into
// an image and a per-instance ID map, each list culled per tile on the GPU.
#include "scripting/bindings/GPUBindings.h"
#include "scripting/bindings/BindingServices.h"
#include "scripting/bindings/JSBytes.h"
#include "scripting/bindings/RuntimeLedger.h"
#include "renderer/ScatterLayout.h"
#include "renderer/TextureRegistry.h"
#include "JsMath.h"
#include <algorithm>
#include <string>
#include <utility>
#include <vector>

namespace magerie {

namespace {

// The most copies a recipe builds: 64 MB of instances.
constexpr int kMaxLayoutCopies = 1 << 20;

double NumberProp(JSContext* c, ::JSValueConst obj, const char* key, double fallback) {
    ::JSValue v = JS_GetPropertyStr(c, obj, key);
    double d = fallback;
    if (JS_IsNumber(v)) JS_ToFloat64(c, &d, v);
    JS_FreeValue(c, v);
    return d;
}

bool BoolProp(JSContext* c, ::JSValueConst obj, const char* key) {
    ::JSValue v = JS_GetPropertyStr(c, obj, key);
    const bool b = JS_ToBool(c, v) == 1;
    JS_FreeValue(c, v);
    return b;
}

// A layout recipe (scatterLayoutRecipe in core.ts, already resolved): the
// copies are built here, BuildScatterInstances, not in JS.
ScatterLayout ReadScatterLayout(JSContext* c, ::JSValueConst r) {
    ScatterLayout L;
    auto whole = [&](const char* key, int fallback, int hi) {
        return std::clamp(static_cast<int>(NumberProp(c, r, key, fallback)), 1, hi);
    };
    L.grid = BoolProp(c, r, "grid");
    L.seed = NumberProp(c, r, "seed", L.seed);
    L.count = whole("count", L.count, kMaxLayoutCopies);
    L.gridX = whole("gridX", L.gridX, 1024);
    L.gridY = whole("gridY", L.gridY, 1024);
    L.jitter = NumberProp(c, r, "jitter", L.jitter);
    L.scaleMin = NumberProp(c, r, "scaleMin", L.scaleMin);
    L.scaleMax = NumberProp(c, r, "scaleMax", L.scaleMax);
    L.rotationRange = NumberProp(c, r, "rotationRange", L.rotationRange);
    L.rotationCentred = BoolProp(c, r, "rotationCentred");
    L.opacityMin = NumberProp(c, r, "opacityMin", L.opacityMin);
    L.opacityMax = NumberProp(c, r, "opacityMax", L.opacityMax);
    L.softnessMin = NumberProp(c, r, "softnessMin", L.softnessMin);
    L.softnessMax = NumberProp(c, r, "softnessMax", L.softnessMax);
    L.atlasCols = whole("atlasCols", 1, 16);
    L.atlasRows = whole("atlasRows", 1, 16);
    L.spacing = std::max(0.0, NumberProp(c, r, "spacing", 0));
    L.spacingWraps = BoolProp(c, r, "spacingWraps");
    return L;
}

}  // namespace

void GPUBindings::RegisterScatterOps(JSRuntime& runtime, JSValue& gpuNS) {
    gpuNS.SetProperty("applyScatter", runtime.NewFunction("applyScatter",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 8) {
                return JSValue(c, JS_UNDEFINED);
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_UNDEFINED);
            }

            const char* stampIdC = JS_ToCString(c, argv[0]);

            int32_t outW = 0, outH = 0;
            JS_ToInt32(c, &outW, argv[1]);
            JS_ToInt32(c, &outH, argv[2]);

            // 16 floats per instance (IRenderer::ApplyScatter): a Float32Array is
            // read in place (argv[3] holds it through the dispatch), an Array per
            // element, and a layout recipe is built here (Scatter's own copies).
            constexpr int kFloatsPerInstance = 16;
            int instanceCount = 0;
            const float* instanceData = nullptr;
            std::vector<float> instances;
            ScatterPlace place;
            if (JS_GetTypedArrayType(argv[3]) < 0 && JS_IsObject(argv[3]) && !JS_IsArray(argv[3])) {
                const ScatterLayout layout = ReadScatterLayout(c, argv[3]);
                instances = BuildScatterInstances(layout, outW, outH);
                instanceData = instances.data();
                instanceCount = static_cast<int>(instances.size() / kFloatsPerInstance);
                place.on = BoolProp(c, argv[3], "place");
                place.seed = static_cast<uint32_t>(jsmath::ToInt32(layout.seed));
            } else if (JS_GetTypedArrayType(argv[3]) == JS_TYPED_ARRAY_FLOAT32) {
                const JSBytes bytes = ReadJSBytes(c, argv[3]);
                instanceData = reinterpret_cast<const float*>(bytes.data);
                instanceCount = bytes.data ? static_cast<int>(bytes.size / sizeof(float) / kFloatsPerInstance) : 0;
            } else {
                ::JSValue lenVal = JS_GetPropertyStr(c, argv[3], "length");
                int32_t arrLen = 0;
                JS_ToInt32(c, &arrLen, lenVal);
                JS_FreeValue(c, lenVal);
                instanceCount = arrLen / kFloatsPerInstance;
                instances.resize(static_cast<size_t>(instanceCount) * kFloatsPerInstance);
                for (int i = 0; i < instanceCount * kFloatsPerInstance; i++) {
                    ::JSValue elem = JS_GetPropertyUint32(c, argv[3], i);
                    double v = 0.0;
                    JS_ToFloat64(c, &v, elem);
                    instances[i] = static_cast<float>(v);
                    JS_FreeValue(c, elem);
                }
                instanceData = instances.data();
            }

            double r = 0, g = 0, b = 0, a = 0;
            JS_ToFloat64(c, &r, argv[4]);
            JS_ToFloat64(c, &g, argv[5]);
            JS_ToFloat64(c, &b, argv[6]);
            JS_ToFloat64(c, &a, argv[7]);
            Color bg{ static_cast<float>(r), static_cast<float>(g), static_cast<float>(b), static_cast<float>(a) };

            // #432: optional blendMode (0 over / 1 max / 2 add, default over), then wrap and a keep-mask id.
            int32_t blendMode = 0;
            if (argc > 8 && !JS_IsUndefined(argv[8])) JS_ToInt32(c, &blendMode, argv[8]);
            const bool wrap = argc > 9 && JS_ToBool(c, argv[9]) == 1;
            std::string maskId;
            if (argc > 10 && JS_IsString(argv[10])) {
                const char* m = JS_ToCString(c, argv[10]);
                if (m) { maskId = m; JS_FreeCString(c, m); }
            }
            // #1396: { angleId, angleMode: "value" | "along", angleTurn (degrees) }.
            std::string angleId, angleMode;
            double angleTurn = 0.0;
            if (argc > 11 && JS_IsObject(argv[11])) {
                for (auto [key, out] : { std::pair{ "angleId", &angleId }, std::pair{ "angleMode", &angleMode } }) {
                    ::JSValue v = JS_GetPropertyStr(c, argv[11], key);
                    if (const char* s = JS_IsString(v) ? JS_ToCString(c, v) : nullptr) { *out = s; JS_FreeCString(c, s); }
                    JS_FreeValue(c, v);
                }
                ::JSValue t = JS_GetPropertyStr(c, argv[11], "angleTurn");
                if (!JS_IsUndefined(t)) JS_ToFloat64(c, &angleTurn, t);
                JS_FreeValue(c, t);
            }
            // The stamp atlas: { cols, rows } cells, each copy's cell in its float 14.
            int32_t atlasCols = 1, atlasRows = 1;
            if (argc > 12 && JS_IsObject(argv[12])) {
                for (auto [key, out] : { std::pair{ "cols", &atlasCols }, std::pair{ "rows", &atlasRows } }) {
                    ::JSValue v = JS_GetPropertyStr(c, argv[12], key);
                    if (!JS_IsUndefined(v)) JS_ToInt32(c, out, v);
                    JS_FreeValue(c, v);
                }
            }

            std::string imageId, idId;
            bool ok = false;
            if (stampIdC) {
                ok = svc->textures->ApplyScatter(
                    stampIdC, outW, outH,
                    instanceData, instanceCount,
                    bg, blendMode, wrap, maskId,
                    angleId, angleMode == "value" ? 1 : angleMode == "along" ? 2 : 0, static_cast<float>(angleTurn * 0.017453292519943295),
                    atlasCols, atlasRows, place,
                    imageId, idId
                );
            }
            if (stampIdC) JS_FreeCString(c, stampIdC);

            if (!ok) {
                return JSValue(c, JS_UNDEFINED);
            }

            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "imageId", HandOutTexture(c, imageId));
            JS_SetPropertyStr(c, obj, "idId",    HandOutTexture(c, idId));
            return JSValue(c, obj);
        }));

    gpuNS.SetProperty("applyParticles", runtime.NewFunction("applyParticles",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 11) {
                return JSValue(c, JS_UNDEFINED);
            }
            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_UNDEFINED);
            }
            int32_t outW = 0, outH = 0, shapeType = 0;
            JS_ToInt32(c, &outW, argv[0]);
            JS_ToInt32(c, &outH, argv[1]);
            JS_ToInt32(c, &shapeType, argv[3]);

            // The executor hands a Float32Array (its cached field's flat
            // list, #1055), read in place; a plain Array is read per element.
            constexpr int kFloatsPerParticle = 12;
            int particleCount = 0;
            const float* particleData = nullptr;
            std::vector<float> particles;
            if (JS_GetTypedArrayType(argv[2]) == JS_TYPED_ARRAY_FLOAT32) {
                // argv[2] keeps its buffer alive through the draw. A detached
                // one holds no bytes: no particles.
                const JSBytes bytes = ReadJSBytes(c, argv[2]);
                if (bytes.data) {
                    particleData = reinterpret_cast<const float*>(bytes.data);
                    particleCount = static_cast<int>(bytes.size / sizeof(float) / kFloatsPerParticle);
                }
            } else {
                ::JSValue lenVal = JS_GetPropertyStr(c, argv[2], "length");
                int32_t arrLen = 0;
                JS_ToInt32(c, &arrLen, lenVal);
                JS_FreeValue(c, lenVal);
                particleCount = arrLen / kFloatsPerParticle;
                particles.resize(static_cast<size_t>(particleCount) * kFloatsPerParticle);
                for (int i = 0; i < particleCount * kFloatsPerParticle; i++) {
                    ::JSValue elem = JS_GetPropertyUint32(c, argv[2], i);
                    double v = 0.0;
                    JS_ToFloat64(c, &v, elem);
                    particles[i] = static_cast<float>(v);
                    JS_FreeValue(c, elem);
                }
                particleData = particles.data();
            }

            double cr = 1, cg = 1, cb = 1, r = 0, g = 0, b = 0, a = 0;
            JS_ToFloat64(c, &cr, argv[4]);
            JS_ToFloat64(c, &cg, argv[5]);
            JS_ToFloat64(c, &cb, argv[6]);
            JS_ToFloat64(c, &r, argv[7]);
            JS_ToFloat64(c, &g, argv[8]);
            JS_ToFloat64(c, &b, argv[9]);
            JS_ToFloat64(c, &a, argv[10]);
            Color color{ static_cast<float>(cr), static_cast<float>(cg), static_cast<float>(cb), 1.0f };
            Color bg{ static_cast<float>(r), static_cast<float>(g), static_cast<float>(b), static_cast<float>(a) };
            int32_t blendMode = 0;
            if (argc > 11 && !JS_IsUndefined(argv[11])) JS_ToInt32(c, &blendMode, argv[11]);

            std::string imageId, idId;
            bool ok = svc->textures->ApplyParticles(
                outW, outH, particleData, particleCount,
                shapeType, color, bg, blendMode, imageId, idId);
            if (!ok) {
                return JSValue(c, JS_UNDEFINED);
            }
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "imageId", HandOutTexture(c, imageId));
            JS_SetPropertyStr(c, obj, "idId",    HandOutTexture(c, idId));
            return JSValue(c, obj);
        }));
}

} // namespace magerie
