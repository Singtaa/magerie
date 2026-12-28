// magerie.gpu analysis ops: the per-key stats and the histograms that read
// small tables back, the histogram range that stays on the GPU (#1305), the
// Color Palette's, with and without the wait (#1307), and Flood Fill to
// Position / BBox Size / Gradient's key regions (#1306), split out of
// GPUBindings.cpp by feature (size cap).
#include "scripting/bindings/GPUBindings.h"
#include "scripting/bindings/BindingServices.h"
#include "scripting/bindings/RuntimeLedger.h"
#include "renderer/IRenderer.h"
#include "renderer/TextureRegistry.h"
#include "async/TaskQueue.h"
#include "scripting/HeldCallback.h"
#include <memory>
#include <string>
#include <vector>

namespace magerie {

namespace {

// A palette as gpu.extractColorPalette returns it: an array of colour objects.
::JSValue PaletteArray(JSContext* c, const std::vector<TextureRegistry::PaletteColor>& colors) {
    ::JSValue arr = JS_NewArray(c);
    for (size_t i = 0; i < colors.size(); i++) {
        const auto& col = colors[i];
        ::JSValue obj = JS_NewObject(c);
        JS_SetPropertyStr(c, obj, "r", JS_NewFloat64(c, col.r));
        JS_SetPropertyStr(c, obj, "g", JS_NewFloat64(c, col.g));
        JS_SetPropertyStr(c, obj, "b", JS_NewFloat64(c, col.b));
        JS_SetPropertyStr(c, obj, "a", JS_NewFloat64(c, col.a));
        JS_SetPropertyStr(c, obj, "weight", JS_NewFloat64(c, col.weight));
        JS_SetPropertyStr(c, obj, "lightness", JS_NewFloat64(c, col.lightness));
        JS_SetPropertyStr(c, obj, "chroma", JS_NewFloat64(c, col.chroma));
        JS_SetPropertyStr(c, obj, "hue", JS_NewFloat64(c, col.hue));
        JS_SetPropertyUint32(c, arr, (uint32_t)i, obj);
    }
    return arr;
}

// extractColorPaletteAsync's one-shot answer: the palette, or null.
void CallPalette(const std::shared_ptr<HeldCallback>& held, const std::vector<TextureRegistry::PaletteColor>* colors) {
    JSContext* c = held->Context();
    if (!c) return;
    ::JSValue arg = colors && !colors->empty() ? PaletteArray(c, *colors) : JS_NULL;
    ::JSValue result = held->Call(1, &arg);
    JS_FreeValue(c, result);
    JS_FreeValue(c, arg);
    held->Release();
}

// applyKeyRegions's answer: { textureId } (the caller's), { overflow: true },
// or null on failure.
::JSValue KeyRegionsResult(JSContext* c, const std::string& id, bool overflow) {
    if (overflow) {
        ::JSValue obj = JS_NewObject(c);
        JS_SetPropertyStr(c, obj, "overflow", JS_TRUE);
        return obj;
    }
    if (id.empty()) return JS_NULL;
    ::JSValue obj = JS_NewObject(c);
    JS_SetPropertyStr(c, obj, "textureId", HandOutTexture(c, id));
    return obj;
}

// The (textureId, mode, gradientSeed) arguments both forms share.
bool KeyRegionsArgs(JSContext* c, ::JSValue* argv, std::string& id, int32_t& mode, uint32_t& seed) {
    const char* textureId = JS_ToCString(c, argv[0]);
    if (!textureId) return false;
    id = textureId;
    JS_FreeCString(c, textureId);
    JS_ToInt32(c, &mode, argv[1]);
    JS_ToUint32(c, &seed, argv[2]);
    return true;
}

} // namespace

void GPUBindings::RegisterAnalysisOps(JSRuntime& runtime, JSValue& gpuNS) {
    gpuNS.SetProperty("computeKeyStats", runtime.NewFunction("computeKeyStats",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) return JSValue(c, JS_NULL);

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) return JSValue(c, JS_NULL);

            const char* textureId = JS_ToCString(c, argv[0]);
            if (!textureId) return JSValue(c, JS_NULL);

            std::vector<IRenderer::KeyStatsEntry> stats;
            const bool ok = svc->textures->ComputeKeyStats(textureId, stats);
            JS_FreeCString(c, textureId);
            if (!ok) return JSValue(c, JS_NULL);

            ::JSValue keys = JS_NewArray(c);
            ::JSValue counts = JS_NewArray(c);
            ::JSValue sumX = JS_NewArray(c);
            ::JSValue sumY = JS_NewArray(c);
            ::JSValue minX = JS_NewArray(c);
            ::JSValue minY = JS_NewArray(c);
            ::JSValue maxX = JS_NewArray(c);
            ::JSValue maxY = JS_NewArray(c);
            for (uint32_t i = 0; i < stats.size(); i++) {
                const auto& e = stats[i];
                JS_SetPropertyUint32(c, keys, i, JS_NewInt32(c, (int32_t)e.key));
                JS_SetPropertyUint32(c, counts, i, JS_NewFloat64(c, (double)e.count));
                JS_SetPropertyUint32(c, sumX, i, JS_NewFloat64(c, (double)e.sumX));
                JS_SetPropertyUint32(c, sumY, i, JS_NewFloat64(c, (double)e.sumY));
                JS_SetPropertyUint32(c, minX, i, JS_NewInt32(c, (int32_t)e.minX));
                JS_SetPropertyUint32(c, minY, i, JS_NewInt32(c, (int32_t)e.minY));
                JS_SetPropertyUint32(c, maxX, i, JS_NewInt32(c, (int32_t)e.maxX));
                JS_SetPropertyUint32(c, maxY, i, JS_NewInt32(c, (int32_t)e.maxY));
            }
            ::JSValue result = JS_NewObject(c);
            JS_SetPropertyStr(c, result, "keys", keys);
            JS_SetPropertyStr(c, result, "counts", counts);
            JS_SetPropertyStr(c, result, "sumX", sumX);
            JS_SetPropertyStr(c, result, "sumY", sumY);
            JS_SetPropertyStr(c, result, "minX", minX);
            JS_SetPropertyStr(c, result, "minY", minY);
            JS_SetPropertyStr(c, result, "maxX", maxX);
            JS_SetPropertyStr(c, result, "maxY", maxY);
            return JSValue(c, result);
        }));

    gpuNS.SetProperty("computeHistogram", runtime.NewFunction("computeHistogram",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) return JSValue(c, JS_NULL);

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) return JSValue(c, JS_NULL);

            const char* textureId = JS_ToCString(c, argv[0]);
            if (!textureId) return JSValue(c, JS_NULL);

            int channel = 0;
            if (argc >= 2) JS_ToInt32(c, &channel, argv[1]);

            std::vector<uint32_t> bins;
            const bool ok = svc->textures->ComputeHistogram(textureId, channel, bins);
            JS_FreeCString(c, textureId);
            if (!ok || bins.size() != 256) return JSValue(c, JS_NULL);

            ::JSValue result = JS_NewArray(c);
            for (uint32_t i = 0; i < 256; i++) {
                JS_SetPropertyUint32(c, result, i, JS_NewFloat64(c, (double)bins[i]));
            }
            return JSValue(c, result);
        }));

    // Auto Levels' 2x1 stats texture from the histogram, on the GPU (#1305):
    // computeHistogram's range without its readback.
    gpuNS.SetProperty("computeHistogramRange", runtime.NewFunction("computeHistogramRange",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 2) return JSValue(c, JS_NewString(c, ""));
            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) return JSValue(c, JS_NewString(c, ""));

            const char* srcId = JS_ToCString(c, argv[0]);
            int32_t mode = 0;
            JS_ToInt32(c, &mode, argv[1]);

            std::string resultId;
            if (srcId) {
                resultId = svc->textures->MakeTexture({srcId},
                    [&](IRenderer& gpu, auto tex, int& w, int& h) {
                        w = 2;
                        h = 1;
                        return gpu.ComputeHistogramRange(tex[0], static_cast<int>(mode));
                    });
            }

            if (srcId) JS_FreeCString(c, srcId);
            return JSValue(c, HandOutTexture(c, resultId));
        }));

    // Match Histogram's 256x1 table (IRenderer::ComputeHistogramMatch), on
    // the GPU: reference "" matches to the low / mid / high targets.
    gpuNS.SetProperty("computeHistogramMatch", runtime.NewFunction("computeHistogramMatch",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 6) return JSValue(c, JS_NewString(c, ""));
            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) return JSValue(c, JS_NewString(c, ""));

            const char* srcId = JS_ToCString(c, argv[0]);
            const char* refId = JS_ToCString(c, argv[1]);
            int32_t mode = 0;
            double low = 0.05, mid = 0.5, high = 0.95;
            JS_ToInt32(c, &mode, argv[2]);
            JS_ToFloat64(c, &low, argv[3]);
            JS_ToFloat64(c, &mid, argv[4]);
            JS_ToFloat64(c, &high, argv[5]);

            std::string resultId;
            if (srcId) {
                resultId = svc->textures->MakeTexture({srcId, TextureRegistry::Optional(refId ? refId : "")},
                    [&](IRenderer& gpu, auto tex, int& w, int& h) {
                        w = 256;
                        h = 1;
                        return gpu.ComputeHistogramMatch(tex[0], tex[1], static_cast<int>(mode),
                            static_cast<float>(low), static_cast<float>(mid), static_cast<float>(high));
                    });
            }

            if (srcId) JS_FreeCString(c, srcId);
            if (refId) JS_FreeCString(c, refId);
            return JSValue(c, HandOutTexture(c, resultId));
        }));

    // Flood Fill's region labels (IRenderer::LabelComponents): three passes
    // at any size and shape, the input's size, RGBA8.
    gpuNS.SetProperty("labelComponents", runtime.NewFunction("labelComponents",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 3) return JSValue(c, JS_NewString(c, ""));
            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) return JSValue(c, JS_NewString(c, ""));

            const char* srcId = JS_ToCString(c, argv[0]);
            double threshold = 0.5;
            int32_t connectivity = 8;
            JS_ToFloat64(c, &threshold, argv[1]);
            JS_ToInt32(c, &connectivity, argv[2]);

            std::string resultId;
            if (srcId) {
                resultId = svc->textures->MakeTexture({srcId},
                    [&](IRenderer& gpu, auto tex, int&, int&) {
                        return gpu.LabelComponents(tex[0], static_cast<float>(threshold), static_cast<int>(connectivity));
                    });
            }

            if (srcId) JS_FreeCString(c, srcId);
            return JSValue(c, HandOutTexture(c, resultId));
        }));

    gpuNS.SetProperty("extractColorPalette", runtime.NewFunction("extractColorPalette",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 5) return JSValue(c, JS_UNDEFINED);

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) return JSValue(c, JS_UNDEFINED);

            const char* textureId = JS_ToCString(c, argv[0]);
            if (!textureId) return JSValue(c, JS_UNDEFINED);

            int32_t downsampleSize, k, sortMode, ignoreTransparentInt;
            JS_ToInt32(c, &downsampleSize, argv[1]);
            JS_ToInt32(c, &k, argv[2]);
            JS_ToInt32(c, &sortMode, argv[3]);
            ignoreTransparentInt = JS_ToBool(c, argv[4]);

            auto colors = svc->textures->ExtractColorPalette(
                textureId, downsampleSize, k,
                ignoreTransparentInt != 0, sortMode
            );
            JS_FreeCString(c, textureId);

            if (colors.empty()) return JSValue(c, JS_UNDEFINED);
            return JSValue(c, PaletteArray(c, colors));
        }));

    // #1307: extractColorPalette without the wait. The downsample's copy is
    // queued (TextureRegistry::RequestDownsample) and lands on a later
    // frame; k-means then runs on a worker, and the callback gets the
    // palette (or null) on the main thread.
    gpuNS.SetProperty("extractColorPaletteAsync", runtime.NewFunction("extractColorPaletteAsync",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 6 || !JS_IsFunction(c, argv[5])) return JSValue(c, JS_UNDEFINED);
            // Every way out answers the callback once: a caller awaits it.
            auto held = HoldJSCallback(c, JS_DupValue(c, argv[5]), "gpu.extractColorPaletteAsync callback");
            const BindingServices* svc = JSRuntime::Services(c);
            const char* textureId = JS_ToCString(c, argv[0]);
            if (!svc || !svc->textures || !svc->tasks || !textureId) {
                if (textureId) JS_FreeCString(c, textureId);
                CallPalette(held, nullptr);
                return JSValue(c, JS_UNDEFINED);
            }
            const std::string id = textureId;
            JS_FreeCString(c, textureId);
            int32_t size = 0, k = 0, sortMode = 0;
            JS_ToInt32(c, &size, argv[1]);
            JS_ToInt32(c, &k, argv[2]);
            JS_ToInt32(c, &sortMode, argv[3]);
            const bool ignoreTransparent = JS_ToBool(c, argv[4]) != 0;
            TaskQueue* tasks = svc->tasks;
            svc->textures->RequestDownsample(id, size,
                [held, tasks, size, k, sortMode, ignoreTransparent](bool ok, std::vector<uint8_t>& rgba) {
                    if (!ok) { CallPalette(held, nullptr); return; }
                    auto pixels = std::make_shared<std::vector<uint8_t>>(std::move(rgba));
                    tasks->Submit<std::vector<TextureRegistry::PaletteColor>>(
                        [pixels, size, k, sortMode, ignoreTransparent]() {
                            return TextureRegistry::PaletteFromPixels(pixels->data(), size * size, k, ignoreTransparent, sortMode);
                        },
                        [held](std::vector<TextureRegistry::PaletteColor> colors) { CallPalette(held, &colors); },
                        nullptr, "colorPalette");
                });
            return JSValue(c, JS_UNDEFINED);
        }));

    gpuNS.SetProperty("applyKeyRegions", runtime.NewFunction("applyKeyRegions",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            std::string id;
            int32_t mode = 0;
            uint32_t seed = 0;
            if (argc < 3 || !svc || !svc->textures || !KeyRegionsArgs(c, argv, id, mode, seed)) {
                return JSValue(c, JS_NULL);
            }
            ::JSValue result = JS_NULL;
            svc->textures->ApplyKeyRegions(id, mode, seed, true,
                [c, &result](const std::string& out, bool overflow) { result = KeyRegionsResult(c, out, overflow); });
            return JSValue(c, result);
        }));

    gpuNS.SetProperty("applyKeyRegionsAsync", runtime.NewFunction("applyKeyRegionsAsync",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 4 || !JS_IsFunction(c, argv[3])) return JSValue(c, JS_UNDEFINED);
            // Every way out answers the callback once: a caller awaits it.
            auto held = HoldJSCallback(c, JS_DupValue(c, argv[3]), "gpu.applyKeyRegionsAsync callback");
            auto answer = [held](const std::string& out, bool overflow) {
                JSContext* ctx = held->Context();
                if (!ctx) return;
                ::JSValue arg = KeyRegionsResult(ctx, out, overflow);
                ::JSValue r = held->Call(1, &arg);
                JS_FreeValue(ctx, r);
                JS_FreeValue(ctx, arg);
                held->Release();
            };
            const BindingServices* svc = JSRuntime::Services(c);
            std::string id;
            int32_t mode = 0;
            uint32_t seed = 0;
            if (!svc || !svc->textures || !KeyRegionsArgs(c, argv, id, mode, seed)) {
                answer("", false);
                return JSValue(c, JS_UNDEFINED);
            }
            svc->textures->ApplyKeyRegions(id, mode, seed, false, answer);
            return JSValue(c, JS_UNDEFINED);
        }));
}

} // namespace magerie
