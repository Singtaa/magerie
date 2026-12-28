#pragma once

#include "path/PathTypes.h"
#include <vector>
#include <string>

namespace magerie {

class PathData {
public:
    PathData() = default;
    ~PathData() = default;

    // Path building methods (fluent interface)
    PathData& MoveTo(float x, float y);
    PathData& LineTo(float x, float y);
    PathData& QuadTo(float cpx, float cpy, float x, float y);
    PathData& CubicTo(float cp1x, float cp1y, float cp2x, float cp2y, float x, float y);
    PathData& ArcTo(float rx, float ry, float rotation, bool largeArc, bool sweep, float x, float y);
    PathData& Close();

    // Convenience shapes
    PathData& AddRect(float x, float y, float width, float height);
    PathData& AddRoundRect(float x, float y, float width, float height, float radius);
    PathData& AddCircle(float cx, float cy, float r);
    PathData& AddEllipse(float cx, float cy, float rx, float ry);

    // State
    void Clear();
    bool IsEmpty() const { return _commands.empty(); }
    size_t CommandCount() const { return _commands.size(); }

    // Access
    const std::vector<PathCommand>& GetCommands() const { return _commands; }

    // Geometry queries
    Rect GetBounds() const;
    Point GetCurrentPoint() const { return _currentPoint; }

    // Parse from SVG path string (implemented in PathParser.cpp)
    static PathData FromString(const std::string& d);

private:
    std::vector<PathCommand> _commands;
    Point _currentPoint;        // Current pen position
    Point _subpathStart;        // Start of current subpath (for Close)
};

} // namespace magerie
