import type { StrokePoint, RecognizedShape, RecognizerOptions } from "./types"
import { DEFAULT_RECOGNIZER_OPTIONS } from "./types"
import { resampleByArclength, smoothPoints, bboxDiagonal } from "./resample"
import { fitLine } from "./fit/line"
import { fitOrientedBox } from "./fit/box"
import { scoreEllipse, ellipseFromBox, circleFromEllipse } from "./fit/ellipse"
import { scoreRect, rectFromBox } from "./fit/rect"
import { detectClosedCorners, classifyQuad } from "./fit/polygon"

/**
 * A freehand stroke's shape, or null. Resample and smooth, try a line, then
 * for a closed stroke take the more confident of corners (rect / quad) and
 * ellipse / circle. Open strokes are lines or nothing; arc, triangle,
 * polyline and polygon are not recognized yet.
 */
export function recognize(
    input: StrokePoint[],
    options: Partial<RecognizerOptions> = {},
): RecognizedShape | null {
    const opt = { ...DEFAULT_RECOGNIZER_OPTIONS, ...options }
    if (input.length < 3) return null

    const resampled = resampleByArclength(input, opt.targetSampleCount)
    const smoothed = smoothPoints(resampled, 3)

    const line = fitLine(smoothed, opt.lineResidualThreshold)
    if (line && line.confidence >= 0.85) return line

    const diag = bboxDiagonal(smoothed)
    if (diag < 1e-6) return null
    const startEndGap = Math.sqrt(
        (smoothed[0].x - smoothed[smoothed.length - 1].x) ** 2 +
        (smoothed[0].y - smoothed[smoothed.length - 1].y) ** 2,
    )
    const closed = startEndGap / diag <= opt.closedDistanceThreshold

    if (!closed) {
        if (line && line.confidence >= opt.minConfidence) return line
        return null
    }

    const box = fitOrientedBox(smoothed)
    if (!box) return null

    const ellipseScore = scoreEllipse(box, smoothed)
    const rectScore = scoreRect(box, smoothed)

    const cornerEpsilon = 0.06 * diag
    const corners = detectClosedCorners(smoothed, cornerEpsilon)

    let bestShape: RecognizedShape | null = null
    let bestConfidence = 0

    if (ellipseScore) {
        const ellipse = ellipseFromBox(box, ellipseScore.confidence)
        const aspect = Math.min(ellipse.rx, ellipse.ry) / Math.max(ellipse.rx, ellipse.ry)
        const shape: RecognizedShape = aspect >= opt.circleAspectThreshold
            ? circleFromEllipse(ellipse)
            : ellipse
        if (shape.confidence > bestConfidence) {
            bestShape = shape
            bestConfidence = shape.confidence
        }
    }

    if (corners.length === 4) {
        const quadResult = classifyQuad(corners, opt.rightAngleTolerance)
        if (quadResult) {
            const shape = quadResult.kind === "rect" ? quadResult.rect : quadResult.quad
            if (shape.confidence > bestConfidence) {
                bestShape = shape
                bestConfidence = shape.confidence
            }
        }
    } else if (rectScore && rectScore.confidence > bestConfidence) {
        bestShape = rectFromBox(box, rectScore.confidence)
        bestConfidence = rectScore.confidence
    }

    if (!bestShape || bestConfidence < opt.minConfidence) return null
    return bestShape
}
