// Canvas2D shape file (#401). `Canvas2DContext` is the RECIPE-facing surface
// both paths support: context.ts (per-primitive lowering, the Mac default)
// and recorder.ts (display list, the Windows default). A member only one
// path honours (pixel readback, texture ids, anything the recorder cannot
// forward without a new opcode; see README.md) stays off it, so a recipe
// typed against it fails to compile instead of drifting per platform.
// canvas2d-recorder.test.tsx fails tsc if either class stops implementing it.

import type { Op } from "./commandList"

/** A drawImage or pattern source. */
export interface DrawableSource {
    textureId: string
    width: number
    height: number
}

export interface CanvasGradient {
    addColorStop(offset: number, color: string): void
    /** @internal */
    readonly _kind: "linear" | "radial" | "conic"
    /** @internal */
    readonly _stops: { offset: number; color: ColorRGBA }[]
    /** @internal */
    readonly _params: Record<string, number>
}

export interface ImageData {
    readonly width: number
    readonly height: number
    readonly data: Uint8ClampedArray
}

export interface CanvasPattern {
    /** @internal */
    readonly _source: DrawableSource
    /** @internal */
    readonly _repeat: "repeat" | "repeat-x" | "repeat-y" | "no-repeat"
}

export type FillOrStrokeStyle = string | CanvasGradient | CanvasPattern

export interface Canvas2DContextOptions {
    /** Pre-allocated by the caller. Composites draw into it in place or
     *  replace it: read the result from getTextureId(). */
    outputTextureId: string
    width: number
    height: number
    /** Defaults to console.warn. */
    warn?: (message: string) => void
}

/** The lowering context also reports actualBoundingBox*, but the recorder
 *  returns width only, so those stay off the shared interface. */
export interface TextMetricsWidth {
    width: number
}

/** Both paths honour the full set (#425): the recorder resolves the anchor
 *  at record time, as the opcode has none. */
export type Canvas2DTextAlign = "left" | "right" | "center" | "start" | "end"
export type Canvas2DTextBaseline = "top" | "hanging" | "middle" | "alphabetic" | "ideographic" | "bottom"

/** The cross-platform recipe API. See the header for what stays off it. */
export interface Canvas2DContext {
    readonly width: number
    readonly height: number
    readonly canvas: { width: number; height: number }

    // State
    fillStyle: FillOrStrokeStyle
    strokeStyle: FillOrStrokeStyle
    globalAlpha: number
    globalCompositeOperation: string
    lineWidth: number
    lineCap: "butt" | "round" | "square"
    lineJoin: "miter" | "round" | "bevel"
    miterLimit: number
    lineDashOffset: number
    font: string
    textAlign: Canvas2DTextAlign
    textBaseline: Canvas2DTextBaseline
    setLineDash(segments: number[]): void
    getLineDash(): number[]

    // Path
    beginPath(): void
    closePath(): void
    moveTo(x: number, y: number): void
    lineTo(x: number, y: number): void
    rect(x: number, y: number, w: number, h: number): void
    arc(cx: number, cy: number, r: number, a0: number, a1: number, ccw?: boolean): void
    arcTo(x1: number, y1: number, x2: number, y2: number, r: number): void
    quadraticCurveTo(cx: number, cy: number, x: number, y: number): void
    bezierCurveTo(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number): void
    ellipse(cx: number, cy: number, rx: number, ry: number, rot: number, a0: number, a1: number, ccw?: boolean): void
    roundRect(x: number, y: number, w: number, h: number, radii?: number | ReadonlyArray<number>): void

    // Fill / stroke / clip
    fill(fillRule?: "nonzero" | "evenodd"): void
    stroke(): void
    clip(fillRule?: "nonzero" | "evenodd"): void

    // Rect ops
    fillRect(x: number, y: number, w: number, h: number): void
    clearRect(x: number, y: number, w: number, h: number): void
    strokeRect(x: number, y: number, w: number, h: number): void

    // Images
    drawImage(image: DrawableSource, dx: number, dy: number): void
    drawImage(image: DrawableSource, dx: number, dy: number, dw: number, dh: number): void
    drawImage(image: DrawableSource, sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number): void

    // Gradients / pattern
    createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient
    createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number): CanvasGradient
    createConicGradient(angle: number, x: number, y: number): CanvasGradient
    createPattern(image: DrawableSource, repetition: string | null): CanvasPattern | null

    // Text
    fillText(text: string, x: number, y: number, maxWidth?: number): void
    strokeText(text: string, x: number, y: number, maxWidth?: number): void
    measureText(text: string): TextMetricsWidth

    // Transforms
    save(): void
    restore(): void
    translate(tx: number, ty: number): void
    rotate(angle: number): void
    scale(sx: number, sy: number): void
    transform(a: number, b: number, c: number, d: number, e: number, f: number): void
    setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void
    resetTransform(): void
    getTransform(): Affine

    // Hit testing
    isPointInPath(x: number, y: number): boolean
    isPointInStroke(x: number, y: number): boolean
}

