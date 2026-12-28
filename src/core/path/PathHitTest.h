#pragma once

#include "path/PathData.h"
#include "path/PathTypes.h"
#include <vector>

namespace magerie {

class PathHitTest {
public:
    // Check if point is within stroke distance
    // Returns true if point is within strokeWidth/2 + tolerance of the path
    static bool HitTestStroke(const PathData& path, float x, float y,
                              float strokeWidth, float tolerance = 0.0f);

    // Check if point is inside filled region
    // Uses the specified fill rule (NonZero or EvenOdd)
    static bool HitTestFill(const PathData& path, float x, float y, FillRule rule);

    // Combined test: returns true if point hits stroke OR fill
    static bool HitTest(const PathData& path, float x, float y,
                        const PathStyle& style, float tolerance = 0.0f);

private:
    // Flatten path to polylines for testing
    static std::vector<std::vector<Point>> FlattenForHitTest(const PathData& path);

    // Point-to-line-segment distance
    static float DistanceToSegment(const Point& p, const Point& a, const Point& b);

    // Point-to-quadratic-bezier distance (uses flattening)
    static float DistanceToQuadratic(const Point& p, const Point& p0,
                                     const Point& cp, const Point& p1);

    // Point-to-cubic-bezier distance (uses flattening)
    static float DistanceToCubic(const Point& p, const Point& p0,
                                 const Point& cp1, const Point& cp2, const Point& p1);

    // Winding number for point-in-polygon test
    static int WindingNumber(const Point& p, const std::vector<Point>& polygon);

    // Check if point is inside polygon using even-odd rule
    static bool PointInPolygonEvenOdd(const Point& p, const std::vector<Point>& polygon);

    // Check if point is inside polygon using non-zero rule
    static bool PointInPolygonNonZero(const Point& p, const std::vector<Point>& polygon);

    // Tolerance for flattening curves during hit testing
    static constexpr float kHitTestFlattenTolerance = 1.0f;
};

} // namespace magerie
