// The browser's CanvasRenderingContext2D over Magerie's GPU primitives, so
// canvas code pasted into Renderer2D's JavaScript mode (#113) runs unchanged.
// Each method lowers to the closest primitive, or warns once and does
// nothing.
//
// Where it differs from the browser:
//   - fill() / stroke() go through the GPU mask pipeline (a lone solid
//     rect() skips it). Warned once: a non-butt lineCap draws butt, a
//     non-miter lineJoin falls back to miter / bevel.
//   - Rotation and per-axis scale lower exactly (blitTextureAffine). Skew
//     from transform() / setTransform() draws the nearest rotation + scale on
//     fillRect and drawImage, with a one-time warning.
//   - getImageData reads back the whole canvas and crops.
//   - Warn once and do nothing: shadow* (#119), strokeText (#120),
//     imageSmoothingQuality above "low" (kept, unused; #121), putImageData
//     (no raw-RGBA upload primitive), createPattern fills (#118).

import type { GPUContext } from "../pipeline"
import { parseCanvasColor } from "./colorParser"
import { identity as affineIdentity, clone as affineClone, translate as affineTranslate, rotate as affineRotate, scale as affineScale, transform as affineTransform, setTransform as affineSetTransform, transformPoint, isAxisAligned, decomposeRotationScale } from "./transform"
import { flattenPath, collapsePathToSingleRect } from "./pathFlatten"
import { emitRoundRectPath, parseFont, normalizeDrawnText, DEFAULT_FONT_SPEC } from "./font"
import { getTextRaster, getTextFontMetrics, measureTextLine, quantizeFontSize } from "./textRaster"
import { rasterizePathToMask, rasterizeOpsToMask, opsBounds, pathOps, type MaskWindow } from "./rasterize"
import { strokePath } from "./strokeFlatten"
import { gradientStopsToRamp, MAX_GRADIENT_STOPS } from "./gradients"
import type { DrawableSource, CanvasGradient, CanvasPattern, ImageData, FillOrStrokeStyle, Canvas2DContextOptions, Canvas2DContext, Affine, PathCommandUnion, Subpath, PathMask, MaskOp, StrokeOutline, ColorRGBA } from "./types"

// Path commands (recorded for later rasterisation by fill() / stroke())

type PathCommand =
    | { type: "moveTo"; x: number; y: number }
    | { type: "lineTo"; x: number; y: number }
    | { type: "closePath" }
    | { type: "rect"; x: number; y: number; w: number; h: number }
    | { type: "arc"; cx: number; cy: number; r: number; a0: number; a1: number; ccw: boolean }
    | { type: "arcTo"; x1: number; y1: number; x2: number; y2: number; r: number }
    | { type: "quadTo"; cx: number; cy: number; x: number; y: number }
    | { type: "cubicTo"; c1x: number; c1y: number; c2x: number; c2y: number; x: number; y: number }
    | { type: "ellipse"; cx: number; cy: number; rx: number; ry: number; rot: number; a0: number; a1: number; ccw: boolean }

// Internal state

interface State {
    fillStyle: FillOrStrokeStyle
    fillColor: ColorRGBA
    strokeStyle: FillOrStrokeStyle
    strokeColor: ColorRGBA
    globalAlpha: number
    globalCompositeOperation: string
    lineWidth: number
    lineCap: "butt" | "round" | "square"
    lineJoin: "miter" | "round" | "bevel"
    miterLimit: number
    lineDash: number[]
    lineDashOffset: number
    shadowColor: ColorRGBA
    shadowBlur: number
    shadowOffsetX: number
    shadowOffsetY: number
    font: string
    textAlign: "left" | "right" | "center" | "start" | "end"
    textBaseline: "top" | "hanging" | "middle" | "alphabetic" | "ideographic" | "bottom"
    direction: "ltr" | "rtl" | "inherit"
    imageSmoothingEnabled: boolean
    imageSmoothingQuality: "low" | "medium" | "high"
    transform: Affine
}

function defaultState(): State {
    return {
        fillStyle: "#000000",
        fillColor: { r: 0, g: 0, b: 0, a: 1 },
        strokeStyle: "#000000",
        strokeColor: { r: 0, g: 0, b: 0, a: 1 },
        globalAlpha: 1,
        globalCompositeOperation: "source-over",
        lineWidth: 1,
        lineCap: "butt",
        lineJoin: "miter",
        miterLimit: 10,
        lineDash: [],
        lineDashOffset: 0,
        shadowColor: { r: 0, g: 0, b: 0, a: 0 },
        shadowBlur: 0,
        shadowOffsetX: 0,
        shadowOffsetY: 0,
        font: "10px sans-serif",
        textAlign: "start",
        textBaseline: "alphabetic",
        direction: "inherit",
        imageSmoothingEnabled: true,
        imageSmoothingQuality: "low",
        transform: affineIdentity(),
    }
}

function snapshotState(s: State): State {
    return { ...s, lineDash: [...s.lineDash], transform: affineClone(s.transform) }
}

// Composite-operation mapping
//
// The blend-mode values map straight onto BlendTextures modes. Porter-Duff
// ones need per-call alpha control the native API lacks, so they draw as
// source-over (mode 0), with a warning.

const COMPOSITE_TO_BLEND_MODE: Record<string, number> = {
    "source-over": 0,
    "multiply": 1,
    "screen": 2,
    "overlay": 3,
    "lighter": 4,
    "color-dodge": 9,
    "color-burn": 10,
    "darken": 11,
    "lighten": 12,
    "difference": 13,
    "exclusion": 14,
    "hue": 15,
    "saturation": 16,
    "color": 17,
    "luminosity": 18,
    "soft-light": 7,
    "hard-light": 8,
}

const PORTER_DUFF_OPS = new Set([
    "source-in", "source-out", "source-atop",
    "destination-over", "destination-in", "destination-out", "destination-atop",
    "copy", "xor",
])

// Class

// Module scope, not per instance: Renderer2D builds a fresh ctx every frame,
// so per-instance dedupe would repeat the warning at 60 fps.
const GLOBAL_WARNED_KEYS = new Set<string>()

/** Test-only: clears the warn-once set. */
export function _resetCanvasWarningsForTests(): void {
    GLOBAL_WARNED_KEYS.clear()
}

// Off only in tests, which draw a scene both ways and compare the bytes.
let rectCompositeOn = true

/** Test-only: false sends every draw down the whole-canvas path (#452,
 *  #794). */
export function _setRectCompositeForTests(on: boolean): void {
    rectCompositeOn = on
}

// A clipped fillRect in one call (#1078). Off, it stages and masks (the
// fallback when the kernel cannot run), so tests can pin both.
let clippedFillRectOneCall = true

/** Tests only: false takes the staged clipped fillRect. */
export function _setClippedFillRectOneCallForTests(on: boolean): void {
    clippedFillRectOneCall = on
}

export class CanvasRenderingContext2D implements Canvas2DContext {
    readonly width: number
    readonly height: number

