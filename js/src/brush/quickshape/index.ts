
export type { Vec2, StrokePoint, ShapeType, RecognizerOptions, RecognizedShape, RecognizedLine, RecognizedCircle, RecognizedEllipse, RecognizedRect, RecognizedQuad, RecognizedArc, RecognizedTriangle, RecognizedPolygon, RecognizedPolyline, ReplayOptions } from "./types"
export { DEFAULT_RECOGNIZER_OPTIONS } from "./types"
export { resampleByArclength, smoothPoints, pathLength, bboxDiagonal } from "./resample"
export { recognize } from "./recognizer"
export { replayShape } from "./replay"
export { replayShapeForStroke, setNativeQuickShapeReplay } from "./strokeReplay"
export { shapeToPath, isClosedShape, pathArclength, spacingFor } from "./shapePath"
