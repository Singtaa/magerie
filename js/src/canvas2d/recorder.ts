// Canvas2D recorder (#348): the same recipe-facing surface as the lowering
// context, but each call RECORDS an opcode (commandList.ts) and Renderer2D
// replays the list in one native pass via gpu.drawCanvas2D. No per-primitive
// crossing, no intermediate texture, no readback.
//
// Records user-space coordinates: DrawCanvas2D applies the pixelRatio base
// transform natively, so unlike the lowering context the recorder must NOT
// be pre-scaled.
//
// What the backend cannot draw (a rich blend mode, getImageData) sets
// needsFallback(), and the host re-runs the recipe through the lowering
// context.

import { parseCanvasColor } from "./colorParser"
import { Canvas2DCommandBuffer, Op } from "./commandList"
import { flattenPath, collapsePathToSingleRect } from "./pathFlatten"
import { emitRoundRectPath, parseFont, normalizeDrawnText, DEFAULT_FONT_SPEC } from "./font"
import { measureTextLine, getTextFontMetrics } from "./textRaster"
import { identity, clone as affineClone, translate as affineTranslate, rotate as affineRotate, scale as affineScale, transform as affineTransform, setTransform as affineSetTransform } from "./transform"
import type { DrawableSource, CanvasGradient, CanvasPattern, ImageData, FillOrStrokeStyle, Canvas2DContext, Canvas2DTextAlign, Canvas2DTextBaseline, Canvas2DRecorderOptions, OpCode, Canvas2DCommandList, PathCommandUnion, Affine } from "./types"

// Mirrors context.ts's COMPOSITE_TO_BLEND_MODE.
const COMPOSITE_TO_BLEND_MODE: Record<string, number> = {
    "source-over": 0, "lighter": 4, "multiply": 1, "screen": 2, "overlay": 3,
    "darken": 11, "lighten": 12, "difference": 13, "exclusion": 14,
    "color-dodge": 9, "color-burn": 10, "hard-light": 8, "soft-light": 7,
    "hue": 15, "saturation": 16, "color": 17, "luminosity": 18,
}

const RECORDER_WARNED = new Set<string>()

export class CanvasRenderingContext2DRecorder implements Canvas2DContext {
    readonly width: number
    readonly height: number

    private buf = new Canvas2DCommandBuffer()
    private warn: (m: string) => void

    // Mirrors the native replay's CTM with the lowering context's affine math,
    // so getTransform() agrees on both paths (#401).
    private ctm: Affine = identity()
    private ctmStack: Affine[] = []

    private _fillStyle: FillOrStrokeStyle = "#000000"
    private _strokeStyle: FillOrStrokeStyle = "#000000"
    private _globalAlpha = 1
    private _globalCompositeOperation = "source-over"
    private _lineWidth = 1
    private _lineCap: "butt" | "round" | "square" = "butt"
    private _lineJoin: "miter" | "round" | "bevel" = "miter"
    private _miterLimit = 10
    private _lineDash: number[] = []
    private _lineDashOffset = 0
    private _font = "10px sans-serif"
    // RECORD-TIME ONLY (#425): the text opcodes have no alignment field, so
    // emitText resolves the anchor, and save() / restore() snapshot these
    // here because native SAVE / RESTORE never sees them.
    private _textAlign: Canvas2DTextAlign = "start"
    private _textBaseline: Canvas2DTextBaseline = "alphabetic"
    private textStateStack: { textAlign: Canvas2DTextAlign; textBaseline: Canvas2DTextBaseline }[] = []
    private _needsFallback = false

    constructor(options: Canvas2DRecorderOptions) {
        this.width = options.width
        this.height = options.height
        this.warn = options.warn ?? ((m: string) => { if (typeof console !== "undefined") console.warn(m) })
    }

    get canvas(): { width: number; height: number } {
        return { width: this.width, height: this.height }
    }

    /** The recipe used something DrawCanvas2D cannot render: discard the list
     *  and re-run the recipe through the lowering context. */
    needsFallback(): boolean {
        return this._needsFallback
    }

    finish(): Canvas2DCommandList {
        return this.buf.finish()
    }

    private warnOnce(key: string, message: string): void {
        if (RECORDER_WARNED.has(key)) return
        RECORDER_WARNED.add(key)
        this.warn(message)
    }