    private gpu: GPUContext
    private outputId: string
    private state: State = defaultState()
    private stateStack: State[] = []
    private path: PathCommand[] = []
    private subpathStartX = 0
    private subpathStartY = 0
    private currentX = 0
    private currentY = 0
    private warn: (m: string) => void
    private revision = 0
    private lastReadback?: { rev: number; data: Uint8ClampedArray }
    /** Canvas-sized alpha masks; the top is the intersection of every active
     *  clip(). */
    private clipStack: PathMask[] = []
    /** clipStack length at each save(), for restore() to pop back to. */
    private saveClipDepths: number[] = []

    /** Read-only, like the browser's `ctx.canvas`. */
    get canvas(): { width: number; height: number } {
        return { width: this.width, height: this.height }
    }

    constructor(gpu: GPUContext, options: Canvas2DContextOptions) {
        this.gpu = gpu
        this.outputId = options.outputTextureId
        this.width = options.width
        this.height = options.height
        this.warn = options.warn ?? ((m: string) => {
            if (typeof console !== "undefined") console.warn(m)
        })
    }

    /** For the host to read once user code finishes: it changes as
     *  composites replace the output. */
    getTextureId(): string {
        return this.outputId
    }

    // State stack

    save(): void {
        this.stateStack.push(snapshotState(this.state))
        this.saveClipDepths.push(this.clipStack.length)
    }

    restore(): void {
        const popped = this.stateStack.pop()
        if (popped) this.state = popped
        const depth = this.saveClipDepths.pop()
        if (depth !== undefined) {
            // Release the masks clipped since the matching save(), or every
            // save / clip / restore cycle leaks one.
            while (this.clipStack.length > depth) {
                const mask = this.clipStack.pop()!
                this.gpu.releaseTexture(mask.textureId)
            }
        }
    }

    // Transforms

    translate(tx: number, ty: number): void {
        this.state.transform = affineTranslate(this.state.transform, tx, ty)
    }
    rotate(angle: number): void {
        this.state.transform = affineRotate(this.state.transform, angle)
    }
    scale(sx: number, sy: number): void {
        this.state.transform = affineScale(this.state.transform, sx, sy)
    }
    transform(a: number, b: number, c: number, d: number, e: number, f: number): void {
        this.state.transform = affineTransform(this.state.transform, a, b, c, d, e, f)
    }
    setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void {
        this.state.transform = affineSetTransform(a, b, c, d, e, f)
    }
    resetTransform(): void {
        this.state.transform = affineIdentity()
    }
    /** A copy of the a..f tuple, in place of a DOMMatrix. */
    getTransform(): Affine {
        return affineClone(this.state.transform)
    }

    // Property accessors — fillStyle / strokeStyle / globalAlpha / etc.

    get fillStyle(): FillOrStrokeStyle { return this.state.fillStyle }
    set fillStyle(value: FillOrStrokeStyle) {
        if (typeof value === "string") {
            const c = parseCanvasColor(value)
            if (!c) return
            this.state.fillStyle = value
            this.state.fillColor = c
        } else {
            this.state.fillStyle = value
        }
    }

    get strokeStyle(): FillOrStrokeStyle { return this.state.strokeStyle }
    set strokeStyle(value: FillOrStrokeStyle) {
        if (typeof value === "string") {
            const c = parseCanvasColor(value)
            if (!c) return
            this.state.strokeStyle = value
            this.state.strokeColor = c
        } else {
            this.state.strokeStyle = value
        }
    }

    get globalAlpha(): number { return this.state.globalAlpha }
    set globalAlpha(value: number) {
        if (!isFinite(value) || value < 0 || value > 1) return
        this.state.globalAlpha = value
    }

    get globalCompositeOperation(): string { return this.state.globalCompositeOperation }
    set globalCompositeOperation(value: string) {
        if (PORTER_DUFF_OPS.has(value)) {
            this.warnOnce("porter-duff",
                `Canvas2D: globalCompositeOperation="${value}" not supported; falling back to source-over`)
        }
        this.state.globalCompositeOperation = value
    }

    get lineWidth(): number { return this.state.lineWidth }
    set lineWidth(value: number) {
        if (isFinite(value) && value > 0) this.state.lineWidth = value
    }

    get lineCap(): "butt" | "round" | "square" { return this.state.lineCap }
    set lineCap(value: "butt" | "round" | "square") {
        if (value === "butt" || value === "round" || value === "square") this.state.lineCap = value
    }

    get lineJoin(): "miter" | "round" | "bevel" { return this.state.lineJoin }
    set lineJoin(value: "miter" | "round" | "bevel") {
        if (value === "miter" || value === "round" || value === "bevel") this.state.lineJoin = value
    }

    get miterLimit(): number { return this.state.miterLimit }
    set miterLimit(value: number) {
        if (isFinite(value) && value > 0) this.state.miterLimit = value
    }

    get lineDashOffset(): number { return this.state.lineDashOffset }
    set lineDashOffset(value: number) {
        if (isFinite(value)) this.state.lineDashOffset = value
    }

    setLineDash(segments: number[]): void {
        if (!Array.isArray(segments)) return
        const valid = segments.every(s => isFinite(s) && s >= 0)
        if (!valid) return
        this.state.lineDash = segments.length % 2 === 1
            ? [...segments, ...segments]
            : [...segments]
    }

    getLineDash(): number[] {
        return [...this.state.lineDash]
    }

    get shadowColor(): string { return colorToCss(this.state.shadowColor) }
    set shadowColor(value: string) {
        const c = parseCanvasColor(value)
        if (!c) return
        this.state.shadowColor = c
        if (c.a > 0) this.warnOnce("shadow", "Canvas2D: shadowColor not yet supported (tracked in #119)")
    }
    get shadowBlur(): number { return this.state.shadowBlur }
    set shadowBlur(value: number) {
        if (isFinite(value) && value >= 0) this.state.shadowBlur = value
        if (value > 0) this.warnOnce("shadow", "Canvas2D: shadowBlur not yet supported (tracked in #119)")
    }
    get shadowOffsetX(): number { return this.state.shadowOffsetX }
    set shadowOffsetX(value: number) { if (isFinite(value)) this.state.shadowOffsetX = value }
    get shadowOffsetY(): number { return this.state.shadowOffsetY }
    set shadowOffsetY(value: number) { if (isFinite(value)) this.state.shadowOffsetY = value }

    get font(): string { return this.state.font }
    set font(value: string) {
        if (typeof value === "string" && value.length > 0) this.state.font = value
    }
    get textAlign() { return this.state.textAlign }
    set textAlign(value: State["textAlign"]) { this.state.textAlign = value }
    get textBaseline() { return this.state.textBaseline }
    set textBaseline(value: State["textBaseline"]) { this.state.textBaseline = value }
    get direction() { return this.state.direction }
    set direction(value: State["direction"]) { this.state.direction = value }

