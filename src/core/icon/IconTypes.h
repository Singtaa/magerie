#pragma once

#include "Types.h"
#include "path/PathData.h"
#include "path/PathTypes.h"
#include <vector>
#include <string>

namespace magerie {

// Represents a single path within an icon
struct IconPath {
    PathData pathData;
    Color fill = Color::Black();
    Color stroke = Color::Transparent();
    float strokeWidth = 0.0f;
    StrokeCap strokeCap = StrokeCap::Butt;
    StrokeJoin strokeJoin = StrokeJoin::Miter;
    FillRule fillRule = FillRule::NonZero;
    bool fillIsCurrentColor = false;    // If true, fill uses the icon's color prop
    bool strokeIsCurrentColor = false;  // If true, stroke uses the icon's color prop

    IconPath() = default;
};

// Parsed icon data - ready for rendering
struct IconData {
    float viewBoxX = 0.0f;
    float viewBoxY = 0.0f;
    float viewBoxWidth = 24.0f;
    float viewBoxHeight = 24.0f;
    std::vector<IconPath> paths;

    bool IsValid() const { return !paths.empty(); }
};

} // namespace magerie
