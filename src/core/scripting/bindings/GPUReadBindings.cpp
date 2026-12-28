// magerie.gpu.readStraightRGBA8: a picture's pixels as straight RGBA bytes for
// a build script's pixels() (design v2), split out of GPUBindings.cpp by
// feature (size cap). The work is TextureRegistry::ReadStraightRGBA8.
#include "scripting/bindings/GPUBindings.h"
#include "scripting/bindings/BindingServices.h"
#include "renderer/TextureRegistry.h"
#include <cmath>
#include <string>

namespace magerie {

namespace {

// A read's largest side: a 4096 x 4096 read is 64 MiB.
constexpr int kReadMaxSide = 4096;

::JSValue ReadError(JSContext* c, const std::string& message) {
    ::JSValue obj = JS_NewObject(c);
    JS_SetPropertyStr(c, obj, "error", JS_NewStringLen(c, message.data(), message.size()));
    return obj;
}

// A whole number of pixels from `obj[name]`, or -1.
int Side(JSContext* c, ::JSValueConst obj, const char* name) {
    ::JSValue v = JS_GetPropertyStr(c, obj, name);
    double d = -1;
    if (!JS_IsNumber(v) || JS_ToFloat64(c, &d, v) != 0 || !std::isfinite(d) || d != std::floor(d) || d < 1 || d > 1 << 20) d = -1;
    JS_FreeValue(c, v);
    return static_cast<int>(d);
}

}  // namespace

void GPUBindings::RegisterReadOps(JSRuntime& runtime, JSValue& gpuNS) {
    // readStraightRGBA8(textureId, size?: { width, height }):
    //   { width, height, colorSpace: "srgb", data: ArrayBuffer } | { error }
    // Borrows textureId. Synchronous, on the main thread.
    gpuNS.SetProperty("readStraightRGBA8", runtime.NewFunction("readStraightRGBA8",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1 || !JS_IsString(argv[0])) return JSValue(c, ReadError(c, "readStraightRGBA8 takes a texture id."));
            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->textures) return JSValue(c, ReadError(c, "There is no GPU to read the picture from."));
            int width = 0, height = 0;
            if (argc >= 2 && !JS_IsUndefined(argv[1])) {
                if (!JS_IsObject(argv[1])) return JSValue(c, ReadError(c, "A read's size is { width, height }."));
                width = Side(c, argv[1], "width");
                height = Side(c, argv[1], "height");
                if (width < 1 || height < 1) return JSValue(c, ReadError(c, "A read's size is a width and a height, both whole numbers of pixels."));
            }
            const char* id = JS_ToCString(c, argv[0]);
            if (!id) return JSValue(c, ReadError(c, "readStraightRGBA8 takes a texture id."));
            TextureRegistry::StraightRead read;
            const bool ok = svc->textures->ReadStraightRGBA8(id, width, height, kReadMaxSide, read);
            JS_FreeCString(c, id);
            if (!ok) return JSValue(c, ReadError(c, read.error));
            ::JSValue data = JS_NewArrayBufferCopy(c, read.rgba.data(), read.rgba.size());
            if (JS_IsException(data)) return JSValue(c, data);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "width", JS_NewInt32(c, read.width));
            JS_SetPropertyStr(c, obj, "height", JS_NewInt32(c, read.height));
            JS_SetPropertyStr(c, obj, "colorSpace", JS_NewString(c, "srgb"));
            JS_SetPropertyStr(c, obj, "data", data);
            return JSValue(c, obj);
        }));
}

}  // namespace magerie
