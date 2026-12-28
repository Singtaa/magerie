#pragma once

#include "path/PathData.h"
#include "path/PathTypes.h"
#include <vector>

namespace magerie {

// Vertex output from tessellation
struct PathVertex {
    float x, y;         // Position
    float u, v;         // Reserved for texture coords or SDF
    float alpha;        // Per-vertex alpha for edge feathering (1.0 = opaque, 0.0 = transparent)

    PathVertex() : x(0), y(0), u(0), v(0), alpha(1.0f) {}
    PathVertex(float x, float y) : x(x), y(y), u(0), v(0), alpha(1.0f) {}
    PathVertex(float x, float y, float a) : x(x), y(y), u(0), v(0), alpha(a) {}
    PathVertex(float x, float y, float u, float v) : x(x), y(y), u(u), v(v), alpha(1.0f) {}
    PathVertex(float x, float y, float u, float v, float a) : x(x), y(y), u(u), v(v), alpha(a) {}
};

// Result of tessellation
struct TessellatedPath {
    // Fill geometry
    std::vector<PathVertex> fillVertices;
    std::vector<uint32_t> fillIndices;

    // Stroke geometry
    std::vector<PathVertex> strokeVertices;
    std::vector<uint32_t> strokeIndices;

    void Clear() {
        fillVertices.clear();
        fillIndices.clear();
        strokeVertices.clear();
        strokeIndices.clear();
    }

    bool IsEmpty() const {
        return fillVertices.empty() && strokeVertices.empty();
    }
};

// Polyline: a series of connected points (result of flattening)
using Polyline = std::vector<Point>;

// Tessellator class
class PathTessellator {
public:
    PathTessellator();

    // Configuration
    void SetFlatteningTolerance(float tolerance) { _flattenTolerance = tolerance; }
    float GetFlatteningTolerance() const { return _flattenTolerance; }

    // Main entry point: tessellate path into triangles
    // displayScale: the logical->physical scale = world-transform scale *
    // device pixel ratio. The AA fringe is sized as a fraction of this so it
    // stays a constant screen-pixel width across both CSS transforms AND
    // display DPI. Callers must fold in the device pixel ratio (the world
    // transform is logical-only); IconElement / PathElement do this in their
    // EnsureTessellated.
    TessellatedPath Tessellate(const PathData& path, const PathStyle& style, float displayScale = 1.0f) const;

    // Individual operations for flexibility

    // Step 1: Flatten curves to polylines (one polyline per subpath)
    std::vector<Polyline> Flatten(const PathData& path) const;

    // Step 2: Generate stroke triangles from polylines
    void TessellateStroke(const std::vector<Polyline>& polylines,
                          const StrokeStyle& style,
                          std::vector<PathVertex>& outVertices,
                          std::vector<uint32_t>& outIndices,
                          float displayScale = 1.0f) const;

    // Step 3: Generate fill triangles from polylines
    void TessellateFill(const std::vector<Polyline>& polylines,
                        FillRule rule,
                        std::vector<PathVertex>& outVertices,
                        std::vector<uint32_t>& outIndices,
                        float displayScale = 1.0f) const;

private:
    float _flattenTolerance = 0.25f;  // Maximum deviation in DEVICE pixels (see Tessellate: divided by displayScale)
    mutable float _activeTolerance = 0.25f;  // Adjusted per-call for display scale

    // Bezier flattening (adaptive subdivision)
    void FlattenQuadratic(const Point& p0, const Point& cp, const Point& p1,
                          Polyline& out) const;
    void FlattenCubic(const Point& p0, const Point& cp1, const Point& cp2, const Point& p1,
                      Polyline& out) const;
    void FlattenArc(const Point& from, float rx, float ry, float rotation,
                    bool largeArc, bool sweep, const Point& to,
                    Polyline& out) const;

    // Stroke generation helpers (centered-fringe approach)
    // outerHW = halfWidth + fringe/2, innerHW = halfWidth - fringe/2 (> 0),
    // maxAlpha for thin stroke compensation
    void GenerateJoin(const Point& center, const Point& perp0, const Point& perp1,
                      const Point& dir0, const Point& dir1,
                      StrokeJoin join, float outerHW, float innerHW, float maxAlpha,
                      float fringeWidth, float miterLimit,
                      std::vector<PathVertex>& vertices,
                      std::vector<uint32_t>& indices) const;
    void GenerateCap(const Point& point, const Point& segmentDir,
                     StrokeCap cap, float outerHW, float innerHW, float maxAlpha,
                     float fringeWidth, bool isStart,
                     std::vector<PathVertex>& vertices,
                     std::vector<uint32_t>& indices) const;
    void GenerateRoundJoin(const Point& center, const Point& perp0, const Point& perp1,
                           float outerHW, float innerHW, float maxAlpha, bool leftTurn,
                           std::vector<PathVertex>& vertices,
                           std::vector<uint32_t>& indices) const;
    void GenerateRoundCap(const Point& point, const Point& segmentDir,
                          float outerHW, float innerHW, float maxAlpha, bool isStart,
                          std::vector<PathVertex>& vertices,
                          std::vector<uint32_t>& indices) const;

    // Fill triangulation (ear clipping)
    void TriangulatePolygon(const Polyline& polygon,
                            std::vector<PathVertex>& vertices,
                            std::vector<uint32_t>& indices) const;

    // Utility functions
    static Point Normalize(const Point& p);
    static Point Perpendicular(const Point& p);
    static float Dot(const Point& a, const Point& b);
    static float Cross(const Point& a, const Point& b);
    static float Length(const Point& p);
    static float Distance(const Point& a, const Point& b);
    static Point Lerp(const Point& a, const Point& b, float t);
    static float Angle(const Point& a, const Point& b);
    static bool IsConvex(const Point& prev, const Point& curr, const Point& next);
    static bool PointInTriangle(const Point& p, const Point& a, const Point& b, const Point& c);
    static float PolygonArea(const Polyline& polygon);
};

} // namespace magerie
