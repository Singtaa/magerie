// magerie.gpu brush ops: the dab kernels and the watercolor post-stroke
// edges, split out of GPUBindings.cpp by feature (#922 M30 size cap).
#include "scripting/bindings/GPUBindings.h"
#include "scripting/bindings/BindingServices.h"
#include "renderer/IRenderer.h"
#include "renderer/TextureRegistry.h"
#include <string>
#include <vector>

namespace magerie {

void GPUBindings::RegisterBrushOps(JSRuntime& runtime, JSValue& gpuNS) {
    gpuNS.SetProperty("brushStamp", runtime.NewFunction("brushStamp",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 11) {
                return JSValue(c, JS_UNDEFINED);
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_UNDEFINED);
            }

            const char* textureId = JS_ToCString(c, argv[0]);
            double x, y, radius, hardness, r, g, b, a, opacity;
            int32_t blendMode;
            int32_t renderingMode = 0;

            JS_ToFloat64(c, &x, argv[1]);
            JS_ToFloat64(c, &y, argv[2]);
            JS_ToFloat64(c, &radius, argv[3]);
            JS_ToFloat64(c, &hardness, argv[4]);
            JS_ToFloat64(c, &r, argv[5]);
            JS_ToFloat64(c, &g, argv[6]);
            JS_ToFloat64(c, &b, argv[7]);
            JS_ToFloat64(c, &a, argv[8]);
            JS_ToFloat64(c, &opacity, argv[9]);
            JS_ToInt32(c, &blendMode, argv[10]);
            if (argc >= 12) {
                JS_ToInt32(c, &renderingMode, argv[11]);
            }

            // Optional grain texture parameters (argv[12..16])
            std::string grainTexId;
            double grainDepth = 0.0, grainScale = 1.0, grade = 0.0;
            int32_t grainMode = 0;
            if (argc >= 13) {
                const char* gid = JS_ToCString(c, argv[12]);
                if (gid) { grainTexId = gid; JS_FreeCString(c, gid); }
            }
            if (argc >= 14) JS_ToFloat64(c, &grainDepth, argv[13]);
            if (argc >= 15) JS_ToFloat64(c, &grainScale, argv[14]);
            if (argc >= 16) JS_ToInt32(c, &grainMode, argv[15]);
            if (argc >= 17) JS_ToFloat64(c, &grade, argv[16]);

            // Optional selection mask (argv[17])
            std::string maskTexId;
            if (argc >= 18) {
                const char* mid = JS_ToCString(c, argv[17]);
                if (mid) { maskTexId = mid; JS_FreeCString(c, mid); }
            }

            // Optional intra-stroke buildup rate (argv[18], #552). Default 0
            // = classic flat Glaze.
            double buildup = 0.0;
            if (argc >= 19) JS_ToFloat64(c, &buildup, argv[18]);

            // Optional grain application mode (argv[19]): 0 = multiply, 1 =
            // height/stencil (#552 rework).
            int32_t grainApply = 0;
            if (argc >= 20) JS_ToInt32(c, &grainApply, argv[19]);

            // Optional grain-detail mip bias (argv[20]): 0..1 -> 0..-2 mips,
            // 0.5 = the tuned default (#552).
            double grainDetail = 0.5;
            if (argc >= 21) JS_ToFloat64(c, &grainDetail, argv[20]);

            // Optional pressure-crush depth floor (argv[21]); -1 = follow
            // grainDepth (#552).
            double grainDepthMin = -1.0;
            if (argc >= 22) JS_ToFloat64(c, &grainDepthMin, argv[21]);

            if (textureId) {
                svc->textures->WriteTexture(textureId,
                    {TextureRegistry::Optional(grainTexId), TextureRegistry::Optional(maskTexId)},
                    [&](IRenderer& gpu, void* dest, auto tex) {
                        const auto [grainW, grainH] = tex.Size(0);
                        gpu.BrushStamp(
                            dest,
                            static_cast<float>(x), static_cast<float>(y),
                            static_cast<float>(radius), static_cast<float>(hardness),
                            static_cast<float>(r), static_cast<float>(g),
                            static_cast<float>(b), static_cast<float>(a),
                            static_cast<float>(opacity), blendMode, renderingMode,
                            tex[0], grainW, grainH,
                            static_cast<float>(grainDepth), static_cast<float>(grainScale),
                            grainMode, static_cast<float>(grade),
                            tex[1],
                            // JS gpu API doesn't expose per-stroke grain offset: pass
                            // 0 so gpu.brushStamp stays deterministic (Canvas owns the
                            // per-stroke randomisation).
                            0.0f, 0.0f,
                            static_cast<float>(buildup), grainApply,
                            static_cast<float>(grainDetail),
                            static_cast<float>(grainDepthMin)
                        );
                        return true;
                    });
                JS_FreeCString(c, textureId);
            }

            return JSValue(c, JS_UNDEFINED);
        }));

    gpuNS.SetProperty("brushSmudge", runtime.NewFunction("brushSmudge",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 9) {
                return JSValue(c, JS_UNDEFINED);
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_UNDEFINED);
            }

            const char* textureId = JS_ToCString(c, argv[0]);
            double curX, curY, prevX, prevY, radius, hardness, strength, opacity;

            JS_ToFloat64(c, &curX, argv[1]);
            JS_ToFloat64(c, &curY, argv[2]);
            JS_ToFloat64(c, &prevX, argv[3]);
            JS_ToFloat64(c, &prevY, argv[4]);
            JS_ToFloat64(c, &radius, argv[5]);
            JS_ToFloat64(c, &hardness, argv[6]);
            JS_ToFloat64(c, &strength, argv[7]);
            JS_ToFloat64(c, &opacity, argv[8]);

            std::string maskTexId;
            if (argc >= 10) {
                const char* mid = JS_ToCString(c, argv[9]);
                if (mid) { maskTexId = mid; JS_FreeCString(c, mid); }
            }

            if (textureId) {
                svc->textures->WriteTexture(textureId, {TextureRegistry::Optional(maskTexId)},
                    [&](IRenderer& gpu, void* dest, auto tex) {
                        gpu.BrushSmudge(
                            dest, static_cast<float>(curX), static_cast<float>(curY),
                            static_cast<float>(prevX), static_cast<float>(prevY), static_cast<float>(radius),
                            static_cast<float>(hardness), static_cast<float>(strength),
                            static_cast<float>(opacity), tex[0]);
                        return true;
                    });
                JS_FreeCString(c, textureId);
            }

            return JSValue(c, JS_UNDEFINED);
        }));

    gpuNS.SetProperty("brushStampTextured", runtime.NewFunction("brushStampTextured",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 13) {
                return JSValue(c, JS_UNDEFINED);
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_UNDEFINED);
            }

            const char* canvasId = JS_ToCString(c, argv[0]);
            const char* shapeTexId = JS_ToCString(c, argv[1]);
            double x, y, radius, hardness, r, g, b, a, opacity, rotation;
            int32_t blendMode;
            int32_t renderingMode = 0;

            JS_ToFloat64(c, &x, argv[2]);
            JS_ToFloat64(c, &y, argv[3]);
            JS_ToFloat64(c, &radius, argv[4]);
            JS_ToFloat64(c, &hardness, argv[5]);
            JS_ToFloat64(c, &r, argv[6]);
            JS_ToFloat64(c, &g, argv[7]);
            JS_ToFloat64(c, &b, argv[8]);
            JS_ToFloat64(c, &a, argv[9]);
            JS_ToFloat64(c, &opacity, argv[10]);
            JS_ToInt32(c, &blendMode, argv[11]);
            JS_ToFloat64(c, &rotation, argv[12]);
            if (argc >= 14) {
                JS_ToInt32(c, &renderingMode, argv[13]);
            }

            // Optional grain texture parameters (argv[14..18])
            std::string grainTexId;
            double grainDepth = 0.0, grainScale = 1.0, grade = 0.0;
            int32_t grainMode = 0;
            if (argc >= 15) {
                const char* gid = JS_ToCString(c, argv[14]);
                if (gid) { grainTexId = gid; JS_FreeCString(c, gid); }
            }
            if (argc >= 16) JS_ToFloat64(c, &grainDepth, argv[15]);
            if (argc >= 17) JS_ToFloat64(c, &grainScale, argv[16]);
            if (argc >= 18) JS_ToInt32(c, &grainMode, argv[17]);
            if (argc >= 19) JS_ToFloat64(c, &grade, argv[18]);

            // Optional selection mask (argv[19])
            std::string maskTexId;
            if (argc >= 20) {
                const char* mid = JS_ToCString(c, argv[19]);
                if (mid) { maskTexId = mid; JS_FreeCString(c, mid); }
            }

            // Optional shape transform: roundness (argv[20]), flipX (argv[21]),
            // flipY (argv[22]). Default to circle / no flip so existing callers
            // are unaffected.
            double roundness = 1.0;
            int32_t flipX = 0, flipY = 0;
            if (argc >= 21) JS_ToFloat64(c, &roundness, argv[20]);
            if (argc >= 22) JS_ToInt32(c, &flipX, argv[21]);
            if (argc >= 23) JS_ToInt32(c, &flipY, argv[22]);

            // Optional intra-stroke buildup rate (argv[23], #552).
            double buildup = 0.0;
            if (argc >= 24) JS_ToFloat64(c, &buildup, argv[23]);

            // Optional grain application mode (argv[24]): 0 = multiply, 1 =
            // height/stencil (#552 rework).
            int32_t grainApply = 0;
            if (argc >= 25) JS_ToInt32(c, &grainApply, argv[24]);

            // Optional grain-detail mip bias (argv[25]): 0..1 -> 0..-2 mips,
            // 0.5 = the tuned default (#552).
            double grainDetail = 0.5;
            if (argc >= 26) JS_ToFloat64(c, &grainDetail, argv[25]);

            // Optional pressure-crush depth floor (argv[26]); -1 = follow
            // grainDepth (#552).
            double grainDepthMin = -1.0;
            if (argc >= 27) JS_ToFloat64(c, &grainDepthMin, argv[26]);

            if (canvasId && shapeTexId) {
                svc->textures->WriteTexture(canvasId,
                    {shapeTexId, TextureRegistry::Optional(grainTexId), TextureRegistry::Optional(maskTexId)},
                    [&](IRenderer& gpu, void* dest, auto tex) {
                        const auto [grainW, grainH] = tex.Size(1);
                        gpu.BrushStampTextured(
                            dest, tex[0],
                            static_cast<float>(x), static_cast<float>(y),
                            static_cast<float>(radius), static_cast<float>(hardness),
                            static_cast<float>(r), static_cast<float>(g),
                            static_cast<float>(b), static_cast<float>(a),
                            static_cast<float>(opacity), blendMode,
                            static_cast<float>(rotation),
                            renderingMode,
                            tex[1], grainW, grainH,
                            static_cast<float>(grainDepth), static_cast<float>(grainScale),
                            grainMode, static_cast<float>(grade),
                            tex[2],
                            static_cast<float>(roundness), flipX != 0, flipY != 0,
                            // JS gpu API doesn't expose per-stroke grain offset.
                            0.0f, 0.0f,
                            static_cast<float>(buildup), grainApply,
                            static_cast<float>(grainDetail),
                            static_cast<float>(grainDepthMin)
                        );
                        return true;
                    });
            }

            if (canvasId) JS_FreeCString(c, canvasId);
            if (shapeTexId) JS_FreeCString(c, shapeTexId);

            return JSValue(c, JS_UNDEFINED);
        }));

    gpuNS.SetProperty("brushStampBatch", runtime.NewFunction("brushStampBatch",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 9) {
                return JSValue(c, JS_UNDEFINED);
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_UNDEFINED);
            }

            const char* textureId = JS_ToCString(c, argv[0]);
            double hardness, r, g, b, a;
            int32_t blendMode, dabCount;
            int32_t renderingMode = 0;

            JS_ToFloat64(c, &hardness, argv[1]);
            JS_ToFloat64(c, &r, argv[2]);
            JS_ToFloat64(c, &g, argv[3]);
            JS_ToFloat64(c, &b, argv[4]);
            JS_ToFloat64(c, &a, argv[5]);
            JS_ToInt32(c, &blendMode, argv[6]);
            JS_ToInt32(c, &dabCount, argv[7]);
            if (argc >= 10) {
                JS_ToInt32(c, &renderingMode, argv[9]);
            }

            // Optional grain texture parameters (argv[10..14])
            std::string grainTexId;
            double grainDepth = 0.0, grainScale = 1.0, grade = 0.0;
            int32_t grainMode = 0;
            if (argc >= 11) {
                const char* gid = JS_ToCString(c, argv[10]);
                if (gid) { grainTexId = gid; JS_FreeCString(c, gid); }
            }
            if (argc >= 12) JS_ToFloat64(c, &grainDepth, argv[11]);
            if (argc >= 13) JS_ToFloat64(c, &grainScale, argv[12]);
            if (argc >= 14) JS_ToInt32(c, &grainMode, argv[13]);
            if (argc >= 15) JS_ToFloat64(c, &grade, argv[14]);

            // Optional selection mask (argv[15])
            std::string maskTexId;
            if (argc >= 16) {
                const char* mid = JS_ToCString(c, argv[15]);
                if (mid) { maskTexId = mid; JS_FreeCString(c, mid); }
            }

            if (textureId && dabCount > 0) {
                ::JSValue dabArray = argv[8];
                std::vector<float> xs(dabCount), ys(dabCount), sizes(dabCount), opacities(dabCount);

                for (int i = 0; i < dabCount; i++) {
                    ::JSValue xv = JS_GetPropertyUint32(c, dabArray, i * 4);
                    ::JSValue yv = JS_GetPropertyUint32(c, dabArray, i * 4 + 1);
                    ::JSValue sv = JS_GetPropertyUint32(c, dabArray, i * 4 + 2);
                    ::JSValue ov = JS_GetPropertyUint32(c, dabArray, i * 4 + 3);
                    double dx, dy, ds, dop;
                    JS_ToFloat64(c, &dx, xv);
                    JS_ToFloat64(c, &dy, yv);
                    JS_ToFloat64(c, &ds, sv);
                    JS_ToFloat64(c, &dop, ov);
                    xs[i] = static_cast<float>(dx);
                    ys[i] = static_cast<float>(dy);
                    sizes[i] = static_cast<float>(ds);
                    opacities[i] = static_cast<float>(dop);
                    JS_FreeValue(c, xv);
                    JS_FreeValue(c, yv);
                    JS_FreeValue(c, sv);
                    JS_FreeValue(c, ov);
                }

                if (dabCount > 0) svc->textures->WriteTexture(textureId,
                    {TextureRegistry::Optional(grainTexId), TextureRegistry::Optional(maskTexId)},
                    [&](IRenderer& gpu, void* dest, auto tex) {
                        gpu.BrushStampBatch(
                            dest, dabCount, xs.data(), ys.data(), sizes.data(), opacities.data(),
                            static_cast<float>(hardness), static_cast<float>(r), static_cast<float>(g),
                            static_cast<float>(b), static_cast<float>(a), blendMode, renderingMode, tex[0],
                            static_cast<float>(grainDepth), static_cast<float>(grainScale), grainMode,
                            static_cast<float>(grade), tex[1]);
                        return true;
                    });
            }

            if (textureId) JS_FreeCString(c, textureId);
            return JSValue(c, JS_UNDEFINED);
        }));

    gpuNS.SetProperty("brushStampTexturedBatch", runtime.NewFunction("brushStampTexturedBatch",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 11) {
                return JSValue(c, JS_UNDEFINED);
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_UNDEFINED);
            }

            const char* canvasId = JS_ToCString(c, argv[0]);
            const char* shapeTexId = JS_ToCString(c, argv[1]);
            double hardness, r, g, b, a;
            int32_t blendMode, dabCount;
            int32_t renderingMode = 0;

            JS_ToFloat64(c, &hardness, argv[2]);
            JS_ToFloat64(c, &r, argv[3]);
            JS_ToFloat64(c, &g, argv[4]);
            JS_ToFloat64(c, &b, argv[5]);
            JS_ToFloat64(c, &a, argv[6]);
            JS_ToInt32(c, &blendMode, argv[7]);
            JS_ToInt32(c, &dabCount, argv[8]);
            if (argc >= 12) {
                JS_ToInt32(c, &renderingMode, argv[11]);
            }

            // Optional grain texture parameters (argv[12..16])
            std::string grainTexId;
            double grainDepth = 0.0, grainScale = 1.0, grade = 0.0;
            int32_t grainMode = 0;
            if (argc >= 13) {
                const char* gid = JS_ToCString(c, argv[12]);
                if (gid) { grainTexId = gid; JS_FreeCString(c, gid); }
            }
            if (argc >= 14) JS_ToFloat64(c, &grainDepth, argv[13]);
            if (argc >= 15) JS_ToFloat64(c, &grainScale, argv[14]);
            if (argc >= 16) JS_ToInt32(c, &grainMode, argv[15]);
            if (argc >= 17) JS_ToFloat64(c, &grade, argv[16]);

            // Optional selection mask (argv[17])
            std::string maskTexId;
            if (argc >= 18) {
                const char* mid = JS_ToCString(c, argv[17]);
                if (mid) { maskTexId = mid; JS_FreeCString(c, mid); }
            }

            if (canvasId && shapeTexId && dabCount > 0) {
                ::JSValue dabArray = argv[9];
                ::JSValue rotArray = argv[10];
                std::vector<float> xs(dabCount), ys(dabCount), sizes(dabCount), opacities(dabCount), rotations(dabCount);

                for (int i = 0; i < dabCount; i++) {
                    ::JSValue xv = JS_GetPropertyUint32(c, dabArray, i * 4);
                    ::JSValue yv = JS_GetPropertyUint32(c, dabArray, i * 4 + 1);
                    ::JSValue sv = JS_GetPropertyUint32(c, dabArray, i * 4 + 2);
                    ::JSValue ov = JS_GetPropertyUint32(c, dabArray, i * 4 + 3);
                    ::JSValue rv = JS_GetPropertyUint32(c, rotArray, i);
                    double dx, dy, ds, dop, drot;
                    JS_ToFloat64(c, &dx, xv);
                    JS_ToFloat64(c, &dy, yv);
                    JS_ToFloat64(c, &ds, sv);
                    JS_ToFloat64(c, &dop, ov);
                    JS_ToFloat64(c, &drot, rv);
                    xs[i] = static_cast<float>(dx);
                    ys[i] = static_cast<float>(dy);
                    sizes[i] = static_cast<float>(ds);
                    opacities[i] = static_cast<float>(dop);
                    rotations[i] = static_cast<float>(drot);
                    JS_FreeValue(c, xv);
                    JS_FreeValue(c, yv);
                    JS_FreeValue(c, sv);
                    JS_FreeValue(c, ov);
                    JS_FreeValue(c, rv);
                }

                if (dabCount > 0) svc->textures->WriteTexture(canvasId,
                    {shapeTexId, TextureRegistry::Optional(grainTexId), TextureRegistry::Optional(maskTexId)},
                    [&](IRenderer& gpu, void* dest, auto tex) {
                        gpu.BrushStampTexturedBatch(
                            dest, tex[0], dabCount, xs.data(), ys.data(), sizes.data(), opacities.data(),
                            rotations.data(), static_cast<float>(hardness), static_cast<float>(r),
                            static_cast<float>(g), static_cast<float>(b), static_cast<float>(a), blendMode,
                            renderingMode, tex[1], static_cast<float>(grainDepth),
                            static_cast<float>(grainScale), grainMode, static_cast<float>(grade), tex[2]);
                        return true;
                    });
            }

            if (canvasId) JS_FreeCString(c, canvasId);
            if (shapeTexId) JS_FreeCString(c, shapeTexId);
            return JSValue(c, JS_UNDEFINED);
        }));

    gpuNS.SetProperty("applyWetEdges", runtime.NewFunction("applyWetEdges",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 2) {
                return JSValue(c, JS_UNDEFINED);
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_UNDEFINED);
            }

            const char* textureId = JS_ToCString(c, argv[0]);
            double strength;
            JS_ToFloat64(c, &strength, argv[1]);

            if (textureId) {
                svc->textures->WriteTexture(textureId, {},
                    [&](IRenderer& gpu, void* dest, auto) {
                        gpu.ApplyWetEdges(dest, static_cast<float>(strength));
                        return true;
                    });
                JS_FreeCString(c, textureId);
            }

            return JSValue(c, JS_UNDEFINED);
        }));

    gpuNS.SetProperty("applyBurntEdges", runtime.NewFunction("applyBurntEdges",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 3) {
                return JSValue(c, JS_UNDEFINED);
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) {
                return JSValue(c, JS_UNDEFINED);
            }

            const char* textureId = JS_ToCString(c, argv[0]);
            double strength;
            int32_t blendMode;
            JS_ToFloat64(c, &strength, argv[1]);
            JS_ToInt32(c, &blendMode, argv[2]);

            if (textureId) {
                svc->textures->WriteTexture(textureId, {},
                    [&](IRenderer& gpu, void* dest, auto) {
                        gpu.ApplyBurntEdges(dest, static_cast<float>(strength), blendMode);
                        return true;
                    });
                JS_FreeCString(c, textureId);
            }

            return JSValue(c, JS_UNDEFINED);
        }));
}

} // namespace magerie
