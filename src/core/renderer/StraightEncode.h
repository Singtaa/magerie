#pragma once

// Straight RGBA8 into a picture file's bytes, every sample as given (design
// v2, a script's pictures and exportImage({ width, height, rgba })): the
// inverse of StraightDecode.h. Nothing passes through a premultiplied
// texture, so a colour under alpha 1 or 0 is kept. PNG, TIFF and WebP are
// written here, the same bytes on every platform; JPEG goes through the
// platform's encoder (renderer/PngEncoder.h), opaque pictures only.

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

namespace magerie {

struct StraightEncoded {
    std::vector<uint8_t> bytes;
    std::string error;   // set when the encode refused, in words
};

// The largest side an encode takes (WebP's own limit is 16383).
constexpr int kStraightEncodeMaxSide = 16384;

// `rgba` is `length` bytes of straight RGBA8, row-major, top row first.
// `format`: "png", "jpeg", "tiff" or "webp". `quality` (1-100) is the JPEG's.
// `colorSpace`: "srgb" (no profile, a PNG its sRGB chunk: Magerie reads
// either as sRGB) or
// "display-p3" (Display P3's profile embedded). PNG and TIFF are RGB when
// every alpha is 255, else RGBA with unassociated alpha; WebP is lossless
// with libwebp's exact flag (the colour under alpha 0 kept); a JPEG of a
// picture with any alpha under 255 is refused. False with `error` set on
// any refusal or failure. Any thread.
bool EncodeStraightRGBA8(const uint8_t* rgba, size_t length, int width, int height,
                         const std::string& format, int quality, const std::string& colorSpace,
                         StraightEncoded& out);

}  // namespace magerie
