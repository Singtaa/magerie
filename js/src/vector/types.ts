// Shape file for the vector authoring domain (#350).
//
// The document data shapes (VectorPath / VectorAnchor / VectorPathStyle) live in
// graph-model so the document model stays free of UI-style coupling; they are
// re-exported here so consumers can treat `vector` as the one import surface for
// everything vector. This file additionally declares the domain's algorithm
// types (fit options, geometry helpers).

import type {
    VectorAnchor,
    VectorGroup,
    VectorMarker,
    VectorMaskMode,
    VectorPath,
    VectorStrokeCap,
    VectorStrokeJoin,
} from "../graph-model"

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
} from "../graph-model"

/** A plain 2D point in world space. */
export interface Point {
    x: number
    y: number
}

/**
 * Decomposed TRS transform for vector geometry (see transform.ts).
 *
 * Structurally compatible with the lasso Transformation record (pivot /
 * translate / scale / rotation) ON PURPOSE - the lasso overlay can hand its
 * state straight to `transformPath` - but declared here so the vector domain
 * never imports from the lasso tool built on top of it.
 *
 * Composition matches lasso/transformation.ts:
 *   M = T(translate) . T(pivot) . R(rotation) . S(scale) . T(-pivot)
 */
export interface PathTransform {
    /** World-space pivot the rotation/scale happen around. */
    pivot: Point
    /** World-space translation, independent of the pivot. */
    translate: Point
    /** Per-axis scale around the pivot. 1 = no change. */
    scale: { x: number; y: number }
    /** Rotation around the pivot, radians. */
    rotation: number
}

/** Axis-aligned world-space bounding box. */
export interface VectorBounds {
    minX: number
    minY: number
    maxX: number
    maxY: number
}

/** Tunables for the freehand -> cubic fit (see fit.ts). */
export interface FitOptions {
    /**
     * Max allowed distance (world units) between the fitted curve and the input
     * samples. Lower = more anchors, higher fidelity. Default 2.5.
     */
    errorTolerance?: number
    /**
     * Turn angle (radians) at a feature point above which a sample becomes a
     * hard, un-smoothed corner. Default 1.0 (~57 degrees).
     */
    cornerAngleThreshold?: number
    /**
     * Samples closer than this (world units) are merged before fitting.
     * Default 0.75.
     */
    minSampleDistance?: number
}

/** The nearest point on a path's outline to a probe (points.ts). A segment
 *  is named by the anchor it starts from; a closed contour's closing segment
 *  starts from the contour's last anchor. */
export interface SegmentPoint {
    seg: number
    /** Curve parameter on that segment, 0..1. */
    t: number
    x: number
    y: number
    /** Distance from the probe, world units. */
    dist: number
}

/** Per point (mirror.ts): "none" moves one handle alone, "angle" keeps the
 *  other opposite at its own length, "angleLength" opposite and equal. */
export type HandleMirroring = "none" | "angle" | "angleLength"

/** A change to a path's points (points.ts `editPoints`): a point on a
 *  segment, keeping the shape; points removed, their neighbours joined; or
 *  points' handle mirroring. */
export type PointEdit =
    | { kind: "insert"; seg: number; t: number }
    | { kind: "remove"; indices: readonly number[] }
    | { kind: "mirror"; indices: readonly number[]; mode: HandleMirroring }

/** An ellipse in a path's stored (unturned) space. A negative radius is a
 *  mirror on that axis: a flip baked into the anchors. */
export interface EllipseFrame { cx: number; cy: number; rx: number; ry: number }

export interface BakeMapping {
    /** World x of the mask's pixel-0 left edge. */
    originX: number
    /** World y of the mask's pixel-0 top edge. */
    originY: number
    /** Mask pixels per world unit (uniform; contain-mode scale is uniform). */
    pxPerUnit: number
    /** Mask width = node canvas width. */
    w: number
    /** Mask height = node canvas height. */
    h: number
}

export interface MaskOp {
    /** First contour replaces; later contours toggle (even-odd, exact) or add (nonzero). */
    type: "replace" | "union" | "subtract" | "xor"
    polygon: Point[]
}

export interface FillRGBA { r: number; g: number; b: number; a: number }

/** The native ramp parameters. Structurally `VectorRasterGradientSpec`
 *  (pipeline) and the `<Image gradient>` prop's multi-stop form. */
export interface GradientRampSpec {
    /** 0 = linear, 1 = radial, 2 = angular - the `GenerateGradientTexture` codes. */
    type: 0 | 1 | 2
    /** Radians. Linear: the axis (0 = left to right). */
    angle?: number
    /** Centre in 0..1 of the paint box. Radial only. */
    centerX?: number
    centerY?: number
    /** Flat [pos, r, g, b, a] x N, straight colours in 0..1, sorted by pos. */
    stops: number[]
}

/** A ramp in the `<Image gradient>` prop's own vocabulary. */
export interface ImageGradientProp {
    type: "linear" | "radial"
    width: number
    height: number
    angle: number
    centerX: number
    centerY: number
    stops: number[]
}

export interface MarkerStyle {
    strokeWidth: number
    strokeCap?: VectorStrokeCap
    strokeJoin?: VectorStrokeJoin
    startMarker?: VectorMarker
    endMarker?: VectorMarker
}

