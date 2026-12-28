#include "path/PathHitTest.h"
#include <cmath>
#include <algorithm>
#include <limits>

namespace magerie {

static constexpr float kEpsilon = 1e-6f;
static constexpr float kHitTestFlattenTolerance = 1.0f;

// Utility functions
static float Length(const Point& p) {
    return std::sqrt(p.x * p.x + p.y * p.y);
}

static float Dot(const Point& a, const Point& b) {
    return a.x * b.x + a.y * b.y;
}

static Point Lerp(const Point& a, const Point& b, float t) {
    return Point(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
}

// Forward declarations for recursive helpers
static void FlattenQuadraticToPolyline(const Point& p0, const Point& cp, const Point& p1,
                                        std::vector<Point>& out);
static void FlattenCubicToPolyline(const Point& p0, const Point& cp1, const Point& cp2,
                                    const Point& p1, std::vector<Point>& out);

// Main API

bool PathHitTest::HitTest(const PathData& path, float x, float y,
                          const PathStyle& style, float tolerance) {
    Point p(x, y);

    // Test fill first (if visible)
    if (style.fill.IsVisible()) {
        if (HitTestFill(path, x, y, style.fill.rule)) {
            return true;
        }
    }

    // Test stroke (if visible)
    if (style.stroke.IsVisible()) {
        if (HitTestStroke(path, x, y, style.stroke.width, tolerance)) {
            return true;
        }
    }

    return false;
}

bool PathHitTest::HitTestStroke(const PathData& path, float x, float y,
                                 float strokeWidth, float tolerance) {
    Point p(x, y);
    float hitDistance = strokeWidth / 2.0f + tolerance;

    // Flatten path to polylines
    auto polylines = FlattenForHitTest(path);

    // Check distance to each polyline
    for (const auto& polyline : polylines) {
        if (polyline.size() < 2) continue;

        for (size_t i = 0; i < polyline.size() - 1; i++) {
            float dist = DistanceToSegment(p, polyline[i], polyline[i + 1]);
            if (dist <= hitDistance) {
                return true;
            }
        }
    }

    return false;
}

bool PathHitTest::HitTestFill(const PathData& path, float x, float y, FillRule rule) {
    Point p(x, y);

    // Flatten path to polylines
    auto polylines = FlattenForHitTest(path);

    // For fill test, we need closed polygons
    // Check each closed subpath
    for (const auto& polyline : polylines) {
        if (polyline.size() < 3) continue;

        // Check if polygon is closed (first and last point are the same)
        std::vector<Point> polygon = polyline;
        float dx = polygon.back().x - polygon.front().x;
        float dy = polygon.back().y - polygon.front().y;
        if (std::sqrt(dx * dx + dy * dy) < kEpsilon) {
            polygon.pop_back();  // Remove duplicate closing point
        }

        if (polygon.size() < 3) continue;

        bool inside;
        if (rule == FillRule::EvenOdd) {
            inside = PointInPolygonEvenOdd(p, polygon);
        } else {
            inside = PointInPolygonNonZero(p, polygon);
        }

        if (inside) {
            return true;
        }
    }

    return false;
}

// Path Flattening for Hit Test

std::vector<std::vector<Point>> PathHitTest::FlattenForHitTest(const PathData& path) {
    std::vector<std::vector<Point>> polylines;
    std::vector<Point> current;
    Point currentPoint;
    Point subpathStart;

    for (const auto& cmd : path.GetCommands()) {
        std::visit([&](const auto& c) {
            using T = std::decay_t<decltype(c)>;

            if constexpr (std::is_same_v<T, MoveToCmd>) {
                if (!current.empty()) {
                    polylines.push_back(std::move(current));
                    current = std::vector<Point>();
                }
                currentPoint = Point(c.x, c.y);
                subpathStart = currentPoint;
                current.push_back(currentPoint);

            } else if constexpr (std::is_same_v<T, LineToCmd>) {
                Point to(c.x, c.y);
                if (current.empty()) {
                    current.push_back(currentPoint);
                }
                current.push_back(to);
                currentPoint = to;

            } else if constexpr (std::is_same_v<T, QuadToCmd>) {
                Point cp(c.cpx, c.cpy);
                Point to(c.x, c.y);
                if (current.empty()) {
                    current.push_back(currentPoint);
                }
                // Flatten quadratic bezier
                FlattenQuadraticToPolyline(currentPoint, cp, to, current);
                currentPoint = to;

            } else if constexpr (std::is_same_v<T, CubicToCmd>) {
                Point cp1(c.cp1x, c.cp1y);
                Point cp2(c.cp2x, c.cp2y);
                Point to(c.x, c.y);
                if (current.empty()) {
                    current.push_back(currentPoint);
                }
                // Flatten cubic bezier
                FlattenCubicToPolyline(currentPoint, cp1, cp2, to, current);
                currentPoint = to;

            } else if constexpr (std::is_same_v<T, ArcToCmd>) {
                Point to(c.x, c.y);
                if (current.empty()) {
                    current.push_back(currentPoint);
                }
                // Simplified: just add endpoint for hit testing
                // A more accurate implementation would flatten the arc
                current.push_back(to);
                currentPoint = to;

            } else if constexpr (std::is_same_v<T, CloseCmd>) {
                float dx = currentPoint.x - subpathStart.x;
                float dy = currentPoint.y - subpathStart.y;
                if (std::sqrt(dx * dx + dy * dy) > kEpsilon) {
                    current.push_back(subpathStart);
                }
                currentPoint = subpathStart;
            }
        }, cmd);
    }

    if (!current.empty()) {
        polylines.push_back(std::move(current));
    }

    return polylines;
}

// Helper to flatten quadratic bezier
static void FlattenQuadraticToPolyline(const Point& p0, const Point& cp, const Point& p1,
                                        std::vector<Point>& out) {
    // Estimate flatness
    Point mid = Lerp(p0, p1, 0.5f);
    float dx = cp.x - mid.x;
    float dy = cp.y - mid.y;
    float flatness = std::sqrt(dx * dx + dy * dy);

    if (flatness <= kHitTestFlattenTolerance) {
        out.push_back(p1);
    } else {
        // Subdivide
        Point p01 = Lerp(p0, cp, 0.5f);
        Point p12 = Lerp(cp, p1, 0.5f);
        Point p012 = Lerp(p01, p12, 0.5f);

        FlattenQuadraticToPolyline(p0, p01, p012, out);
        FlattenQuadraticToPolyline(p012, p12, p1, out);
    }
}

// Helper to flatten cubic bezier
static void FlattenCubicToPolyline(const Point& p0, const Point& cp1, const Point& cp2,
                                    const Point& p1, std::vector<Point>& out) {
    // Estimate flatness
    Point d1(cp1.x - p0.x, cp1.y - p0.y);
    Point d2(cp2.x - p1.x, cp2.y - p1.y);
    float flatness = std::max(Length(d1), Length(d2));

    if (flatness <= kHitTestFlattenTolerance) {
        out.push_back(p1);
    } else {
        // Subdivide using de Casteljau
        Point p01 = Lerp(p0, cp1, 0.5f);
        Point p12 = Lerp(cp1, cp2, 0.5f);
        Point p23 = Lerp(cp2, p1, 0.5f);
        Point p012 = Lerp(p01, p12, 0.5f);
        Point p123 = Lerp(p12, p23, 0.5f);
        Point p0123 = Lerp(p012, p123, 0.5f);

        FlattenCubicToPolyline(p0, p01, p012, p0123, out);
        FlattenCubicToPolyline(p0123, p123, p23, p1, out);
    }
}

// Distance Calculations

float PathHitTest::DistanceToSegment(const Point& p, const Point& a, const Point& b) {
    Point ab(b.x - a.x, b.y - a.y);
    Point ap(p.x - a.x, p.y - a.y);

    float abLenSq = ab.x * ab.x + ab.y * ab.y;
    if (abLenSq < kEpsilon) {
        // Degenerate segment (a == b)
        return Length(ap);
    }

    // Project point onto line, clamped to segment
    float t = std::clamp(Dot(ap, ab) / abLenSq, 0.0f, 1.0f);

    // Closest point on segment
    Point closest(a.x + t * ab.x, a.y + t * ab.y);
    Point diff(p.x - closest.x, p.y - closest.y);

    return Length(diff);
}

float PathHitTest::DistanceToQuadratic(const Point& p, const Point& p0,
                                        const Point& cp, const Point& p1) {
    // Flatten and find minimum distance
    std::vector<Point> flattened;
    flattened.push_back(p0);
    FlattenQuadraticToPolyline(p0, cp, p1, flattened);

    float minDist = std::numeric_limits<float>::max();
    for (size_t i = 0; i < flattened.size() - 1; i++) {
        float dist = DistanceToSegment(p, flattened[i], flattened[i + 1]);
        minDist = std::min(minDist, dist);
    }
    return minDist;
}

float PathHitTest::DistanceToCubic(const Point& p, const Point& p0,
                                    const Point& cp1, const Point& cp2, const Point& p1) {
    // Flatten and find minimum distance
    std::vector<Point> flattened;
    flattened.push_back(p0);
    FlattenCubicToPolyline(p0, cp1, cp2, p1, flattened);

    float minDist = std::numeric_limits<float>::max();
    for (size_t i = 0; i < flattened.size() - 1; i++) {
        float dist = DistanceToSegment(p, flattened[i], flattened[i + 1]);
        minDist = std::min(minDist, dist);
    }
    return minDist;
}

// Point-in-Polygon Tests

int PathHitTest::WindingNumber(const Point& p, const std::vector<Point>& polygon) {
    int winding = 0;
    size_t n = polygon.size();

    for (size_t i = 0; i < n; i++) {
        const Point& p1 = polygon[i];
        const Point& p2 = polygon[(i + 1) % n];

        if (p1.y <= p.y) {
            if (p2.y > p.y) {
                // Upward crossing
                float cross = (p2.x - p1.x) * (p.y - p1.y) - (p.x - p1.x) * (p2.y - p1.y);
                if (cross > 0) {
                    winding++;
                }
            }
        } else {
            if (p2.y <= p.y) {
                // Downward crossing
                float cross = (p2.x - p1.x) * (p.y - p1.y) - (p.x - p1.x) * (p2.y - p1.y);
                if (cross < 0) {
                    winding--;
                }
            }
        }
    }

    return winding;
}

bool PathHitTest::PointInPolygonEvenOdd(const Point& p, const std::vector<Point>& polygon) {
    // Ray casting algorithm
    bool inside = false;
    size_t n = polygon.size();

    for (size_t i = 0, j = n - 1; i < n; j = i++) {
        const Point& pi = polygon[i];
        const Point& pj = polygon[j];

        if (((pi.y > p.y) != (pj.y > p.y)) &&
            (p.x < (pj.x - pi.x) * (p.y - pi.y) / (pj.y - pi.y) + pi.x)) {
            inside = !inside;
        }
    }

    return inside;
}

bool PathHitTest::PointInPolygonNonZero(const Point& p, const std::vector<Point>& polygon) {
    return WindingNumber(p, polygon) != 0;
}

} // namespace magerie