    get imageSmoothingEnabled(): boolean { return this.state.imageSmoothingEnabled }
    set imageSmoothingEnabled(value: boolean) { this.state.imageSmoothingEnabled = !!value }
    get imageSmoothingQuality(): "low" | "medium" | "high" { return this.state.imageSmoothingQuality }
    set imageSmoothingQuality(value: "low" | "medium" | "high") {
        if (value === "low" || value === "medium" || value === "high") {
            this.state.imageSmoothingQuality = value
            if (value !== "low") {
                this.warnOnce("smoothing-quality",
                    "Canvas2D: imageSmoothingQuality currently fixed at bilinear (tracked in #121)")
            }
        }
    }

    // Path commands

    beginPath(): void {
        this.path = []
    }
    closePath(): void {
        this.path.push({ type: "closePath" })
        this.currentX = this.subpathStartX
        this.currentY = this.subpathStartY
    }
    moveTo(x: number, y: number): void {
        this.path.push({ type: "moveTo", x, y })
        this.subpathStartX = x; this.subpathStartY = y
        this.currentX = x; this.currentY = y
    }
    lineTo(x: number, y: number): void {
        this.path.push({ type: "lineTo", x, y })
        this.currentX = x; this.currentY = y
    }
    rect(x: number, y: number, w: number, h: number): void {
        this.path.push({ type: "rect", x, y, w, h })
        this.subpathStartX = x; this.subpathStartY = y
        this.currentX = x; this.currentY = y
    }
    arc(cx: number, cy: number, r: number, a0: number, a1: number, ccw: boolean = false): void {
        this.path.push({ type: "arc", cx, cy, r, a0, a1, ccw })
        const endX = cx + r * Math.cos(a1)
        const endY = cy + r * Math.sin(a1)
        this.currentX = endX; this.currentY = endY
    }
    arcTo(x1: number, y1: number, x2: number, y2: number, r: number): void {
        this.path.push({ type: "arcTo", x1, y1, x2, y2, r })
        this.currentX = x2; this.currentY = y2
    }
    quadraticCurveTo(cx: number, cy: number, x: number, y: number): void {
        this.path.push({ type: "quadTo", cx, cy, x, y })
        this.currentX = x; this.currentY = y
    }
    bezierCurveTo(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number): void {
        this.path.push({ type: "cubicTo", c1x, c1y, c2x, c2y, x, y })
        this.currentX = x; this.currentY = y
    }
    ellipse(cx: number, cy: number, rx: number, ry: number, rot: number, a0: number, a1: number, ccw: boolean = false): void {
        this.path.push({ type: "ellipse", cx, cy, rx, ry, rot, a0, a1, ccw })
        this.currentX = cx; this.currentY = cy
    }
    roundRect(x: number, y: number, w: number, h: number, radii: number | ReadonlyArray<number> = 0): void {
        emitRoundRectPath(this, x, y, w, h, radii)
    }

    // Drawing — rectangles

    fillRect(x: number, y: number, w: number, h: number): void {
        if (w === 0 || h === 0) return
        if (typeof this.state.fillStyle !== "string") {
            // The affine blit carries a single colour only.
            const rectSubpaths = flattenPath(
                [{ type: "rect", x, y, w, h }],
                this.state.transform,
            )
            this.maskedFillSubpaths(rectSubpaths, this.state.fillStyle, this.state.fillColor)
            return
        }
        this.drawAxisAlignedRect(x, y, w, h, this.state.fillColor, /* clearMode */ false)
    }
    clearRect(x: number, y: number, w: number, h: number): void {
        if (w === 0 || h === 0) return
        this.drawAxisAlignedRect(x, y, w, h, { r: 0, g: 0, b: 0, a: 0 }, /* clearMode */ true)
    }
    strokeRect(x: number, y: number, w: number, h: number): void {
        if (w === 0 && h === 0) return
        if (typeof this.state.strokeStyle !== "string") {
            // One outline, so the gradient spans it, not four strips with a
            // gradient each.
            const rectSubpaths = flattenPath(
                [{ type: "rect", x, y, w, h }],
                this.state.transform,
            )
            const outlines = strokePath(rectSubpaths, {
                lineWidth: this.state.lineWidth,
                miterLimit: this.state.miterLimit,
            })
            this.maskedStrokeOutlines(outlines, this.state.strokeStyle, this.state.strokeColor)
            return
        }
        const lw = this.state.lineWidth
        const half = lw / 2
        // Centred on the edge, as four solid strips: on a closed rect,
        // lineCap / lineJoin would only show at the corners, where the strips
        // overlap anyway.
        if (w === 0) {
            this.drawAxisAlignedRect(x - half, y, lw, h, this.state.strokeColor, false)
            return
        }
        if (h === 0) {
            this.drawAxisAlignedRect(x, y - half, w, lw, this.state.strokeColor, false)
            return
        }
        this.drawAxisAlignedRect(x - half, y - half, w + lw, lw, this.state.strokeColor, false)        // top
        this.drawAxisAlignedRect(x - half, y + h - half, w + lw, lw, this.state.strokeColor, false)    // bottom
        this.drawAxisAlignedRect(x - half, y - half, lw, h + lw, this.state.strokeColor, false)        // left
        this.drawAxisAlignedRect(x + w - half, y - half, lw, h + lw, this.state.strokeColor, false)    // right
    }

    // Drawing — paths

    fill(fillRule?: "nonzero" | "evenodd"): void {
        // A lone rect() with a solid fill skips the rasteriser.
        const rect = collapsePathToSingleRect(this.path)
        if (rect && typeof this.state.fillStyle === "string") {
            this.drawAxisAlignedRect(rect.x, rect.y, rect.w, rect.h, this.state.fillColor, false)
            return
        }
        if (this.path.length === 0) return
        const subpaths = flattenPath(this.path as PathCommandUnion[], this.state.transform)
        this.maskedFillSubpaths(subpaths, this.state.fillStyle, this.state.fillColor, fillRule ?? "nonzero")
    }

    stroke(): void {
        // A lone rect() with a solid stroke takes strokeRect's strips.
        const rect = collapsePathToSingleRect(this.path)
        if (rect && typeof this.state.strokeStyle === "string") {
            this.strokeRect(rect.x, rect.y, rect.w, rect.h)
            return
        }
        if (this.path.length === 0) return
        if (this.state.lineCap !== "butt") {
            this.warnOnce("stroke-non-butt-cap",
                `Canvas2D: lineCap="${this.state.lineCap}" not yet supported (defaults to butt)`)
        }
        if (this.state.lineJoin !== "miter") {
            this.warnOnce("stroke-non-miter-join",
                `Canvas2D: lineJoin="${this.state.lineJoin}" not yet supported (defaults to miter, with miterLimit→bevel fallback)`)
        }

        const subpaths = flattenPath(this.path as PathCommandUnion[], this.state.transform)
        const outlines = strokePath(subpaths, {
            lineWidth: this.state.lineWidth,
            miterLimit: this.state.miterLimit,
        })
        this.maskedStrokeOutlines(outlines, this.state.strokeStyle, this.state.strokeColor)
    }

