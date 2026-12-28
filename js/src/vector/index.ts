// Vector authoring domain (#350).
//
// Editable cubic-bezier paths authored with the Path tool. This module owns the
// algorithms (freehand -> cubic fit, geometry helpers, style mapping); the
// document data shapes live in graph-model and are re-exported here.

export type {
    VectorPath,
    VectorAnchor,
    VectorPathStyle,
    VectorFillRule,
    VectorStrokeCap,
    VectorStrokeJoin,
    VectorMarker,
    EllipseArc,
    TrimValue,
    Point,
    VectorBounds,
    FitOptions,
    PathTransform,
    SegmentPoint,
    PointEdit,
    HandleMirroring,
    ShapeMode,
    ShapeOptions,
    ShapeResult,
    EllipseFrame,
    PenDraft,
    BakeMapping,
    MaskOp,
    FillRGBA,
    VectorDashPreset,
    Affine,
    SvgImportOptions,
    SvgImportResult,
    SvgImportStats,
    TrimmedPath,
    MarkedGeometry,
    MarkerStyle,
    GradientRampSpec,
    ImageGradientProp,
    MaskCoverageGPU,
    ResolvedMask,
    AnimatableMask,
    MaskAnimationState,
} from "./types"

export { fitAnchors } from "./fit"

export {
    translateAnchors,
    transformAnchors,
    transformPath,
} from "./transform"

export {
    vectorPathToSvgPath,
    contourRanges,
    flattenVectorPath,
    flattenVectorPathContours,
    vectorPathBounds,
    vectorStyleToPathStyle,
} from "./pathData"

export {
    rectAnchors,
    ellipseAnchors,
    lineAnchors,
    polygonAnchors,
    starAnchors,
    shapeFromDrag,
    stepTo45,
    DEFAULT_SHAPE_OPTIONS,
    SHAPE_COUNT_MIN,
    SHAPE_COUNT_MAX,
} from "./shapes"

export {
    arcAnchors,
    fitEllipseFrame,
    arcForDisplay,
    arcWithEnd,
    ellipseAngleAt,
    ellipsePoint,
    arcRatioAt,
    posedAnchors,
    FULL_ELLIPSE_ARC,
} from "./arc"

export {
    EMPTY_PEN_DRAFT,
    penPlace,
    penPull,
    penClose,
    penBack,
    penPath,
} from "./penDraft"

export {
    bakeMapping,
    pathToFillOps,
    parseFill,
} from "./bake"

export {
    defaultVectorStyle,
    VECTOR_STROKE_COLORS,
    VECTOR_FILL_COLORS,
    VECTOR_STROKE_WIDTHS,
    VECTOR_DASH_PRESETS,
    VECTOR_CAP_OPTIONS,
    VECTOR_JOIN_OPTIONS,
    VECTOR_FILL_RULE_OPTIONS,
    VECTOR_MARKER_OPTIONS,
    dashKeyForPattern,
    dashPatternForKey,
} from "./style"

export {
    importSvg,
    describeSvgImportLoss,
    parsePathData,
    parseTransform,
    parseLength,
    parseStylesheet,
    parseXml,
    viewBoxMatrix,
    affineMultiply,
} from "./svgImport"
export { parseColor } from "./svgColor"

// Trim path (Frame Keyframes v2, #635)
export { trimVectorPath, isIdentityTrim } from "./trim"

// Line-end heads (#847)
export { applyMarkers, hasMarkers, markerReach } from "./markers"

export { anchorDeltaFits, morphAnchors, anchorDeltas, lerpAnchorDeltas, scaleAnchorDeltas } from "./morph"
export { nearestOnOutline, segmentEnd, insertPoint, removePoints, editPoints } from "./points"
export { anchorMirroring, withMirroring, dragHandle } from "./mirror"
export { bendSegment } from "./bend"

export { paintToRamp, paintToImageGradient, rampToImageGradient, gradientPaintBox } from "./gradientRamp"
export { buildMaskCoverage, buildPathCoverage, resolveMasksAt } from "./maskCoverage"
