// Draws a chart's shapes (layout.ts) with Canvas 2D. Sizes are scaled here
// and not by the context: it gives any curve the same few segments, and a
// line's width does not follow its transform. So curves are drawn as points
// close enough for their size, and a line as the area it covers.

import { isWindowsPlatform } from "../../../utils"
import type { Canvas2DContext } from "../../../canvas2d"
import type { ChartShape, TextMeasure } from "./types"

const LINE = 2.25
const RULE = 1

/** The system's own face by name: "system-ui" is Helvetica on a Mac without
 *  SF Pro installed, and sits lower than its metrics say. */
const FAMILY = isWindowsPlatform() ? "system-ui" : ".AppleSystemUIFont"

const font = (size: number, weight: number) => `${weight} ${size}px ${FAMILY}`

/** Text widths in layout units, as `ctx` draws them at `scale`. */
export function canvasMeasure(ctx: Canvas2DContext, scale: number): TextMeasure {
    return (text, size, weight) => {
        ctx.font = font(size * scale, weight)
        return ctx.measureText(text).width / scale
    }
}

/** Points along an arc from `a0` to `a1`, off the true one by less than a
 *  tenth of a pixel in a picture twice this size. */
function arc(ctx: Canvas2DContext, cx: number, cy: number, r: number, a0: number, a1: number, start: boolean): void {
    const step = r > 0.05 ? 2 * Math.acos(Math.max(0, 1 - 0.04 / r)) : Math.PI
    const n = Math.max(1, Math.ceil(Math.abs(a1 - a0) / Math.min(step, Math.PI / 4)))
    for (let i = 0; i <= n; i++) {
        const a = a0 + ((a1 - a0) * i) / n
        const x = cx + r * Math.cos(a)
        const y = cy + r * Math.sin(a)
        if (i === 0 && start) ctx.moveTo(x, y)
        else ctx.lineTo(x, y)
    }
}

function circle(ctx: Canvas2DContext, x: number, y: number, r: number): void {
    arc(ctx, x, y, r, 0, Math.PI * 2, true)
    ctx.closePath()
}

/** `scale`: pixels to a layout unit. `surface`: what is behind the marks,
 *  null for a transparent picture. */
export function paintChart(ctx: Canvas2DContext, shapes: readonly ChartShape[], scale: number, surface: string | null): void {
    const k = scale
    ctx.textBaseline = "alphabetic"
    for (const s of shapes) {
        ctx.fillStyle = s.color
        switch (s.kind) {
            case "rect": {
                const [x0, y0, x1, y1] = [s.x * k, s.y * k, (s.x + s.w) * k, (s.y + s.h) * k]
                const [tl, tr, br, bl] = s.radii.map(r => r * k)
                ctx.beginPath()
                arc(ctx, x0 + tl, y0 + tl, tl, Math.PI, Math.PI * 1.5, true)
                arc(ctx, x1 - tr, y0 + tr, tr, -Math.PI / 2, 0, false)
                arc(ctx, x1 - br, y1 - br, br, 0, Math.PI / 2, false)
                arc(ctx, x0 + bl, y1 - bl, bl, Math.PI / 2, Math.PI, false)
                ctx.closePath()
                ctx.fill()
                break
            }
            case "rule": {
                const w = RULE * k
                if (s.x1 === s.x2) ctx.fillRect(s.x1 * k - w / 2, Math.min(s.y1, s.y2) * k, w, Math.abs(s.y2 - s.y1) * k)
                else ctx.fillRect(Math.min(s.x1, s.x2) * k, s.y1 * k - w / 2, Math.abs(s.x2 - s.x1) * k, w)
                break
            }
            case "polyline": {
                // A band for each stretch and a disc at each point, one fill.
                const half = (LINE * k) / 2
                ctx.beginPath()
                s.points.forEach((p, i) => {
                    const q = s.points[i + 1]
                    circle(ctx, p.x * k, p.y * k, half)
                    if (!q) return
                    const long = Math.hypot(q.x - p.x, q.y - p.y) || 1
                    const nx = (-(q.y - p.y) / long) * half
                    const ny = ((q.x - p.x) / long) * half
                    ctx.moveTo(p.x * k - nx, p.y * k - ny)
                    ctx.lineTo(q.x * k - nx, q.y * k - ny)
                    ctx.lineTo(q.x * k + nx, q.y * k + ny)
                    ctx.lineTo(p.x * k + nx, p.y * k + ny)
                    ctx.closePath()
                })
                ctx.fill()
                break
            }
            case "dot":
                if (surface) {
                    ctx.fillStyle = surface
                    ctx.beginPath()
                    circle(ctx, s.x * k, s.y * k, (s.r + 1.5) * k)
                    ctx.fill()
                    ctx.fillStyle = s.color
                }
                ctx.beginPath()
                circle(ctx, s.x * k, s.y * k, s.r * k)
                ctx.fill()
                break
            case "sector": {
                // The gap has one width from inside to outside, so each edge
                // gives up its own angle for it.
                const mid = (s.from + s.to) / 2
                const edge = (r: number): [number, number] => {
                    const a = Math.asin(Math.min(1, s.gap / 2 / r))
                    return [Math.min(mid, s.from + a), Math.max(mid, s.to - a)]
                }
                const [o0, o1] = edge(s.outer)
                const [i0, i1] = edge(s.inner)
                ctx.beginPath()
                arc(ctx, s.cx * k, s.cy * k, s.outer * k, o0, o1, true)
                arc(ctx, s.cx * k, s.cy * k, s.inner * k, i1, i0, false)
                ctx.closePath()
                ctx.fill()
                break
            }
            case "text":
                ctx.font = font(s.size * k, s.weight)
                ctx.textAlign = s.align
                if (s.angle === undefined) {
                    ctx.fillText(s.text, s.x * k, s.y * k)
                    break
                }
                ctx.save()
                ctx.translate(s.x * k, s.y * k)
                ctx.rotate(s.angle)
                ctx.fillText(s.text, 0, 0)
                ctx.restore()
                break
        }
    }
}
