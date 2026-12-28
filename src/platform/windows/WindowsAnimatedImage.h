#pragma once

#include "async/DecodedImage.h"

#include <cstddef>
#include <cstdint>
#include <vector>

namespace magerie {

// An image's frames for import (#518), the WIC twin of MetalRenderer's ImageIO
// path: animated WebP (libwebp) and APNG, which WIC reads as one frame (#922
// M2), then GIF and every other WIC container. Each frame is a whole canvas,
// 32bpp premultiplied BGRA in sRGB; a delay of 10 ms or less plays as 100 ms.
std::vector<AnimatedImageFrame> DecodeAnimatedImage(const uint8_t* data, size_t length, int maxFrames);

} // namespace magerie
