// Texture test hooks (test-only, magerie-testing.d.ts). A texture's digest:
// its 8-bit readback, the bytes readbackTexture would hand JS, hashed here
// (FNV-1a, 32 bits). A determinism sweep compares hundreds of 1024 px
// images; the same loop in QuickJS was 77 s of an 84 s test.
// RegisterTestInjectionAPIs calls it.
//
// The runner's texture sweep (#1271): _textureMarkForTests() before a suite,
// _textureSweepForTests(mark, release) after it. The registry keeps a texture
// until its last reference goes, and a test that never lets go kept it until
// the process ended: 1.3 GB of them by the end of a full.

#include "scripting/bindings/ElementBindingsInternal.h"
#include "scripting/bindings/TestOnlyBindings.h"
#include "scripting/bindings/BindingServices.h"
#include "renderer/TextureRegistry.h"
#include <cstdio>
#include <vector>

namespace magerie {
namespace internal {

void RegisterTextureTestAPIs(JSRuntime& runtime, JSValue& magerie) {
    SetTestOnlyProperty(magerie, "_textureDigestForTests", runtime.NewFunction("_textureDigestForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            if (argc < 1 || !svc || !svc->textures) return JSValue(c, JS_UNDEFINED);
            const char* textureId = JS_ToCString(c, argv[0]);
            if (!textureId) return JSValue(c, JS_UNDEFINED);
            std::vector<uint8_t> data;
            int width = 0, height = 0;
            const bool ok = svc->textures->ReadTextureData(textureId, data, width, height);
            JS_FreeCString(c, textureId);
            if (!ok) return JSValue(c, JS_UNDEFINED);
            uint32_t h = 0x811c9dc5u;
            for (const uint8_t b : data) {
                h ^= b;
                h *= 0x01000193u;
            }
            char hex[9];
            std::snprintf(hex, sizeof hex, "%x", h);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "width", JS_NewInt32(c, width));
            JS_SetPropertyStr(c, obj, "height", JS_NewInt32(c, height));
            JS_SetPropertyStr(c, obj, "digest", JS_NewString(c, hex));
            return JSValue(c, obj);
        }));

    SetTestOnlyProperty(magerie, "_textureMarkForTests", runtime.NewFunction("_textureMarkForTests",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) return JSValue(c, JS_UNDEFINED);
            return JSValue(c, JS_NewFloat64(c, static_cast<double>(svc->textures->NextIdNumber())));
        }));

    SetTestOnlyProperty(magerie, "_textureSweepForTests", runtime.NewFunction("_textureSweepForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            if (argc < 1 || !svc || !svc->textures) return JSValue(c, JS_UNDEFINED);
            double mark = 0;
            if (JS_ToFloat64(c, &mark, argv[0]) != 0 || !(mark >= 1)) return JSValue(c, JS_UNDEFINED);
            const bool release = argc > 1 && JS_ToBool(c, argv[1]) > 0;
            const TextureRegistry::SweepResult swept = svc->textures->SweepSince(static_cast<uint64_t>(mark), release);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "count", JS_NewFloat64(c, static_cast<double>(swept.count)));
            JS_SetPropertyStr(c, obj, "bytes", JS_NewFloat64(c, static_cast<double>(swept.bytes)));
            return JSValue(c, obj);
        }));
}

} // namespace internal
} // namespace magerie
