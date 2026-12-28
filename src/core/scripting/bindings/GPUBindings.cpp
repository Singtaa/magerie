#include "scripting/bindings/GPUBindings.h"
#include "scripting/bindings/JSBytes.h"
#include "scripting/bindings/TestOnlyBindings.h"
#include "path/PathParser.h"
#include "scripting/bindings/ColorBindings.h"
#include "scripting/bindings/BindingServices.h"
#include "async/TaskQueue.h"
#include "renderer/IRenderer.h"
#include "renderer/TextureRegistry.h"
#include "renderer/ITextEngine.h"
#include "renderer/PngEncoder.h"
#include "scripting/JSCallSafe.h"
#include "scripting/HeldCallback.h"
#include "scripting/bindings/RuntimeLedger.h"
#include "storage/BlobStore.h"
#include "storage/Sha256.h"
#include <algorithm>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>

namespace magerie {

namespace {

// #492 item 2 scoping: env-gated split of gpu.encodeTextureToPng's cost into
// readback vs encode (the autosave bake's per-layer payload). Set
// MAGERIE_ENCODE_DIAG=1 to print one line per encode.
bool EncodeDiagEnabled() {
    static const bool on = [] {
        const char* v = std::getenv("MAGERIE_ENCODE_DIAG");
        return v && v[0] && v[0] != '0';
    }();
    return on;
}

double NowMs() {
    using namespace std::chrono;
    return duration<double, std::milli>(steady_clock::now().time_since_epoch()).count();
}

// An async image load's onDone: { textureId, width, height } or null, to a
// one-shot callback that may outlive its runtime (#828). A texture that
// arrives after its runtime went has no owner left, so it goes (#1092).
std::function<void(const std::string&, int, int)> ImageLoadDone(std::shared_ptr<HeldCallback> held, TextureRegistry* textures) {
    return [held, textures](const std::string& textureId, int w, int h) {
        JSContext* c = held->Context();
        if (!c) { DropUnclaimedTexture(textures, textureId); return; }
        ::JSValue arg;
        if (textureId.empty()) {
            arg = JS_NULL;
        } else {
            arg = JS_NewObject(c);
            JS_SetPropertyStr(c, arg, "textureId", HandOutTexture(c, textureId));
            JS_SetPropertyStr(c, arg, "width", JS_NewInt32(c, w));
            JS_SetPropertyStr(c, arg, "height", JS_NewInt32(c, h));
        }
        ::JSValue result = held->Call(1, &arg);
        JS_FreeValue(c, result);
        JS_FreeValue(c, arg);
        held->Release();
    };
}

} // namespace

void GPUBindings::Register(JSRuntime& runtime, JSValue& magerieNS) {
    JSContext* ctx = runtime.GetContext();

    auto gpuNS = runtime.NewObject();

    gpuNS.SetProperty("createNoiseTexture", runtime.NewFunction("createNoiseTexture",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 7) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_NewString(c, ""));
            }

            int32_t width, height, noiseType, seed, octaves;
            double scale, persistence;

            JS_ToInt32(c, &width, argv[0]);
            JS_ToInt32(c, &height, argv[1]);
            JS_ToInt32(c, &noiseType, argv[2]);
            JS_ToFloat64(c, &scale, argv[3]);
            JS_ToInt32(c, &seed, argv[4]);
            JS_ToInt32(c, &octaves, argv[5]);
            JS_ToFloat64(c, &persistence, argv[6]);

            double offsetX = 0.0, offsetY = 0.0;
            if (argc >= 8) {
                JS_ToFloat64(c, &offsetX, argv[7]);
            }
            if (argc >= 9) {
                JS_ToFloat64(c, &offsetY, argv[8]);
            }

            // Optional 10th arg: scaleY (Y-axis frequency). Defaults to scale
            // for backwards compatibility with existing isotropic callers.
            double scaleY = scale;
            if (argc >= 10) {
                JS_ToFloat64(c, &scaleY, argv[9]);
            }

            // Optional 11th arg: voronoiMode. Defaults to 0 (F1).
            int32_t voronoiMode = 0;
            if (argc >= 11) {
                JS_ToInt32(c, &voronoiMode, argv[10]);
            }

            // Optional 12th-14th args (#588): lacunarity (fBm frequency
            // multiplier per octave, default 2.0), domain-warp
            // strength, and per-octave fractal shaping. Defaulted so every
            // existing caller keeps its exact output.
            double lacunarity = 2.0, warp = 0.0;
            int32_t fractal = 0;
            if (argc >= 12) JS_ToFloat64(c, &lacunarity, argv[11]);
            if (argc >= 13) JS_ToFloat64(c, &warp, argv[12]);
            if (argc >= 14) JS_ToInt32(c, &fractal, argv[13]);

            // Optional 15th arg: tile (seamless output). Defaults off.
            bool tile = false;
            if (argc >= 15) tile = JS_ToBool(c, argv[14]) > 0;

            // Optional 16th arg: float32 (Bit Depth 32, an RGBA32F output).
            const bool float32 = argc >= 16 && JS_ToBool(c, argv[15]) > 0;

            std::string id = svc->textures->MakeTexture({},
                [&](IRenderer& gpu, auto, int& outW, int& outH) {
                    outW = width;
                    outH = height;
                    return gpu.GenerateNoiseTexture(
                        width, height, noiseType, static_cast<float>(scale), static_cast<float>(scaleY),
                        seed, octaves, static_cast<float>(persistence), static_cast<float>(offsetX),
                        static_cast<float>(offsetY), voronoiMode, static_cast<float>(lacunarity),
                        static_cast<float>(warp), fractal, tile, float32);
                });