    /**
     * A closed outline's inner ring is a separate "subtract" op, not part of
     * one self-intersecting band: that leaves an edge at winding 0 (a
     * stroked rect lost its left edge).
     */
    private maskedStrokeOutlines(
        outlines: StrokeOutline[],
        style: FillOrStrokeStyle,
        fallbackColor: ColorRGBA,
    ): void {
        if (outlines.length === 0) return
        const ops: MaskOp[] = []
        for (const outline of outlines) {
            ops.push({ polygon: outline.outer, op: "fill" })
            if (outline.inner) ops.push({ polygon: outline.inner, op: "subtract" })
        }
        if (this.canCompositeOverRect(style)) {
            const b = opsBounds(ops)
            const rect = b ? this.writeRect(b.minX, b.minY, b.maxX, b.maxY) : null
            if (!rect) return   // off the canvas
            const regionMask = rasterizeOpsToMask(ops, this.width, this.height, this.gpu, rect)
            if (!regionMask) return
            const done = this.compositeOverRect(regionMask.textureId, rect, style, fallbackColor)
            this.gpu.releaseTexture(regionMask.textureId)
            if (done) return
        }
        const mask = rasterizeOpsToMask(ops, this.width, this.height, this.gpu)
        if (!mask) return
        const fillTexId = this.materializeFillStyle(style, fallbackColor)
        if (!fillTexId) {
            this.gpu.releaseTexture(mask.textureId)
            return
        }
        this.compositeMaskedFill(mask, fillTexId)
        this.gpu.releaseTexture(fillTexId)
        this.gpu.releaseTexture(mask.textureId)
    }

    /** `fallbackColor` is the parsed colour of a string style, so it is not
     *  parsed again. */
    private maskedFillSubpaths(
        subpaths: Subpath[],
        style: FillOrStrokeStyle,
        fallbackColor: ColorRGBA,
        fillRule: "nonzero" | "evenodd" = "nonzero",
    ): void {
        if (this.canCompositeOverRect(style)) {
            const b = opsBounds(pathOps(subpaths, fillRule))
            const rect = b ? this.writeRect(b.minX, b.minY, b.maxX, b.maxY) : null
            if (!rect) return   // off the canvas
            const regionMask = rasterizePathToMask(subpaths, this.width, this.height, this.gpu, fillRule, rect)
            if (!regionMask) return
            const done = this.compositeOverRect(regionMask.textureId, rect, style, fallbackColor)
            this.gpu.releaseTexture(regionMask.textureId)
            if (done) return
        }
        const pathMask = rasterizePathToMask(subpaths, this.width, this.height, this.gpu, fillRule)
        if (!pathMask) return
        const fillTexId = this.materializeFillStyle(style, fallbackColor)
        if (!fillTexId) {
            this.gpu.releaseTexture(pathMask.textureId)
            return
        }
        this.compositeMaskedFill(pathMask, fillTexId)
        this.gpu.releaseTexture(fillTexId)
        this.gpu.releaseTexture(pathMask.textureId)
    }

    clip(fillRule?: "nonzero" | "evenodd"): void {
        if (this.path.length === 0) return
        const subpaths = flattenPath(this.path as PathCommandUnion[], this.state.transform)
        const newMask = rasterizePathToMask(subpaths, this.width, this.height, this.gpu, fillRule ?? "nonzero")
        if (!newMask) return

        // Stacked clips intersect, as in the browser.
        const top = this.clipStack[this.clipStack.length - 1]
        if (top) {
            const intersected = this.gpu.applyMask(newMask.textureId, top.textureId, false)
            this.gpu.releaseTexture(newMask.textureId)
            this.clipStack.push({ textureId: intersected, width: this.width, height: this.height })
        } else {
            this.clipStack.push(newMask)
        }
    }

    /**
     * Whether a fill in `style` can composite over the rect it covers instead
     * of the whole canvas (#452). The rect path writes, in place, exactly the
     * bytes the whole-canvas path writes there, and nothing outside it:
     * outside the drawn shape the mask is 0, where blendTexturesMasked keeps
     * the base for every mode context.ts supports (the Porter-Duff ops that
     * would change pixels outside the shape fall back to source-over in the
     * setter). A gradient is generated for the rect at the rect's canvas
     * origin, so it holds the canvas gradient's pixels there (#794). An
     * active clip is read over the rect too (maskUnderClip). A pattern has no
     * fill texture on either path.
     */
    private canCompositeOverRect(style: FillOrStrokeStyle): boolean {
        return rectCompositeOn && (typeof style === "string" || "_kind" in style)
    }

    /** The canvas pixels [x0, x1) x [y0, y1) reaches, widened to whole
     *  pixels and clamped to the canvas; null when it misses the canvas. */
    private writeRect(x0: number, y0: number, x1: number, y1: number): MaskWindow | null {
        const x = Math.max(0, Math.floor(x0)), y = Math.max(0, Math.floor(y0))
        const r = Math.min(this.width, Math.ceil(x1)), b = Math.min(this.height, Math.ceil(y1))
        return r > x && b > y ? { x, y, w: r - x, h: b - y } : null
    }

    /**
     * The rect half of a fill: `maskId` is `rect`-sized, the fill is `style`
     * over the rect (`color` for a string), and the output is blended in
     * place. False when the fill or the in-place write fails; the caller then
     * takes the whole-canvas path.
     */
    private compositeOverRect(maskId: string, rect: MaskWindow, style: FillOrStrokeStyle, color: ColorRGBA): boolean {
        const clippedId = this.maskUnderClip(maskId, rect)
        if (!clippedId) return false
        const fillId = typeof style === "string"
            ? this.gpu.createBlankTexture(rect.w, rect.h, color.r, color.g, color.b, color.a)
            : "_kind" in style ? this.materializeGradient(style, rect) : null
        const done = !!fillId && this.gpu.blendTexturesMaskedRegion(
            this.outputId, fillId, clippedId,
            this.resolveBlendMode(), this.state.globalAlpha, 0,
            rect.x, rect.y,
        )
        if (fillId) this.gpu.releaseTexture(fillId)
        if (clippedId !== maskId) this.gpu.releaseTexture(clippedId)
        if (done) this.bumpRevision()
        return done
    }

    /**
     * `textureId` (`rect`-sized) masked by the active clip over `rect`, or
     * `textureId` itself with no clip; null on a native failure. The caller
     * releases a result that is not `textureId`. The clip's pixels over the
     * rect are copied out exactly (normal at full opacity onto transparent
     * black), so the same-size applyMask reads each pixel's own clip value,
     * as the canvas-sized one does (#794, #1076).
     */
    private maskUnderClip(textureId: string, rect: MaskWindow): string | null {
        const clipTop = this.clipStack[this.clipStack.length - 1]
        if (!clipTop) return textureId
        const windowId = this.gpu.createBlankTexture(rect.w, rect.h, 0, 0, 0, 0)
        if (!windowId) return null
        this.gpu.blitTexture(windowId, clipTop.textureId, 0, 0, rect.x, rect.y, rect.w, rect.h, 0, 1)
        const maskedId = this.gpu.applyMask(textureId, windowId, false)
        this.gpu.releaseTexture(windowId)
        return maskedId || null
    }