    // state stack
    save(): void {
        this.ctmStack.push(affineClone(this.ctm))
        this.textStateStack.push({ textAlign: this._textAlign, textBaseline: this._textBaseline })
        this.buf.push(Op.SAVE)
    }
    restore(): void {
        const prev = this.ctmStack.pop()
        if (prev) this.ctm = prev
        const prevText = this.textStateStack.pop()
        if (prevText) {
            this._textAlign = prevText.textAlign
            this._textBaseline = prevText.textBaseline
        }
        this.buf.push(Op.RESTORE)
    }

    // transforms (emit incremental TRANSFORM; native composes)
    translate(tx: number, ty: number): void {
        this.ctm = affineTranslate(this.ctm, tx, ty)
        this.buf.push(Op.TRANSFORM, 1, 0, 0, 1, tx, ty)
    }
    rotate(angle: number): void {
        this.ctm = affineRotate(this.ctm, angle)
        const c = Math.cos(angle), s = Math.sin(angle)
        this.buf.push(Op.TRANSFORM, c, s, -s, c, 0, 0)
    }
    scale(sx: number, sy: number): void {
        this.ctm = affineScale(this.ctm, sx, sy)
        this.buf.push(Op.TRANSFORM, sx, 0, 0, sy, 0, 0)
    }
    transform(a: number, b: number, c: number, d: number, e: number, f: number): void {
        this.ctm = affineTransform(this.ctm, a, b, c, d, e, f)
        this.buf.push(Op.TRANSFORM, a, b, c, d, e, f)
    }
    setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void {
        this.ctm = affineSetTransform(a, b, c, d, e, f)
        this.buf.push(Op.SET_TRANSFORM, a, b, c, d, e, f)
    }
    resetTransform(): void {
        this.ctm = identity()
        this.buf.push(Op.SET_TRANSFORM, 1, 0, 0, 1, 0, 0)
    }
    getTransform(): Affine { return affineClone(this.ctm) }

    // hit testing
    // The lowering context's minimal rule (#401): a single axis-aligned rect,
    // else false.
    isPointInPath(x: number, y: number): boolean {
        const rect = collapsePathToSingleRect(this.path)
        if (!rect) return false
        return x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h
    }
    isPointInStroke(x: number, y: number): boolean {
        const rect = collapsePathToSingleRect(this.path)
        if (!rect) return false
        const half = this._lineWidth / 2
        const onTop = y >= rect.y - half && y <= rect.y + half && x >= rect.x - half && x <= rect.x + rect.w + half
        const onBot = y >= rect.y + rect.h - half && y <= rect.y + rect.h + half && x >= rect.x - half && x <= rect.x + rect.w + half
        const onLeft = x >= rect.x - half && x <= rect.x + half && y >= rect.y - half && y <= rect.y + rect.h + half
        const onRight = x >= rect.x + rect.w - half && x <= rect.x + rect.w + half && y >= rect.y - half && y <= rect.y + rect.h + half
        return onTop || onBot || onLeft || onRight
    }

    // fill / stroke style
    // Patterns are not rendered (createPattern warns).
    get fillStyle(): FillOrStrokeStyle { return this._fillStyle }
    set fillStyle(value: FillOrStrokeStyle) {
        this._fillStyle = value
        if (typeof value === "string") {
            const c = parseCanvasColor(value)
            if (c) this.buf.push(Op.SET_FILL_COLOR, c.r, c.g, c.b, c.a)
        } else if (value && "_stops" in value && value._stops.length > 0) {
            this.emitGradient(Op.SET_FILL_GRADIENT, value)
        }
    }
    get strokeStyle(): FillOrStrokeStyle { return this._strokeStyle }
    set strokeStyle(value: FillOrStrokeStyle) {
        this._strokeStyle = value
        if (typeof value === "string") {
            const c = parseCanvasColor(value)
            if (c) this.buf.push(Op.SET_STROKE_COLOR, c.r, c.g, c.b, c.a)
        } else if (value && "_stops" in value && value._stops.length > 0) {
            this.emitGradient(Op.SET_STROKE_GRADIENT, value)
        }
    }