            return JSValue(c, HandOutTexture(c, id));
        }));

    gpuNS.SetProperty("createGradientTexture", runtime.NewFunction("createGradientTexture",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 7) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_NewString(c, ""));
            }

            int32_t width, height, gradientType;
            double angle, centerX, centerY;

            JS_ToInt32(c, &width, argv[0]);
            JS_ToInt32(c, &height, argv[1]);
            JS_ToInt32(c, &gradientType, argv[2]);
            JS_ToFloat64(c, &angle, argv[3]);
            JS_ToFloat64(c, &centerX, argv[4]);
            JS_ToFloat64(c, &centerY, argv[5]);

            ::JSValue lenVal = JS_GetPropertyStr(c, argv[6], "length");
            int32_t arrLen = 0;
            JS_ToInt32(c, &arrLen, lenVal);
            JS_FreeValue(c, lenVal);

            int stopCount = arrLen / 5;
            std::vector<float> stops(arrLen > 0 ? static_cast<size_t>(arrLen) : 0);
            for (int i = 0; i < arrLen; i++) {
                ::JSValue elem = JS_GetPropertyUint32(c, argv[6], i);
                double val;
                JS_ToFloat64(c, &val, elem);
                stops[i] = static_cast<float>(val);
                JS_FreeValue(c, elem);
            }

            // Optional geometry (#125): 6 user-space numbers by kind, the canvas transform
            // a..f, then a whole-pixel origin (#794). No inverse paints nothing, as on a canvas.
            GradientGeometry geometry;
            const GradientGeometry* geometryPtr = nullptr;
            if (argc >= 8 && JS_IsArray(argv[7])) {
                float g[14] = {};
                ::JSValue gLenVal = JS_GetPropertyStr(c, argv[7], "length");
                int32_t gLen = 0;
                JS_ToInt32(c, &gLen, gLenVal);
                JS_FreeValue(c, gLenVal);
                if (gLen < 12) return JSValue(c, JS_NewString(c, ""));
                for (int i = 0; i < (gLen >= 14 ? 14 : 12); i++) {
                    ::JSValue elem = JS_GetPropertyUint32(c, argv[7], i);
                    double val = 0.0;
                    JS_ToFloat64(c, &val, elem);
                    g[i] = static_cast<float>(val);
                    JS_FreeValue(c, elem);
                }
                if (!GradientGeometry::FromCanvas(g, g + 6, geometry)) {
                    const std::string blank = svc->textures->CreateBlankTexture(width, height, 0, 0, 0, 0);
                    return JSValue(c, HandOutTexture(c, blank));
                }
                for (int i = 0; i < 2; i++) {  // a fractional origin has no exact twin
                    if (!(g[12 + i] >= -1e7f && g[12 + i] <= 1e7f) || g[12 + i] != static_cast<int>(g[12 + i])) return JSValue(c, JS_NewString(c, ""));
                    geometry.origin[i] = static_cast<int>(g[12 + i]);
                }
                geometryPtr = &geometry;
            }

            // Optional 9th arg: float32 (Bit Depth 32, an RGBA32F output).
            const bool float32 = argc >= 9 && JS_ToBool(c, argv[8]) > 0;

            std::string id;
            if (stopCount >= 1) {
                id = svc->textures->MakeTexture({},
                    [&](IRenderer& gpu, auto, int& outW, int& outH) {
                        outW = width;
                        outH = height;
                        return gpu.GenerateGradientTexture(
                            width, height, gradientType, static_cast<float>(angle),
                            static_cast<float>(centerX), static_cast<float>(centerY), stops.data(),
                            stopCount, geometryPtr, float32);
                    });
            }

            return JSValue(c, HandOutTexture(c, id));
        }));

    gpuNS.SetProperty("createCheckerboardTexture", runtime.NewFunction("createCheckerboardTexture",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 5) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_NewString(c, ""));
            }

            int32_t width, height, cellSize;
            JS_ToInt32(c, &width, argv[0]);
            JS_ToInt32(c, &height, argv[1]);
            JS_ToInt32(c, &cellSize, argv[2]);

            Color lightColor = ColorBindings::GetColor(c, argv[3]);
            Color darkColor = ColorBindings::GetColor(c, argv[4]);

            std::string id = svc->textures->MakeTexture({},
                [&](IRenderer& gpu, auto, int& outW, int& outH) {
                    outW = width;
                    outH = height;
                    return gpu.GenerateCheckerboardTexture(width, height, cellSize, lightColor, darkColor);
                });

            return JSValue(c, HandOutTexture(c, id));
        }));

    gpuNS.SetProperty("blendTextures", runtime.NewFunction("blendTextures",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 4) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const char* baseId = JS_ToCString(c, argv[0]);
            const char* topId = JS_ToCString(c, argv[1]);
            int32_t blendMode;
            double opacity;

            JS_ToInt32(c, &blendMode, argv[2]);
            JS_ToFloat64(c, &opacity, argv[3]);

            std::string resultId;
            if (baseId && topId) {
                resultId = svc->textures->MakeTexture({baseId, topId},
                    [&](IRenderer& gpu, auto tex, int&, int&) {
                        return gpu.BlendTextures(tex[0], tex[1], blendMode, static_cast<float>(opacity));
                    });
            }

            if (baseId) JS_FreeCString(c, baseId);
            if (topId) JS_FreeCString(c, topId);

            return JSValue(c, HandOutTexture(c, resultId));
        }));

    gpuNS.SetProperty("blendTexturesMasked", runtime.NewFunction("blendTexturesMasked",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 5) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const char* baseId = JS_ToCString(c, argv[0]);
            const char* topId = JS_ToCString(c, argv[1]);
            const char* maskId = JS_ToCString(c, argv[2]);
            int32_t blendMode;
            double opacity;
            int32_t maskMode = 0;

            JS_ToInt32(c, &blendMode, argv[3]);
            JS_ToFloat64(c, &opacity, argv[4]);
            if (argc >= 6) {
                JS_ToInt32(c, &maskMode, argv[5]);
            }

            std::string resultId;
            if (baseId && topId && maskId) {
                resultId = svc->textures->MakeTexture({baseId, topId, maskId},
                    [&](IRenderer& gpu, auto tex, int&, int&) {
                        return gpu.BlendTexturesMasked(
                            tex[0], tex[1], tex[2], blendMode, static_cast<float>(opacity), maskMode);
                    });
            }

            if (baseId) JS_FreeCString(c, baseId);
            if (topId) JS_FreeCString(c, topId);
            if (maskId) JS_FreeCString(c, maskId);

            return JSValue(c, HandOutTexture(c, resultId));
        }));

    gpuNS.SetProperty("blendTexturesMaskedRegion", runtime.NewFunction("blendTexturesMaskedRegion",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 8) return JSValue(c, JS_FALSE);
            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) return JSValue(c, JS_FALSE);
            const char* destId = JS_ToCString(c, argv[0]);
            const char* topId = JS_ToCString(c, argv[1]);
            const char* maskId = JS_ToCString(c, argv[2]);
            int32_t blendMode = 0, maskMode = 0, x = 0, y = 0;
            double opacity = 1.0;
            JS_ToInt32(c, &blendMode, argv[3]);
            JS_ToFloat64(c, &opacity, argv[4]);
            JS_ToInt32(c, &maskMode, argv[5]);
            JS_ToInt32(c, &x, argv[6]);
            JS_ToInt32(c, &y, argv[7]);
            bool ok = false;
            if (destId && topId && maskId) {
                ok = svc->textures->WriteTexture(destId, {topId, maskId},
                    [&](IRenderer& gpu, void* dest, auto tex) {
                        return gpu.BlendTexturesMaskedRegion(
                            dest, tex[0], tex[1], blendMode, static_cast<float>(opacity), maskMode, x, y);
                    });
            }
            if (destId) JS_FreeCString(c, destId);
            if (topId) JS_FreeCString(c, topId);
            if (maskId) JS_FreeCString(c, maskId);
            return JSValue(c, JS_NewBool(c, ok));
        }));

    gpuNS.SetProperty("blendTexturesRegion", runtime.NewFunction("blendTexturesRegion",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 9) {
                return JSValue(c, JS_UNDEFINED);
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_UNDEFINED);
            }

            const char* destId = JS_ToCString(c, argv[0]);
            const char* baseId = JS_ToCString(c, argv[1]);
            const char* topId = JS_ToCString(c, argv[2]);
            int32_t blendMode;
            double opacity;
            int32_t rx, ry, rw, rh;

            JS_ToInt32(c, &blendMode, argv[3]);
            JS_ToFloat64(c, &opacity, argv[4]);
            JS_ToInt32(c, &rx, argv[5]);
            JS_ToInt32(c, &ry, argv[6]);
            JS_ToInt32(c, &rw, argv[7]);
            JS_ToInt32(c, &rh, argv[8]);

            if (destId && baseId && topId) {
                svc->textures->WriteTexture(destId, {baseId, topId},
                    [&](IRenderer& gpu, void* dest, auto tex) {
                        gpu.BlendTexturesRegion(
                            dest, tex[0], tex[1], blendMode, static_cast<float>(opacity), rx, ry, rw, rh);
                        return true;
                    });
            }

            if (destId) JS_FreeCString(c, destId);
            if (baseId) JS_FreeCString(c, baseId);
            if (topId) JS_FreeCString(c, topId);

            return JSValue(c, JS_UNDEFINED);
        }));

    gpuNS.SetProperty("compositeLayers", runtime.NewFunction("compositeLayers",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 3 || !JS_IsArray(argv[0])) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_NewString(c, ""));
            }

            int32_t width = 0, height = 0;
            JS_ToInt32(c, &width, argv[1]);
            JS_ToInt32(c, &height, argv[2]);

            ::JSValue lenVal = JS_GetPropertyStr(c, argv[0], "length");
            int64_t len64 = 0;
            JS_ToInt64(c, &len64, lenVal);
            JS_FreeValue(c, lenVal);

            if (len64 <= 0) {
                return JSValue(c, JS_NewString(c, ""));
            }
            const size_t len = static_cast<size_t>(len64);

            std::vector<TextureRegistry::LayerInput> inputs;
            inputs.reserve(len);

            bool ok = true;
            for (size_t i = 0; i < len; ++i) {
                ::JSValue entry = JS_GetPropertyUint32(c, argv[0], (uint32_t)i);
                if (!JS_IsObject(entry)) {
                    JS_FreeValue(c, entry);
                    ok = false;
                    break;
                }

                ::JSValue texIdV     = JS_GetPropertyStr(c, entry, "textureId");
                ::JSValue opacityV   = JS_GetPropertyStr(c, entry, "opacity");
                ::JSValue blendModeV = JS_GetPropertyStr(c, entry, "blendMode");
                ::JSValue clipMaskV  = JS_GetPropertyStr(c, entry, "clippingMask");
                ::JSValue clipBaseV  = JS_GetPropertyStr(c, entry, "clipBaseIdx");

                TextureRegistry::LayerInput in;

                const char* texIdC = JS_ToCString(c, texIdV);
                if (texIdC) {
                    in.textureId = texIdC;
                    JS_FreeCString(c, texIdC);
                }

                double op = 1.0;
                JS_ToFloat64(c, &op, opacityV);
                in.opacity = static_cast<float>(op);

                int32_t bm = 0;
                JS_ToInt32(c, &bm, blendModeV);
                in.blendMode = bm;

                in.clippingMask = JS_ToBool(c, clipMaskV) != 0;

                int32_t cbi = -1;
                JS_ToInt32(c, &cbi, clipBaseV);
                in.clipBaseIdx = cbi;

                inputs.push_back(std::move(in));

                JS_FreeValue(c, texIdV);
                JS_FreeValue(c, opacityV);
                JS_FreeValue(c, blendModeV);
                JS_FreeValue(c, clipMaskV);
                JS_FreeValue(c, clipBaseV);
                JS_FreeValue(c, entry);
            }

            std::string resultId;
            if (ok) {
                resultId = svc->textures->CompositeLayers(
                    inputs, width, height
                );
            }

            return JSValue(c, HandOutTexture(c, resultId));
        }));

    gpuNS.SetProperty("blitTexture", runtime.NewFunction("blitTexture",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 10) return JSValue(c, JS_UNDEFINED);
            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) return JSValue(c, JS_UNDEFINED);

            const char* destId = JS_ToCString(c, argv[0]);
            const char* srcId  = JS_ToCString(c, argv[1]);
            int32_t dstX = 0, dstY = 0, srcX = 0, srcY = 0, w = 0, h = 0, blendMode = 0;
            double opacity = 1.0;
            JS_ToInt32(c, &dstX, argv[2]);
            JS_ToInt32(c, &dstY, argv[3]);
            JS_ToInt32(c, &srcX, argv[4]);
            JS_ToInt32(c, &srcY, argv[5]);
            JS_ToInt32(c, &w, argv[6]);
            JS_ToInt32(c, &h, argv[7]);
            JS_ToInt32(c, &blendMode, argv[8]);
            JS_ToFloat64(c, &opacity, argv[9]);

            if (destId && srcId) {
                svc->textures->BlitTexture(
                    destId, srcId, dstX, dstY, srcX, srcY, w, h,
                    blendMode, static_cast<float>(opacity)
                );
            }
            if (destId) JS_FreeCString(c, destId);
            if (srcId)  JS_FreeCString(c, srcId);
            return JSValue(c, JS_UNDEFINED);
        }));

    gpuNS.SetProperty("blitTextureMasked", runtime.NewFunction("blitTextureMasked",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 11) return JSValue(c, JS_UNDEFINED);
            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) return JSValue(c, JS_UNDEFINED);

            const char* destId = JS_ToCString(c, argv[0]);
            const char* srcId  = JS_ToCString(c, argv[1]);
            const char* maskId = JS_ToCString(c, argv[2]);
            int32_t dstX = 0, dstY = 0, srcX = 0, srcY = 0, w = 0, h = 0, blendMode = 0;
            double opacity = 1.0;
            JS_ToInt32(c, &dstX, argv[3]);
            JS_ToInt32(c, &dstY, argv[4]);
            JS_ToInt32(c, &srcX, argv[5]);
            JS_ToInt32(c, &srcY, argv[6]);
            JS_ToInt32(c, &w, argv[7]);
            JS_ToInt32(c, &h, argv[8]);
            JS_ToInt32(c, &blendMode, argv[9]);
            JS_ToFloat64(c, &opacity, argv[10]);

            if (destId && srcId && maskId) {
                svc->textures->BlitTextureMasked(
                    destId, srcId, maskId, dstX, dstY, srcX, srcY, w, h,
                    blendMode, static_cast<float>(opacity)
                );
            }
            if (destId) JS_FreeCString(c, destId);
            if (srcId)  JS_FreeCString(c, srcId);
            if (maskId) JS_FreeCString(c, maskId);
            return JSValue(c, JS_UNDEFINED);
        }));

    // blitTextureAffine(dest, src, dstX, dstY, dstW, dstH, scaleX, scaleY,
    // rotation, mode, opacity); blitTextureAffineClipped takes a clip id third
    // and says whether it ran (#1078).
    for (const bool clipped : { false, true }) {
        const char* name = clipped ? "blitTextureAffineClipped" : "blitTextureAffine";
        gpuNS.SetProperty(name, runtime.NewFunction(name, [clipped](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const int o = clipped ? 1 : 0;
            const BindingServices* svc = JSRuntime::Services(c);
            if (argc < 11 + o || !svc || !svc->textures) return clipped ? JSValue(c, JS_FALSE) : JSValue(c, JS_UNDEFINED);
            const char* ids[3] = { JS_ToCString(c, argv[0]), JS_ToCString(c, argv[1]), clipped ? JS_ToCString(c, argv[2]) : nullptr };
            int32_t r[5] = { 0, 0, 0, 0, 0 };
            double f[4] = { 1.0, 1.0, 0.0, 1.0 };
            for (int k = 0; k < 4; k++) JS_ToInt32(c, &r[k], argv[2 + o + k]);
            for (int k = 0; k < 3; k++) JS_ToFloat64(c, &f[k], argv[6 + o + k]);
            JS_ToInt32(c, &r[4], argv[9 + o]);
            JS_ToFloat64(c, &f[3], argv[10 + o]);
            bool ran = false;
            if (ids[0] && ids[1] && (!clipped || ids[2])) {
                const float sx = (float)f[0], sy = (float)f[1], rot = (float)f[2], op = (float)f[3];
                if (clipped) ran = svc->textures->BlitTextureAffineClipped(ids[0], ids[1], ids[2], r[0], r[1], r[2], r[3], sx, sy, rot, r[4], op);
                else svc->textures->BlitTextureAffine(ids[0], ids[1], r[0], r[1], r[2], r[3], sx, sy, rot, r[4], op);
            }
            for (const char* id : ids) if (id) JS_FreeCString(c, id);
            return clipped ? JSValue(c, JS_NewBool(c, ran)) : JSValue(c, JS_UNDEFINED);
        }));
    }

    gpuNS.SetProperty("drawCanvas2D", runtime.NewFunction("drawCanvas2D",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 7) return JSValue(c, JS_UNDEFINED);
            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) return JSValue(c, JS_UNDEFINED);

            const char* destId = JS_ToCString(c, argv[0]);
            if (!destId) return JSValue(c, JS_UNDEFINED);

            int32_t width = 0, height = 0, opCount = 0;
            double pixelRatio = 1.0;
            JS_ToInt32(c, &width, argv[1]);
            JS_ToInt32(c, &height, argv[2]);
            JS_ToFloat64(c, &pixelRatio, argv[3]);
            JS_ToInt32(c, &opCount, argv[5]);

            // argv[4] is the Float64Array's underlying ArrayBuffer.
            size_t bufSize = 0;
            uint8_t* bufData = ReadJSBytes(c, &bufSize, argv[4]);
            if (!bufData || opCount <= 0 ||
                static_cast<size_t>(opCount) * sizeof(double) > bufSize) {
                JS_FreeCString(c, destId);
                return JSValue(c, JS_UNDEFINED);
            }
            const double* ops = reinterpret_cast<const double*>(bufData);

            // srcIds: JS string[] indexed by each DRAW_IMAGE ref index.
            std::vector<std::string> srcIds;
            ::JSValue lenVal = JS_GetPropertyStr(c, argv[6], "length");
            int32_t srcLen = 0;
            JS_ToInt32(c, &srcLen, lenVal);
            JS_FreeValue(c, lenVal);
            srcIds.reserve(srcLen > 0 ? static_cast<size_t>(srcLen) : 0);
            for (int32_t k = 0; k < srcLen; k++) {
                ::JSValue item = JS_GetPropertyUint32(c, argv[6], static_cast<uint32_t>(k));
                const char* s = JS_ToCString(c, item);
                srcIds.emplace_back(s ? s : "");
                if (s) JS_FreeCString(c, s);
                JS_FreeValue(c, item);
            }

            svc->textures->DrawCanvas2D(
                destId, width, height, static_cast<float>(pixelRatio),
                ops, static_cast<size_t>(opCount), srcIds);

            JS_FreeCString(c, destId);
            return JSValue(c, JS_UNDEFINED);
        }));

    gpuNS.SetProperty("createMaskTexture", runtime.NewFunction("createMaskTexture",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 3) return JSValue(c, JS_NewString(c, ""));
            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_NewString(c, ""));
            }

            // QuickJS Uint8Array → raw byte pointer.
            size_t byteLen = 0;
            uint8_t* data = ReadJSBytes(c, &byteLen, argv[0]);
            if (!data) return JSValue(c, JS_NewString(c, ""));

            int32_t w = 0, h = 0;
            JS_ToInt32(c, &w, argv[1]);
            JS_ToInt32(c, &h, argv[2]);
            if (w <= 0 || h <= 0 || byteLen < (size_t)w * (size_t)h) {
                return JSValue(c, JS_NewString(c, ""));
            }

            std::string id = svc->textures->MakeTexture({},
                [&](IRenderer& gpu, auto, int& outW, int& outH) -> void* {
                    if (!data || w <= 0 || h <= 0) return nullptr;
                    outW = w;
                    outH = h;
                    return gpu.CreateTextureFromAlphaBytes(data, w, h);
                });
            return JSValue(c, HandOutTexture(c, id));
        }));

    gpuNS.SetProperty("createTextureFromRGBA", runtime.NewFunction("createTextureFromRGBA",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 3) return JSValue(c, JS_NewString(c, ""));
            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_NewString(c, ""));
            }

            size_t byteLen = 0;
            uint8_t* data = ReadJSBytes(c, &byteLen, argv[0]);
            if (!data) return JSValue(c, JS_NewString(c, ""));

            int32_t w = 0, h = 0;
            JS_ToInt32(c, &w, argv[1]);
            JS_ToInt32(c, &h, argv[2]);
            // 4 bytes per pixel for RGBA.
            if (w <= 0 || h <= 0 || byteLen < (size_t)w * (size_t)h * 4u) {
                return JSValue(c, JS_NewString(c, ""));
            }

            std::string id = svc->textures->CreateTextureFromRGBABytes(data, w, h);
            return JSValue(c, HandOutTexture(c, id));
        }));

    gpuNS.SetProperty("renderTextToTexture", runtime.NewFunction("renderTextToTexture",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 2) return JSValue(c, JS_UNDEFINED);
            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures || !svc->textEngine) {
                return JSValue(c, JS_UNDEFINED);
            }
            const char* textC = JS_ToCString(c, argv[0]);
            std::string text = textC ? textC : "";
            if (textC) JS_FreeCString(c, textC);
            if (text.empty()) return JSValue(c, JS_UNDEFINED);

            ::JSValue opts = argv[1];
            TextStyle style;
            ::JSValue v = JS_GetPropertyStr(c, opts, "fontSize");
            double fontSize = 0.0; JS_ToFloat64(c, &fontSize, v); JS_FreeValue(c, v);
            // Document text: the authored size, never the OS text size (#889).
            style.fontSize = fontSize > 0.0 ? static_cast<float>(fontSize)
                                            : svc->textEngine->DefaultFontSizeFor(false);

            v = JS_GetPropertyStr(c, opts, "fontFamily");
            if (const char* fam = JS_ToCString(c, v)) { if (fam[0]) style.fontFamily = fam; JS_FreeCString(c, fam); }
            JS_FreeValue(c, v);

            v = JS_GetPropertyStr(c, opts, "weight");
            if (!JS_IsUndefined(v)) {
                int32_t w = 400; JS_ToInt32(c, &w, v);
                style.weight = w >= 700 ? FontWeight::Bold : (w >= 600 ? FontWeight::SemiBold : FontWeight::Regular);
            }
            JS_FreeValue(c, v);

            v = JS_GetPropertyStr(c, opts, "italic");
            if (JS_ToBool(c, v)) style.fontStyle = FontStyle::Italic;
            JS_FreeValue(c, v);

            v = JS_GetPropertyStr(c, opts, "color");
            if (!JS_IsUndefined(v)) style.color = ColorBindings::GetColor(c, v);
            JS_FreeValue(c, v);

            v = JS_GetPropertyStr(c, opts, "align");
            if (const char* a = JS_ToCString(c, v)) {
                if (std::strcmp(a, "center") == 0) style.textAlign = TextAlign::Center;
                else if (std::strcmp(a, "right") == 0) style.textAlign = TextAlign::Right;
                JS_FreeCString(c, a);
            }
            JS_FreeValue(c, v);

            v = JS_GetPropertyStr(c, opts, "lineHeight");
            double lineHeight = 0.0; JS_ToFloat64(c, &lineHeight, v); JS_FreeValue(c, v);
            style.lineHeight = static_cast<float>(std::max(0.0, lineHeight));

            v = JS_GetPropertyStr(c, opts, "maxWidth");
            double maxWidth = 0.0; JS_ToFloat64(c, &maxWidth, v); JS_FreeValue(c, v);

            v = JS_GetPropertyStr(c, opts, "padding");
            int32_t padding = 0; JS_ToInt32(c, &padding, v); JS_FreeValue(c, v);

            RenderedTextTexture rt = svc->textEngine->RenderToTexture(
                text, style, static_cast<float>(std::max(0.0, maxWidth)), padding);
            if (!rt.texture) return JSValue(c, JS_UNDEFINED);
            std::string id = svc->textures->RegisterTexture(rt.texture, rt.width, rt.height);
            if (id.empty()) return JSValue(c, JS_UNDEFINED);

            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "textureId", HandOutTexture(c, id));
            JS_SetPropertyStr(c, obj, "width", JS_NewInt32(c, rt.width));
            JS_SetPropertyStr(c, obj, "height", JS_NewInt32(c, rt.height));
            return JSValue(c, obj);
        }));

    gpuNS.SetProperty("renderVectorPathsToTexture", runtime.NewFunction("renderVectorPathsToTexture",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 4) return JSValue(c, JS_UNDEFINED);
            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) return JSValue(c, JS_UNDEFINED);
            if (!JS_IsArray(argv[0])) return JSValue(c, JS_UNDEFINED);
            int32_t width = 0, height = 0; double scale = 1.0;
            JS_ToInt32(c, &width, argv[1]);
            JS_ToInt32(c, &height, argv[2]);
            JS_ToFloat64(c, &scale, argv[3]);
            if (width <= 0 || height <= 0 || !(scale > 0.0)) return JSValue(c, JS_UNDEFINED);

            auto numberProp = [&](::JSValue obj, const char* key, double def) -> double {
                ::JSValue v = JS_GetPropertyStr(c, obj, key);
                double out = def;
                if (!JS_IsUndefined(v) && !JS_IsNull(v)) JS_ToFloat64(c, &out, v);
                JS_FreeValue(c, v);
                return out;
            };
            auto stringProp = [&](::JSValue obj, const char* key) -> std::string {
                ::JSValue v = JS_GetPropertyStr(c, obj, key);
                std::string out;
                if (const char* str = JS_ToCString(c, v)) { out = str; JS_FreeCString(c, str); }
                JS_FreeValue(c, v);
                return out;
            };
            auto colorProp = [&](::JSValue obj, const char* key, bool& present) -> Color {
                ::JSValue v = JS_GetPropertyStr(c, obj, key);
                present = !JS_IsUndefined(v) && !JS_IsNull(v);
                Color out = present ? ColorBindings::GetColor(c, v) : Color::Transparent();
                JS_FreeValue(c, v);
                return out;
            };

            ::JSValue lenVal = JS_GetPropertyStr(c, argv[0], "length");
            int32_t len = 0; JS_ToInt32(c, &len, lenVal); JS_FreeValue(c, lenVal);
            std::vector<IRenderer::VectorRasterPath> paths;
            paths.reserve(static_cast<size_t>(std::max(0, len)));
            for (int32_t i = 0; i < len; i++) {
                ::JSValue item = JS_GetPropertyUint32(c, argv[0], static_cast<uint32_t>(i));
                if (!JS_IsObject(item)) { JS_FreeValue(c, item); continue; }
                IRenderer::VectorRasterPath entry;
                std::string d = stringProp(item, "d");
                bool ok = true;
                try { entry.path = PathParser::Parse(d); } catch (...) { ok = false; }
                if (ok && !entry.path.IsEmpty()) {
                    bool hasFill = false, hasStroke = false;
                    entry.style.fill.color = colorProp(item, "fill", hasFill);
                    if (!hasFill) entry.style.fill.color = Color::Transparent();
                    entry.style.fill.rule = stringProp(item, "fillRule") == "evenodd" ? FillRule::EvenOdd : FillRule::NonZero;
                    entry.style.stroke.color = colorProp(item, "stroke", hasStroke);
                    if (!hasStroke) entry.style.stroke.color = Color::Transparent();
                    entry.style.stroke.width = static_cast<float>(numberProp(item, "strokeWidth", 1.0));
                    std::string cap = stringProp(item, "strokeCap");
                    entry.style.stroke.cap = cap == "round" ? StrokeCap::Round : cap == "square" ? StrokeCap::Square : StrokeCap::Butt;
                    std::string join = stringProp(item, "strokeJoin");
                    entry.style.stroke.join = join == "round" ? StrokeJoin::Round : join == "bevel" ? StrokeJoin::Bevel : StrokeJoin::Miter;
                    entry.style.opacity = static_cast<float>(numberProp(item, "opacity", 1.0));
                    ::JSValue dash = JS_GetPropertyStr(c, item, "strokeDash");
                    if (JS_IsArray(dash)) {
                        ::JSValue dl = JS_GetPropertyStr(c, dash, "length");
                        int32_t dn = 0; JS_ToInt32(c, &dn, dl); JS_FreeValue(c, dl);
                        for (int32_t k = 0; k < dn; k++) {
                            ::JSValue dv = JS_GetPropertyUint32(c, dash, static_cast<uint32_t>(k));
                            double f = 0.0; JS_ToFloat64(c, &f, dv); JS_FreeValue(c, dv);
                            if (f >= 0.0) entry.style.stroke.dashPattern.push_back(static_cast<float>(f));
                        }
                        bool anyOn = false;
                        for (float f : entry.style.stroke.dashPattern) if (f > 0.0f) anyOn = true;
                        if (!anyOn) entry.style.stroke.dashPattern.clear();
                    }
                    JS_FreeValue(c, dash);
                    // Gradient paints (#639 A2). A ramp REPLACES the solid
                    // colour above, which stays as the flattened fallback.
                    auto rampProp = [&](const char* key, GradientRamp& ramp) {
                        ::JSValue g = JS_GetPropertyStr(c, item, key);
                        if (JS_IsObject(g)) {
                            ramp.type = static_cast<int>(numberProp(g, "type", 0.0));
                            ramp.angle = static_cast<float>(numberProp(g, "angle", 0.0));
                            ramp.centerX = static_cast<float>(numberProp(g, "centerX", 0.5));
                            ramp.centerY = static_cast<float>(numberProp(g, "centerY", 0.5));
                            ::JSValue st = JS_GetPropertyStr(c, g, "stops");
                            if (JS_IsArray(st)) {
                                ::JSValue sl = JS_GetPropertyStr(c, st, "length");
                                int32_t sn = 0; JS_ToInt32(c, &sn, sl); JS_FreeValue(c, sl);
                                // Whole stops only: a truncated tail would read
                                // a neighbouring stop's channels as a position.
                                sn -= sn % 5;
                                for (int32_t k = 0; k < sn; k++) {
                                    ::JSValue sv = JS_GetPropertyUint32(c, st, static_cast<uint32_t>(k));
                                    double f = 0.0; JS_ToFloat64(c, &f, sv); JS_FreeValue(c, sv);
                                    ramp.stops.push_back(static_cast<float>(f));
                                }
                            }
                            JS_FreeValue(c, st);
                        }
                        JS_FreeValue(c, g);
                    };
                    rampProp("fillGradient", entry.fillGradient);
                    rampProp("strokeGradient", entry.strokeGradient);
                    ::JSValue pb = JS_GetPropertyStr(c, item, "paintBounds");
                    if (JS_IsArray(pb)) {
                        for (uint32_t k = 0; k < 4; k++) {
                            ::JSValue bv = JS_GetPropertyUint32(c, pb, k);
                            double f = entry.paintBounds[k]; JS_ToFloat64(c, &f, bv); JS_FreeValue(c, bv);
                            entry.paintBounds[k] = static_cast<float>(f);
                        }
                    }
                    JS_FreeValue(c, pb);
                    ::JSValue tr = JS_GetPropertyStr(c, item, "transform");
                    if (JS_IsArray(tr)) {
                        for (uint32_t k = 0; k < 6; k++) {
                            ::JSValue tv = JS_GetPropertyUint32(c, tr, k);
                            double f = entry.transform[k]; JS_ToFloat64(c, &f, tv); JS_FreeValue(c, tv);
                            entry.transform[k] = static_cast<float>(f);
                        }
                    }
                    JS_FreeValue(c, tr);
                    paths.push_back(std::move(entry));
                }
                JS_FreeValue(c, item);
            }

            void* texture = svc->renderer->RenderVectorPathsToTexture(paths, width, height, static_cast<float>(scale));
            if (!texture) return JSValue(c, JS_UNDEFINED);
            std::string id = svc->textures->RegisterTexture(texture, width, height);
            if (id.empty()) return JSValue(c, JS_UNDEFINED);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "textureId", HandOutTexture(c, id));
            JS_SetPropertyStr(c, obj, "width", JS_NewInt32(c, width));
            JS_SetPropertyStr(c, obj, "height", JS_NewInt32(c, height));
            return JSValue(c, obj);
        }));

    gpuNS.SetProperty("releaseTexture", runtime.NewFunction("releaseTexture",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) {
                return JSValue(c, JS_UNDEFINED);
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_UNDEFINED);
            }

            const char* textureId = JS_ToCString(c, argv[0]);
            if (textureId) {
                svc->textures->ReleaseTexture(textureId);
                NoteTextureReleased(c, textureId);
                JS_FreeCString(c, textureId);
            }

            return JSValue(c, JS_UNDEFINED);
        }));

    gpuNS.SetProperty("retainTexture", runtime.NewFunction("retainTexture",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) {
                return JSValue(c, JS_UNDEFINED);
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_UNDEFINED);
            }

            const char* textureId = JS_ToCString(c, argv[0]);
            if (textureId) {
                svc->textures->RetainTexture(textureId);
                NoteTextureRetained(c, textureId);
                JS_FreeCString(c, textureId);
            }

            return JSValue(c, JS_UNDEFINED);
        }));

    // A texture's storage as ShaderOutputFormat: 0 RGBA8 (any 8-bit), 1 RGBA16F,
    // 3 RGBA32F; undefined for an unknown id.
    gpuNS.SetProperty("getTextureFormat", runtime.NewFunction("getTextureFormat",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            if (argc < 1 || !svc || !svc->textures) return JSValue(c, JS_UNDEFINED);
            const char* textureId = JS_ToCString(c, argv[0]);
            if (!textureId) return JSValue(c, JS_UNDEFINED);
            IRenderer::ShaderOutputFormat format = IRenderer::ShaderOutputFormat::RGBA8;
            const bool found = svc->textures->GetTextureFormat(textureId, format);
            JS_FreeCString(c, textureId);
            if (!found) return JSValue(c, JS_UNDEFINED);
            return JSValue(c, JS_NewInt32(c, static_cast<int32_t>(format)));
        }));

    gpuNS.SetProperty("getTextureSize", runtime.NewFunction("getTextureSize",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) {
                return JSValue(c, JS_UNDEFINED);
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_UNDEFINED);
            }

            const char* textureId = JS_ToCString(c, argv[0]);
            if (!textureId) {
                return JSValue(c, JS_UNDEFINED);
            }

            int width = 0, height = 0;
            bool found = svc->textures->GetTextureInfo(textureId, width, height);
            JS_FreeCString(c, textureId);

            if (!found) {
                return JSValue(c, JS_UNDEFINED);
            }

            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "width", JS_NewInt32(c, width));
            JS_SetPropertyStr(c, obj, "height", JS_NewInt32(c, height));
            return JSValue(c, obj);
        }));

    gpuNS.SetProperty("readbackTextureFloat", runtime.NewFunction("readbackTextureFloat",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) return JSValue(c, JS_UNDEFINED);
            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) return JSValue(c, JS_UNDEFINED);
            const char* textureId = JS_ToCString(c, argv[0]);
            if (!textureId) return JSValue(c, JS_UNDEFINED);
            std::vector<float> data;
            int width = 0, height = 0;
            bool ok = svc->textures->ReadTextureDataFloat(textureId, data, width, height);
            JS_FreeCString(c, textureId);
            if (!ok) return JSValue(c, JS_UNDEFINED);

            ::JSValue buffer = JS_NewArrayBufferCopy(c,
                reinterpret_cast<const uint8_t*>(data.data()), data.size() * sizeof(float));
            // The constructor reads (buffer, byteOffset, length) with no padding
            // from a C caller: pass all three, the last two undefined.
            ::JSValue ctorArgs[3] = { buffer, JS_UNDEFINED, JS_UNDEFINED };
            ::JSValue floats = JS_NewTypedArray(c, 3, ctorArgs, JS_TYPED_ARRAY_FLOAT32);
            JS_FreeValue(c, buffer);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "width", JS_NewInt32(c, width));
            JS_SetPropertyStr(c, obj, "height", JS_NewInt32(c, height));
            JS_SetPropertyStr(c, obj, "data", floats);
            return JSValue(c, obj);
        }));

    gpuNS.SetProperty("readbackTexture", runtime.NewFunction("readbackTexture",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) {
                return JSValue(c, JS_UNDEFINED);
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_UNDEFINED);
            }

            const char* textureId = JS_ToCString(c, argv[0]);
            if (!textureId) {
                return JSValue(c, JS_UNDEFINED);
            }

            std::vector<uint8_t> data;
            int width = 0, height = 0;
            bool ok = svc->textures->ReadTextureData(textureId, data, width, height);
            JS_FreeCString(c, textureId);

            if (!ok) {
                return JSValue(c, JS_UNDEFINED);
            }

            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "width", JS_NewInt32(c, width));
            JS_SetPropertyStr(c, obj, "height", JS_NewInt32(c, height));
            JS_SetPropertyStr(c, obj, "data",
                JS_NewUint8ArrayCopy(c, data.data(), data.size()));
            return JSValue(c, obj);
        }));

    gpuNS.SetProperty("encodeTextureToPng", runtime.NewFunction("encodeTextureToPng",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) return JSValue(c, JS_UNDEFINED);

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) return JSValue(c, JS_UNDEFINED);

            const char* textureId = JS_ToCString(c, argv[0]);
            if (!textureId) return JSValue(c, JS_UNDEFINED);

            const bool diag = EncodeDiagEnabled();
            const double t0 = diag ? NowMs() : 0.0;
            std::vector<uint8_t> rgba;
            int width = 0, height = 0;
            bool ok = svc->textures->ReadTextureData(textureId, rgba, width, height);
            JS_FreeCString(c, textureId);
            if (!ok) return JSValue(c, JS_UNDEFINED);
            const double t1 = diag ? NowMs() : 0.0;

            std::vector<uint8_t> png = EncodeRGBAToPng(rgba.data(), width, height);
            if (diag) {
                const double t2 = NowMs();
                fprintf(stderr, "[ENCODE-DIAG] encodeTextureToPng %dx%d (%.1f MP) readback=%.2fms encode=%.2fms out=%zuKB\n",
                        width, height, (static_cast<double>(width) * height) / 1.0e6,
                        t1 - t0, t2 - t1, png.size() / 1024);
            }
            if (png.empty()) return JSValue(c, JS_UNDEFINED);

            return JSValue(c, JS_NewUint8ArrayCopy(c, png.data(), png.size()));
        }));

    gpuNS.SetProperty("encodeTextureToBytes", runtime.NewFunction("encodeTextureToBytes",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) return JSValue(c, JS_UNDEFINED);

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) return JSValue(c, JS_UNDEFINED);

            const char* textureId = JS_ToCString(c, argv[0]);
            if (!textureId) return JSValue(c, JS_UNDEFINED);

            std::string format = "png";
            if (argc >= 2 && JS_IsString(argv[1])) {
                const char* f = JS_ToCString(c, argv[1]);
                if (f) { format = f; JS_FreeCString(c, f); }
            }
            int quality = 80;
            if (argc >= 3 && JS_IsNumber(argv[2])) {
                int32_t q; JS_ToInt32(c, &q, argv[2]); quality = q;
            }

            std::vector<uint8_t> rgba;
            int width = 0, height = 0;
            bool ok = svc->textures->ReadTextureData(textureId, rgba, width, height);
            JS_FreeCString(c, textureId);
            if (!ok) return JSValue(c, JS_UNDEFINED);

            std::vector<uint8_t> bytes;
            if (format == "jpeg" || format == "jpg") {
                bytes = EncodeRGBAToJpeg(rgba.data(), width, height, quality);
            } else {
                bytes = EncodeRGBAToPng(rgba.data(), width, height);
            }
            if (bytes.empty()) return JSValue(c, JS_UNDEFINED);

            return JSValue(c, JS_NewUint8ArrayCopy(c, bytes.data(), bytes.size()));
        }));

    gpuNS.SetProperty("hasTexture", runtime.NewFunction("hasTexture",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) {
                return JSValue(c, JS_FALSE);
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_FALSE);
            }

            const char* textureId = JS_ToCString(c, argv[0]);
            if (!textureId) {
                return JSValue(c, JS_FALSE);
            }

            bool exists = svc->textures->HasTexture(textureId);
            JS_FreeCString(c, textureId);

            return JSValue(c, exists ? JS_TRUE : JS_FALSE);
        }));

    gpuNS.SetProperty("getTextureCount", runtime.NewFunction("getTextureCount",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_NewInt32(c, 0));
            }

            size_t count = svc->textures->GetTextureCount();
            return JSValue(c, JS_NewInt32(c, static_cast<int32_t>(count)));
        }));

    gpuNS.SetProperty("loadImageFromFile", runtime.NewFunction("loadImageFromFile",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) {
                return JSValue(c, JS_UNDEFINED);
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_UNDEFINED);
            }

            const char* path = JS_ToCString(c, argv[0]);
            if (!path) {
                return JSValue(c, JS_UNDEFINED);
            }

            int width = 0, height = 0;
            std::string textureId = svc->textures->LoadImageFromFile(path, width, height);
            JS_FreeCString(c, path);

            if (textureId.empty()) {
                return JSValue(c, JS_UNDEFINED);
            }

            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "textureId", HandOutTexture(c, textureId));
            JS_SetPropertyStr(c, obj, "width", JS_NewInt32(c, width));
            JS_SetPropertyStr(c, obj, "height", JS_NewInt32(c, height));
            return JSValue(c, obj);
        }));

    // probeImageSize(path): { width, height } | undefined. The size from the
    // file's header, no pixels decoded (#1084: a drop sizes its node).
    gpuNS.SetProperty("probeImageSize", runtime.NewFunction("probeImageSize",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            if (argc < 1 || !svc || !svc->textures) return JSValue(c, JS_UNDEFINED);
            const char* path = JS_ToCString(c, argv[0]);
            if (!path) return JSValue(c, JS_UNDEFINED);
            int width = 0, height = 0;
            const bool ok = svc->textures->ProbeImageSize(path, width, height);
            JS_FreeCString(c, path);
            if (!ok) return JSValue(c, JS_UNDEFINED);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "width", JS_NewInt32(c, width));
            JS_SetPropertyStr(c, obj, "height", JS_NewInt32(c, height));
            return JSValue(c, obj);
        }));

    gpuNS.SetProperty("loadImageFromBytes", runtime.NewFunction("loadImageFromBytes",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) {
                return JSValue(c, JS_UNDEFINED);
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_UNDEFINED);
            }

            size_t size = 0;
            uint8_t* data = ReadJSBytes(c, &size, argv[0]);
            if (!data || size == 0) {
                return JSValue(c, JS_UNDEFINED);
            }

            int width = 0, height = 0;
            std::string textureId = svc->textures->LoadImageFromData(data, size, width, height);

            if (textureId.empty()) {
                return JSValue(c, JS_UNDEFINED);
            }

            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "textureId", HandOutTexture(c, textureId));
            JS_SetPropertyStr(c, obj, "width", JS_NewInt32(c, width));
            JS_SetPropertyStr(c, obj, "height", JS_NewInt32(c, height));
            return JSValue(c, obj);
        }));

    gpuNS.SetProperty("decodeAnimatedImage", runtime.NewFunction("decodeAnimatedImage",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) return JSValue(c, JS_UNDEFINED);
            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) return JSValue(c, JS_UNDEFINED);

            size_t size = 0;
            uint8_t* data = ReadJSBytes(c, &size, argv[0]);
            if (!data || size == 0) return JSValue(c, JS_UNDEFINED);

            int maxFrames = 256;
            if (argc >= 2) {
                int32_t v = 0;
                if (JS_ToInt32(c, &v, argv[1]) == 0 && v > 0) maxFrames = v;
            }

            int width = 0, height = 0;
            auto frames = svc->textures->LoadAnimatedImageFromData(data, size, maxFrames, width, height);
            if (frames.empty()) return JSValue(c, JS_UNDEFINED);

            ::JSValue arr = JS_NewArray(c);
            for (size_t i = 0; i < frames.size(); i++) {
                ::JSValue f = JS_NewObject(c);
                JS_SetPropertyStr(c, f, "textureId", HandOutTexture(c, frames[i].textureId));
                JS_SetPropertyStr(c, f, "delayMs", JS_NewFloat64(c, frames[i].delayMs));
                JS_SetPropertyUint32(c, arr, (uint32_t)i, f);
            }
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "width", JS_NewInt32(c, width));
            JS_SetPropertyStr(c, obj, "height", JS_NewInt32(c, height));
            JS_SetPropertyStr(c, obj, "frames", arr);
            return JSValue(c, obj);
        }));

    gpuNS.SetProperty("loadImageFromBytesAsync", runtime.NewFunction("loadImageFromBytesAsync",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 3 || !JS_IsFunction(c, argv[2])) {
                return JSValue(c, JS_UNDEFINED);
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_UNDEFINED);
            }

            size_t size = 0;
            uint8_t* data = ReadJSBytes(c, &size, argv[0]);
            if (!data || size == 0) {
                return JSValue(c, JS_UNDEFINED);
            }
            std::vector<uint8_t> bytes(data, data + size);

            std::string cacheKey;
            const char* keyCStr = JS_ToCString(c, argv[1]);
            if (keyCStr) {
                cacheKey = keyCStr;
                JS_FreeCString(c, keyCStr);
            }

            auto onDone = ImageLoadDone(HoldJSCallback(c, JS_DupValue(c, argv[2]), "gpu.loadImageFromBytesAsync callback"), svc->textures);

            svc->textures->LoadImageFromDataAsyncCached(
                cacheKey, std::move(bytes), *svc->tasks, onDone);

            return JSValue(c, JS_UNDEFINED);
        }));

    gpuNS.SetProperty("loadImageFromDocumentAsync", runtime.NewFunction("loadImageFromDocumentAsync",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 4 || !JS_IsFunction(c, argv[3])) return JSValue(c, JS_UNDEFINED);
            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) return JSValue(c, JS_UNDEFINED);
            std::string args[3];
            for (int i = 0; i < 3; i++) {
                const char* s = JS_ToCString(c, argv[i]);
                if (!s) return JSValue(c, JS_UNDEFINED);
                args[i] = s;
                JS_FreeCString(c, s);
            }
            auto onDone = ImageLoadDone(HoldJSCallback(c, JS_DupValue(c, argv[3]), "gpu.loadImageFromDocumentAsync callback"), svc->textures);
            const std::string docPath = args[0], assetId = args[1], hash = args[2];
            auto read = [docPath, assetId, hash]() -> std::vector<uint8_t> {
                std::unique_ptr<BlobStore> store = BlobStore::OpenReadOnly(docPath);
                std::optional<std::vector<uint8_t>> bytes = store ? store->ReadAsset(assetId) : std::nullopt;
                if (!bytes || Sha256::Compute(*bytes) != hash) return {};
                return std::move(*bytes);
            };
            bool cache = true;
            if (argc > 4 && JS_IsObject(argv[4])) {
                ::JSValue v = JS_GetPropertyStr(c, argv[4], "cache");
                if (JS_IsBool(v)) cache = JS_ToBool(c, v) != 0;
                JS_FreeValue(c, v);
            }
            if (cache) {
                svc->textures->LoadImageAsyncCached(
                    assetId + "#sha256:" + hash, std::move(read), *svc->tasks, onDone);
            } else {
                svc->textures->LoadImageAsync(std::move(read), *svc->tasks, onDone);
            }
            return JSValue(c, JS_UNDEFINED);
        }));

    // Filter operations

    gpuNS.SetProperty("applyBlur", runtime.NewFunction("applyBlur",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 3) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const char* textureId = JS_ToCString(c, argv[0]);
            double radius;
            int32_t quality;

            JS_ToFloat64(c, &radius, argv[1]);
            JS_ToInt32(c, &quality, argv[2]);
            // Optional 4th: read round the edge (a tiling image).
            const bool wrap = argc >= 4 && JS_ToBool(c, argv[3]) > 0;

            std::string resultId;
            if (textureId) {
                resultId = svc->textures->MakeTexture({textureId},
                    [&](IRenderer& gpu, auto tex, int&, int&) {
                        return gpu.ApplyBlur(tex[0], static_cast<float>(radius), quality, wrap);
                    });
            }

            if (textureId) JS_FreeCString(c, textureId);
            return JSValue(c, HandOutTexture(c, resultId));
        }));

    gpuNS.SetProperty("applySharpen", runtime.NewFunction("applySharpen",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 3) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const char* textureId = JS_ToCString(c, argv[0]);
            double amount, radius;

            JS_ToFloat64(c, &amount, argv[1]);
            JS_ToFloat64(c, &radius, argv[2]);
            // Optional 4th: read round the edge (a tiling image).
            const bool wrap = argc >= 4 && JS_ToBool(c, argv[3]) > 0;

            std::string resultId;
            if (textureId) {
                resultId = svc->textures->MakeTexture({textureId},
                    [&](IRenderer& gpu, auto tex, int&, int&) {
                        return gpu.ApplySharpen(
                            tex[0], static_cast<float>(amount), static_cast<float>(radius), wrap);
                    });
            }

            if (textureId) JS_FreeCString(c, textureId);
            return JSValue(c, HandOutTexture(c, resultId));
        }));

    gpuNS.SetProperty("applyColorAdjust", runtime.NewFunction("applyColorAdjust",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 5) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const char* textureId = JS_ToCString(c, argv[0]);
            double brightness, contrast, saturation, hue;

            JS_ToFloat64(c, &brightness, argv[1]);
            JS_ToFloat64(c, &contrast, argv[2]);
            JS_ToFloat64(c, &saturation, argv[3]);
            JS_ToFloat64(c, &hue, argv[4]);

            std::string resultId;
            if (textureId) {
                resultId = svc->textures->MakeTexture({textureId},
                    [&](IRenderer& gpu, auto tex, int&, int&) {
                        return gpu.ApplyColorAdjust(
                            tex[0], static_cast<float>(brightness), static_cast<float>(contrast),
                            static_cast<float>(saturation), static_cast<float>(hue));
                    });
            }

            if (textureId) JS_FreeCString(c, textureId);
            return JSValue(c, HandOutTexture(c, resultId));
        }));

    gpuNS.SetProperty("applyTransform", runtime.NewFunction("applyTransform",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 7) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const char* textureId = JS_ToCString(c, argv[0]);
            double translateX, translateY, scale, rotation;
            int32_t flipX, flipY;

            JS_ToFloat64(c, &translateX, argv[1]);
            JS_ToFloat64(c, &translateY, argv[2]);
            JS_ToFloat64(c, &scale, argv[3]);
            JS_ToFloat64(c, &rotation, argv[4]);
            JS_ToInt32(c, &flipX, argv[5]);
            JS_ToInt32(c, &flipY, argv[6]);

            std::string resultId;
            if (textureId) {
                resultId = svc->textures->MakeTexture({textureId},
                    [&](IRenderer& gpu, auto tex, int&, int&) {
                        return gpu.ApplyTransform(
                            tex[0], static_cast<float>(translateX), static_cast<float>(translateY),
                            static_cast<float>(scale), static_cast<float>(rotation), flipX != 0, flipY != 0);
                    });
            }

            if (textureId) JS_FreeCString(c, textureId);
            return JSValue(c, HandOutTexture(c, resultId));
        }));

    gpuNS.SetProperty("applyLevels", runtime.NewFunction("applyLevels",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 6) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const char* textureId = JS_ToCString(c, argv[0]);
            double inputBlack, inputWhite, gamma, outputBlack, outputWhite;

            JS_ToFloat64(c, &inputBlack, argv[1]);
            JS_ToFloat64(c, &inputWhite, argv[2]);
            JS_ToFloat64(c, &gamma, argv[3]);
            JS_ToFloat64(c, &outputBlack, argv[4]);
            JS_ToFloat64(c, &outputWhite, argv[5]);

            std::string resultId;
            if (textureId) {
                resultId = svc->textures->MakeTexture({textureId},
                    [&](IRenderer& gpu, auto tex, int&, int&) {
                        return gpu.ApplyLevels(
                            tex[0], static_cast<float>(inputBlack), static_cast<float>(inputWhite),
                            static_cast<float>(gamma), static_cast<float>(outputBlack),
                            static_cast<float>(outputWhite));
                    });
            }

            if (textureId) JS_FreeCString(c, textureId);
            return JSValue(c, HandOutTexture(c, resultId));
        }));

    gpuNS.SetProperty("applyMask", runtime.NewFunction("applyMask",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 3) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const char* textureId = JS_ToCString(c, argv[0]);
            const char* maskId = JS_ToCString(c, argv[1]);
            int32_t invert;

            JS_ToInt32(c, &invert, argv[2]);

            std::string resultId;
            if (textureId && maskId) {
                resultId = svc->textures->MakeTexture({textureId, maskId},
                    [&](IRenderer& gpu, auto tex, int&, int&) {
                        return gpu.ApplyMask(tex[0], tex[1], invert != 0);
                    });
            }

            if (textureId) JS_FreeCString(c, textureId);
            if (maskId) JS_FreeCString(c, maskId);
            return JSValue(c, HandOutTexture(c, resultId));
        }));

    gpuNS.SetProperty("applyInvert", runtime.NewFunction("applyInvert",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 2) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const char* textureId = JS_ToCString(c, argv[0]);
            int32_t channels;
            JS_ToInt32(c, &channels, argv[1]);

            std::string resultId;
            if (textureId) {
                resultId = svc->textures->MakeTexture({textureId},
                    [&](IRenderer& gpu, auto tex, int&, int&) { return gpu.ApplyInvert(tex[0], channels); });
                JS_FreeCString(c, textureId);
            }

            return JSValue(c, HandOutTexture(c, resultId));
        }));

    gpuNS.SetProperty("applyThreshold", runtime.NewFunction("applyThreshold",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 3) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const char* textureId = JS_ToCString(c, argv[0]);
            double threshold, smoothness;

            JS_ToFloat64(c, &threshold, argv[1]);
            JS_ToFloat64(c, &smoothness, argv[2]);

            std::string resultId;
            if (textureId) {
                resultId = svc->textures->MakeTexture({textureId},
                    [&](IRenderer& gpu, auto tex, int&, int&) {
                        return gpu.ApplyThreshold(
                            tex[0], static_cast<float>(threshold), static_cast<float>(smoothness));
                    });
                JS_FreeCString(c, textureId);
            }

            return JSValue(c, HandOutTexture(c, resultId));
        }));

    gpuNS.SetProperty("applyCrop", runtime.NewFunction("applyCrop",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 5) {
                return JSValue(c, JS_UNDEFINED);
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_UNDEFINED);
            }

            const char* textureId = JS_ToCString(c, argv[0]);
            double left, top, right, bottom;

            JS_ToFloat64(c, &left, argv[1]);
            JS_ToFloat64(c, &top, argv[2]);
            JS_ToFloat64(c, &right, argv[3]);
            JS_ToFloat64(c, &bottom, argv[4]);

            if (!textureId) {
                return JSValue(c, JS_UNDEFINED);
            }

            std::string resultId = svc->textures->MakeTexture({textureId},
                [&](IRenderer& gpu, auto tex, int& outW, int& outH) {
                    return gpu.ApplyCrop(
                        tex[0], static_cast<float>(left), static_cast<float>(top), static_cast<float>(right),
                        static_cast<float>(bottom), outW, outH);
                });
            JS_FreeCString(c, textureId);

            if (resultId.empty()) {
                return JSValue(c, JS_UNDEFINED);
            }

            // Return object with textureId + dimensions
            int width = 0, height = 0;
            svc->textures->GetTextureInfo(resultId, width, height);

            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "textureId", HandOutTexture(c, resultId));
            JS_SetPropertyStr(c, obj, "width", JS_NewInt32(c, width));
            JS_SetPropertyStr(c, obj, "height", JS_NewInt32(c, height));
            return JSValue(c, obj);
        }));

    gpuNS.SetProperty("cropExtendTexture", runtime.NewFunction("cropExtendTexture",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 5) {
                return JSValue(c, JS_UNDEFINED);
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_UNDEFINED);
            }

            const char* textureId = JS_ToCString(c, argv[0]);
            int32_t newWidth, newHeight, offsetX, offsetY;
            JS_ToInt32(c, &newWidth, argv[1]);
            JS_ToInt32(c, &newHeight, argv[2]);
            JS_ToInt32(c, &offsetX, argv[3]);
            JS_ToInt32(c, &offsetY, argv[4]);

            if (!textureId) {
                return JSValue(c, JS_UNDEFINED);
            }

            std::string resultId = svc->textures->MakeTexture({textureId},
                [&](IRenderer& gpu, auto tex, int& outW, int& outH) {
                    return gpu.CropExtendTexture(tex[0], newWidth, newHeight, offsetX, offsetY, outW, outH);
                });
            JS_FreeCString(c, textureId);

            if (resultId.empty()) {
                return JSValue(c, JS_UNDEFINED);
            }

            int width = 0, height = 0;
            svc->textures->GetTextureInfo(resultId, width, height);

            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "textureId", HandOutTexture(c, resultId));
            JS_SetPropertyStr(c, obj, "width", JS_NewInt32(c, width));
            JS_SetPropertyStr(c, obj, "height", JS_NewInt32(c, height));
            return JSValue(c, obj);
        }));

    gpuNS.SetProperty("applyComposite", runtime.NewFunction("applyComposite",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 2) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const char* baseId = JS_ToCString(c, argv[0]);
            const char* overlayId = JS_ToCString(c, argv[1]);

            std::string resultId;
            if (baseId && overlayId) {
                resultId = svc->textures->MakeTexture({baseId, overlayId},
                    [&](IRenderer& gpu, auto tex, int&, int&) { return gpu.ApplyComposite(tex[0], tex[1]); });
            }

            if (baseId) JS_FreeCString(c, baseId);
            if (overlayId) JS_FreeCString(c, overlayId);
            return JSValue(c, HandOutTexture(c, resultId));
        }));

    gpuNS.SetProperty("splitChannels", runtime.NewFunction("splitChannels",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) {
                return JSValue(c, JS_UNDEFINED);
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_UNDEFINED);
            }

            const char* textureId = JS_ToCString(c, argv[0]);
            if (!textureId) {
                return JSValue(c, JS_UNDEFINED);
            }

            std::string rId, gId, bId, aId;
            bool ok = svc->textures->ApplyChannelSplit(textureId, rId, gId, bId, aId);
            JS_FreeCString(c, textureId);

            if (!ok) {
                return JSValue(c, JS_UNDEFINED);
            }

            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "r", HandOutTexture(c, rId));
            JS_SetPropertyStr(c, obj, "g", HandOutTexture(c, gId));
            JS_SetPropertyStr(c, obj, "b", HandOutTexture(c, bId));
            JS_SetPropertyStr(c, obj, "a", HandOutTexture(c, aId));
            return JSValue(c, obj);
        }));

    gpuNS.SetProperty("mergeChannels", runtime.NewFunction("mergeChannels",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 6) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const char* rId = JS_ToCString(c, argv[0]);
            const char* gId = JS_ToCString(c, argv[1]);
            const char* bId = JS_ToCString(c, argv[2]);
            const char* aId = JS_ToCString(c, argv[3]);
            int32_t width, height;

            JS_ToInt32(c, &width, argv[4]);
            JS_ToInt32(c, &height, argv[5]);

            std::string resultId = svc->textures->MakeTexture(
                {TextureRegistry::Optional(rId ? rId : ""), TextureRegistry::Optional(gId ? gId : ""),
                 TextureRegistry::Optional(bId ? bId : ""), TextureRegistry::Optional(aId ? aId : "")},
                [&](IRenderer& gpu, auto tex, int& outW, int& outH) {
                    outW = width;
                    outH = height;
                    return gpu.ApplyChannelMerge(
                        tex[0], tex[1], tex[2], tex[3], width, height);
                });

            if (rId) JS_FreeCString(c, rId);
            if (gId) JS_FreeCString(c, gId);
            if (bId) JS_FreeCString(c, bId);
            if (aId) JS_FreeCString(c, aId);

            return JSValue(c, HandOutTexture(c, resultId));
        }));

    gpuNS.SetProperty("applyTile", runtime.NewFunction("applyTile",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 6) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const char* textureId = JS_ToCString(c, argv[0]);
            int32_t repeatX, repeatY, mirror;
            double offsetX, offsetY;

            JS_ToInt32(c, &repeatX, argv[1]);
            JS_ToInt32(c, &repeatY, argv[2]);
            JS_ToFloat64(c, &offsetX, argv[3]);
            JS_ToFloat64(c, &offsetY, argv[4]);
            JS_ToInt32(c, &mirror, argv[5]);

            std::string resultId;
            if (textureId) {
                resultId = svc->textures->MakeTexture({textureId},
                    [&](IRenderer& gpu, auto tex, int&, int&) {
                        return gpu.ApplyTile(
                            tex[0], repeatX, repeatY, static_cast<float>(offsetX),
                            static_cast<float>(offsetY), mirror != 0);
                    });
            }

            if (textureId) JS_FreeCString(c, textureId);
            return JSValue(c, HandOutTexture(c, resultId));
        }));

    gpuNS.SetProperty("applyGradientMap", runtime.NewFunction("applyGradientMap",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 2) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const char* textureId = JS_ToCString(c, argv[0]);

            // Read stops array
            ::JSValue lenVal = JS_GetPropertyStr(c, argv[1], "length");
            int32_t arrLen = 0;
            JS_ToInt32(c, &arrLen, lenVal);
            JS_FreeValue(c, lenVal);

            int stopCount = arrLen / 4;
            std::vector<float> stops(arrLen);
            for (int i = 0; i < arrLen; i++) {
                ::JSValue elem = JS_GetPropertyUint32(c, argv[1], i);
                double val;
                JS_ToFloat64(c, &val, elem);
                stops[i] = static_cast<float>(val);
                JS_FreeValue(c, elem);
            }

            // Optional: one alpha per stop (#1212). Missing or short: opaque.
            std::vector<float> alphas;
            if (argc >= 3 && JS_IsArray(argv[2])) {
                alphas.assign(static_cast<size_t>(std::max(0, stopCount)), 1.0f);
                for (int i = 0; i < stopCount; i++) {
                    ::JSValue elem = JS_GetPropertyUint32(c, argv[2], i);
                    double val = 1.0;
                    if (JS_IsNumber(elem)) JS_ToFloat64(c, &val, elem);
                    alphas[i] = static_cast<float>(std::max(0.0, std::min(1.0, val)));
                    JS_FreeValue(c, elem);
                }
            }

            std::string resultId;
            if (textureId) {
                resultId = svc->textures->MakeTexture({textureId},
                    [&](IRenderer& gpu, auto tex, int&, int&) {
                        return gpu.ApplyGradientMap(tex[0], stops.data(), stopCount,
                                                    alphas.empty() ? nullptr : alphas.data());
                    });
            }

            if (textureId) JS_FreeCString(c, textureId);
            return JSValue(c, HandOutTexture(c, resultId));
        }));


    gpuNS.SetProperty("applyFloodFillRandomGrayscale", runtime.NewFunction("applyFloodFillRandomGrayscale",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 4) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const char* textureId = JS_ToCString(c, argv[0]);

            double biasD = 0.0, rangeD = 0.0;
            int32_t seedI = 0;
            JS_ToFloat64(c, &biasD,  argv[1]);
            JS_ToFloat64(c, &rangeD, argv[2]);
            JS_ToInt32  (c, &seedI,  argv[3]);

            std::string resultId;
            if (textureId) {
                resultId = svc->textures->MakeTexture({textureId},
                    [&](IRenderer& gpu, auto tex, int&, int&) {
                        return gpu.ApplyFloodFillRandomGrayscale(
                            tex[0], static_cast<float>(biasD), static_cast<float>(rangeD),
                            static_cast<uint32_t>(seedI));
                    });
            }

            if (textureId) JS_FreeCString(c, textureId);
            return JSValue(c, HandOutTexture(c, resultId));
        }));

    gpuNS.SetProperty("applyHSLAdjust", runtime.NewFunction("applyHSLAdjust",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 7) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const char* textureId = JS_ToCString(c, argv[0]);
            double hue, saturation, lightness, targetHue, targetRange, targetFalloff;

            JS_ToFloat64(c, &hue, argv[1]);
            JS_ToFloat64(c, &saturation, argv[2]);
            JS_ToFloat64(c, &lightness, argv[3]);
            JS_ToFloat64(c, &targetHue, argv[4]);
            JS_ToFloat64(c, &targetRange, argv[5]);
            JS_ToFloat64(c, &targetFalloff, argv[6]);

            std::string resultId;
            if (textureId) {
                resultId = svc->textures->MakeTexture({textureId},
                    [&](IRenderer& gpu, auto tex, int&, int&) {
                        return gpu.ApplyHSLAdjust(
                            tex[0], static_cast<float>(hue), static_cast<float>(saturation),
                            static_cast<float>(lightness), static_cast<float>(targetHue),
                            static_cast<float>(targetRange), static_cast<float>(targetFalloff));
                    });
            }

            if (textureId) JS_FreeCString(c, textureId);
            return JSValue(c, HandOutTexture(c, resultId));
        }));

    gpuNS.SetProperty("applyWarp", runtime.NewFunction("applyWarp",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 3) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const char* sourceId = JS_ToCString(c, argv[0]);
            const char* dispId = JS_ToCString(c, argv[1]);
            double strength;

            JS_ToFloat64(c, &strength, argv[2]);
            // Optional 4th: read the source round the edge (a tiling image).
            const bool wrap = argc >= 4 && JS_ToBool(c, argv[3]) > 0;

            std::string resultId;
            if (sourceId && dispId) {
                resultId = svc->textures->MakeTexture({sourceId, dispId},
                    [&](IRenderer& gpu, auto tex, int&, int&) {
                        return gpu.ApplyWarp(tex[0], tex[1], static_cast<float>(strength), wrap);
                    });
            }

            if (sourceId) JS_FreeCString(c, sourceId);
            if (dispId) JS_FreeCString(c, dispId);
            return JSValue(c, HandOutTexture(c, resultId));
        }));

    gpuNS.SetProperty("createSDFShapeTexture", runtime.NewFunction("createSDFShapeTexture",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 15) {
                return JSValue(c, JS_UNDEFINED);
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_UNDEFINED);
            }

            int32_t width, height, shapeType;
            double size, edgeBand, rotation;
            double offsetX, offsetY;
            double paramA, paramB, paramC, paramD;

            JS_ToInt32(c, &width, argv[0]);
            JS_ToInt32(c, &height, argv[1]);
            JS_ToInt32(c, &shapeType, argv[2]);
            JS_ToFloat64(c, &size, argv[3]);
            JS_ToFloat64(c, &edgeBand, argv[4]);
            JS_ToFloat64(c, &rotation, argv[5]);
            JS_ToFloat64(c, &offsetX, argv[6]);
            JS_ToFloat64(c, &offsetY, argv[7]);
            JS_ToFloat64(c, &paramA, argv[8]);
            JS_ToFloat64(c, &paramB, argv[9]);
            JS_ToFloat64(c, &paramC, argv[10]);
            JS_ToFloat64(c, &paramD, argv[11]);

            Color fillColor = ColorBindings::GetColor(c, argv[12]);
            Color edgeColor = ColorBindings::GetColor(c, argv[13]);
            Color bgColor = ColorBindings::GetColor(c, argv[14]);

            std::string sdfId, imageId;
            bool ok = svc->textures->CreateSDFShapeTexture(
                width, height, shapeType,
                static_cast<float>(size),
                static_cast<float>(edgeBand),
                static_cast<float>(rotation),
                static_cast<float>(offsetX),
                static_cast<float>(offsetY),
                static_cast<float>(paramA),
                static_cast<float>(paramB),
                static_cast<float>(paramC),
                static_cast<float>(paramD),
                fillColor, edgeColor, bgColor,
                sdfId, imageId,
                // Optional: float32 (Bit Depth 32, the image at RGBA32F), stretch (an old board's per-axis space, #1213).
                argc >= 16 && JS_ToBool(c, argv[15]) > 0, argc >= 17 && JS_ToBool(c, argv[16]) > 0
            );

            if (!ok) {
                return JSValue(c, JS_UNDEFINED);
            }

            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "sdfTextureId", HandOutTexture(c, sdfId));
            JS_SetPropertyStr(c, obj, "imageTextureId", HandOutTexture(c, imageId));
            return JSValue(c, obj);
        }));

    // Brush painting operations

    gpuNS.SetProperty("createBlankTexture", runtime.NewFunction("createBlankTexture",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 6) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_NewString(c, ""));
            }

            int32_t width, height;
            double r, g, b, a;

            JS_ToInt32(c, &width, argv[0]);
            JS_ToInt32(c, &height, argv[1]);
            JS_ToFloat64(c, &r, argv[2]);
            JS_ToFloat64(c, &g, argv[3]);
            JS_ToFloat64(c, &b, argv[4]);
            JS_ToFloat64(c, &a, argv[5]);

            std::string id = svc->textures->CreateBlankTexture(
                width, height,
                static_cast<float>(r), static_cast<float>(g),
                static_cast<float>(b), static_cast<float>(a)
            );

            return JSValue(c, HandOutTexture(c, id));
        }));

    RegisterBrushOps(runtime, gpuNS);
    RegisterAnalysisOps(runtime, gpuNS);
    RegisterReadOps(runtime, gpuNS);
    RegisterFillOps(runtime, gpuNS);
    RegisterDrainageOps(runtime, gpuNS);
    RegisterRouteOps(runtime, gpuNS);
    RegisterScatterOps(runtime, gpuNS);

    gpuNS.SetProperty("blurTexture", runtime.NewFunction("blurTexture",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 2) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const char* textureId = JS_ToCString(c, argv[0]);
            double sigma;
            JS_ToFloat64(c, &sigma, argv[1]);

            std::string resultId;
            if (textureId) {
                resultId = svc->textures->MakeTexture({textureId},
                    [&](IRenderer& gpu, auto tex, int&, int&) {
                        return gpu.BlurTexture(tex[0], static_cast<float>(sigma));
                    });
                JS_FreeCString(c, textureId);
            }

            return JSValue(c, HandOutTexture(c, resultId));
        }));

    gpuNS.SetProperty("copyTexture", runtime.NewFunction("copyTexture",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const char* textureId = JS_ToCString(c, argv[0]);

            std::string resultId;
            if (textureId) {
                resultId = svc->textures->CopyTexture(textureId);
                JS_FreeCString(c, textureId);
            }

            return JSValue(c, HandOutTexture(c, resultId));
        }));

    gpuNS.SetProperty("buildMipChain", runtime.NewFunction("buildMipChain",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) return JSValue(c, JS_NewString(c, ""));
            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) return JSValue(c, JS_NewString(c, ""));
            const char* textureId = JS_ToCString(c, argv[0]);
            if (!textureId) return JSValue(c, JS_NewString(c, ""));
            std::string level0 = textureId;
            JS_FreeCString(c, textureId);
            // level0 first, then the authored levels.
            std::vector<TextureRegistry::Input> ids{level0};
            if (argc >= 2 && JS_IsArray(argv[1])) {
                int64_t len = 0;
                ::JSValue lengthVal = JS_GetPropertyStr(c, argv[1], "length");
                JS_ToInt64(c, &len, lengthVal);
                JS_FreeValue(c, lengthVal);
                for (int64_t i = 0; i < len; i++) {
                    ::JSValue elem = JS_GetPropertyUint32(c, argv[1], (uint32_t)i);
                    const char* id = JS_ToCString(c, elem);
                    ids.push_back(id ? id : "");
                    if (id) JS_FreeCString(c, id);
                    JS_FreeValue(c, elem);
                }
            }
            std::string resultId = svc->textures->MakeTexture(ids,
                [](IRenderer& gpu, auto tex, int&, int&) {
                    return gpu.BuildMipChain(tex[0], std::vector<void*>(tex.textures.begin() + 1, tex.textures.end()));
                });
            return JSValue(c, HandOutTexture(c, resultId));
        }));

    gpuNS.SetProperty("clearTexture", runtime.NewFunction("clearTexture",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 5) {
                return JSValue(c, JS_UNDEFINED);
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_UNDEFINED);
            }

            const char* textureId = JS_ToCString(c, argv[0]);
            double r, g, b, a;

            JS_ToFloat64(c, &r, argv[1]);
            JS_ToFloat64(c, &g, argv[2]);
            JS_ToFloat64(c, &b, argv[3]);
            JS_ToFloat64(c, &a, argv[4]);

            if (textureId) {
                svc->textures->ClearTexture(
                    textureId,
                    static_cast<float>(r), static_cast<float>(g),
                    static_cast<float>(b), static_cast<float>(a)
                );
                JS_FreeCString(c, textureId);
            }

            return JSValue(c, JS_UNDEFINED);
        }));

    gpuNS.SetProperty("rotateTexture90", runtime.NewFunction("rotateTexture90",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 2) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const char* textureId = JS_ToCString(c, argv[0]);
            int32_t clockwise;

            JS_ToInt32(c, &clockwise, argv[1]);

            std::string resultId;
            if (textureId) {
                resultId = svc->textures->MakeTexture({textureId},
                    [&](IRenderer& gpu, auto tex, int& outW, int& outH) {
                        std::swap(outW, outH);
                        return gpu.RotateTexture90(tex[0], clockwise != 0);
                    });
                JS_FreeCString(c, textureId);
            }

            return JSValue(c, HandOutTexture(c, resultId));
        }));

    gpuNS.SetProperty("resizeTexture", runtime.NewFunction("resizeTexture",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 3) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_NewString(c, ""));
            }

            const char* textureId = JS_ToCString(c, argv[0]);
            int32_t width, height;

            JS_ToInt32(c, &width, argv[1]);
            JS_ToInt32(c, &height, argv[2]);

            std::string resultId;
            if (textureId) {
                resultId = svc->textures->MakeTexture({textureId},
                    [&](IRenderer& gpu, auto tex, int& outW, int& outH) {
                        outW = width;
                        outH = height;
                        return gpu.ResizeTexture(tex[0], width, height);
                    });
                JS_FreeCString(c, textureId);
            }

            return JSValue(c, HandOutTexture(c, resultId));
        }));

    gpuNS.SetProperty("exportTexture", runtime.NewFunction("exportTexture",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 4) {
                return JSValue(c, JS_NewBool(c, 0));
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_NewBool(c, 0));
            }

            const char* textureId = JS_ToCString(c, argv[0]);
            const char* path = JS_ToCString(c, argv[1]);
            const char* format = JS_ToCString(c, argv[2]);
            int32_t quality;
            JS_ToInt32(c, &quality, argv[3]);
            // Optional 5th: the texture's RGB is already straight (the
            // Image Exporter's Alpha pack).
            const bool straight = argc >= 5 && JS_ToBool(c, argv[4]) == 1;

            bool success = false;
            if (textureId && path && format) {
                success = svc->textures->ExportTextureToFile(
                    textureId, path, format, quality, straight
                );
            }

            if (textureId) JS_FreeCString(c, textureId);
            if (path) JS_FreeCString(c, path);
            if (format) JS_FreeCString(c, format);

            return JSValue(c, JS_NewBool(c, success ? 1 : 0));
        }));

    gpuNS.SetProperty("compileAndRunShader", runtime.NewFunction("compileAndRunShader",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 8) {
                return JSValue(c, JS_UNDEFINED);
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_UNDEFINED);
            }

            const char* source = JS_ToCString(c, argv[0]);
            const char* inputTextureId = JS_ToCString(c, argv[1]);
            int32_t width, height;
            JS_ToInt32(c, &width, argv[2]);
            JS_ToInt32(c, &height, argv[3]);
            double px, py, pz, pw;
            JS_ToFloat64(c, &px, argv[4]);
            JS_ToFloat64(c, &py, argv[5]);
            JS_ToFloat64(c, &pz, argv[6]);
            JS_ToFloat64(c, &pw, argv[7]);

            // Parse optional additional texture IDs array (argv[8])
            std::vector<std::string> additionalTextureIds;
            if (argc >= 9 && JS_IsArray(argv[8])) {
                int64_t len = 0;
                ::JSValue lengthVal = JS_GetPropertyStr(c, argv[8], "length");
                JS_ToInt64(c, &len, lengthVal);
                JS_FreeValue(c, lengthVal);
                for (int64_t i = 0; i < len; i++) {
                    ::JSValue elem = JS_GetPropertyUint32(c, argv[8], (uint32_t)i);
                    const char* texId = JS_ToCString(c, elem);
                    additionalTextureIds.push_back(texId ? texId : "");
                    if (texId) JS_FreeCString(c, texId);
                    JS_FreeValue(c, elem);
                }
            }

            // Parse optional user uniforms array (argv[9])
            std::vector<float> userUniforms;
            if (argc >= 10 && JS_IsArray(argv[9])) {
                int64_t len = 0;
                ::JSValue lengthVal = JS_GetPropertyStr(c, argv[9], "length");
                JS_ToInt64(c, &len, lengthVal);
                JS_FreeValue(c, lengthVal);
                userUniforms.reserve(static_cast<size_t>(len));
                for (int64_t i = 0; i < len; i++) {
                    ::JSValue elem = JS_GetPropertyUint32(c, argv[9], (uint32_t)i);
                    double v = 0.0;
                    JS_ToFloat64(c, &v, elem);
                    userUniforms.push_back(static_cast<float>(v));
                    JS_FreeValue(c, elem);
                }
            }

            // Parse optional output format (argv[10]): 0=RGBA8 (default),
            // 1=RGBA16F, 2=MatchInput (#429).
            IRenderer::ShaderOutputFormat outputFormat = IRenderer::ShaderOutputFormat::RGBA8;
            if (argc >= 11 && JS_IsNumber(argv[10])) {
                int32_t fmt = 0;
                JS_ToInt32(c, &fmt, argv[10]);
                if (fmt == 1) outputFormat = IRenderer::ShaderOutputFormat::RGBA16F;
                else if (fmt == 2) outputFormat = IRenderer::ShaderOutputFormat::MatchInput;
                else if (fmt == 3) outputFormat = IRenderer::ShaderOutputFormat::RGBA32F;
            }

            TextureRegistry::ShaderCompileResult result;
            if (source) {
                result = svc->textures->CompileAndRunShader(
                    source,
                    inputTextureId ? inputTextureId : "",
                    width, height,
                    static_cast<float>(px), static_cast<float>(py),
                    static_cast<float>(pz), static_cast<float>(pw),
                    additionalTextureIds,
                    userUniforms,
                    outputFormat
                );
            } else {
                result.error = "Missing shader source";
            }

            if (source) JS_FreeCString(c, source);
            if (inputTextureId) JS_FreeCString(c, inputTextureId);

            // Return { textureId: string, error: string }
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "textureId",
                HandOutTexture(c, result.textureId));
            JS_SetPropertyStr(c, obj, "error",
                JS_NewString(c, result.error.c_str()));
            return JSValue(c, obj);
        }));

    gpuNS.SetProperty("storeRoundingProbe", runtime.NewFunction("storeRoundingProbe",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc) return JSValue(c, JS_UNDEFINED);
            const StoreRoundingProbe& p = svc->renderer->GetStoreRoundingProbe();
            static const char* kHalf[] = { "unprobed", "failed", "toward-zero", "nearest-even", "other" };
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "half", JS_NewString(c, kHalf[static_cast<int>(p.half)]));
            JS_SetPropertyStr(c, obj, "float32Exact", JS_NewBool(c, p.float32Exact));
            JS_SetPropertyStr(c, obj, "device", JS_NewString(c, p.device.c_str()));
            JS_SetPropertyStr(c, obj, "detail", JS_NewString(c, p.detail.c_str()));
            ::JSValue values = JS_NewArray(c);
            for (uint32_t i = 0; i < p.values.size(); ++i) {
                const StoreRoundingProbe::Value& v = p.values[i];
                ::JSValue o = JS_NewObject(c);
                JS_SetPropertyStr(c, o, "input", JS_NewFloat64(c, v.input));
                JS_SetPropertyStr(c, o, "stored16", JS_NewFloat64(c, v.stored16));
                JS_SetPropertyStr(c, o, "towardZero", JS_NewFloat64(c, v.towardZero));
                JS_SetPropertyStr(c, o, "nearestEven", JS_NewFloat64(c, v.nearestEven));
                JS_SetPropertyStr(c, o, "stored32", JS_NewFloat64(c, v.stored32));
                JS_SetPropertyUint32(c, values, i, o);
            }
            JS_SetPropertyStr(c, obj, "values", values);
            return JSValue(c, obj);
        }));

    SetTestOnlyProperty(gpuNS, "_forceFusedRoundFenceForTests", runtime.NewFunction("_forceFusedRoundFenceForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            if (svc && argc >= 1) svc->renderer->SetForceFusedRoundFenceForTests(JS_ToBool(c, argv[0]) != 0);
            return JSValue(c, JS_UNDEFINED);
        }));

    SetTestOnlyProperty(gpuNS, "_computeWriteRefusalsForTests", runtime.NewFunction("_computeWriteRefusalsForTests",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            return JSValue(c, JS_NewUint32(c, svc && svc->renderer ? svc->renderer->ComputeWriteRefusalsForTests() : 0));
        }));

    SetTestOnlyProperty(gpuNS, "_readFloatImageForTests", runtime.NewFunction("_readFloatImageForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->renderer || argc < 1) return JSValue(c, JS_UNDEFINED);
            const char* path = JS_ToCString(c, argv[0]);
            if (!path) return JSValue(c, JS_UNDEFINED);
            int w = 0, h = 0;
            std::vector<float> rgba;
            const bool ok = svc->renderer->ReadFloatImageForTests(path, w, h, rgba);
            JS_FreeCString(c, path);
            if (!ok) return JSValue(c, JS_UNDEFINED);
            ::JSValue buf = JS_NewArrayBufferCopy(c, reinterpret_cast<const uint8_t*>(rgba.data()), rgba.size() * sizeof(float));
            ::JSValue ctorArgs[3] = { buf, JS_UNDEFINED, JS_UNDEFINED };
            ::JSValue arr = JS_NewTypedArray(c, 3, ctorArgs, JS_TYPED_ARRAY_FLOAT32);
            JS_FreeValue(c, buf);
            ::JSValue o = JS_NewObject(c);
            JS_SetPropertyStr(c, o, "width", JS_NewInt32(c, w));
            JS_SetPropertyStr(c, o, "height", JS_NewInt32(c, h));
            JS_SetPropertyStr(c, o, "data", arr);
            return JSValue(c, o);
        }));

    magerieNS.SetProperty("gpu", std::move(gpuNS));
}

} // namespace magerie
