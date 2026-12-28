#pragma once

// Crop's fractions to pixels: the ONE rule for both renderers' ApplyCrop
// (MetalRenderer.mm, D2DRenderer.cpp) and Crop's CPU fallback
// (js/src/nodes/filters/crop/definition.ts, CROP_SNAP_PX).
//
// Each value floors, as it always did, but one within kSnapPx under a whole
// pixel counts as that pixel: an edge given as a fraction of the size (120 /
// 272) is not exact in float32, and its product came out 31.999998, so a
// 272 x 32 crop gave 31 rows (#1222). kSnapPx is far above float32's error
// at any texture size (about 0.001 px at 16384) and far below a pixel.

#include <algorithm>
#include <cmath>

namespace magerie {

struct CropPixels {
    int x;
    int y;
    int width;
    int height;
};

inline constexpr float kCropSnapPx = 0.01f;

inline int CropFloor(float px) {
    return static_cast<int>(std::floor(px + kCropSnapPx));
}

/** Edges already clamped to [0, 1] with r > l and b > t; the source size in
 *  pixels. Width and height are at least 1. */
inline CropPixels CropToPixels(float l, float t, float r, float b, int srcWidth, int srcHeight) {
    return {
        CropFloor(l * srcWidth),
        CropFloor(t * srcHeight),
        std::max(1, CropFloor((r - l) * srcWidth)),
        std::max(1, CropFloor((b - t) * srcHeight)),
    };
}

} // namespace magerie