    // [op, kind, p0..p5, stopCount, (offset,r,g,b,a)*]. kind 0 = linear
    // (x0,y0,x1,y1), 1 = radial (x0,y0,r0,x1,y1,r1), 2 = conic (angle,cx,cy).
    // User space: the backend maps them through the live transform.
    private emitGradient(op: OpCode, g: CanvasGradient): void {
        const p = g._params
        let p0 = 0, p1 = 0, p2 = 0, p3 = 0, p4 = 0, p5 = 0
        let kind = 0
        if (g._kind === "radial") {
            kind = 1
            p0 = p.x0 ?? 0; p1 = p.y0 ?? 0; p2 = p.r0 ?? 0
            p3 = p.x1 ?? 0; p4 = p.y1 ?? 0; p5 = p.r1 ?? 0
        } else if (g._kind === "conic") {
            kind = 2
            p0 = p.angle ?? 0; p1 = p.x ?? 0; p2 = p.y ?? 0
        } else {
            kind = 0
            p0 = p.x0 ?? 0; p1 = p.y0 ?? 0; p2 = p.x1 ?? 0; p3 = p.y1 ?? 0
        }
        const args: number[] = [kind, p0, p1, p2, p3, p4, p5, g._stops.length]
        for (const s of g._stops) args.push(s.offset, s.color.r, s.color.g, s.color.b, s.color.a)
        this.buf.push(op, ...args)
    }

    get globalAlpha(): number { return this._globalAlpha }
    set globalAlpha(v: number) {
        if (!isFinite(v) || v < 0 || v > 1) return
        this._globalAlpha = v
        this.buf.push(Op.SET_GLOBAL_ALPHA, v)
    }

    get globalCompositeOperation(): string { return this._globalCompositeOperation }
    set globalCompositeOperation(v: string) {
        this._globalCompositeOperation = v
        const mode = COMPOSITE_TO_BLEND_MODE[v] ?? 0
        this.buf.push(Op.SET_BLEND_MODE, mode)
        // The backend has native blends for source-over (0) and lighter (4)
        // only.
        if (mode !== 0 && mode !== 4) this._needsFallback = true
    }

    get lineWidth(): number { return this._lineWidth }
    set lineWidth(v: number) {
        if (isFinite(v) && v > 0) { this._lineWidth = v; this.buf.push(Op.SET_LINE_WIDTH, v) }
    }
    get lineCap() { return this._lineCap }
    set lineCap(v: "butt" | "round" | "square") {
        if (v === "butt" || v === "round" || v === "square") {
            this._lineCap = v
            this.buf.push(Op.SET_LINE_CAP, v === "round" ? 1 : v === "square" ? 2 : 0)
        }
    }
    get lineJoin() { return this._lineJoin }
    set lineJoin(v: "miter" | "round" | "bevel") {
        if (v === "miter" || v === "round" || v === "bevel") {
            this._lineJoin = v
            this.buf.push(Op.SET_LINE_JOIN, v === "round" ? 1 : v === "bevel" ? 2 : 0)
        }
    }
    get miterLimit() { return this._miterLimit }
    set miterLimit(v: number) { if (isFinite(v) && v > 0) { this._miterLimit = v; this.buf.push(Op.SET_MITER_LIMIT, v) } }
    get lineDashOffset() { return this._lineDashOffset }
    set lineDashOffset(v: number) { if (isFinite(v)) { this._lineDashOffset = v; this.buf.push(Op.SET_LINE_DASH_OFFSET, v) } }
    setLineDash(segments: number[]): void {
        if (!Array.isArray(segments) || !segments.every(s => isFinite(s) && s >= 0)) return
        this._lineDash = segments.length % 2 === 1 ? [...segments, ...segments] : [...segments]
        this.buf.push(Op.SET_LINE_DASH, this._lineDash.length, ...this._lineDash)
    }
    getLineDash(): number[] { return [...this._lineDash] }

    // rectangles
    fillRect(x: number, y: number, w: number, h: number): void {
        if (w === 0 || h === 0) return
        this.buf.push(Op.FILL_RECT, x, y, w, h)
    }
    clearRect(x: number, y: number, w: number, h: number): void {
        if (w === 0 || h === 0) return
        this.buf.push(Op.CLEAR_RECT, x, y, w, h)
    }
    strokeRect(x: number, y: number, w: number, h: number): void {
        if (w === 0 && h === 0) return
        // Leaves the live path alone.
        const saved = this.path
        this.path = [{ type: "rect", x, y, w, h }]
        this.emitFlattenedPath()
        this.buf.push(Op.STROKE)
        this.path = saved
    }

    // paths
    // Flattened here in USER space, so the backend sees only MOVE_TO /
    // LINE_TO / CLOSE_PATH and does no curve math; it applies the live
    // transform at fill / stroke / clip time.
    private path: PathCommandUnion[] = []

