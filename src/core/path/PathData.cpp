#include "path/PathData.h"
#include <cmath>
#include <limits>

namespace magerie {

PathData& PathData::MoveTo(float x, float y) {
    _commands.emplace_back(MoveToCmd(x, y));
    _currentPoint = Point(x, y);
    _subpathStart = _currentPoint;
    return *this;
}

PathData& PathData::LineTo(float x, float y) {
    _commands.emplace_back(LineToCmd(x, y));
    _currentPoint = Point(x, y);
    return *this;
}

PathData& PathData::QuadTo(float cpx, float cpy, float x, float y) {
    _commands.emplace_back(QuadToCmd(cpx, cpy, x, y));
    _currentPoint = Point(x, y);
    return *this;
}

PathData& PathData::CubicTo(float cp1x, float cp1y, float cp2x, float cp2y, float x, float y) {
    _commands.emplace_back(CubicToCmd(cp1x, cp1y, cp2x, cp2y, x, y));
    _currentPoint = Point(x, y);
    return *this;
}

PathData& PathData::ArcTo(float rx, float ry, float rotation, bool largeArc, bool sweep, float x, float y) {
    _commands.emplace_back(ArcToCmd(rx, ry, rotation, largeArc, sweep, x, y));
    _currentPoint = Point(x, y);
    return *this;
}

PathData& PathData::Close() {
    _commands.emplace_back(CloseCmd());
    _currentPoint = _subpathStart;
    return *this;
}

PathData& PathData::AddRect(float x, float y, float width, float height) {
    MoveTo(x, y);
    LineTo(x + width, y);
    LineTo(x + width, y + height);
    LineTo(x, y + height);
    Close();
    return *this;
}

PathData& PathData::AddRoundRect(float x, float y, float width, float height, float radius) {
    // Clamp radius to half of the smaller dimension
    float maxRadius = std::min(width, height) / 2.0f;
    float r = std::min(radius, maxRadius);

    if (r <= 0) {
        return AddRect(x, y, width, height);
    }

    // Magic number for approximating circular arcs with cubic beziers
    // kappa = (4/3) * tan(pi/8) = (4/3) * (sqrt(2) - 1) ~= 0.5523
    const float k = 0.5522847498f;
    float kr = k * r;

    MoveTo(x + r, y);
    LineTo(x + width - r, y);
    CubicTo(x + width - r + kr, y, x + width, y + r - kr, x + width, y + r);
    LineTo(x + width, y + height - r);
    CubicTo(x + width, y + height - r + kr, x + width - r + kr, y + height, x + width - r, y + height);
    LineTo(x + r, y + height);
    CubicTo(x + r - kr, y + height, x, y + height - r + kr, x, y + height - r);
    LineTo(x, y + r);
    CubicTo(x, y + r - kr, x + r - kr, y, x + r, y);
    Close();
    return *this;
}

PathData& PathData::AddCircle(float cx, float cy, float r) {
    return AddEllipse(cx, cy, r, r);
}

PathData& PathData::AddEllipse(float cx, float cy, float rx, float ry) {
    // Approximate ellipse with 4 cubic bezier curves
    const float k = 0.5522847498f;
    float kx = k * rx;
    float ky = k * ry;

    MoveTo(cx + rx, cy);
    CubicTo(cx + rx, cy + ky, cx + kx, cy + ry, cx, cy + ry);
    CubicTo(cx - kx, cy + ry, cx - rx, cy + ky, cx - rx, cy);
    CubicTo(cx - rx, cy - ky, cx - kx, cy - ry, cx, cy - ry);
    CubicTo(cx + kx, cy - ry, cx + rx, cy - ky, cx + rx, cy);
    Close();
    return *this;
}

void PathData::Clear() {
    _commands.clear();
    _currentPoint = Point();
    _subpathStart = Point();
}

Rect PathData::GetBounds() const {
    if (_commands.empty()) {
        return Rect();
    }

    float minX = std::numeric_limits<float>::max();
    float minY = std::numeric_limits<float>::max();
    float maxX = std::numeric_limits<float>::lowest();
    float maxY = std::numeric_limits<float>::lowest();

    auto updateBounds = [&](float x, float y) {
        minX = std::min(minX, x);
        minY = std::min(minY, y);
        maxX = std::max(maxX, x);
        maxY = std::max(maxY, y);
    };

    Point current;
    Point subpathStart;

    for (const auto& cmd : _commands) {
        std::visit([&](const auto& c) {
            using T = std::decay_t<decltype(c)>;

            if constexpr (std::is_same_v<T, MoveToCmd>) {
                updateBounds(c.x, c.y);
                current = Point(c.x, c.y);
                subpathStart = current;
            } else if constexpr (std::is_same_v<T, LineToCmd>) {
                updateBounds(c.x, c.y);
                current = Point(c.x, c.y);
            } else if constexpr (std::is_same_v<T, QuadToCmd>) {
                // Include control point and endpoint
                updateBounds(c.cpx, c.cpy);
                updateBounds(c.x, c.y);
                current = Point(c.x, c.y);
            } else if constexpr (std::is_same_v<T, CubicToCmd>) {
                // Include both control points and endpoint
                updateBounds(c.cp1x, c.cp1y);
                updateBounds(c.cp2x, c.cp2y);
                updateBounds(c.x, c.y);
                current = Point(c.x, c.y);
            } else if constexpr (std::is_same_v<T, ArcToCmd>) {
                // Simplified: include endpoint and approximate with radii
                // A more accurate implementation would compute arc bounds
                updateBounds(c.x - c.rx, c.y - c.ry);
                updateBounds(c.x + c.rx, c.y + c.ry);
                updateBounds(c.x, c.y);
                current = Point(c.x, c.y);
            } else if constexpr (std::is_same_v<T, CloseCmd>) {
                current = subpathStart;
            }
        }, cmd);
    }

    if (minX > maxX || minY > maxY) {
        return Rect();
    }

    return Rect(minX, minY, maxX - minX, maxY - minY);
}

} // namespace magerie
