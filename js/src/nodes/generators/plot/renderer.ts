// Axes + grid + sampled curves into a Canvas2D context (world ↔ pixel in
// viewport.ts). No axis labels: ctx.fillText is stubbed in Magerie's Canvas2D
// wrapper.

import { worldToPixel, niceTickInterval, tickPositions } from "./viewport"
import { colorForIndex } from "./colorPalette"
import { sampleExplicitY, type PolylineSegment } from "./sampler"
import type { CompiledExpr } from "./compiler"
import type { CanvasRenderingContext2D } from "../../../canvas2d"
import type { RenderableBounds, ThemeSnapshot } from "../../../pipeline"

export interface PlotCurve {
    fn: CompiledExpr
    parameters: ReadonlySet<string>
    /** Index into the renderer's palette. */
    colorIndex: number
}

export interface RenderContext {
    width: number
    height: number
    viewport: RenderableBounds
    theme: ThemeSnapshot
    time: number
    params: Record<string, number>
}

/** The node-graph dark base, drawn first so axes + grid have a backdrop. */
function drawBackground(ctx: CanvasRenderingContext2D, rctx: RenderContext): void {
    ctx.fillStyle = rctx.theme.background
    ctx.fillRect(0, 0, rctx.width, rctx.height)
}

/** Minor lines at every tick, major at every 5th (or every tick when only
 *  1-3 majors would show).
 *
 *  1-px fillRects rather than paths: the wrapper's rect path skips the
 *  polygon-mask pipeline. */
function drawGrid(ctx: CanvasRenderingContext2D, rctx: RenderContext): void {
    const { width: w, height: h, viewport, theme } = rctx
    const xStep = niceTickInterval(viewport.xmax - viewport.xmin)
    const yStep = niceTickInterval(viewport.ymax - viewport.ymin)

    const xs = tickPositions(viewport.xmin, viewport.xmax, xStep)
    const ys = tickPositions(viewport.ymin, viewport.ymax, yStep)

    ctx.fillStyle = theme.gridColor
    for (const wx of xs) {
        const { px } = worldToPixel(wx, 0, viewport, w, h)
        ctx.fillRect(Math.round(px), 0, 1, h)
    }
    for (const wy of ys) {
        const { py } = worldToPixel(0, wy, viewport, w, h)
        ctx.fillRect(0, Math.round(py), w, 1)
    }

    // Every 5th tick matches the niceTick step structure.
    ctx.fillStyle = theme.gridColorMajor
    for (const wx of xs) {
        if (!isMajorTick(wx, xStep)) continue
        const { px } = worldToPixel(wx, 0, viewport, w, h)
        ctx.fillRect(Math.round(px), 0, 1, h)
    }
    for (const wy of ys) {
        if (!isMajorTick(wy, yStep)) continue
        const { py } = worldToPixel(0, wy, viewport, w, h)
        ctx.fillRect(0, Math.round(py), w, 1)
    }
}

function isMajorTick(value: number, step: number): boolean {
    const n = Math.round(value / step)
    return n % 5 === 0
}

/** 2px in the theme's text colour; axes outside the viewport are skipped. */
function drawAxes(ctx: CanvasRenderingContext2D, rctx: RenderContext): void {
    const { width: w, height: h, viewport, theme } = rctx
    ctx.fillStyle = theme.text

    if (viewport.xmin <= 0 && viewport.xmax >= 0) {
        const { px } = worldToPixel(0, 0, viewport, w, h)
        ctx.fillRect(Math.round(px) - 1, 0, 2, h)  // y-axis
    }
    if (viewport.ymin <= 0 && viewport.ymax >= 0) {
        const { py } = worldToPixel(0, 0, viewport, w, h)
        ctx.fillRect(0, Math.round(py) - 1, w, 2)  // x-axis
    }
}

/** A path stroke, flattened through the polygon-mask pipeline: cheap enough
 *  at typical resolutions (~720 segments for a 480 px curve). */
function drawCurve(
    ctx: CanvasRenderingContext2D,
    curve: PlotCurve,
    rctx: RenderContext,
): void {
    const segments = sampleExplicitY(
        curve.fn, rctx.viewport, rctx.width, rctx.time, rctx.params,
    )
    ctx.strokeStyle = colorForIndex(curve.colorIndex)
    ctx.lineWidth = 2
    for (const seg of segments) {
        drawSegment(ctx, seg, rctx)
    }
}

function drawSegment(
    ctx: CanvasRenderingContext2D,
    seg: PolylineSegment,
    rctx: RenderContext,
): void {
    if (seg.length < 2) return
    ctx.beginPath()
    const first = worldToPixel(seg.xy[0], seg.xy[1], rctx.viewport, rctx.width, rctx.height)
    ctx.moveTo(first.px, first.py)
    for (let i = 1; i < seg.length; i++) {
        const p = worldToPixel(seg.xy[i * 2], seg.xy[i * 2 + 1], rctx.viewport, rctx.width, rctx.height)
        ctx.lineTo(p.px, p.py)
    }
    ctx.stroke()
}

/** Curves draw last so the grid never occludes them. */
export function renderPlot(
    ctx: CanvasRenderingContext2D,
    curves: readonly PlotCurve[],
    rctx: RenderContext,
): void {
    drawBackground(ctx, rctx)
    drawGrid(ctx, rctx)
    drawAxes(ctx, rctx)
    for (const curve of curves) drawCurve(ctx, curve, rctx)
}
