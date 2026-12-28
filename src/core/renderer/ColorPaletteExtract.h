// Color Palette Extraction
// Platform-agnostic k-means clustering in OKLCH perceptual color space.
// Ported from js/src/nodes/filters/colorPalette/kmeans.ts.

#pragma once
#include <vector>
#include <cstdint>

namespace magerie {

struct PaletteColor {
    float r, g, b, a;       // sRGB 0-1
    float weight;            // fraction of pixels in this cluster 0-1
    float lightness;         // OKLCH L
    float chroma;            // OKLCH C
    float hue;               // OKLCH H in degrees
};

enum class PaletteSortMode {
    Frequency = 0,
    Hue = 1,
    Lightness = 2,
    Chroma = 3
};

/**
 * Extract dominant colors from RGBA8 pixel data using k-means in OKLCH space.
 *
 * @param pixelData   RGBA8 pixels (4 bytes per pixel, 0-255)
 * @param totalPixels Number of pixels in pixelData
 * @param k           Number of colors to extract
 * @param maxSamples  Max pixels to subsample (for performance)
 * @param ignoreTransparent  Skip pixels with alpha < 25
 * @param sortMode    How to sort the resulting palette
 * @return            Vector of k PaletteColor results
 */
std::vector<PaletteColor> extractColorPalette(
    const uint8_t* pixelData,
    int totalPixels,
    int k,
    int maxSamples,
    bool ignoreTransparent,
    PaletteSortMode sortMode
);

} // namespace magerie