    /** Intersects with the active clip. The caller builds and releases
     *  `fillTexId`. */
    private compositeMaskedFill(pathMask: PathMask, fillTexId: string): void {
        let effectiveMaskId = pathMask.textureId
        let releaseEffectiveMask = false
        const clipTop = this.clipStack[this.clipStack.length - 1]
        if (clipTop) {
            effectiveMaskId = this.gpu.applyMask(pathMask.textureId, clipTop.textureId, false)
            releaseEffectiveMask = true
        }

        const blendMode = this.resolveBlendMode()
        const opacity = this.state.globalAlpha
        const newOutputId = this.gpu.blendTexturesMasked(
            this.outputId, fillTexId, effectiveMaskId,
            blendMode, opacity, 0,
        )
        if (releaseEffectiveMask) this.gpu.releaseTexture(effectiveMaskId)
        if (newOutputId) {
            this.gpu.releaseTexture(this.outputId)
            this.outputId = newOutputId
            this.bumpRevision()
        }
    }

    /**
     * A canvas-sized texture the caller releases. Unlike the browser, a
     * gradient keeps at most 16 stops (warned once). Null for a pattern
     * (warned) or a native failure: the fill is skipped.
     */
    private materializeFillStyle(style: FillOrStrokeStyle, fallbackColor: ColorRGBA): string | null {
        if (typeof style === "string") {
            return this.gpu.createBlankTexture(
                this.width, this.height,
                fallbackColor.r, fallbackColor.g, fallbackColor.b, fallbackColor.a,
            ) || null
        }
        if ("_kind" in style) {
            return this.materializeGradient(style)
        }
        if ("_repeat" in style) {
            this.warnOnce("pattern-fill",
                "Canvas2D: pattern fillStyle on paths not yet supported (tracked in #118)")
            return null
        }
        return null
    }

    /** Canvas-sized, or `rect`-sized holding the canvas gradient's pixels
     *  over `rect` (#794). The caller releases it. */
    private materializeGradient(g: CanvasGradient, rect?: MaskWindow): string | null {
        if (g._stops.length === 0) {
            this.warnOnce("gradient-no-stops",
                "Canvas2D: gradient with no color stops produces empty fill")
            return null
        }
        const { ramp, truncated } = gradientStopsToRamp(g._stops)
        if (truncated) {
            this.warnOnce("gradient-too-many-stops",
                `Canvas2D: a gradient keeps its first ${MAX_GRADIENT_STOPS - 1} color stops and its last`)
        }

        // The gradient's own geometry in user space, placed by the transform
        // at fill time (#125); the kernel paints nothing where the spec does.
        const p = g._params
        const kind = g._kind === "linear" ? 0 : g._kind === "radial" ? 1 : g._kind === "conic" ? 2 : -1
        if (kind < 0) return null
        const geometry = kind === 0 ? [p.x0, p.y0, p.x1, p.y1, 0, 0]
            : kind === 1 ? [p.x0, p.y0, p.r0, p.x1, p.y1, p.r1]
                : [p.x, p.y, p.angle, 0, 0, 0]
        const { a, b, c, d, e, f } = this.state.transform
        return this.gpu.createGradientTexture(
            rect ? rect.w : this.width, rect ? rect.h : this.height, kind,
            0, 0.5, 0.5,
            ramp,
            [...geometry.map(v => v ?? 0), a, b, c, d, e, f, ...(rect ? [rect.x, rect.y] : [])],
        ) || null
    }

    // Drawing — images

    drawImage(image: DrawableSource, dx: number, dy: number): void
    drawImage(image: DrawableSource, dx: number, dy: number, dw: number, dh: number): void
    drawImage(image: DrawableSource, sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number): void
    drawImage(image: DrawableSource, ...rest: number[]): void {
        if (!image || !image.textureId) return

        let dx: number, dy: number, dw: number, dh: number
        let sx = 0, sy = 0, sw = image.width, sh = image.height
        if (rest.length === 2) {
            [dx, dy] = rest
            dw = image.width; dh = image.height
        } else if (rest.length === 4) {
            [dx, dy, dw, dh] = rest
        } else if (rest.length === 8) {
            [sx, sy, sw, sh, dx, dy, dw, dh] = rest
        } else {
            return
        }

        if (dw === 0 || dh === 0 || sw === 0 || sh === 0) return

        const aabb = transformAabbInDestSpace(this.state.transform, dx, dy, dw, dh)

        const usingFullSource = sx === 0 && sy === 0 && sw === image.width && sh === image.height
        let srcId = image.textureId
        let releaseSrc = false
        if (!usingFullSource) {
            const cropped = this.gpu.applyCrop(
                image.textureId,
                sx,
                sy,
                Math.max(0, image.width - (sx + sw)),
                Math.max(0, image.height - (sy + sh)),
            )
            if (!cropped) {
                this.warnOnce("drawimage-crop", "Canvas2D: drawImage source-rect crop failed")
                return
            }
            srcId = cropped.textureId
            releaseSrc = true
        }

        // Rotated frame image members must bake as the board previews them
        // (#558). translate / rotate / scale decompose exactly; a SKEWED
        // matrix draws the closest rotation, with a warning. A mirror (a
        // negative scale or size) goes this way too: the blit takes signed
        // scales, as the lasso's Flip commit uses it.
        const t = this.state.transform
        if (!isAxisAligned(t) || t.a < 0 || t.d < 0 || dw < 0 || dh < 0) {
            const m = this.state.transform
            if (Math.abs(m.a * m.c + m.b * m.d) > 1e-6 * (Math.hypot(m.a, m.b) * Math.hypot(m.c, m.d))) {
                this.warnOnce("skewed-drawimage",
                    "Canvas2D: drawImage under a skewed transform approximates with rotation + scale only")
            }
            const decomp = decomposeRotationScale(m)
            const center = transformPoint(m, dx + dw / 2, dy + dh / 2)
            const effW = Math.abs(dw * decomp.scaleX)
            const effH = Math.abs(dh * decomp.scaleY)
            const signX = dw * decomp.scaleX < 0 ? -1 : 1
            const signY = dh * decomp.scaleY < 0 ? -1 : 1
            if (effW > 0 && effH > 0) {
                // The kernel never writes outside the dst rect, so it encloses
                // the ROTATED bbox, padded for the edge AA (or corners chop).
                const cosA = Math.abs(Math.cos(decomp.rotation))
                const sinA = Math.abs(Math.sin(decomp.rotation))
                const dstW = Math.max(1, Math.ceil(effW * cosA + effH * sinA) + 2)
                const dstH = Math.max(1, Math.ceil(effW * sinA + effH * cosA) + 2)
                this.gpu.blitTextureAffine(
                    this.outputId, srcId,
                    Math.round(center.x - dstW / 2), Math.round(center.y - dstH / 2), dstW, dstH,
                    signX * effW / sw, signY * effH / sh,
                    decomp.rotation,
                    this.resolveBlendMode(), this.state.globalAlpha,
                )
                this.bumpRevision()
            }
            if (releaseSrc) this.gpu.releaseTexture(srcId)
            return
        }

        // Sized in DEVICE space from the AABB, which folds in the transform:
        // sizing from user-space dw/dh painted a pixelRatio-2 ctx into one
        // quadrant. blitTexture copies 1:1 and cannot stretch, so the source
        // is resized (per axis) to the exact blit extent first.
        const targetW = Math.max(1, Math.round(aabb.w))
        const targetH = Math.max(1, Math.round(aabb.h))
        let drawId = srcId
        let releaseDraw = false
        if (sw !== targetW || sh !== targetH) {
            const resized = this.gpu.resizeTexture(srcId, targetW, targetH)
            if (resized && resized.length > 0) {
                if (releaseSrc) this.gpu.releaseTexture(srcId)
                drawId = resized
                releaseDraw = true
                releaseSrc = false
            } else {
                this.warnOnce("drawimage-resize",
                    "Canvas2D: drawImage resize unavailable; blitting at source size")
            }
        }

        const blendMode = this.resolveBlendMode()
        const opacity = this.state.globalAlpha
        // Not blendTexturesRegion: it needs src at dest's full extent, and
        // dest === base is undefined on Metal (read_write plus read on one
        // MTLTexture). blitTexture reads base from dest itself.
        this.gpu.blitTexture(
            this.outputId, drawId,
            Math.round(aabb.x), Math.round(aabb.y),
            0, 0,
            targetW, targetH,
            blendMode, opacity,
        )
        if (releaseDraw) this.gpu.releaseTexture(drawId)
        if (releaseSrc) this.gpu.releaseTexture(srcId)
        this.bumpRevision()
    }

