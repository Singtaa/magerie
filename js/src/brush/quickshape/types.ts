// Recognition runs once, at the end of the dwell. Geometry stays in the input
// points' coordinate space. The recognized shapes are the native contract's
// (magerie-stroke.d.ts, #926 A3), re-exported here.

import type { Vec2, StrokePoint, RecognizedLine, RecognizedCircle, RecognizedEllipse, RecognizedRect, RecognizedQuad, RecognizedArc, RecognizedTriangle, RecognizedPolygon, RecognizedPolyline, RecognizedShape } from "../../magerie"
export type { Vec2, StrokePoint, RecognizedLine, RecognizedCircle, RecognizedEllipse, RecognizedRect, RecognizedQuad, RecognizedArc, RecognizedTriangle, RecognizedPolygon, RecognizedPolyline, RecognizedShape } from "../../magerie"

// Declared so consumers can switch exhaustively; the recognizer doesn't return
// these yet.

export type ShapeType = RecognizedShape["type"]

/** Unitless ratios, so they scale with stroke size. */
export interface RecognizerOptions {
    /** Resample to this before fitting; bounds the work on long strokes. */
    targetSampleCount: number
    minConfidence: number
    /** Max line residual / stroke length for a line fit to score positively. */
    lineResidualThreshold: number
    /** dist(start,end) / bbox_diagonal below this → stroke is treated as closed. */
    closedDistanceThreshold: number
    /** Aspect ratio min(rx,ry)/max(rx,ry) above this → ellipse classified as circle. */
    circleAspectThreshold: number
    /** Aspect ratio min(w,h)/max(w,h) above this → rect classified as square. */
    squareAspectThreshold: number
    /** Radians. */
    rightAngleTolerance: number
}

export const DEFAULT_RECOGNIZER_OPTIONS: RecognizerOptions = {
    targetSampleCount: 256,
    minConfidence: 0.6,
    // Accepts a fast stroke's slight curvature without taking flat ellipses
    // (rx/ry >= 5) for lines.
    lineResidualThreshold: 0.06,
    closedDistanceThreshold: 0.18,
    circleAspectThreshold: 0.92,
    squareAspectThreshold: 0.92,
    rightAngleTolerance: 0.20,
}

export interface ReplayOptions {
    /** Closed shapes: 0..1 along the perimeter, to line the pressure profile
     *  up with where the original stroke started. */
    startOffset?: number
    /** Use `settings.rotation` for every dab. */
    deterministicRotation?: boolean
    /** "random" rotation's source, 0..1. Seed it by the stroke so the snapped
     *  shape is identical on every replay (each drag frame's restamp, a
     *  recorded take, the native engine). Default Math.random. */
    random?: () => number
}
