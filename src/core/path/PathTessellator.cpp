#include "path/PathTessellator.h"
#include "tesselator.h"
#include <cmath>
#include <algorithm>

namespace magerie {

// Constants
static constexpr float kPi = 3.14159265358979323846f;
static constexpr float kTwoPi = 2.0f * kPi;
static constexpr float kEpsilon = 1e-6f;

// Split a polyline into visible "dash on" sub-polylines per the dash pattern.
// Pattern is alternating on/off lengths (SVG-style). The dashOffset shifts
// the starting phase. Vertices are interpolated exactly at dash boundaries
// so each sub-polyline ends precisely where the dash transitions off.
static std::vector<Polyline> ApplyDashPattern(const Polyline& src,
                                              const std::vector<float>& pattern,
                                              float offset) {
    std::vector<Polyline> out;
    if (src.size() < 2 || pattern.empty()) return out;

    float patternTotal = 0.0f;
    for (float v : pattern) patternTotal += v;
    if (patternTotal <= kEpsilon) return out;

    float phase = std::fmod(offset, patternTotal);
    if (phase < 0.0f) phase += patternTotal;

    size_t dashIdx = 0;
    while (dashIdx < pattern.size() && phase >= pattern[dashIdx]) {
        phase -= pattern[dashIdx];
        dashIdx++;
    }
    if (dashIdx >= pattern.size()) { dashIdx = 0; phase = 0.0f; }
    float dashRemaining = pattern[dashIdx] - phase;
    bool isOn = (dashIdx % 2 == 0);

    Polyline current;

    for (size_t i = 1; i < src.size(); ++i) {
        const Point& a = src[i - 1];
        const Point& b = src[i];
        float dx = b.x - a.x;
        float dy = b.y - a.y;
        float segLen = std::sqrt(dx * dx + dy * dy);
        if (segLen <= kEpsilon) continue;

        float invLen = 1.0f / segLen;
        float dirX = dx * invLen;
        float dirY = dy * invLen;
        Point cursor = a;
        float remaining = segLen;

        while (remaining > 0.0f) {
            if (isOn && current.empty()) current.push_back(cursor);

            float chunk = std::min(dashRemaining, remaining);
            Point next(cursor.x + dirX * chunk, cursor.y + dirY * chunk);
            if (isOn) current.push_back(next);

            cursor = next;
            remaining -= chunk;
            dashRemaining -= chunk;

            if (dashRemaining <= kEpsilon) {
                if (isOn) {
                    if (current.size() >= 2) out.push_back(std::move(current));
                    current = Polyline();
                }
                dashIdx = (dashIdx + 1) % pattern.size();
                dashRemaining = pattern[dashIdx];
                isOn = (dashIdx % 2 == 0);
            }
        }
    }

    if (isOn && current.size() >= 2) out.push_back(std::move(current));
    return out;
}

// Utility Functions

Point PathTessellator::Normalize(const Point& p) {
    float len = Length(p);
    if (len < kEpsilon) return Point(0, 0);
    return Point(p.x / len, p.y / len);
}

Point PathTessellator::Perpendicular(const Point& p) {
    return Point(-p.y, p.x);
}

float PathTessellator::Dot(const Point& a, const Point& b) {
    return a.x * b.x + a.y * b.y;
}

float PathTessellator::Cross(const Point& a, const Point& b) {
    return a.x * b.y - a.y * b.x;
}

float PathTessellator::Length(const Point& p) {
    return std::sqrt(p.x * p.x + p.y * p.y);
}

float PathTessellator::Distance(const Point& a, const Point& b) {
    return Length(Point(b.x - a.x, b.y - a.y));
}

Point PathTessellator::Lerp(const Point& a, const Point& b, float t) {
    return Point(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
}

float PathTessellator::Angle(const Point& a, const Point& b) {
    return std::atan2(Cross(a, b), Dot(a, b));
}

bool PathTessellator::IsConvex(const Point& prev, const Point& curr, const Point& next) {
    Point v1(curr.x - prev.x, curr.y - prev.y);
    Point v2(next.x - curr.x, next.y - curr.y);
    return Cross(v1, v2) > 0;
}

bool PathTessellator::PointInTriangle(const Point& p, const Point& a, const Point& b, const Point& c) {
    Point v0(c.x - a.x, c.y - a.y);
    Point v1(b.x - a.x, b.y - a.y);
    Point v2(p.x - a.x, p.y - a.y);

    float dot00 = Dot(v0, v0);
    float dot01 = Dot(v0, v1);
    float dot02 = Dot(v0, v2);
    float dot11 = Dot(v1, v1);
    float dot12 = Dot(v1, v2);

    float invDenom = 1.0f / (dot00 * dot11 - dot01 * dot01);
    float u = (dot11 * dot02 - dot01 * dot12) * invDenom;
    float v = (dot00 * dot12 - dot01 * dot02) * invDenom;

    return (u >= 0) && (v >= 0) && (u + v <= 1);
}

float PathTessellator::PolygonArea(const Polyline& polygon) {
    float area = 0;
    size_t n = polygon.size();
    for (size_t i = 0; i < n; i++) {
        size_t j = (i + 1) % n;
        area += polygon[i].x * polygon[j].y;
        area -= polygon[j].x * polygon[i].y;
    }
    return area / 2.0f;
}

// Constructor

PathTessellator::PathTessellator() {}

// Main Entry Point

TessellatedPath PathTessellator::Tessellate(const PathData& path, const PathStyle& style, float displayScale) const {
    TessellatedPath result;

    if (path.IsEmpty()) {
        return result;
    }

    // Adjust flattening tolerance for display scale so curves remain smooth after transform
    _activeTolerance = _flattenTolerance / std::max(displayScale, 1.0f);

    // Step 1: Flatten curves to polylines
    std::vector<Polyline> polylines = Flatten(path);

    // Step 2: Generate fill geometry (if fill is visible)
    if (style.fill.IsVisible()) {
        TessellateFill(polylines, style.fill.rule, result.fillVertices, result.fillIndices, displayScale);
    }

    // Step 3: Generate stroke geometry (if stroke is visible)
    if (style.stroke.IsVisible()) {
        if (!style.stroke.dashPattern.empty()) {
            std::vector<Polyline> dashed;
            for (const auto& pl : polylines) {
                auto subs = ApplyDashPattern(pl, style.stroke.dashPattern, style.stroke.dashOffset);
                for (auto& s : subs) dashed.push_back(std::move(s));
            }
            TessellateStroke(dashed, style.stroke, result.strokeVertices, result.strokeIndices, displayScale);
        } else {
            TessellateStroke(polylines, style.stroke, result.strokeVertices, result.strokeIndices, displayScale);
        }
    }

    return result;
}

// Flattening: Convert curves to polylines

std::vector<Polyline> PathTessellator::Flatten(const PathData& path) const {
    // Reset active tolerance for direct callers (Tessellate sets its own)
    if (_activeTolerance <= 0.0f) _activeTolerance = _flattenTolerance;
    std::vector<Polyline> polylines;
    Polyline current;
    Point currentPoint;
    Point subpathStart;

    for (const auto& cmd : path.GetCommands()) {
        std::visit([&](const auto& c) {
            using T = std::decay_t<decltype(c)>;

            if constexpr (std::is_same_v<T, MoveToCmd>) {
                // Start new subpath
                if (!current.empty()) {
                    polylines.push_back(std::move(current));
                    current = Polyline();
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
                FlattenQuadratic(currentPoint, cp, to, current);
                currentPoint = to;

            } else if constexpr (std::is_same_v<T, CubicToCmd>) {
                Point cp1(c.cp1x, c.cp1y);
                Point cp2(c.cp2x, c.cp2y);
                Point to(c.x, c.y);
                if (current.empty()) {
                    current.push_back(currentPoint);
                }
                FlattenCubic(currentPoint, cp1, cp2, to, current);
                currentPoint = to;

            } else if constexpr (std::is_same_v<T, ArcToCmd>) {
                Point to(c.x, c.y);
                if (current.empty()) {
                    current.push_back(currentPoint);
                }
                FlattenArc(currentPoint, c.rx, c.ry, c.rotation, c.largeArc, c.sweep, to, current);
                currentPoint = to;

            } else if constexpr (std::is_same_v<T, CloseCmd>) {
                // Close the path by connecting back to start
                if (!current.empty() && Distance(currentPoint, subpathStart) > kEpsilon) {
                    current.push_back(subpathStart);
                }
                currentPoint = subpathStart;
            }
        }, cmd);
    }

    // Add the last polyline
    if (!current.empty()) {
        polylines.push_back(std::move(current));
    }

    return polylines;
}

// Bezier Flattening (Adaptive Subdivision)

void PathTessellator::FlattenQuadratic(const Point& p0, const Point& cp, const Point& p1,
                                        Polyline& out) const {
    // Estimate flatness: distance from control point to line p0-p1
    Point mid = Lerp(p0, p1, 0.5f);
    float flatness = Distance(cp, mid);

    if (flatness <= _activeTolerance) {
        // Flat enough, just add endpoint
        out.push_back(p1);
    } else {
        // Subdivide using de Casteljau
        Point p01 = Lerp(p0, cp, 0.5f);
        Point p12 = Lerp(cp, p1, 0.5f);
        Point p012 = Lerp(p01, p12, 0.5f);

        FlattenQuadratic(p0, p01, p012, out);
        FlattenQuadratic(p012, p12, p1, out);
    }
}

void PathTessellator::FlattenCubic(const Point& p0, const Point& cp1, const Point& cp2, const Point& p1,
                                    Polyline& out) const {
    // Estimate flatness: max distance of control points to line p0-p1
    Point d1(cp1.x - p0.x, cp1.y - p0.y);
    Point d2(cp2.x - p1.x, cp2.y - p1.y);
    Point chord(p1.x - p0.x, p1.y - p0.y);
    float chordLen = Length(chord);

    float flatness;
    if (chordLen < kEpsilon) {
        flatness = std::max(Length(d1), Length(d2));
    } else {
        Point normal = Perpendicular(Normalize(chord));
        flatness = std::max(std::abs(Dot(d1, normal)), std::abs(Dot(d2, normal)));
    }

    if (flatness <= _activeTolerance) {
        // Flat enough
        out.push_back(p1);
    } else {
        // Subdivide using de Casteljau
        Point p01 = Lerp(p0, cp1, 0.5f);
        Point p12 = Lerp(cp1, cp2, 0.5f);
        Point p23 = Lerp(cp2, p1, 0.5f);
        Point p012 = Lerp(p01, p12, 0.5f);
        Point p123 = Lerp(p12, p23, 0.5f);
        Point p0123 = Lerp(p012, p123, 0.5f);

        FlattenCubic(p0, p01, p012, p0123, out);
        FlattenCubic(p0123, p123, p23, p1, out);
    }
}

void PathTessellator::FlattenArc(const Point& from, float rx, float ry, float rotation,
                                  bool largeArc, bool sweep, const Point& to,
                                  Polyline& out) const {
    // Handle degenerate cases
    if (Distance(from, to) < kEpsilon) {
        return;
    }
    if (rx < kEpsilon || ry < kEpsilon) {
        out.push_back(to);
        return;
    }

    // Convert endpoint arc to center arc parameterization
    // See: https://www.w3.org/TR/SVG/implnote.html#ArcConversionEndpointToCenter

    float cosRot = std::cos(rotation);
    float sinRot = std::sin(rotation);

    // Step 1: Transform to rotated coordinate system
    float dx = (from.x - to.x) / 2.0f;
    float dy = (from.y - to.y) / 2.0f;
    float x1p = cosRot * dx + sinRot * dy;
    float y1p = -sinRot * dx + cosRot * dy;

    // Step 2: Compute center point
    float rxSq = rx * rx;
    float rySq = ry * ry;
    float x1pSq = x1p * x1p;
    float y1pSq = y1p * y1p;

    // Correct radii if necessary
    float lambda = x1pSq / rxSq + y1pSq / rySq;
    if (lambda > 1.0f) {
        float sqrtLambda = std::sqrt(lambda);
        rx *= sqrtLambda;
        ry *= sqrtLambda;
        rxSq = rx * rx;
        rySq = ry * ry;
    }

    float sq = std::max(0.0f, (rxSq * rySq - rxSq * y1pSq - rySq * x1pSq) /
                               (rxSq * y1pSq + rySq * x1pSq));
    float coef = std::sqrt(sq);
    if (largeArc == sweep) {
        coef = -coef;
    }

    float cxp = coef * rx * y1p / ry;
    float cyp = -coef * ry * x1p / rx;

    // Step 3: Transform center back to original coordinate system
    float cx = cosRot * cxp - sinRot * cyp + (from.x + to.x) / 2.0f;
    float cy = sinRot * cxp + cosRot * cyp + (from.y + to.y) / 2.0f;

    // Step 4: Compute start and end angles
    auto angleHelper = [](float ux, float uy, float vx, float vy) -> float {
        float n = std::sqrt(ux * ux + uy * uy);
        float p = ux * vx + uy * vy;
        float sign = (ux * vy - uy * vx < 0) ? -1.0f : 1.0f;
        return sign * std::acos(std::clamp(p / n / std::sqrt(vx * vx + vy * vy), -1.0f, 1.0f));
    };

    float theta1 = angleHelper(1.0f, 0.0f, (x1p - cxp) / rx, (y1p - cyp) / ry);
    float dtheta = angleHelper((x1p - cxp) / rx, (y1p - cyp) / ry,
                               (-x1p - cxp) / rx, (-y1p - cyp) / ry);

    // Adjust dtheta based on sweep flag
    if (!sweep && dtheta > 0) {
        dtheta -= kTwoPi;
    } else if (sweep && dtheta < 0) {
        dtheta += kTwoPi;
    }

    // Step 5: Generate points along the arc
    // Use more segments for smoother arcs
    // For a circle of radius r, segment chord deviation is ~r*(1-cos(angle/2))
    // For deviation d, angle = 2*acos(1 - d/r)
    float avgRadius = (rx + ry) / 2.0f;
    float maxAnglePerSegment;
    if (avgRadius > 0.1f) {
        float cosArg = 1.0f - _activeTolerance / avgRadius;
        cosArg = std::max(-1.0f, std::min(1.0f, cosArg));
        maxAnglePerSegment = 2.0f * std::acos(cosArg);
    } else {
        maxAnglePerSegment = kPi / 16.0f;
    }
    // Allow very small angles for smooth curves, minimum of about 2 degrees
    maxAnglePerSegment = std::max(kPi / 90.0f, std::min(kPi / 4.0f, maxAnglePerSegment));
    int numSegments = std::max(8, static_cast<int>(std::ceil(std::abs(dtheta) / maxAnglePerSegment)));
    float step = dtheta / numSegments;

    for (int i = 1; i <= numSegments; i++) {
        float theta = theta1 + step * i;
        float cosTheta = std::cos(theta);
        float sinTheta = std::sin(theta);

        float x = cosRot * rx * cosTheta - sinRot * ry * sinTheta + cx;
        float y = sinRot * rx * cosTheta + cosRot * ry * sinTheta + cy;

        out.push_back(Point(x, y));
    }
}

// Stroke Tessellation (Centered Fringe)
//
// The AA fringe straddles the geometric stroke boundary: the alpha ramp runs
// from 0 at halfWidth + fringe/2 to full at halfWidth - fringe/2, so the
// equivalent ink equals the requested stroke width exactly, matching what an
// analytic coverage rasterizer produces. (The previous inward-only fringe
// kept all geometry inside the boundary but eroded up to one device pixel of
// total ink, which made small stroke icons render visibly thinner and
// harder-edged than their nominal width.)
// - Each cross-section has 4 vertices: outerLeft(a=0), innerLeft(a=max),
//   innerRight(a=max), outerRight(a=0)
// - Miter-averaged perpendiculars ensure seamless connections at all vertices
// - Round/bevel joins only generated at sharp corners (angle threshold)
// - Thin stroke compensation: strokes narrower than the fringe get dimmed alpha

void PathTessellator::TessellateStroke(const std::vector<Polyline>& polylines,
                                        const StrokeStyle& style,
                                        std::vector<PathVertex>& outVertices,
                                        std::vector<uint32_t>& outIndices,
                                        float displayScale) const {
    if (!style.IsVisible()) return;

    float halfWidth = style.width / 2.0f;

    // One device pixel, in tessellation (logical) units. displayScale is the
    // full logical->physical scale (world transform * device pixel ratio).
    const float onePx = 1.0f / std::max(displayScale, 1.0f);

    // Thin-stroke handling so small icons stay legible on low-DPI displays.
    // The failure it guards against: a stroke thinner than the AA band loses
    // its solid core and becomes an alpha "tent" peaking on a zero-width
    // centerline. MSAA samples that tent at a few fixed sub-pixel points, so
    // along the line some pixels catch a sample and some catch none - the line
    // renders faint, broken, or entirely missing. Very visible at 1x, where a
    // stroke-2 Lucide icon at size 14 is only ~1.2 device px wide. (A coverage
    // rasterizer like the browser's Skia sidesteps this by integrating exact
    // area; the two rules below approximate that.)
    //
    //   1. Minimum 1 device-pixel geometry, so the line never falls entirely
    //      between MSAA samples. Sub-minimum strokes render at 1px and scale
    //      alpha by how much width was added, preserving perceived ink weight
    //      (a 0.5px line -> a 1px line at ~50% alpha, the coverage a hairline
    //      would actually have).
    //   2. AA band capped to the rendered half-width, so EVERY stroke keeps a
    //      solid, full-alpha core (innerHW >= renderedHalfWidth / 2 > 0)
    //      instead of collapsing to an all-fringe alpha tent.
    const float minHalfWidth = 0.5f * onePx;
    const float renderedHalfWidth = std::max(halfWidth, minHalfWidth);
    const float fringeWidth = std::min(onePx, renderedHalfWidth);

    // Centered fringe: the ramp straddles the geometric boundary, half
    // outside and half inside, so total coverage integrates to exactly
    // width * maxAlpha.
    float outerHW = renderedHalfWidth + fringeWidth * 0.5f;
    float innerHW = renderedHalfWidth - fringeWidth * 0.5f;   // > 0 by construction
    float maxAlpha = std::clamp(halfWidth / renderedHalfWidth, 0.05f, 1.0f);

    for (const auto& polyline : polylines) {
        if (polyline.size() < 2) continue;

        size_t n = polyline.size();
        bool closed = (Distance(polyline.front(), polyline.back()) < kEpsilon) && n > 2;

        // Pre-compute per-segment directions
        size_t numSegs = n - 1;
        std::vector<Point> segDirs(numSegs);
        for (size_t i = 0; i < numSegs; i++) {
            segDirs[i] = Normalize(Point(polyline[i + 1].x - polyline[i].x,
                                         polyline[i + 1].y - polyline[i].y));
        }

        // Pre-compute miter-averaged perpendiculars at each vertex.
        // These ensure adjacent segments share edge positions (no gaps at gentle curves).
        // At sharp corners where a join is needed, we use per-segment perpendiculars instead.
        const float joinThreshold = 0.05f;  // ~3 degrees — below this, miter handles it
        std::vector<Point> vertPerps(n);
        std::vector<bool> needsJoin(n, false);

        for (size_t i = 0; i < n; i++) {
            const Point& curr = polyline[i];
            Point dirPrev(0, 0), dirNext(0, 0);
            bool hasPrev = false, hasNext = false;

            if (i > 0 || closed) {
                size_t prevIdx = (i > 0) ? i - 1 : (closed ? n - 2 : 0);
                const Point& prev = polyline[prevIdx];
                if (Distance(prev, curr) > kEpsilon) {
                    dirPrev = Normalize(Point(curr.x - prev.x, curr.y - prev.y));
                    hasPrev = true;
                }
            }
            if (i < n - 1 || closed) {
                size_t nextIdx = (i < n - 1) ? i + 1 : (closed ? 1 : n - 1);
                const Point& next = polyline[nextIdx];
                if (Distance(curr, next) > kEpsilon) {
                    dirNext = Normalize(Point(next.x - curr.x, next.y - curr.y));
                    hasNext = true;
                }
            }

            Point perp;
            if (hasPrev && hasNext) {
                float cross = Cross(dirPrev, dirNext);
                // Mark sharp corners that need explicit join geometry
                if (std::abs(cross) > joinThreshold) {
                    needsJoin[i] = true;
                }

                Point avgDir = Normalize(Point(dirPrev.x + dirNext.x, dirPrev.y + dirNext.y));
                if (Length(avgDir) < kEpsilon) {
                    perp = Perpendicular(dirPrev);
                } else {
                    perp = Perpendicular(avgDir);
                    float dot = Dot(Perpendicular(dirPrev), perp);
                    if (std::abs(dot) > kEpsilon) {
                        float miterScale = 1.0f / dot;
                        miterScale = std::min(miterScale, style.miterLimit);
                        perp = Point(perp.x * miterScale, perp.y * miterScale);
                    }
                }
            } else if (hasPrev) {
                perp = Perpendicular(dirPrev);
            } else if (hasNext) {
                perp = Perpendicular(dirNext);
            } else {
                perp = Point(0, 1);
            }
            vertPerps[i] = perp;
        }

        // Generate quad strip using miter-averaged perpendiculars
        for (size_t i = 0; i < n - 1; i++) {
            if (Distance(polyline[i], polyline[i + 1]) < kEpsilon) continue;

            const Point& p0 = polyline[i];
            const Point& p1 = polyline[i + 1];
            const Point& perp0 = vertPerps[i];
            const Point& perp1 = vertPerps[i + 1];

            uint32_t base = static_cast<uint32_t>(outVertices.size());

            // Cross-section at p0 (4 vertices)
            outVertices.push_back(PathVertex(p0.x + perp0.x * outerHW, p0.y + perp0.y * outerHW, 0.0f));
            outVertices.push_back(PathVertex(p0.x + perp0.x * innerHW, p0.y + perp0.y * innerHW, maxAlpha));
            outVertices.push_back(PathVertex(p0.x - perp0.x * innerHW, p0.y - perp0.y * innerHW, maxAlpha));
            outVertices.push_back(PathVertex(p0.x - perp0.x * outerHW, p0.y - perp0.y * outerHW, 0.0f));

            // Cross-section at p1 (4 vertices)
            outVertices.push_back(PathVertex(p1.x + perp1.x * outerHW, p1.y + perp1.y * outerHW, 0.0f));
            outVertices.push_back(PathVertex(p1.x + perp1.x * innerHW, p1.y + perp1.y * innerHW, maxAlpha));
            outVertices.push_back(PathVertex(p1.x - perp1.x * innerHW, p1.y - perp1.y * innerHW, maxAlpha));
            outVertices.push_back(PathVertex(p1.x - perp1.x * outerHW, p1.y - perp1.y * outerHW, 0.0f));

            // Left fringe quad (alpha 0 → maxAlpha)
            outIndices.push_back(base + 0); outIndices.push_back(base + 1); outIndices.push_back(base + 4);
            outIndices.push_back(base + 1); outIndices.push_back(base + 5); outIndices.push_back(base + 4);
            // Core quad (all maxAlpha)
            outIndices.push_back(base + 1); outIndices.push_back(base + 2); outIndices.push_back(base + 5);
            outIndices.push_back(base + 2); outIndices.push_back(base + 6); outIndices.push_back(base + 5);
            // Right fringe quad (alpha maxAlpha → 0)
            outIndices.push_back(base + 2); outIndices.push_back(base + 3); outIndices.push_back(base + 6);
            outIndices.push_back(base + 3); outIndices.push_back(base + 7); outIndices.push_back(base + 6);
        }

        // Generate join geometry at sharp corners
        for (size_t i = 0; i < n; i++) {
            if (!needsJoin[i]) continue;

            // Get the two segments meeting at this vertex
            size_t prevSeg, nextSeg;
            if (closed) {
                prevSeg = (i > 0) ? i - 1 : numSegs - 1;
                nextSeg = (i < numSegs) ? i : 0;
            } else {
                if (i == 0 || i >= numSegs) continue;
                prevSeg = i - 1;
                nextSeg = i;
            }

            Point perp0 = Perpendicular(segDirs[prevSeg]);
            Point perp1 = Perpendicular(segDirs[nextSeg]);
            GenerateJoin(polyline[i], perp0, perp1, segDirs[prevSeg], segDirs[nextSeg],
                         style.join, outerHW, innerHW, maxAlpha, fringeWidth, style.miterLimit,
                         outVertices, outIndices);
        }

        // Generate caps for open paths
        if (!closed && numSegs > 0) {
            GenerateCap(polyline[0], segDirs[0], style.cap,
                        outerHW, innerHW, maxAlpha, fringeWidth, true,
                        outVertices, outIndices);
            GenerateCap(polyline[n - 1], segDirs[numSegs - 1], style.cap,
                        outerHW, innerHW, maxAlpha, fringeWidth, false,
                        outVertices, outIndices);
        }
    }
}

void PathTessellator::GenerateJoin(const Point& center,
                                    const Point& perp0, const Point& perp1,
                                    const Point& dir0, const Point& dir1,
                                    StrokeJoin join, float outerHW, float innerHW,
                                    float maxAlpha, float fringeWidth, float miterLimit,
                                    std::vector<PathVertex>& vertices,
                                    std::vector<uint32_t>& indices) const {
    float cross = Cross(dir0, dir1);
    if (std::abs(cross) < kEpsilon) return;  // Collinear

    bool leftTurn = cross > 0;

    switch (join) {
        case StrokeJoin::Round:
            GenerateRoundJoin(center, perp0, perp1, outerHW, innerHW, maxAlpha, leftTurn,
                              vertices, indices);
            break;

        case StrokeJoin::Bevel: {
            // Bevel: fill the outer gap with a triangle + fringe
            uint32_t base = static_cast<uint32_t>(vertices.size());
            float s = leftTurn ? 1.0f : -1.0f;
            Point outerA(center.x + s * perp0.x * outerHW, center.y + s * perp0.y * outerHW);
            Point outerB(center.x + s * perp1.x * outerHW, center.y + s * perp1.y * outerHW);
            Point innerA(center.x + s * perp0.x * innerHW, center.y + s * perp0.y * innerHW);
            Point innerB(center.x + s * perp1.x * innerHW, center.y + s * perp1.y * innerHW);

            // Core triangle (center → innerA → innerB)
            vertices.push_back(PathVertex(center.x, center.y, maxAlpha));
            vertices.push_back(PathVertex(innerA.x, innerA.y, maxAlpha));
            vertices.push_back(PathVertex(innerB.x, innerB.y, maxAlpha));
            indices.push_back(base); indices.push_back(base + 1); indices.push_back(base + 2);

            // Fringe quad (innerA → outerA → innerB → outerB)
            uint32_t fb = static_cast<uint32_t>(vertices.size());
            vertices.push_back(PathVertex(innerA.x, innerA.y, maxAlpha));
            vertices.push_back(PathVertex(outerA.x, outerA.y, 0.0f));
            vertices.push_back(PathVertex(innerB.x, innerB.y, maxAlpha));
            vertices.push_back(PathVertex(outerB.x, outerB.y, 0.0f));
            indices.push_back(fb); indices.push_back(fb + 1); indices.push_back(fb + 2);
            indices.push_back(fb + 1); indices.push_back(fb + 3); indices.push_back(fb + 2);
            break;
        }

        case StrokeJoin::Miter: {
            // Compute miter direction and length
            Point tangent(dir0.x + dir1.x, dir0.y + dir1.y);
            float tangentLen = Length(tangent);
            if (tangentLen < kEpsilon) {
                GenerateJoin(center, perp0, perp1, dir0, dir1, StrokeJoin::Bevel,
                             outerHW, innerHW, maxAlpha, fringeWidth, miterLimit, vertices, indices);
                return;
            }
            tangent = Point(tangent.x / tangentLen, tangent.y / tangentLen);

            Point miterPerp = Perpendicular(tangent);
            float miterLen = 1.0f / Dot(perp0, miterPerp);

            if (std::abs(miterLen) > miterLimit) {
                GenerateJoin(center, perp0, perp1, dir0, dir1, StrokeJoin::Bevel,
                             outerHW, innerHW, maxAlpha, fringeWidth, miterLimit, vertices, indices);
                return;
            }

            float s = (cross > 0) ? 1.0f : -1.0f;
            Point miterDir(miterPerp.x * miterLen, miterPerp.y * miterLen);
            Point miterOuter(center.x + s * miterDir.x * outerHW, center.y + s * miterDir.y * outerHW);
            Point miterInner(center.x + s * miterDir.x * innerHW, center.y + s * miterDir.y * innerHW);
            Point outerA(center.x + s * perp0.x * outerHW, center.y + s * perp0.y * outerHW);
            Point outerB(center.x + s * perp1.x * outerHW, center.y + s * perp1.y * outerHW);
            Point innerA(center.x + s * perp0.x * innerHW, center.y + s * perp0.y * innerHW);
            Point innerB(center.x + s * perp1.x * innerHW, center.y + s * perp1.y * innerHW);

            // Core fan (center → innerA → miterInner → innerB)
            uint32_t base = static_cast<uint32_t>(vertices.size());
            vertices.push_back(PathVertex(center.x, center.y, maxAlpha));
            vertices.push_back(PathVertex(innerA.x, innerA.y, maxAlpha));
            vertices.push_back(PathVertex(miterInner.x, miterInner.y, maxAlpha));
            vertices.push_back(PathVertex(innerB.x, innerB.y, maxAlpha));
            indices.push_back(base); indices.push_back(base + 1); indices.push_back(base + 2);
            indices.push_back(base); indices.push_back(base + 2); indices.push_back(base + 3);

            // Fringe strip along the outer edge
            uint32_t fb = static_cast<uint32_t>(vertices.size());
            vertices.push_back(PathVertex(innerA.x, innerA.y, maxAlpha));
            vertices.push_back(PathVertex(outerA.x, outerA.y, 0.0f));
            vertices.push_back(PathVertex(miterInner.x, miterInner.y, maxAlpha));
            vertices.push_back(PathVertex(miterOuter.x, miterOuter.y, 0.0f));
            vertices.push_back(PathVertex(innerB.x, innerB.y, maxAlpha));
            vertices.push_back(PathVertex(outerB.x, outerB.y, 0.0f));
            indices.push_back(fb); indices.push_back(fb + 1); indices.push_back(fb + 2);
            indices.push_back(fb + 1); indices.push_back(fb + 3); indices.push_back(fb + 2);
            indices.push_back(fb + 2); indices.push_back(fb + 3); indices.push_back(fb + 4);
            indices.push_back(fb + 3); indices.push_back(fb + 5); indices.push_back(fb + 4);
            break;
        }
    }
}

void PathTessellator::GenerateRoundJoin(const Point& center,
                                         const Point& perp0, const Point& perp1,
                                         float outerHW, float innerHW, float maxAlpha,
                                         bool leftTurn,
                                         std::vector<PathVertex>& vertices,
                                         std::vector<uint32_t>& indices) const {
    // Arc on the outer side of the turn
    float s = leftTurn ? 1.0f : -1.0f;
    Point v0(s * perp0.x, s * perp0.y);
    Point v1(s * perp1.x, s * perp1.y);

    float angle = Angle(v0, v1);
    if (angle < 0) angle += kTwoPi;
    if (angle < kEpsilon) return;

    // Adaptive segment count based on tolerance
    float maxAngle = outerHW > 0.1f ?
        2.0f * std::acos(std::clamp(1.0f - _activeTolerance / outerHW, -1.0f, 1.0f)) :
        kPi / 16.0f;
    maxAngle = std::clamp(maxAngle, kPi / 90.0f, kPi / 8.0f);
    int numSegments = std::max(3, static_cast<int>(std::ceil(angle / maxAngle)));
    float step = angle / numSegments;
    float startAngle = std::atan2(v0.y, v0.x);

    // Center vertex
    uint32_t centerIdx = static_cast<uint32_t>(vertices.size());
    vertices.push_back(PathVertex(center.x, center.y, maxAlpha));

    // First inner/outer pair
    float cos0 = std::cos(startAngle), sin0 = std::sin(startAngle);
    vertices.push_back(PathVertex(center.x + cos0 * innerHW, center.y + sin0 * innerHW, maxAlpha));
    vertices.push_back(PathVertex(center.x + cos0 * outerHW, center.y + sin0 * outerHW, 0.0f));

    for (int i = 1; i <= numSegments; i++) {
        float a = startAngle + step * i;
        float cosA = std::cos(a), sinA = std::sin(a);

        uint32_t innerIdx = static_cast<uint32_t>(vertices.size());
        vertices.push_back(PathVertex(center.x + cosA * innerHW, center.y + sinA * innerHW, maxAlpha));
        vertices.push_back(PathVertex(center.x + cosA * outerHW, center.y + sinA * outerHW, 0.0f));

        uint32_t prevInner = innerIdx - 2;
        uint32_t prevOuter = innerIdx - 1;

        // Core fan (center → prevInner → currInner)
        indices.push_back(centerIdx);
        indices.push_back(prevInner);
        indices.push_back(innerIdx);

        // Fringe strip (prevInner → prevOuter → currInner → currOuter)
        indices.push_back(prevInner);
        indices.push_back(prevOuter);
        indices.push_back(innerIdx);

        indices.push_back(prevOuter);
        indices.push_back(innerIdx + 1);
        indices.push_back(innerIdx);
    }
}

void PathTessellator::GenerateCap(const Point& point, const Point& segmentDir,
                                   StrokeCap cap, float outerHW, float innerHW,
                                   float maxAlpha, float fringeWidth, bool isStart,
                                   std::vector<PathVertex>& vertices,
                                   std::vector<uint32_t>& indices) const {
    if (cap == StrokeCap::Butt) return;

    Point perp = Perpendicular(segmentDir);
    Point dir = isStart ? Point(-segmentDir.x, -segmentDir.y) : segmentDir;

    if (cap == StrokeCap::Square) {
        // Square cap extends by outerHW in the cap direction, with inward fringe
        uint32_t base = static_cast<uint32_t>(vertices.size());
        Point tip(point.x + dir.x * outerHW, point.y + dir.y * outerHW);

        // Cross-section at point (start face)
        vertices.push_back(PathVertex(point.x + perp.x * outerHW, point.y + perp.y * outerHW, 0.0f));
        vertices.push_back(PathVertex(point.x + perp.x * innerHW, point.y + perp.y * innerHW, maxAlpha));
        vertices.push_back(PathVertex(point.x - perp.x * innerHW, point.y - perp.y * innerHW, maxAlpha));
        vertices.push_back(PathVertex(point.x - perp.x * outerHW, point.y - perp.y * outerHW, 0.0f));

        // Cross-section at tip (end face)
        vertices.push_back(PathVertex(tip.x + perp.x * outerHW, tip.y + perp.y * outerHW, 0.0f));
        vertices.push_back(PathVertex(tip.x + perp.x * innerHW, tip.y + perp.y * innerHW, maxAlpha));
        vertices.push_back(PathVertex(tip.x - perp.x * innerHW, tip.y - perp.y * innerHW, maxAlpha));
        vertices.push_back(PathVertex(tip.x - perp.x * outerHW, tip.y - perp.y * outerHW, 0.0f));

        // Left fringe, core, right fringe (same pattern as stroke body)
        indices.push_back(base + 0); indices.push_back(base + 1); indices.push_back(base + 4);
        indices.push_back(base + 1); indices.push_back(base + 5); indices.push_back(base + 4);
        indices.push_back(base + 1); indices.push_back(base + 2); indices.push_back(base + 5);
        indices.push_back(base + 2); indices.push_back(base + 6); indices.push_back(base + 5);
        indices.push_back(base + 2); indices.push_back(base + 3); indices.push_back(base + 6);
        indices.push_back(base + 3); indices.push_back(base + 7); indices.push_back(base + 6);
    } else if (cap == StrokeCap::Round) {
        GenerateRoundCap(point, segmentDir, outerHW, innerHW, maxAlpha, isStart, vertices, indices);
    }
}

void PathTessellator::GenerateRoundCap(const Point& point, const Point& segmentDir,
                                        float outerHW, float innerHW, float maxAlpha,
                                        bool isStart,
                                        std::vector<PathVertex>& vertices,
                                        std::vector<uint32_t>& indices) const {
    // Adaptive segment count
    float maxAngle = outerHW > 0.1f ?
        2.0f * std::acos(std::clamp(1.0f - _activeTolerance / outerHW, -1.0f, 1.0f)) :
        kPi / 16.0f;
    maxAngle = std::clamp(maxAngle, kPi / 90.0f, kPi / 8.0f);
    int numSegments = std::max(8, static_cast<int>(std::ceil(kPi / maxAngle)));

    // Cap direction (away from the stroke body). The half circle sweeps
    // from dir - 90deg to dir + 90deg on BOTH ends: `dir` already flips for
    // the start cap. (An extra half turn on the end cap puts its arc inside
    // the stroke body: the open stroke ends flat while its start is round.)
    Point dir = isStart ? Point(-segmentDir.x, -segmentDir.y) : segmentDir;
    float startAngle = std::atan2(dir.y, dir.x) - kPi / 2.0f;
    float step = kPi / numSegments;

    // Center vertex
    uint32_t centerIdx = static_cast<uint32_t>(vertices.size());
    vertices.push_back(PathVertex(point.x, point.y, maxAlpha));

    // First inner/outer pair
    float cos0 = std::cos(startAngle), sin0 = std::sin(startAngle);
    vertices.push_back(PathVertex(point.x + cos0 * innerHW, point.y + sin0 * innerHW, maxAlpha));
    vertices.push_back(PathVertex(point.x + cos0 * outerHW, point.y + sin0 * outerHW, 0.0f));

    for (int i = 1; i <= numSegments; i++) {
        float a = startAngle + step * i;
        float cosA = std::cos(a), sinA = std::sin(a);

        uint32_t innerIdx = static_cast<uint32_t>(vertices.size());
        vertices.push_back(PathVertex(point.x + cosA * innerHW, point.y + sinA * innerHW, maxAlpha));
        vertices.push_back(PathVertex(point.x + cosA * outerHW, point.y + sinA * outerHW, 0.0f));

        uint32_t prevInner = innerIdx - 2;
        uint32_t prevOuter = innerIdx - 1;

        // Core fan (center → prevInner → currInner)
        indices.push_back(centerIdx);
        indices.push_back(prevInner);
        indices.push_back(innerIdx);

        // Fringe strip (prevInner → prevOuter → currInner → currOuter)
        indices.push_back(prevInner);
        indices.push_back(prevOuter);
        indices.push_back(innerIdx);

        indices.push_back(prevOuter);
        indices.push_back(innerIdx + 1);
        indices.push_back(innerIdx);
    }
}

// Fill Tessellation (libtess2 — handles fill-rule, holes, self-intersection)
//
// Two-pass approach:
//   Pass 1 — run libtess2 with TESS_POLYGONS to get a clean triangle list for
//            the interior of the filled region. libtess2 resolves the winding
//            rule (non-zero / even-odd), handles overlapping subpaths, and
//            produces a watertight triangulation even for self-intersecting
//            input.
//   Pass 2 — run libtess2 with TESS_BOUNDARY_CONTOURS to get the resolved
//            boundary loops of the filled region, then emit a one-pixel
//            outward fringe along each edge for screen-pixel AA.
//
// libtess2 walks the contours of one result with the filled region on a
// consistent side, but WHICH side depends on the input paths' dominant
// winding (it derives the projection normal from the input). The fringe
// pass measures the result's orientation via total signed area and picks
// the perpendicular that points away from the fill — one sign for all
// contours of the result, outer loops and holes alike.

void PathTessellator::TessellateFill(const std::vector<Polyline>& polylines,
                                      FillRule rule,
                                      std::vector<PathVertex>& outVertices,
                                      std::vector<uint32_t>& outIndices,
                                      float displayScale) const {
    if (polylines.empty()) return;

    // 1 physical pixel of AA ramp - see TessellateStroke for the rationale.
    const float fringeWidth = 1.0f / std::max(displayScale, 1.0f);
    const int windingRule = (rule == FillRule::EvenOdd)
        ? TESS_WINDING_ODD
        : TESS_WINDING_NONZERO;

    // Sanitize contours. libtess2 auto-closes, so strip any trailing duplicate
    // point. Contours with fewer than 3 unique vertices contribute nothing.
    std::vector<std::vector<Point>> contours;
    contours.reserve(polylines.size());
    for (const auto& polyline : polylines) {
        if (polyline.size() < 3) continue;
        std::vector<Point> contour = polyline;
        if (Distance(contour.front(), contour.back()) < kEpsilon) {
            contour.pop_back();
        }
        if (contour.size() < 3) continue;
        contours.push_back(std::move(contour));
    }
    if (contours.empty()) return;

    // Pass 1: interior triangulation
    TESStesselator* tessFill = tessNewTess(nullptr);
    if (tessFill) {
        for (const auto& contour : contours) {
            // Point is {float x, float y} — binary-compatible with float[2].
            tessAddContour(tessFill, 2, contour.data(),
                           static_cast<int>(sizeof(Point)),
                           static_cast<int>(contour.size()));
        }
        if (tessTesselate(tessFill, windingRule, TESS_POLYGONS, 3, 2, nullptr)) {
            const TESSreal* verts = tessGetVertices(tessFill);
            const TESSindex* elems = tessGetElements(tessFill);
            const int nverts = tessGetVertexCount(tessFill);
            const int nelems = tessGetElementCount(tessFill);

            const uint32_t base = static_cast<uint32_t>(outVertices.size());
            outVertices.reserve(outVertices.size() + static_cast<size_t>(nverts));
            for (int i = 0; i < nverts; i++) {
                outVertices.push_back(PathVertex(verts[i * 2], verts[i * 2 + 1], 1.0f));
            }
            outIndices.reserve(outIndices.size() + static_cast<size_t>(nelems) * 3);
            for (int i = 0; i < nelems; i++) {
                const TESSindex* tri = &elems[i * 3];
                if (tri[0] == TESS_UNDEF || tri[1] == TESS_UNDEF || tri[2] == TESS_UNDEF) continue;
                outIndices.push_back(base + static_cast<uint32_t>(tri[0]));
                outIndices.push_back(base + static_cast<uint32_t>(tri[1]));
                outIndices.push_back(base + static_cast<uint32_t>(tri[2]));
            }
        }
        tessDeleteTess(tessFill);
    }

    // Pass 2: edge fringe for AA
    TESStesselator* tessBound = tessNewTess(nullptr);
    if (tessBound) {
        for (const auto& contour : contours) {
            tessAddContour(tessBound, 2, contour.data(),
                           static_cast<int>(sizeof(Point)),
                           static_cast<int>(contour.size()));
        }
        if (tessTesselate(tessBound, windingRule, TESS_BOUNDARY_CONTOURS, 0, 2, nullptr)) {
            const TESSreal* bverts = tessGetVertices(tessBound);
            const TESSindex* belems = tessGetElements(tessBound);
            const int nelems = tessGetElementCount(tessBound);

            // libtess2 walks every boundary contour of one result with the
            // filled region on a consistent side, but WHICH side follows the
            // input paths' dominant winding (it feeds the plane normal it
            // computes from the input). Sum the signed areas across all
            // contours: outer loops dominate the holes they contain, so the
            // total's sign identifies this result's convention. Positive
            // total -> (dy, -dx) points away from the fill; negative -> it
            // points into the fill and must be flipped, or the fringe hides
            // under the interior triangulation and the fill edge gets no AA
            // beyond MSAA (measured: quartile-stepped edges on 4x Metal).
            float totalArea = 0.0f;
            for (int i = 0; i < nelems; i++) {
                const TESSindex base = belems[i * 2];
                const TESSindex count = belems[i * 2 + 1];
                for (TESSindex j = 0; j < count; j++) {
                    const TESSindex k = (j + 1) % count;
                    totalArea += bverts[(base + j) * 2] * bverts[(base + k) * 2 + 1]
                               - bverts[(base + k) * 2] * bverts[(base + j) * 2 + 1];
                }
            }
            const float normalSign = (totalArea >= 0.0f) ? 1.0f : -1.0f;

            for (int i = 0; i < nelems; i++) {
                const TESSindex base = belems[i * 2];
                const TESSindex count = belems[i * 2 + 1];
                if (count < 2) continue;

                // Emit one fringe quad per edge. Each quad is 4 fresh vertices:
                // 2 inner (alpha=1, on the boundary) and 2 outer (alpha=0,
                // offset outward). Inner verts of the fringe overlap the
                // interior triangulation — both sit at alpha=1, so the shader
                // produces identical fragments and the seam is invisible.
                outVertices.reserve(outVertices.size() + static_cast<size_t>(count) * 4);
                outIndices.reserve(outIndices.size() + static_cast<size_t>(count) * 6);

                for (TESSindex j = 0; j < count; j++) {
                    const TESSindex k = (j + 1) % count;
                    const Point p0(bverts[(base + j) * 2],
                                   bverts[(base + j) * 2 + 1]);
                    const Point p1(bverts[(base + k) * 2],
                                   bverts[(base + k) * 2 + 1]);

                    const Point edgeDir = Normalize(Point(p1.x - p0.x, p1.y - p0.y));
                    const Point outwardNormal(edgeDir.y * normalSign, -edgeDir.x * normalSign);

                    const Point o0(p0.x + outwardNormal.x * fringeWidth,
                                   p0.y + outwardNormal.y * fringeWidth);
                    const Point o1(p1.x + outwardNormal.x * fringeWidth,
                                   p1.y + outwardNormal.y * fringeWidth);

                    const uint32_t quadBase = static_cast<uint32_t>(outVertices.size());
                    outVertices.push_back(PathVertex(p0.x, p0.y, 1.0f));
                    outVertices.push_back(PathVertex(o0.x, o0.y, 0.0f));
                    outVertices.push_back(PathVertex(p1.x, p1.y, 1.0f));
                    outVertices.push_back(PathVertex(o1.x, o1.y, 0.0f));

                    // (inner0, outer0, inner1), (outer0, outer1, inner1)
                    outIndices.push_back(quadBase + 0);
                    outIndices.push_back(quadBase + 1);
                    outIndices.push_back(quadBase + 2);

                    outIndices.push_back(quadBase + 1);
                    outIndices.push_back(quadBase + 3);
                    outIndices.push_back(quadBase + 2);
                }
            }
        }
        tessDeleteTess(tessBound);
    }
}

void PathTessellator::TriangulatePolygon(const Polyline& polygon,
                                          std::vector<PathVertex>& vertices,
                                          std::vector<uint32_t>& indices) const {
    // Simple ear clipping algorithm
    // This is O(n^2) but works for any simple polygon

    if (polygon.size() < 3) return;

    // Add all vertices first
    uint32_t baseIdx = static_cast<uint32_t>(vertices.size());
    for (const auto& p : polygon) {
        vertices.push_back(PathVertex(p.x, p.y));
    }

    // Create index list for remaining vertices
    std::vector<size_t> remaining;
    for (size_t i = 0; i < polygon.size(); i++) {
        remaining.push_back(i);
    }

    // Keep clipping ears until we have a triangle
    while (remaining.size() > 3) {
        bool earFound = false;

        for (size_t i = 0; i < remaining.size(); i++) {
            size_t prevIdx = (i + remaining.size() - 1) % remaining.size();
            size_t nextIdx = (i + 1) % remaining.size();

            size_t iPrev = remaining[prevIdx];
            size_t iCurr = remaining[i];
            size_t iNext = remaining[nextIdx];

            const Point& prev = polygon[iPrev];
            const Point& curr = polygon[iCurr];
            const Point& next = polygon[iNext];

            // Check if this is a convex vertex (potential ear)
            if (!IsConvex(prev, curr, next)) {
                continue;
            }

            // Check if any other vertex is inside this triangle
            bool isEar = true;
            for (size_t j = 0; j < remaining.size(); j++) {
                if (j == prevIdx || j == i || j == nextIdx) continue;

                if (PointInTriangle(polygon[remaining[j]], prev, curr, next)) {
                    isEar = false;
                    break;
                }
            }

            if (isEar) {
                // Add triangle
                indices.push_back(baseIdx + static_cast<uint32_t>(iPrev));
                indices.push_back(baseIdx + static_cast<uint32_t>(iCurr));
                indices.push_back(baseIdx + static_cast<uint32_t>(iNext));

                // Remove the ear vertex
                remaining.erase(remaining.begin() + static_cast<long>(i));
                earFound = true;
                break;
            }
        }

        if (!earFound) {
            // Degenerate polygon, stop
            break;
        }
    }

    // Add final triangle
    if (remaining.size() == 3) {
        indices.push_back(baseIdx + static_cast<uint32_t>(remaining[0]));
        indices.push_back(baseIdx + static_cast<uint32_t>(remaining[1]));
        indices.push_back(baseIdx + static_cast<uint32_t>(remaining[2]));
    }
}

} // namespace magerie