    // Pixel access

    getImageData(x: number, y: number, w: number, h: number): ImageData {
        const data = new Uint8ClampedArray(w * h * 4)
        const readback = this.readbackOnce()
        if (!readback) {
            return { width: w, height: h, data }
        }
        // Out-of-bounds pixels stay transparent.
        for (let row = 0; row < h; row++) {
            const sy = y + row
            if (sy < 0 || sy >= this.height) continue
            for (let col = 0; col < w; col++) {
                const sx = x + col
                if (sx < 0 || sx >= this.width) continue
                const srcOff = (sy * this.width + sx) * 4
                const dstOff = (row * w + col) * 4
                data[dstOff] = readback[srcOff]
                data[dstOff + 1] = readback[srcOff + 1]
                data[dstOff + 2] = readback[srcOff + 2]
                data[dstOff + 3] = readback[srcOff + 3]
            }
        }
        return { width: w, height: h, data }
    }

    createImageData(widthOrImage: number | ImageData, height?: number): ImageData {
        if (typeof widthOrImage === "number") {
            const w = Math.max(1, Math.floor(widthOrImage))
            const h = Math.max(1, Math.floor(height ?? widthOrImage))
            return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }
        }
        return { width: widthOrImage.width, height: widthOrImage.height, data: new Uint8ClampedArray(widthOrImage.data.length) }
    }

    putImageData(_imageData: ImageData, _dx: number, _dy: number): void {
        this.warnOnce("putImageData",
            "Canvas2D: putImageData not yet supported (needs raw-RGBA texture upload native primitive)")
    }

    // Gradients

    createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient {
        const angle = Math.atan2(y1 - y0, x1 - x0)
        return {
            _kind: "linear",
            _stops: [],
            _params: { x0, y0, x1, y1, angle },
            addColorStop(offset: number, color: string) {
                const c = parseCanvasColor(color)
                if (!c) return
                this._stops.push({ offset, color: c })
            },
        }
    }
    createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number): CanvasGradient {
        return {
            _kind: "radial",
            _stops: [],
            _params: { x0, y0, r0, x1, y1, r1 },
            addColorStop(offset: number, color: string) {
                const c = parseCanvasColor(color)
                if (!c) return
                this._stops.push({ offset, color: c })
            },
        }
    }
    createConicGradient(angle: number, x: number, y: number): CanvasGradient {
        return {
            _kind: "conic",
            _stops: [],
            _params: { angle, x, y },
            addColorStop(offset: number, color: string) {
                const c = parseCanvasColor(color)
                if (!c) return
                this._stops.push({ offset, color: c })
            },
        }
    }

    createPattern(image: DrawableSource, repetition: string | null): CanvasPattern | null {
        if (!image || !image.textureId) return null
        const repeat = (repetition === null || repetition === "" ? "repeat" : repetition) as CanvasPattern["_repeat"]
        if (repeat !== "repeat" && repeat !== "repeat-x" && repeat !== "repeat-y" && repeat !== "no-repeat") return null
        this.warnOnce("createPattern",
            "Canvas2D: createPattern records a handle but pattern fills aren't applied to paths yet (tracked in #118)")
        return { _source: image, _repeat: repeat }
    }

    // Text (#422 P2, #120)
    //
    // fillText rasterises the line WHITE and uses it as an alpha mask, placed
    // under the CTM by blitTextureAffine, so the fillStyle composite gives
    // gradients, clip(), globalAlpha and blend modes on text for free.
    //
    // Approximations (each pinned by tests, documented in #120):
    // - maxWidth squeezes horizontally per spec via the affine x-scale.
    // - Flipped CTMs (negative scale) draw unflipped (kernel clamps scale).
    // - textBaseline maps via font ascent/descent: alphabetic = baseline,
    //   top = line-box top, middle = box centre, bottom/ideographic = box
    //   bottom, hanging = cap top.

    fillText(text: string, x: number, y: number, maxWidth?: number): void {
        const t = normalizeDrawnText(text)
        if (t.trim().length === 0) return
        const spec = parseFont(this.state.font) ?? DEFAULT_FONT_SPEC

        // Glyphs rasterise at the VERTICAL device scale, crisp at the final
        // size; the blit applies horizontal stretch and rotation.
        const decomp = decomposeRotationScale(this.state.transform)
        const syAbs = Math.max(1e-3, Math.abs(decomp.scaleY))
        const sxAbs = Math.max(1e-3, Math.abs(decomp.scaleX))
        const effSize = quantizeFontSize(spec.sizePx * syAbs)
        const raster = getTextRaster(this.gpu, t, spec, effSize)
        if (!raster) return
        const metrics = getTextFontMetrics(spec, effSize)

        // CTM x/y anisotropy, then the spec's maxWidth squeeze.
        let blitScaleX = sxAbs / syAbs
        if (maxWidth !== undefined && maxWidth > 0) {
            const measuredUser = raster.width / syAbs
            if (measuredUser > maxWidth) blitScaleX *= maxWidth / measuredUser
        }
        const wDev = raster.width * blitScaleX
        const hDev = raster.height

        // Anchor offsets in TEXT space (device px, pre-rotation): x by
        // textAlign, y from the anchor baseline to the raster TOP.
        const align = this.state.textAlign
        const alignFactor = align === "center" ? 0.5 : (align === "right" || align === "end") ? 1 : 0
        const ox = -alignFactor * wDev
        let oy: number
        switch (this.state.textBaseline) {
            case "top": oy = 0; break
            case "hanging": oy = -(metrics.ascent - metrics.capHeight); break
            case "middle": oy = -hDev / 2; break
            case "bottom":
            case "ideographic": oy = -hDev; break
            case "alphabetic":
            default: oy = -metrics.ascent; break
        }

        // Raster centre in device space: anchor + R(θ)·(text-space centre).
        const p = transformPoint(this.state.transform, x, y)
        const cos = Math.cos(decomp.rotation), sin = Math.sin(decomp.rotation)
        const cxLocal = ox + wDev / 2
        const cyLocal = oy + hDev / 2
        const centreX = p.x + cxLocal * cos - cyLocal * sin
        const centreY = p.y + cxLocal * sin + cyLocal * cos

        // Write-bounds AABB of the rotated raster, padded for the SSAA edge.
        const acos = Math.abs(cos), asin = Math.abs(sin)
        const dstW = Math.max(1, Math.ceil(wDev * acos + hDev * asin) + 2)
        const dstH = Math.max(1, Math.ceil(wDev * asin + hDev * acos) + 2)
        const dstX = Math.round(centreX - dstW / 2)
        const dstY = Math.round(centreY - dstH / 2)

        // The text's own rect when it can (#452): the same blit lands in a
        // rect-sized mask at the same pixels, then the fill composites there.
        if (this.canCompositeOverRect(this.state.fillStyle)) {
            const rect = this.writeRect(dstX, dstY, dstX + dstW, dstY + dstH)
            if (!rect) return   // off the canvas
            const regionMask = this.gpu.createBlankTexture(rect.w, rect.h, 0, 0, 0, 0)
            if (!regionMask) return
            this.gpu.blitTextureAffine(
                regionMask, raster.textureId,
                dstX - rect.x, dstY - rect.y, dstW, dstH,
                blitScaleX, 1, decomp.rotation,
                0, 1,
            )
            const done = this.compositeOverRect(regionMask, rect, this.state.fillStyle, this.state.fillColor)
            this.gpu.releaseTexture(regionMask)
            if (done) return
        }

        // Canvas-sized text mask -> fillStyle composite (clip-aware).
        const maskId = this.gpu.createBlankTexture(this.width, this.height, 0, 0, 0, 0)
        if (!maskId) return
        this.gpu.blitTextureAffine(
            maskId, raster.textureId,
            dstX, dstY, dstW, dstH,
            blitScaleX, 1, decomp.rotation,
            0, 1,
        )
        const fillTexId = this.materializeFillStyle(this.state.fillStyle, this.state.fillColor)
        if (fillTexId) {
            this.compositeMaskedFill({ textureId: maskId, width: this.width, height: this.height }, fillTexId)
            this.gpu.releaseTexture(fillTexId)
        }
        this.gpu.releaseTexture(maskId)
    }
    strokeText(_text: string, _x: number, _y: number, _maxWidth?: number): void {
        this.warnOnce("text", "Canvas2D: strokeText not yet supported (outline raster tracked in #120)")
    }
    measureText(text: string): { width: number; actualBoundingBoxLeft: number; actualBoundingBoxRight: number; actualBoundingBoxAscent: number; actualBoundingBoxDescent: number } {
        const t = normalizeDrawnText(text)
        const spec = parseFont(this.state.font) ?? DEFAULT_FONT_SPEC
        const metrics = getTextFontMetrics(spec, spec.sizePx)
        // CTM-independent per spec, and no raster.
        const width = measureTextLine(t, spec, spec.sizePx)
        return {
            width,
            actualBoundingBoxLeft: 0,
            actualBoundingBoxRight: width,
            actualBoundingBoxAscent: metrics.ascent,
            actualBoundingBoxDescent: metrics.descent,
        }
    }

    // isPointInPath / isPointInStroke — minimal: rect detection only

    isPointInPath(x: number, y: number): boolean {
        const rect = collapsePathToSingleRect(this.path)
        if (!rect) return false
        return x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h
    }
    isPointInStroke(x: number, y: number): boolean {
        const rect = collapsePathToSingleRect(this.path)
        if (!rect) return false
        const half = this.state.lineWidth / 2
        const onTop = y >= rect.y - half && y <= rect.y + half && x >= rect.x - half && x <= rect.x + rect.w + half
        const onBot = y >= rect.y + rect.h - half && y <= rect.y + rect.h + half && x >= rect.x - half && x <= rect.x + rect.w + half
        const onLeft = x >= rect.x - half && x <= rect.x + half && y >= rect.y - half && y <= rect.y + rect.h + half
        const onRight = x >= rect.x + rect.w - half && x <= rect.x + rect.w + half && y >= rect.y - half && y <= rect.y + rect.h + half
        return onTop || onBot || onLeft || onRight
    }

    // Internals

    private drawAxisAlignedRect(
        x: number, y: number, w: number, h: number,
        color: ColorRGBA, clearMode: boolean,
    ): void {
        if (clearMode) {
            this.drawClearRect(x, y, w, h)
            return
        }

        // A 1x1 stamp scaled to the rect by the affine blit: its 4x SSAA gives
        // axis-aligned and rotated rects browser-quality edges on one path,
        // with no w x h texture per rect.
        const m = this.state.transform
        const decomp = decomposeRotationScale(m)
        const center = transformPoint(m, x + w / 2, y + h / 2)
        const effW = Math.abs(w * decomp.scaleX)
        const effH = Math.abs(h * decomp.scaleY)
        if (effW <= 0 || effH <= 0) return

        // Padded so the SSAA soft edge has dst pixels to write.
        const cosR = Math.abs(Math.cos(decomp.rotation))
        const sinR = Math.abs(Math.sin(decomp.rotation))
        const dstW = Math.max(1, Math.ceil(effW * cosR + effH * sinR) + 2)
        const dstH = Math.max(1, Math.ceil(effW * sinR + effH * cosR) + 2)
        const dstX = Math.round(center.x - dstW / 2)
        const dstY = Math.round(center.y - dstH / 2)

        const blankId = this.gpu.createBlankTexture(1, 1, color.r, color.g, color.b, color.a)
        if (!blankId) return
        const blendMode = this.resolveBlendMode()
        const opacity = this.state.globalAlpha

        const clipTop = this.clipStack[this.clipStack.length - 1]
        if (!clipTop) {
            this.gpu.blitTextureAffine(
                this.outputId, blankId,
                dstX, dstY, dstW, dstH,
                effW, effH,
                decomp.rotation,
                blendMode, opacity,
            )
            this.gpu.releaseTexture(blankId)
            this.bumpRevision()
            return
        }

        // Under a clip, one call: the kernel scales each pixel by the clip and
        // blends in float, with no 8-bit store between (#1078).
        if (clippedFillRectOneCall && this.gpu.blitTextureAffineClipped(
            this.outputId, blankId, clipTop.textureId,
            dstX, dstY, dstW, dstH,
            effW, effH,
            decomp.rotation,
            blendMode, opacity,
        )) {
            this.gpu.releaseTexture(blankId)
            this.bumpRevision()
            return
        }

        // Else stage, mask by the clip, then blend, over the rect
        // the fill reaches (#794). blitTexture blends with blendTextures'
        // pixel function, and outside the rect the whole-canvas blend below
        // meets a transparent top, which keeps the base.
        if (rectCompositeOn) {
            const rect = this.writeRect(dstX, dstY, dstX + dstW, dstY + dstH)
            if (!rect) {   // off the canvas
                this.gpu.releaseTexture(blankId)
                return
            }
            const rectStagingId = this.gpu.createBlankTexture(rect.w, rect.h, 0, 0, 0, 0)
            if (rectStagingId) {
                this.gpu.blitTextureAffine(
                    rectStagingId, blankId,
                    dstX - rect.x, dstY - rect.y, dstW, dstH,
                    effW, effH,
                    decomp.rotation,
                    0, 1,
                )
                const rectMaskedId = this.maskUnderClip(rectStagingId, rect)
                if (rectMaskedId !== rectStagingId) this.gpu.releaseTexture(rectStagingId)
                if (rectMaskedId) {
                    this.gpu.blitTexture(this.outputId, rectMaskedId, rect.x, rect.y, 0, 0, rect.w, rect.h, blendMode, opacity)
                    this.gpu.releaseTexture(rectMaskedId)
                    this.gpu.releaseTexture(blankId)
                    this.bumpRevision()
                    return
                }
            }
        }

        // The whole-canvas form: three canvas-sized textures per clipped
        // rect.
        const stagingId = this.gpu.createBlankTexture(this.width, this.height, 0, 0, 0, 0)
        if (!stagingId) {
            this.gpu.releaseTexture(blankId)
            return
        }
        this.gpu.blitTextureAffine(
            stagingId, blankId,
            dstX, dstY, dstW, dstH,
            effW, effH,
            decomp.rotation,
            0, 1,  // normal, full opacity: the blend comes after the mask
        )
        this.gpu.releaseTexture(blankId)

        const maskedId = this.gpu.applyMask(stagingId, clipTop.textureId, false)
        this.gpu.releaseTexture(stagingId)
        if (!maskedId) return

        const newOutputId = this.gpu.blendTextures(this.outputId, maskedId, blendMode, opacity)
        this.gpu.releaseTexture(maskedId)
        if (newOutputId) {
            this.gpu.releaseTexture(this.outputId)
            this.outputId = newOutputId
            this.bumpRevision()
        }
    }

    private drawClearRect(x: number, y: number, w: number, h: number): void {
        // A rotated clear erases its AABB (warned): there is no rotated erase.
        const m = this.state.transform
        const aabb = transformAabbInDestSpace(m, x, y, w, h)
        const cx = clampInt(aabb.x, 0, this.width)
        const cy = clampInt(aabb.y, 0, this.height)
        const cw = clampInt(aabb.x + aabb.w, 0, this.width) - cx
        const ch = clampInt(aabb.y + aabb.h, 0, this.height) - cy
        if (cw <= 0 || ch <= 0) return

        if (cx === 0 && cy === 0 && cw === this.width && ch === this.height) {
            this.gpu.clearTexture(this.outputId, 0, 0, 0, 0)
            this.bumpRevision()
            return
        }
        if (!isAxisAligned(m)) {
            this.warnOnce("rotated-clearrect",
                "Canvas2D: rotated clearRect uses AABB approximation (no rotated-erase primitive yet)")
        }
        const eraserId = this.gpu.createBlankTexture(cw, ch, 0, 0, 0, 1)
        if (!eraserId) return
        this.gpu.blitTexture(this.outputId, eraserId, cx, cy, 0, 0, cw, ch, 6, 1)
        this.gpu.releaseTexture(eraserId)
        this.bumpRevision()
    }

    private resolveBlendMode(): number {
        const op = this.state.globalCompositeOperation
        return COMPOSITE_TO_BLEND_MODE[op] ?? 0
    }

    private bumpRevision(): void {
        this.revision++
    }

    private readbackOnce(): Uint8Array | undefined {
        if (this.lastReadback && this.lastReadback.rev === this.revision) {
            return new Uint8Array(this.lastReadback.data.buffer, this.lastReadback.data.byteOffset, this.lastReadback.data.byteLength)
        }
        const r = this.gpu.readbackTexture(this.outputId)
        if (!r) return undefined
        const clamped = new Uint8ClampedArray(r.data)
        this.lastReadback = { rev: this.revision, data: clamped }
        return new Uint8Array(clamped.buffer, clamped.byteOffset, clamped.byteLength)
    }

    private warnOnce(key: string, message: string): void {
        if (GLOBAL_WARNED_KEYS.has(key)) return
        GLOBAL_WARNED_KEYS.add(key)
        this.warn(message)
    }
}

