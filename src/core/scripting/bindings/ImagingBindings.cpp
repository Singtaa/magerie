#include "scripting/bindings/ImagingBindings.h"
#include "scripting/bindings/JSBytes.h"
#include "imaging/ImagingOps.h"
#include "imaging/PictureMeasure.h"
#include "renderer/StraightDecode.h"
#include "renderer/StraightEncode.h"
#include "scripting/bindings/BindingServices.h"

#include <cmath>
#include <cstdint>
#include <string>

namespace magerie {

namespace {

// Borrow a typed array's bytes for the duration of the (synchronous) call.
// The argument value keeps the underlying ArrayBuffer alive.
uint8_t* TypedArrayBytes(JSContext* c, ::JSValue v, size_t& byteLen) {
    const JSBytes b = ReadJSBytes(c, v);
    if (!b.data || b.typedArrayType < 0) return nullptr;
    byteLen = b.size;
    return b.data;
}

bool ReadInt(JSContext* c, ::JSValue v, int& out) {
    int32_t i = 0;
    if (JS_ToInt32(c, &i, v)) return false;
    out = i;
    return true;
}

::JSValue DecodeError(JSContext* c, const std::string& message) {
    ::JSValue obj = JS_NewObject(c);
    JS_SetPropertyStr(c, obj, "error", JS_NewStringLen(c, message.data(), message.size()));
    return obj;
}

} // namespace

void ImagingBindings::Register(JSRuntime& runtime, JSValue& magerieNS) {
    auto imaging = runtime.NewObject();

    imaging.SetProperty("dilateMask", runtime.NewFunction("dilateMask",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 4) return JSValue(c, JS_UNDEFINED);
            size_t maskLen = 0;
            uint8_t* mask = TypedArrayBytes(c, argv[0], maskLen);
            int w = 0, h = 0, r = 0;
            if (!mask || !ReadInt(c, argv[1], w) || !ReadInt(c, argv[2], h) ||
                !ReadInt(c, argv[3], r) || w <= 0 || h <= 0 ||
                maskLen < (size_t)w * h) {
                return JSValue(c, JS_UNDEFINED);
            }
            std::vector<uint8_t> out = ImagingDilateMask(mask, w, h, r);
            return JSValue(c, JS_NewArrayBufferCopy(c, out.data(), out.size()));
        }));

    // zoomNearest(rgba, w, h, factor): each pixel a factor x factor block
    // (picture.sheet's zoomed crop). Undefined on bad sizes.
    imaging.SetProperty("zoomNearest", runtime.NewFunction("zoomNearest",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 4) return JSValue(c, JS_UNDEFINED);
            size_t len = 0;
            uint8_t* rgba = TypedArrayBytes(c, argv[0], len);
            int w = 0, h = 0, factor = 0;
            if (!rgba || !ReadInt(c, argv[1], w) || !ReadInt(c, argv[2], h) || !ReadInt(c, argv[3], factor) ||
                w <= 0 || h <= 0 || len < (size_t)w * h * 4) {
                return JSValue(c, JS_UNDEFINED);
            }
            std::vector<uint8_t> out = ImagingZoomNearest(rgba, w, h, factor);
            if (out.empty()) return JSValue(c, JS_UNDEFINED);
            return JSValue(c, JS_NewArrayBufferCopy(c, out.data(), out.size()));
        }));

    imaging.SetProperty("lamaPack", runtime.NewFunction("lamaPack",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 9) return JSValue(c, JS_UNDEFINED);
            size_t rgbaLen = 0, fillLen = 0;
            uint8_t* rgba = TypedArrayBytes(c, argv[0], rgbaLen);
            uint8_t* fill = TypedArrayBytes(c, argv[3], fillLen);
            int w = 0, h = 0, x0 = 0, y0 = 0, x1 = 0, y1 = 0, s = 0;
            if (!rgba || !fill ||
                !ReadInt(c, argv[1], w) || !ReadInt(c, argv[2], h) ||
                !ReadInt(c, argv[4], x0) || !ReadInt(c, argv[5], y0) ||
                !ReadInt(c, argv[6], x1) || !ReadInt(c, argv[7], y1) ||
                !ReadInt(c, argv[8], s) ||
                w <= 0 || h <= 0 || s <= 0 || x1 <= x0 || y1 <= y0 ||
                x0 < 0 || y0 < 0 || x1 > w || y1 > h ||
                rgbaLen < (size_t)w * h * 4 || fillLen < (size_t)w * h) {
                return JSValue(c, JS_UNDEFINED);
            }
            LamaPackResult res = ImagingLamaPack(rgba, w, h, fill, x0, y0, x1, y1, s);
            ::JSValue o = JS_NewObject(c);
            JS_SetPropertyStr(c, o, "image", JS_NewArrayBufferCopy(
                c, (const uint8_t*)res.image.data(), res.image.size() * sizeof(float)));
            JS_SetPropertyStr(c, o, "mask", JS_NewArrayBufferCopy(
                c, (const uint8_t*)res.mask.data(), res.mask.size() * sizeof(float)));
            return JSValue(c, o);
        }));

    imaging.SetProperty("inpaintComposite", runtime.NewFunction("inpaintComposite",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 11) return JSValue(c, JS_UNDEFINED);
            size_t rgbaLen = 0, fillLen = 0, predLen = 0;
            uint8_t* rgba = TypedArrayBytes(c, argv[0], rgbaLen);
            uint8_t* fill = TypedArrayBytes(c, argv[3], fillLen);
            uint8_t* pred = TypedArrayBytes(c, argv[8], predLen);
            int w = 0, h = 0, x0 = 0, y0 = 0, x1 = 0, y1 = 0, s = 0;
            if (!rgba || !fill || !pred ||
                !ReadInt(c, argv[1], w) || !ReadInt(c, argv[2], h) ||
                !ReadInt(c, argv[4], x0) || !ReadInt(c, argv[5], y0) ||
                !ReadInt(c, argv[6], x1) || !ReadInt(c, argv[7], y1) ||
                !ReadInt(c, argv[9], s) ||
                w <= 0 || h <= 0 || s <= 0 || x1 <= x0 || y1 <= y0 ||
                x0 < 0 || y0 < 0 || x1 > w || y1 > h ||
                rgbaLen < (size_t)w * h * 4 || fillLen < (size_t)w * h ||
                predLen < (size_t)3 * s * s * sizeof(float)) {
                return JSValue(c, JS_UNDEFINED);
            }
            bool lamaRange = JS_ToBool(c, argv[10]) != 0;
            std::vector<uint8_t> out = ImagingInpaintComposite(
                rgba, w, h, fill, x0, y0, x1, y1, (const float*)pred, s, lamaRange);
            return JSValue(c, JS_NewArrayBufferCopy(c, out.data(), out.size()));
        }));

    imaging.SetProperty("isoContour", runtime.NewFunction("isoContour",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 3) return JSValue(c, JS_UNDEFINED);
            size_t len = 0;
            uint8_t* rgba = TypedArrayBytes(c, argv[0], len);
            int w = 0, h = 0;
            if (!rgba || !ReadInt(c, argv[1], w) || !ReadInt(c, argv[2], h) ||
                w <= 0 || h <= 0 || len < (size_t)w * h * 4) {
                return JSValue(c, JS_UNDEFINED);
            }
            std::vector<double> pts = ImagingIsoContour(rgba, w, h);
            return JSValue(c, JS_NewArrayBufferCopy(
                c, (const uint8_t*)pts.data(), pts.size() * sizeof(double)));
        }));

    // decodeFileStraightRGBA8(path, maxSide): a picture file's stored pixels
    // as straight RGBA (renderer/StraightDecode.h), or { error } in words.
    // The caller has checked the path (pathPolicy access()). Synchronous.
    imaging.SetProperty("decodeFileStraightRGBA8", runtime.NewFunction("decodeFileStraightRGBA8",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            double side = 0;
            if (argc < 2 || !JS_IsString(argv[0]) || !JS_IsNumber(argv[1]) || JS_ToFloat64(c, &side, argv[1]) != 0 ||
                !std::isfinite(side) || side != std::floor(side) || side < 1 || side > 1 << 16) {
                return JSValue(c, DecodeError(c, "decodeFileStraightRGBA8 takes a path and a largest side in whole pixels."));
            }
            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->renderer) return JSValue(c, DecodeError(c, "There is no decoder here."));
            const char* path = JS_ToCString(c, argv[0]);
            if (!path) return JSValue(c, DecodeError(c, "decodeFileStraightRGBA8 takes a path."));
            StraightFile file;
            const bool ok = DecodeFileStraightRGBA8(*svc->renderer, path, static_cast<int>(side), file);
            JS_FreeCString(c, path);
            if (!ok) return JSValue(c, DecodeError(c, file.error));
            ::JSValue data = JS_NewArrayBufferCopy(c, file.rgba.data(), file.rgba.size());
            if (JS_IsException(data)) return JSValue(c, data);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "width", JS_NewInt32(c, file.width));
            JS_SetPropertyStr(c, obj, "height", JS_NewInt32(c, file.height));
            JS_SetPropertyStr(c, obj, "colorSpace", JS_NewStringLen(c, file.colorSpace.data(), file.colorSpace.size()));
            JS_SetPropertyStr(c, obj, "data", data);
            return JSValue(c, obj);
        }));

    // encodeStraightRGBA8(rgba, width, height, format, options?): straight
    // RGBA8 as a picture file's bytes (renderer/StraightEncode.h), or
    // { error } in words. Synchronous.
    imaging.SetProperty("encodeStraightRGBA8", runtime.NewFunction("encodeStraightRGBA8",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            static const char kUsage[] = "encodeStraightRGBA8 takes rgba bytes, a width and a height in whole pixels, a format, and optional { quality, colorSpace }.";
            if (argc < 4) return JSValue(c, DecodeError(c, kUsage));
            const JSBytes rgba = ReadJSBytes(c, argv[0]);
            double w = 0, h = 0;
            if (!rgba.ok) return JSValue(c, DecodeError(c, kUsage));
            if (!JS_IsNumber(argv[1]) || !JS_IsNumber(argv[2]) || JS_ToFloat64(c, &w, argv[1]) != 0 || JS_ToFloat64(c, &h, argv[2]) != 0 ||
                !std::isfinite(w) || !std::isfinite(h) || w != std::floor(w) || h != std::floor(h) || w < 1 || h < 1 ||
                w > kStraightEncodeMaxSide || h > kStraightEncodeMaxSide || !JS_IsString(argv[3])) {
                return JSValue(c, DecodeError(c, kUsage));
            }
            const char* fmt = JS_ToCString(c, argv[3]);
            if (!fmt) return JSValue(c, DecodeError(c, kUsage));
            const std::string format = fmt;
            JS_FreeCString(c, fmt);
            int quality = 92;
            std::string colorSpace = "srgb";
            if (argc >= 5 && !JS_IsUndefined(argv[4])) {
                if (!JS_IsObject(argv[4])) return JSValue(c, DecodeError(c, kUsage));
                ::JSValue q = JS_GetPropertyStr(c, argv[4], "quality");
                ::JSValue cs = JS_GetPropertyStr(c, argv[4], "colorSpace");
                double qd = 0;
                bool bad = false;
                if (!JS_IsUndefined(q)) {
                    bad = !JS_IsNumber(q) || JS_ToFloat64(c, &qd, q) != 0 || !std::isfinite(qd) || qd < 1 || qd > 100;
                    if (!bad) quality = static_cast<int>(std::lround(qd));
                }
                if (!bad && !JS_IsUndefined(cs)) {
                    const char* s = JS_IsString(cs) ? JS_ToCString(c, cs) : nullptr;
                    if (s) { colorSpace = s; JS_FreeCString(c, s); } else bad = true;
                }
                JS_FreeValue(c, q);
                JS_FreeValue(c, cs);
                if (bad) return JSValue(c, DecodeError(c, "encodeStraightRGBA8's options are { quality: 1 to 100, colorSpace: \"srgb\" or \"display-p3\" }."));
            }
            StraightEncoded encoded;
            if (!EncodeStraightRGBA8(rgba.data, rgba.size, static_cast<int>(w), static_cast<int>(h), format, quality, colorSpace, encoded)) {
                return JSValue(c, DecodeError(c, encoded.error));
            }
            ::JSValue bytes = JS_NewArrayBufferCopy(c, encoded.bytes.data(), encoded.bytes.size());
            if (JS_IsException(bytes)) return JSValue(c, bytes);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "bytes", bytes);
            return JSValue(c, obj);
        }));

    // measurePicture(kind, pictures, request): a script's picture check
    // (imaging/PictureMeasure.h), { json } or { error } in words. `pictures`
    // is [source, compare's other or null, ...mask pictures], each
    // { rgba, width, height }. Synchronous, on the CPU.
    imaging.SetProperty("measurePicture", runtime.NewFunction("measurePicture",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            static const char kUsage[] = "measurePicture takes a kind, a list of { rgba, width, height } (or null) and a JSON request.";
            if (argc < 3 || !JS_IsString(argv[0]) || !JS_IsArray(argv[1]) || !JS_IsString(argv[2])) return JSValue(c, DecodeError(c, kUsage));
            int64_t count = 0;
            ::JSValue len = JS_GetPropertyStr(c, argv[1], "length");
            const bool lenOk = JS_ToInt64(c, &count, len) == 0;
            JS_FreeValue(c, len);
            if (!lenOk || count < 2 || count > 64) return JSValue(c, DecodeError(c, kUsage));
            std::vector<MeasuredPicture> pictures(static_cast<size_t>(count));
            // Each item keeps its buffer alive for the call: the array holds it.
            for (int64_t i = 0; i < count; i++) {
                ::JSValue item = JS_GetPropertyUint32(c, argv[1], static_cast<uint32_t>(i));
                if (JS_IsNull(item) || JS_IsUndefined(item)) { JS_FreeValue(c, item); continue; }
                ::JSValue rgba = JS_GetPropertyStr(c, item, "rgba");
                ::JSValue wv = JS_GetPropertyStr(c, item, "width");
                ::JSValue hv = JS_GetPropertyStr(c, item, "height");
                const JSBytes bytes = ReadJSBytes(c, rgba);
                int w = 0, h = 0;
                const bool ok = bytes.ok && ReadInt(c, wv, w) && ReadInt(c, hv, h) && w > 0 && h > 0 &&
                                bytes.size >= static_cast<size_t>(w) * static_cast<size_t>(h) * 4;
                JS_FreeValue(c, rgba);
                JS_FreeValue(c, wv);
                JS_FreeValue(c, hv);
                JS_FreeValue(c, item);
                if (!ok) return JSValue(c, DecodeError(c, "measurePicture: a picture's rgba is not width x height x 4 bytes."));
                pictures[static_cast<size_t>(i)] = MeasuredPicture{bytes.data, w, h};
            }
            const char* kind = JS_ToCString(c, argv[0]);
            const char* request = JS_ToCString(c, argv[2]);
            std::string json, error;
            const bool ok = kind && request && MeasurePicture(kind, pictures, request, json, error);
            if (kind) JS_FreeCString(c, kind);
            if (request) JS_FreeCString(c, request);
            if (!ok) return JSValue(c, DecodeError(c, error.empty() ? kUsage : error));
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "json", JS_NewStringLen(c, json.data(), json.size()));
            return JSValue(c, obj);
        }));

    magerieNS.SetProperty("imaging", std::move(imaging));
}

} // namespace magerie
