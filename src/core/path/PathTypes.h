#pragma once

#include "Types.h"
#include <vector>
#include <variant>

namespace magerie {

// Stroke Cap

enum class StrokeCap {
    Butt,       // Flat end at the exact endpoint
    Round,      // Semicircle extending past endpoint by half stroke width
    Square      // Square extending past endpoint by half stroke width
};

// Stroke Join

enum class StrokeJoin {
    Miter,      // Sharp corner (limited by miter limit)
    Round,      // Rounded corner
    Bevel       // Flat corner
};

// Fill Rule

enum class FillRule {
    NonZero,    // Non-zero winding rule (standard)
    EvenOdd     // Even-odd rule (alternating fills)
};

// Stroke Style

struct StrokeStyle {
    Color color = Color::Transparent();
    float width = 1.0f;
    StrokeCap cap = StrokeCap::Butt;
    StrokeJoin join = StrokeJoin::Miter;
    float miterLimit = 4.0f;
    std::vector<float> dashPattern;  // Empty = solid line
    float dashOffset = 0.0f;

    StrokeStyle() = default;

    bool IsVisible() const {
        return color.a > 0 && width > 0;
    }
};

// Fill Style

struct FillStyle {
    Color color = Color::Transparent();
    FillRule rule = FillRule::NonZero;

    FillStyle() = default;

    bool IsVisible() const {
        return color.a > 0;
    }
};

// Path Style (Combined)

struct PathStyle {
    StrokeStyle stroke;
    FillStyle fill;
    float opacity = 1.0f;

    PathStyle() = default;
};

// Path Commands

struct MoveToCmd {
    float x, y;
    MoveToCmd(float x, float y) : x(x), y(y) {}
};

struct LineToCmd {
    float x, y;
    LineToCmd(float x, float y) : x(x), y(y) {}
};

struct QuadToCmd {
    float cpx, cpy;     // Control point
    float x, y;         // End point
    QuadToCmd(float cpx, float cpy, float x, float y)
        : cpx(cpx), cpy(cpy), x(x), y(y) {}
};

struct CubicToCmd {
    float cp1x, cp1y;   // First control point
    float cp2x, cp2y;   // Second control point
    float x, y;         // End point
    CubicToCmd(float cp1x, float cp1y, float cp2x, float cp2y, float x, float y)
        : cp1x(cp1x), cp1y(cp1y), cp2x(cp2x), cp2y(cp2y), x(x), y(y) {}
};

struct ArcToCmd {
    float rx, ry;           // Radii
    float rotation;         // X-axis rotation in radians
    bool largeArc;          // Large arc flag
    bool sweep;             // Sweep direction flag
    float x, y;             // End point
    ArcToCmd(float rx, float ry, float rotation, bool largeArc, bool sweep, float x, float y)
        : rx(rx), ry(ry), rotation(rotation), largeArc(largeArc), sweep(sweep), x(x), y(y) {}
};

struct CloseCmd {
    CloseCmd() = default;
};

// Variant type for path commands
using PathCommand = std::variant<MoveToCmd, LineToCmd, QuadToCmd, CubicToCmd, ArcToCmd, CloseCmd>;

} // namespace magerie