// Helpers

/** Exact for an axis-aligned affine; otherwise it bounds the rotated rect. */
function transformAabbInDestSpace(m: Affine, x: number, y: number, w: number, h: number): { x: number; y: number; w: number; h: number } {
    const corners = [
        transformPoint(m, x, y),
        transformPoint(m, x + w, y),
        transformPoint(m, x, y + h),
        transformPoint(m, x + w, y + h),
    ]
    let minX = corners[0].x, maxX = corners[0].x
    let minY = corners[0].y, maxY = corners[0].y
    for (let i = 1; i < 4; i++) {
        if (corners[i].x < minX) minX = corners[i].x
        if (corners[i].x > maxX) maxX = corners[i].x
        if (corners[i].y < minY) minY = corners[i].y
        if (corners[i].y > maxY) maxY = corners[i].y
    }
    return { x: minX, y: minY, w: maxX - minX, h: maxY - minY }
}

function clampInt(v: number, lo: number, hi: number): number {
    const r = Math.round(v)
    if (r < lo) return lo
    if (r > hi) return hi
    return r
}

function colorToCss(c: ColorRGBA): string {
    const r = Math.round(c.r * 255)
    const g = Math.round(c.g * 255)
    const b = Math.round(c.b * 255)
    if (c.a === 1) return `rgb(${r}, ${g}, ${b})`
    return `rgba(${r}, ${g}, ${b}, ${c.a})`
}