export interface MarkedGeometry {
    /** The stroke, cut back under its heads; empty when they cover all of it. */
    anchors: VectorAnchor[]
    /** The heads as closed nonzero contours, filled with the stroke's paint;
     *  empty when neither end has a direction (a zero-length end). */
    heads: VectorAnchor[]
}

/** The GPU surface this module needs. A structural subset of the pipeline's
 *  `GPUContext`, so both the executor and the board can pass theirs. */
export interface MaskCoverageGPU {
    renderVectorPathsToTexture?(
        paths: ReadonlyArray<{
            d: string
            fill?: { r: number; g: number; b: number; a: number }
            fillRule?: "nonzero" | "evenodd"
            // A gradient STROKE needs its own coverage (buildPathCoverage), so
            // the structural subset carries the stroke fields too.
            stroke?: { r: number; g: number; b: number; a: number }
            strokeWidth?: number
            strokeCap?: "butt" | "round" | "square"
            strokeJoin?: "miter" | "round" | "bevel"
            strokeDash?: number[]
            transform?: [number, number, number, number, number, number]
        }>,
        width: number,
        height: number,
        scale: number,
    ): { textureId: string; width: number; height: number } | undefined
    createBlankTexture(w: number, h: number, r: number, g: number, b: number, a: number): string
    blendTextures(baseId: string, topId: string, blendMode: number, opacity: number): string
    applyMask(textureId: string, maskId: string, invert: boolean): string
    releaseTexture(textureId: string): void
}

/** A mask with this tick's animation resolved onto it: morphed geometry plus
 *  the owning layer's transform at t. A mask sits in LAYER space, so an
 *  animated layer carries its mask with it (#637 P6a). */
export interface ResolvedMask {
    anchors: VectorAnchor[]
    closed: boolean
    mode: VectorMaskMode
    inverted?: boolean
    opacity?: number
    transform?: [number, number, number, number, number, number]
}

/** A mask before this tick's animation is applied: frame-local base geometry
 *  plus the id its tracks are keyed under. */
export interface AnimatableMask {
    id: string
    anchors: VectorAnchor[]
    closed: boolean
    mode: VectorMaskMode
    inverted?: boolean
    opacity?: number
}

/** The per-element animation state a mask reads. Structural, so both the
 *  pipeline's `ResolvedElementState` and the board's override records fit. */
export interface MaskAnimationState {
    anchors?: VectorAnchor[]
    transform?: {
        pivot: { x: number; y: number }
        translate: { x: number; y: number }
        scale: { x: number; y: number }
        rotation: number
    }
}

export interface PenDraft {
    readonly anchors: readonly VectorAnchor[]
    readonly closed: boolean
    /** The draft before the last press (a place or a close); null at the start. */
    readonly prev: PenDraft | null
}

export interface ShapeResult {
    anchors: VectorAnchor[]
    closed: boolean
}

/** Point count and star depth for the polygon and star tools. */
export interface ShapeOptions {
    /** Polygon sides. Default 3. */
    sides?: number
    /** Star points. Default 5. */
    points?: number
    /** Star inner radius over outer radius, 0.05 to 1. Default 0.382 (the
     *  regular five-point star). */
    innerRatio?: number
}

export type ShapeMode = "rect" | "ellipse" | "line" | "polygon" | "star"

/** A named dash pattern (alternating on/off run lengths; [] = solid). */
export interface VectorDashPreset {
    value: string
    label: string
    pattern: number[]
}

export interface SvgImportOptions {
    /** Mints every path + group id (the caller owns id policy: generateGuid). */
    newId: () => string
    /** Owning frame node id. Undefined = wild board paths; groups are then
     *  dropped because VectorGroup requires a frameId. */
    frameId?: string
    /** World-space top-left the SVG's (0,0) lands on. Default (0,0). */
    origin?: { x: number; y: number }
    /** Uniform world-units-per-SVG-px multiplier applied after the viewBox
     *  fit. Default 1. Fits a drop-onto-frame import into the frame. */
    scale?: number
    /** Colour `currentColor` resolves to. Default black. */
    currentColor?: string
    /** Longest frame side allowed, SVG px before `scale`. Larger documents
     *  are scaled down uniformly. Default 4096 (the largest side the frame
     *  raster still renders at full pixelRatio 2 under the 8192 backing cap). */
    maxSide?: number
}

export interface SvgImportStats {
    /** Rendered elements that became paths (after subpath splitting). */
    paths: number
    groups: number
    /** <path> elements mixing open and closed contours, split in two (the
     *  model has one `closed` per path). Compound closed paths stay whole. */
    splitPaths: number
    /** Unsupported elements skipped, by local tag name. */
    skipped: Record<string, number>
    /** Paints replaced by a flat colour (gradients / patterns). */
    flattenedPaints: number
}

export interface SvgImportResult {
    /** Frame size in world units (after scale). */
    width: number
    height: number
    paths: VectorPath[]
    groups: VectorGroup[]
    stats: SvgImportStats
    /** True when something was dropped or approximated - the toast says so. */
    lossy: boolean
}

export type Affine = [number, number, number, number, number, number]

export interface TrimmedPath {
    anchors: VectorAnchor[]
    closed: boolean
}