    beginPath(): void { this.path = [] }
    closePath(): void { this.path.push({ type: "closePath" }) }
    moveTo(x: number, y: number): void { this.path.push({ type: "moveTo", x, y }) }
    lineTo(x: number, y: number): void { this.path.push({ type: "lineTo", x, y }) }
    rect(x: number, y: number, w: number, h: number): void { this.path.push({ type: "rect", x, y, w, h }) }
    arc(cx: number, cy: number, r: number, a0: number, a1: number, ccw = false): void {
        this.path.push({ type: "arc", cx, cy, r, a0, a1, ccw })
    }
    arcTo(x1: number, y1: number, x2: number, y2: number, r: number): void {
        this.path.push({ type: "arcTo", x1, y1, x2, y2, r })
    }
    quadraticCurveTo(cx: number, cy: number, x: number, y: number): void {
        this.path.push({ type: "quadTo", cx, cy, x, y })
    }
    bezierCurveTo(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number): void {
        this.path.push({ type: "cubicTo", c1x, c1y, c2x, c2y, x, y })
    }
    ellipse(cx: number, cy: number, rx: number, ry: number, rot: number, a0: number, a1: number, ccw = false): void {
        this.path.push({ type: "ellipse", cx, cy, rx, ry, rot, a0, a1, ccw })
    }
    roundRect(x: number, y: number, w: number, h: number, radii: number | ReadonlyArray<number> = 0): void {
        emitRoundRectPath(this, x, y, w, h, radii)
    }
    fill(rule?: "nonzero" | "evenodd"): void { this.emitFlattenedPath(); this.buf.push(Op.FILL, rule === "evenodd" ? 1 : 0) }
    stroke(): void { this.emitFlattenedPath(); this.buf.push(Op.STROKE) }
    clip(rule?: "nonzero" | "evenodd"): void { this.emitFlattenedPath(); this.buf.push(Op.CLIP, rule === "evenodd" ? 1 : 0) }

    private emitFlattenedPath(): void {
        const subpaths = flattenPath(this.path, identity())
        this.buf.push(Op.BEGIN_PATH)
        for (const sp of subpaths) {
            if (sp.vertices.length < 2) continue
            this.buf.push(Op.MOVE_TO, sp.vertices[0].x, sp.vertices[0].y)
            for (let i = 1; i < sp.vertices.length; i++) {
                this.buf.push(Op.LINE_TO, sp.vertices[i].x, sp.vertices[i].y)
            }
            if (sp.closed) this.buf.push(Op.CLOSE_PATH)
        }
    }

    // images
    drawImage(image: DrawableSource, ...rest: number[]): void {
        if (!image || !image.textureId) return
        let dx: number, dy: number, dw: number, dh: number
        let sx = 0, sy = 0, sw = image.width, sh = image.height
        if (rest.length === 2) { [dx, dy] = rest; dw = image.width; dh = image.height }
        else if (rest.length === 4) { [dx, dy, dw, dh] = rest }
        else if (rest.length === 8) { [sx, sy, sw, sh, dx, dy, dw, dh] = rest }
        else return
        if (dw === 0 || dh === 0 || sw === 0 || sh === 0) return
        const ref = this.buf.addTexture(image)
        this.buf.push(Op.DRAW_IMAGE, ref, sx, sy, sw, sh, dx, dy, dw, dh)
    }

