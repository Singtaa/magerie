#pragma once

// QuickShape's replay (#770 P1): the dabs along a recognized shape, a
// byte-exact port of js/src/brush/quickshape/replay.ts and shapePath.ts,
// held to the dab-stream oracle's `quickshape/*` goldens. See README.md for
// the byte-exact rules.

#include "stroke/StrokeSettings.h"
#include "stroke/StrokeTypes.h"

#include <cstdint>
#include <vector>

namespace magerie::stroke {

struct QsVec2 {
    double x = 0;
    double y = 0;
};

enum class QsShapeType { Line, Circle, Ellipse, Arc, Rect, Quad, Triangle, Polygon, Polyline };

// A recognized shape (RecognizedShape in quickshape/types.ts). Only the
// fields of its type are read; `points` holds the quad / triangle corners
// and the polygon / polyline vertices.
struct QsShape {
    QsShapeType type = QsShapeType::Line;
    QsVec2 from, to;                      // line
    double cx = 0, cy = 0;                // circle, ellipse, arc, rect
    double r = 0;                         // circle, arc
    double rx = 0, ry = 0;                // ellipse
    double theta = 0;                     // ellipse, rect
    double w = 0, h = 0;                  // rect
    double startAngle = 0, endAngle = 0;  // arc
    std::vector<QsVec2> points;           // quad, triangle, polygon, polyline
};

// One sample of the original stroke (StrokePoint; the replay reads no `t`).
struct QsPoint {
    double x = 0;
    double y = 0;
    double pressure = 0;
};

// replayShape(shape, originalPoints, settings, { random }) with the random
// rotations drawn from a fresh Rng(seed): useQuickShape's replayOptions,
// where seed = hashStrokeId(strokeId + ":quickshape") computed in JS.
// Each dab sets x, y, pressure, size, dabOpacity, rotation and flow, the
// fields replayShape's dabs carry.
std::vector<WorldDab> ReplayQuickShape(const QsShape& shape, const std::vector<QsPoint>& originalPoints,
                                       const StrokeSettings& settings, uint32_t seed);

}  // namespace magerie::stroke
