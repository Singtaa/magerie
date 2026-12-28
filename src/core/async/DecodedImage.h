#pragma once

#include <cstdint>
#include <string>
#include <vector>

namespace magerie {

struct DecodedImage {
    std::vector<uint8_t> pixels; // RGBA8
    int width = 0;
    int height = 0;
    bool valid() const { return !pixels.empty() && width > 0 && height > 0; }
};

// A picture file's pixels as the file stores them
// (IRenderer::DecodeStoredImage): no colour conversion, no premultiply, the
// orientation not applied. renderer/StraightDecode.h finishes it.
struct StoredImage {
    enum class Failure { None, NotAPicture, ColourModel, Float, TooBig, Failed };
    int width = 0, height = 0;      // as stored, before the orientation (TooBig: from the header)
    std::vector<uint8_t> rgba8;     // straight RGBA, row 0 the top; or
    std::vector<uint16_t> rgba16;   // the same at 16 bits a channel (one of the two is filled)
    int orientation = 1;            // EXIF / TIFF orientation, 1 to 8
    std::vector<uint8_t> icc;       // the embedded ICC profile; empty when none
    Failure failure = Failure::None;
    std::string model;              // ColourModel: the file's, in words ("CMYK")
};

// One frame of a multi-frame image (animated GIF / WebP / APNG): decoded
// pixels plus the frame's display delay. See
// IRenderer::DecodeAnimatedImageFrames.
struct AnimatedImageFrame {
    DecodedImage image;
    double delayMs = 100.0;
};

} // namespace magerie