    // gradients
    createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient {
        return makeGradientStub("linear", { x0, y0, x1, y1, angle: Math.atan2(y1 - y0, x1 - x0) })
    }
    createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number): CanvasGradient {
        return makeGradientStub("radial", { x0, y0, r0, x1, y1, r1 })
    }
    createConicGradient(angle: number, x: number, y: number): CanvasGradient {
        return makeGradientStub("conic", { angle, x, y })
    }
    createPattern(image: DrawableSource, repetition: string | null): CanvasPattern | null {
        if (!image || !image.textureId) return null
        const repeat = (repetition === null || repetition === "" ? "repeat" : repetition) as CanvasPattern["_repeat"]
        if (repeat !== "repeat" && repeat !== "repeat-x" && repeat !== "repeat-y" && repeat !== "no-repeat") return null
        this.warnOnce("recorder-pattern", "Canvas2D recorder: createPattern not yet rendered (native pattern brush pending)")
        return { _source: image, _repeat: repeat }
    }

    // text
    // Strings go inline as UTF-16 code units: recipes use short strings, so
    // the numeric encoding stays small.
    get font(): string { return this._font }
    set font(v: string) {
        if (typeof v === "string" && v.length > 0) {
            this._font = v
            // NORMALIZED (#422 P2): the native parsers (ParseCanvas2DFont /
            // MtlParseCanvas2DFont) read only `<n>px`, bold / italic and the
            // first family; a numeric weight or a pt / em size silently becomes
            // their 10px default.
            const spec = parseFont(v)
            this.emitString(Op.SET_FONT, spec
                ? `${spec.italic ? "italic " : ""}${spec.weight >= 600 ? "bold " : ""}${spec.sizePx}px ${spec.family}`
                : v)
        }
    }
    fillText(text: string, x: number, y: number, maxWidth?: number): void {
        this.emitText(Op.FILL_TEXT, text, x, y, maxWidth)
    }
    strokeText(text: string, x: number, y: number, maxWidth?: number): void {
        this.emitText(Op.STROKE_TEXT, text, x, y, maxWidth)
    }
    get textAlign(): Canvas2DTextAlign { return this._textAlign }
    set textAlign(v: Canvas2DTextAlign) { this._textAlign = v }
    get textBaseline(): Canvas2DTextBaseline { return this._textBaseline }
    set textBaseline(v: Canvas2DTextBaseline) { this._textBaseline = v }
    measureText(text: string): { width: number } {
        const spec = parseFont(this._font) ?? DEFAULT_FONT_SPEC
        return { width: measureTextLine(normalizeDrawnText(text), spec, spec.sizePx) }
    }

    private emitString(op: OpCode, s: string): void {
        const args: number[] = [s.length]
        for (let i = 0; i < s.length; i++) args.push(s.charCodeAt(i))
        this.buf.push(op, ...args)
    }
    private emitText(op: OpCode, text: string, x: number, y: number, maxWidth?: number): void {
        // The opcode is left / alphabetic anchored (#425): resolve textAlign
        // and textBaseline here with the lowering context's measurement and
        // metrics, so both paths land text identically. User-space offsets.
        let ax = x
        let ay = y
        const needsAlign = this._textAlign !== "left" && this._textAlign !== "start"
        const needsBaseline = this._textBaseline !== "alphabetic"
        if (needsAlign || needsBaseline) {
            const spec = parseFont(this._font) ?? DEFAULT_FONT_SPEC
            if (needsAlign) {
                let w = measureTextLine(normalizeDrawnText(text), spec, spec.sizePx)
                // maxWidth caps the DRAWN width, so alignment uses the cap.
                if (maxWidth !== undefined && maxWidth > 0 && w > maxWidth) w = maxWidth
                ax -= (this._textAlign === "center" ? 0.5 : 1) * w
            }
            if (needsBaseline) {
                // The lowering context's baseline table (raster height =
                // ascent + descent).
                const m = getTextFontMetrics(spec, spec.sizePx)
                switch (this._textBaseline) {
                    case "top": ay += m.ascent; break
                    case "hanging": ay += m.capHeight; break
                    case "middle": ay += (m.ascent - m.descent) / 2; break
                    case "bottom":
                    case "ideographic": ay -= m.descent; break
                }
            }
        }
        const args: number[] = [text.length]
        for (let i = 0; i < text.length; i++) args.push(text.charCodeAt(i))
        args.push(ax, ay, maxWidth ?? 0)
        this.buf.push(op, ...args)
    }

    // pixel access
    getImageData(_x: number, _y: number, w: number, h: number): ImageData {
        // No pixels exist yet: the empty buffer serves this throwaway pass, and
        // the host re-runs the recipe through the lowering context.
        this._needsFallback = true
        return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }
    }
    createImageData(widthOrImage: number | ImageData, height?: number): ImageData {
        if (typeof widthOrImage === "number") {
            const w = Math.max(1, Math.floor(widthOrImage))
            const h = Math.max(1, Math.floor(height ?? widthOrImage))
            return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }
        }
        return { width: widthOrImage.width, height: widthOrImage.height, data: new Uint8ClampedArray(widthOrImage.data.length) }
    }
    putImageData(): void {
        this.warnOnce("recorder-putimagedata", "Canvas2D recorder: putImageData not yet supported")
    }
}

function makeGradientStub(kind: "linear" | "radial" | "conic", params: Record<string, number>): CanvasGradient {
    return {
        _kind: kind,
        _stops: [],
        _params: params,
        addColorStop(offset: number, color: string) {
            const c = parseCanvasColor(color)
            if (c) this._stops.push({ offset, color: c })
        },
    }
}
