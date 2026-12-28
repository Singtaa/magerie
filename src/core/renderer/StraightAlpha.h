#pragma once

// Straight (unpremultiplied) 8-bit RGBA for an image file, from a float
// texture readback. The pipeline stores premultiplied colour; a PNG, TIFF or
// WebP stores straight colour. Dividing 8-bit premultiplied bytes by an 8-bit
// alpha keeps only `alpha` levels of the colour (at alpha 26, about one level
// in ten), which ruins a texture whose alpha is data (a height). A float
// texture still holds the colour to ~11 bits at any alpha, so the division
// happens in float and the result is rounded once. Alpha 0 holds no colour
// (premultiplied, it is 0) and is written as 0. A texture that is already
// straight (the Image Exporter's Alpha input, packed at export) is only
// quantized, so its colour survives alpha 0 too.
//
// Both exporters use it: MetalRenderer+Export.mm and D2DRenderer.cpp
// (ExportTextureToFile). An 8-bit texture keeps their own 8-bit path.

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>

namespace magerie {

inline uint8_t StraightAlphaUnit8(float v) {
    return static_cast<uint8_t>(std::lround(std::min(1.0f, std::max(0.0f, v)) * 255.0f));
}

// `in`: premultiplied RGBA floats (0..1), `pixelCount` pixels. `out`: straight
// RGBA bytes, the same layout.
inline void StraightFromPremultipliedFloat(const float* in, size_t pixelCount, uint8_t* out) {
    for (size_t i = 0; i < pixelCount * 4; i += 4) {
        const uint8_t a8 = StraightAlphaUnit8(in[i + 3]);
        if (a8 == 0) {
            out[i] = out[i + 1] = out[i + 2] = out[i + 3] = 0;
            continue;
        }
        const float a = in[i + 3];
        out[i]     = StraightAlphaUnit8(in[i]     / a);
        out[i + 1] = StraightAlphaUnit8(in[i + 1] / a);
        out[i + 2] = StraightAlphaUnit8(in[i + 2] / a);
        out[i + 3] = a8;
    }
}

// Premultiplied RGBA floats made straight in place, in float (#1250, a float
// EXR): RGB over alpha, 0 where alpha is 0. Nothing is clamped.
inline void StraightInPlaceFloat(float* rgba, size_t pixelCount) {
    for (size_t i = 0; i < pixelCount * 4; i += 4) {
        const float a = rgba[i + 3];
        if (!(a > 0.0f)) { rgba[i] = rgba[i + 1] = rgba[i + 2] = 0.0f; continue; }
        rgba[i] /= a; rgba[i + 1] /= a; rgba[i + 2] /= a;
    }
}

// `in`: straight RGBA floats (the Image Exporter's Alpha pack), quantized as
// they are: the colour stays at every alpha, 0 included.
inline void Straight8FromStraightFloat(const float* in, size_t pixelCount, uint8_t* out) {
    for (size_t i = 0; i < pixelCount * 4; ++i) out[i] = StraightAlphaUnit8(in[i]);
}

}  // namespace magerie
