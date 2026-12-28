#pragma once

// The style vocabulary elements and the renderer share: font, flex and
// overflow enums, corner radii, shadow, glow and gradients (#926 A14). The
// value types they build on are in Types.h.

#include "Types.h"
#include <algorithm>
#include <cstdint>

namespace magerie {

// FontWeight

enum class FontWeight {
    Thin = 100,
    ExtraLight = 200,
    Light = 300,
    Regular = 400,
    Medium = 500,
    SemiBold = 600,
    Bold = 700,
    ExtraBold = 800,
    Black = 900
};

// FontStyle

enum class FontStyle {
    Normal = 0,
    Italic = 1
};

// Edge

enum class Edge {
    Left,
    Top,
    Right,
    Bottom,
    Horizontal,
    Vertical,
    All
};

// FlexDirection

enum class FlexDirection {
    Row,
    RowReverse,
    Column,
    ColumnReverse
};

// Justify

enum class Justify {
    FlexStart,
    Center,
    FlexEnd,
    SpaceBetween,
    SpaceAround,
    SpaceEvenly
};

// Align

enum class Align {
    Auto,
    FlexStart,
    Center,
    FlexEnd,
    Stretch,
    Baseline
};

// Wrap

enum class FlexWrap {
    NoWrap,
    Wrap,
    WrapReverse
};

// Position

enum class Position {
    Relative,
    Absolute,
    Fixed       // Viewport-relative, ignores parent transforms/scroll
};

// Overflow

enum class Overflow {
    Visible,
    Hidden
};

// ImageResizeMode

enum class ImageResizeMode {
    Cover,      // Scale to fill, cropping as needed (default)
    Contain,    // Scale to fit within bounds, letterboxing as needed
    Stretch,    // Stretch to fill exactly (may distort)
    Center      // No scaling, center the image
};

// TextureFilter

// Texture magnification filter for DrawTexturedQuad (#336).
//   Default   - the renderer's standard filtering: bilinear, with mipmapped
//               minification where available. Used by text (which rasterizes
//               to a texture and draws through this path) and every existing
//               caller, so their behavior is unchanged.
//   Pixelated - magnification-aware crisp pixels. From
//               kPixelatedMagnificationThreshold up (each texel covers at least
//               4 device pixels on screen) it samples nearest-neighbor so each
//               canvas pixel shows as a square, as Photoshop does at close-up
//               zooms; below that it stays linear, so ordinary zooms draw a
//               painted stroke smooth and zoom-out does not alias. Used by the
//               board image-node display only.
enum class TextureFilter { Default, Pixelated };

// On-screen device-pixels-per-texel at and above which Pixelated samples
// nearest-neighbor: zoomed far in, each pixel must show through, as in
// Photoshop. From 1 (58baf3a55), every zoom past 100% on a 2x display drew
// a canvas as texel
// blocks: a stroke's anti-aliased edge became stair steps and the Pencil's
// grain square speckles. At 4 a 1024 canvas in a 512 pt node goes crisp at
// 400% board zoom on a 2x display (200% on 1x), smooth below.
inline constexpr float kPixelatedMagnificationThreshold = 4.0f;

// BorderStyle

enum class BorderStyle : int {
    Solid = 0,
    Dashed = 1,
    Dotted = 2
};

// CornerRadii

struct CornerRadii {
    // Value equality: a setter marks the frame only when a value changed (#760).
    bool operator==(const CornerRadii&) const = default;
    float topLeft = 0.0f;
    float topRight = 0.0f;
    float bottomRight = 0.0f;
    float bottomLeft = 0.0f;

    CornerRadii() = default;
    CornerRadii(float uniform) : topLeft(uniform), topRight(uniform), bottomRight(uniform), bottomLeft(uniform) {}
    CornerRadii(float tl, float tr, float br, float bl) : topLeft(tl), topRight(tr), bottomRight(br), bottomLeft(bl) {}

    bool IsUniform() const {
        return topLeft == topRight && topRight == bottomRight && bottomRight == bottomLeft;
    }

    bool HasRadius() const {
        return topLeft > 0 || topRight > 0 || bottomRight > 0 || bottomLeft > 0;
    }

    float MaxRadius() const {
        return std::max({topLeft, topRight, bottomRight, bottomLeft});
    }
};

// BoxShadow

struct BoxShadow {
    // Value equality: a setter marks the frame only when a value changed (#760).
    bool operator==(const BoxShadow&) const = default;
    float offsetX = 0.0f;
    float offsetY = 0.0f;
    float blurRadius = 0.0f;
    float spreadRadius = 0.0f;
    Color color = Color(0.0f, 0.0f, 0.0f, 0.3f);
    bool inset = false;

    BoxShadow() = default;
    BoxShadow(float ox, float oy, float blur, float spread, const Color& c, bool inset = false)
        : offsetX(ox), offsetY(oy), blurRadius(blur), spreadRadius(spread), color(c), inset(inset) {}
};

// Glow

struct Glow {
    // Value equality: a setter marks the frame only when a value changed (#760).
    bool operator==(const Glow&) const = default;
    float radius = 0.0f;
    Color color = Color(1.0f, 1.0f, 1.0f, 0.5f);

    Glow() = default;
    Glow(float r, const Color& c) : radius(r), color(c) {}
};

// Gradients

struct GradientStop {
    // Value equality: a setter marks the frame only when a value changed (#760).
    bool operator==(const GradientStop&) const = default;
    float position = 0.0f;  // 0.0 to 1.0
    Color color;

    GradientStop() = default;
    GradientStop(float pos, const Color& c) : position(pos), color(c) {}
};

struct LinearGradient {
    // Value equality: a setter marks the frame only when a value changed (#760).
    bool operator==(const LinearGradient&) const = default;
    float angle = 0.0f;  // degrees, 0 = left to right, 90 = top to bottom
    GradientStop stops[8];  // Fixed size for GPU uniform buffer
    int stopCount = 0;

    LinearGradient() = default;

    void AddStop(float position, const Color& color) {
        if (stopCount < 8) {
            stops[stopCount++] = GradientStop(position, color);
        }
    }

    void SetTwoColor(const Color& start, const Color& end) {
        stopCount = 2;
        stops[0] = GradientStop(0.0f, start);
        stops[1] = GradientStop(1.0f, end);
    }
};

struct RadialGradient {
    // Value equality: a setter marks the frame only when a value changed (#760).
    bool operator==(const RadialGradient&) const = default;
    float centerX = 0.5f;  // 0.0 to 1.0 (relative to rect)
    float centerY = 0.5f;
    float radiusX = 0.5f;  // relative to rect width
    float radiusY = 0.5f;  // relative to rect height
    GradientStop stops[8];
    int stopCount = 0;

    RadialGradient() = default;

    void AddStop(float position, const Color& color) {
        if (stopCount < 8) {
            stops[stopCount++] = GradientStop(position, color);
        }
    }

    void SetTwoColor(const Color& center, const Color& edge) {
        stopCount = 2;
        stops[0] = GradientStop(0.0f, center);
        stops[1] = GradientStop(1.0f, edge);
    }
};

} // namespace magerie