export interface CanvasArcToResult {
    /** To the first tangent point; in the degenerate cases, to (x1, y1). */
    lineTo: { x: number; y: number }
    /**
     * Rounds the corner at (x1, y1). Null when the geometry degenerates:
     * emit the lineTo alone.
     *
     * `counterclockwise` follows Canvas2D: false is visually clockwise with
     * Y down.
     */
    arc: {
        cx: number
        cy: number
        radius: number
        startAngle: number
        endAngle: number
        counterclockwise: boolean
    } | null
}

export type OpCode = (typeof Op)[keyof typeof Op]

/** What crosses the boundary. Gradients and text are inline in `ops`. */
export interface Canvas2DCommandList {
    /** Opcode/arg stream, exactly `opCount` doubles long. */
    ops: Float64Array
    /** Equals ops.length. */
    opCount: number
    /** DRAW_IMAGE sources, indexed by the texRefIdx arg. */
    textures: DrawableSource[]
    /** Phase 2: SET_FONT / *_TEXT strings, indexed by strRefIdx. */
    strings: string[]
}

/** The parsed subset of the CSS font shorthand. */
export interface FontSpec {
    /** Size in CSS pixels. */
    sizePx: number
    /** First family in the list, quotes stripped (e.g. "Helvetica Neue"). */
    family: string
    /** CSS weight 100..900 (bold tokens map to 700). */
    weight: number
    italic: boolean
}

/** Minimal path sink both CanvasRenderingContext2D and the recorder satisfy. */
export interface RoundRectPathSink {
    moveTo(x: number, y: number): void
    lineTo(x: number, y: number): void
    arcTo(x1: number, y1: number, x2: number, y2: number, r: number): void
    closePath(): void
}

export interface ColorRGBA {
    r: number
    g: number
    b: number
    a: number
}

/** Canvas's createLinearGradient(x0, y0, x1, y1) is
 *  angle = atan2(y1-y0, x1-x0). */
export interface LinearGradientParams {
    width: number
    height: number
    /** Direction in radians. 0 = +x, π/2 = +y (down in canvas). */
    angle: number
    startColor: ColorRGBA
    endColor: ColorRGBA
}

export interface RadialGradientParams {
    width: number
    height: number
    /** Center in normalized 0..1 coords. */
    centerX: number
    centerY: number
    startColor: ColorRGBA
    endColor: ColorRGBA
}

export interface ConicGradientParams {
    width: number
    height: number
    /** Starting angle in radians. */
    angle: number
    /** Center in normalized 0..1 coords. */
    centerX: number
    centerY: number
    startColor: ColorRGBA
    endColor: ColorRGBA
}

// A structural copy of context.ts's private PathCommand: keep the two in
// step.
export type PathCommandUnion =
    | { type: "moveTo"; x: number; y: number }
    | { type: "lineTo"; x: number; y: number }
    | { type: "closePath" }
    | { type: "rect"; x: number; y: number; w: number; h: number }
    | { type: "arc"; cx: number; cy: number; r: number; a0: number; a1: number; ccw: boolean }
    | { type: "arcTo"; x1: number; y1: number; x2: number; y2: number; r: number }
    | { type: "quadTo"; cx: number; cy: number; x: number; y: number }
    | { type: "cubicTo"; c1x: number; c1y: number; c2x: number; c2y: number; x: number; y: number }
    | { type: "ellipse"; cx: number; cy: number; rx: number; ry: number; rot: number; a0: number; a1: number; ccw: boolean }

export interface Vertex { x: number; y: number }

/** An axis-aligned rectangle in user space. */
export interface CollapsedRect { x: number; y: number; w: number; h: number }

/**
 * `closed`: closePath() was called, or it is a `rect`. An open subpath still
 * fills across an implicit closing edge, as in the browser.
 */
export interface Subpath {
    vertices: Vertex[]
    closed: boolean
}

/**
 * Subdivision is uniform, not by curvature: the default is smooth at
 * ~100-500 px curves without exploding vertex counts.
 */
export interface FlattenOptions {
    /** Segments per cubic / quadratic / arc / ellipse curve. Default 32. */
    curveSegments?: number
}

/** The caller releases `textureId`. */
export interface PathMask {
    textureId: string
    /** The canvas's, or the window's when rasterised over one. */
    width: number
    height: number
}

export interface MaskOp {
    polygon: ReadonlyArray<{ x: number; y: number }>
    /** "fill" adds (replace first, union after); "subtract" cuts (a stroke's
     *  inner ring); "xor" toggles, the even-odd combinator (#620). */
    op: "fill" | "subtract" | "xor"
}

export interface Canvas2DRecorderOptions {
    width: number
    height: number
    warn?: (message: string) => void
}

export interface StrokeOptions {
    lineWidth: number
    /** Mitres beyond `miterLimit · lineWidth/2` become bevels, as in the
     *  browser. Default 10, the spec's. */
    miterLimit?: number
}

/**
 * An open polyline gives one polygon. A closed one gives an outer and an
 * inner ring for the rasteriser to subtract: one self-intersecting band
 * leaves an edge at winding zero (a stroked rect lost an edge).
 */
export interface StrokeOutline {
    outer: Vertex[]
    inner?: Vertex[]
}

export interface TextRaster {
    textureId: string
    width: number
    height: number
}

export interface Affine {
    a: number
    b: number
    c: number
    d: number
    e: number
    f: number
}
