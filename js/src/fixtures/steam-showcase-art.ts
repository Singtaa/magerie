// The Steam showcase paintings as deterministic stroke lists (same seed, same
// painting, so the fixture rebuilds byte for byte). Deliberately painterly,
// stacked wobbly strokes with the shipped brushes rather than clean fills: the
// shots need VISIBLE brush texture. Coordinates are canvas pixels scaled from
// W x H, so a scene re-rasters at any size without retuning.

import type { PaintLayerSpec, PaintPoint, StrokeSpec } from "./headlessPainter"
import { mulberry32 } from "../utils"

// Ids from assets/mal/library.mage (rebuild-mal.ts).
const PAINT = "mal-paint-brush"
const CHALK = "mal-chalk-brush"
const AIRBRUSH = "mal-airbrush-brush"
const PENCIL = "mal-pencil-brush"
const PEN = "mal-pen-brush"

function toRgb(hex: string): [number, number, number] {
    const n = parseInt(hex.slice(1), 16)
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}
function toHex(r: number, g: number, b: number): string {
    const c = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")
    return `#${c(r)}${c(g)}${c(b)}`
}
function mix(a: string, b: string, t: number): string {
    const A = toRgb(a), B = toRgb(b)
    return toHex(A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t)
}
/** Multi-stop ramp, t in 0..1. */
function ramp(stops: Array<[number, string]>, t: number): string {
    if (t <= stops[0][0]) return stops[0][1]
    for (let i = 1; i < stops.length; i++) {
        if (t <= stops[i][0]) {
            const [t0, c0] = stops[i - 1]
            const [t1, c1] = stops[i]
            return mix(c0, c1, (t - t0) / (t1 - t0))
        }
    }
    return stops[stops.length - 1][1]
}
/** Lighten (+) / darken (-) by a fraction. */
function shade(hex: string, amount: number): string {
    return amount >= 0 ? mix(hex, "#ffffff", amount) : mix(hex, "#000000", -amount)
}

/** Pressure envelope: soft in, full body, soft out. */
function taper(i: number, n: number, body = 0.85): number {
    const t = n <= 1 ? 1 : i / (n - 1)
    const inK = Math.min(1, t / 0.15)
    const outK = Math.min(1, (1 - t) / 0.2)
    return 0.3 + (body - 0.3) * Math.min(inK, outK)
}

/** A straight-ish stroke from (x0,y0) to (x1,y1) with a wobble, `n` samples. */
function wobbleLine(x0: number, y0: number, x1: number, y1: number, wobble: number, rnd: () => number, n = 24, body = 0.85): PaintPoint[] {
    const pts: PaintPoint[] = []
    const phase = rnd() * Math.PI * 2
    const freq = 1.5 + rnd() * 2
    const dx = x1 - x0, dy = y1 - y0
    const len = Math.hypot(dx, dy) || 1
    const nx = -dy / len, ny = dx / len
    for (let i = 0; i < n; i++) {
        const t = i / (n - 1)
        const w = Math.sin(t * Math.PI * freq + phase) * wobble + (rnd() - 0.5) * wobble * 0.4
        pts.push({ x: x0 + dx * t + nx * w, y: y0 + dy * t + ny * w, pressure: taper(i, n, body) })
    }
    return pts
}

/** Points along y = f(x) between x0..x1. */
function curve(x0: number, x1: number, f: (x: number) => number, n: number, body = 0.85): PaintPoint[] {
    const pts: PaintPoint[] = []
    for (let i = 0; i < n; i++) {
        const t = i / (n - 1)
        const x = x0 + (x1 - x0) * t
        pts.push({ x, y: f(x), pressure: taper(i, n, body) })
    }
    return pts
}

/** Closed ellipse outline, optionally starting at an angle. */
function ellipsePoints(cx: number, cy: number, rx: number, ry: number, n: number, rnd?: () => number, wobble = 0, from = 0, to = Math.PI * 2, body = 0.85): PaintPoint[] {
    const pts: PaintPoint[] = []
    for (let i = 0; i <= n; i++) {
        const t = i / n
        const a = from + (to - from) * t
        const w = rnd ? (rnd() - 0.5) * wobble : 0
        pts.push({ x: cx + Math.cos(a) * (rx + w), y: cy + Math.sin(a) * (ry + w), pressure: taper(i, n + 1, body) })
    }
    return pts
}

/** Fill the area BELOW y = top(x) (down to `bottom`) with stacked horizontal
 *  strokes that follow the contour. `color(x, y)` picks the row colour. */
function fillBelow(
    strokes: StrokeSpec[],
    brush: string,
    top: (x: number) => number,
    bottom: number,
    x0: number,
    x1: number,
    rowStep: number,
    size: number,
    color: (x: number, y: number) => string,
    rnd: () => number,
    opacity = 0.95,
): void {
    const minTop = Math.min(...Array.from({ length: 40 }, (_, i) => top(x0 + ((x1 - x0) * i) / 39)))
    for (let y = minTop - size * 0.4; y < bottom + size; y += rowStep) {
        let segStart: number | null = null
        const flush = (xa: number, xb: number) => {
            if (xb - xa < size) return
            // Several overlapping strokes per long row read as separate marks,
            // not one ruler line.
            const pieces = Math.max(1, Math.round((xb - xa) / (420 + rnd() * 240)))
            const pieceLen = (xb - xa) / pieces
            for (let p = 0; p < pieces; p++) {
                const sx = xa + pieceLen * p - (p > 0 ? size * 1.2 : 0)
                const ex = Math.min(xb, xa + pieceLen * (p + 1) + size * 0.6)
                const yy = y + (rnd() - 0.5) * rowStep * 0.5
                strokes.push({
                    brush, size, opacity,
                    color: color((sx + ex) / 2, yy),
                    points: wobbleLine(sx, yy, ex, yy, rowStep * 0.35, rnd, 20),
                })
            }
        }
        const step = 12
        for (let x = x0; x <= x1 + step; x += step) {
            const inside = x <= x1 && y >= top(x)
            if (inside && segStart === null) segStart = x
            if (!inside && segStart !== null) { flush(segStart, Math.min(x, x1)); segStart = null }
        }
        if (segStart !== null) flush(segStart, x1)
    }
}

const GORES = ["#e0392f", "#f6a11c", "#f9d94b", "#fff2cf"]

/** Paint a striped hot-air balloon with basket and ropes into `strokes`.
 *  `scale` sizes the balloon (1 = the hero-illustration size at 1536 px). */
function paintBalloon(strokes: StrokeSpec[], cx: number, cy: number, scale: number, rnd: () => number, light: StrokeSpec[] | null): void {
    const rx = 150 * scale
    const ry = 195 * scale
    const N = 12
    // Gores.
    for (let k = 0; k < N; k++) {
        const u = -1 + (2 * (k + 0.5)) / N
        const base = GORES[k % GORES.length]
        // Right side catches the sun, left side sits in shadow.
        const col = shade(base, u * 0.18 - 0.05)
        const pts: PaintPoint[] = []
        const n = 26
        for (let i = 0; i < n; i++) {
            const v = -0.96 + (1.92 * i) / (n - 1)
            const w = Math.sqrt(Math.max(0, 1 - v * v))
            pts.push({ x: cx + u * rx * w, y: cy + v * ry, pressure: 0.55 + 0.45 * w })
        }
        strokes.push({ brush: PAINT, color: col, size: (rx / N) * 1.25, opacity: 0.97, points: pts })
    }
    // Seams, so the envelope reads as panels.
    for (let k = 1; k < N; k++) {
        const u = -1 + (2 * k) / N
        const pts: PaintPoint[] = []
        const n = 18
        for (let i = 0; i < n; i++) {
            const v = -0.94 + (1.88 * i) / (n - 1)
            const w = Math.sqrt(Math.max(0, 1 - v * v))
            pts.push({ x: cx + u * rx * w, y: cy + v * ry, pressure: 0.5 + 0.4 * w })
        }
        strokes.push({ brush: PENCIL, color: "#7a2418", size: 3 * scale, opacity: 0.55, points: pts })
    }
    // Mouth.
    const mouthY = cy + ry * 0.98
    const throatY = cy + ry + 55 * scale
    for (let k = 0; k < 4; k++) {
        const u = -0.6 + (1.2 * (k + 0.5)) / 4
        strokes.push({
            brush: PAINT, color: shade(GORES[(k + 1) % 4], -0.15), size: 12 * scale, opacity: 0.95,
            points: wobbleLine(cx + u * rx * 0.55, mouthY - 10 * scale, cx + u * rx * 0.22, throatY, 1, rnd, 10),
        })
    }
    // A pencil contour keeps the silhouette crisp.
    strokes.push({ brush: PENCIL, color: "#5a2a1a", size: 4 * scale, opacity: 0.8, points: ellipsePoints(cx, cy, rx, ry, 64, rnd, 2 * scale, -Math.PI / 2, Math.PI * 1.5) })
    // Basket.
    const bw = 62 * scale, bh = 46 * scale
    const by = throatY + 60 * scale
    for (let y = by - bh / 2; y <= by + bh / 2; y += 7 * scale) {
        strokes.push({ brush: PAINT, color: mix("#7a4a22", "#4a2b12", (y - (by - bh / 2)) / bh), size: 5 * scale, opacity: 0.95, points: wobbleLine(cx - bw / 2, y, cx + bw / 2, y, 1, rnd, 10) })
    }
    strokes.push({ brush: PENCIL, color: "#3a2416", size: 2.5 * scale, opacity: 0.9, points: [
        { x: cx - bw / 2, y: by - bh / 2 }, { x: cx + bw / 2, y: by - bh / 2 }, { x: cx + bw / 2, y: by + bh / 2 },
        { x: cx - bw / 2, y: by + bh / 2 }, { x: cx - bw / 2, y: by - bh / 2 },
    ].map(p => ({ ...p, pressure: 0.8 })) })
    // Ropes.
    for (const [ux, bx] of [[-0.22, -0.45], [-0.08, -0.15], [0.08, 0.15], [0.22, 0.45]] as const) {
        strokes.push({ brush: PEN, color: "#3a2416", size: 1.6 * scale, opacity: 0.9, points: wobbleLine(cx + ux * rx, throatY, cx + bx * bw, by - bh / 2, 0.5, rnd, 8, 0.7) })
    }
    // Sunlit-flank highlights, on their own layer in the hero.
    if (light) {
        light.push({ brush: CHALK, color: "#fff6dc", size: 9 * scale, opacity: 0.55, points: ellipsePoints(cx, cy, rx * 0.78, ry * 0.8, 22, rnd, 3 * scale, -Math.PI * 0.42, Math.PI * 0.3, 0.7) })
        light.push({ brush: CHALK, color: "#ffe6a8", size: 6 * scale, opacity: 0.45, points: ellipsePoints(cx, cy, rx * 0.62, ry * 0.66, 16, rnd, 2 * scale, -Math.PI * 0.35, Math.PI * 0.15, 0.6) })
    }
}

const SKY: Array<[number, string]> = [
    [0.0, "#2b1e5a"], [0.28, "#6b2d6e"], [0.52, "#c44a6e"], [0.74, "#f07a3a"], [0.9, "#ffc457"], [1.0, "#ffe9a3"],
]

export function sunsetBalloonLayers(W: number, H: number): PaintLayerSpec[] {
    const rnd = mulberry32(20260907)
    const horizon = H * 0.64
    const sunX = W * 0.68, sunY = H * 0.575

    // Sky.
    const sky: StrokeSpec[] = []
    const bandSize = H * 0.032
    for (let y = -bandSize; y < horizon + bandSize; y += bandSize * 0.72) {
        const t = Math.max(0, Math.min(1, y / horizon))
        const pieces = 3 + Math.floor(rnd() * 2)
        const pieceLen = (W + bandSize * 4) / pieces
        for (let p = 0; p < pieces; p++) {
            const sx = -bandSize * 2 + pieceLen * p - (p > 0 ? bandSize : 0)
            const ex = sx + pieceLen + bandSize * 1.5
            const yy = y + (rnd() - 0.5) * bandSize * 0.5
            const col = shade(ramp(SKY, t), (rnd() - 0.5) * 0.08)
            sky.push({ brush: PAINT, color: col, size: bandSize, opacity: 0.92, points: wobbleLine(sx, yy, ex, yy, bandSize * 0.3, rnd, 22) })
        }
    }
    for (let r = H * 0.26; r > H * 0.06; r *= 0.78) {
        sky.push({ brush: AIRBRUSH, color: "#ffd98a", size: r * 0.9, opacity: 0.14, points: ellipsePoints(sunX, sunY, r * 0.35, r * 0.3, 14, rnd, r * 0.05, 0, Math.PI * 2, 1) })
    }
    const sunR = H * 0.075
    for (let r = sunR; r > 4; r -= sunR / 6) {
        sky.push({ brush: PAINT, color: mix("#ffe38a", "#fff8dc", 1 - r / sunR), size: sunR / 4, opacity: 0.95, points: ellipsePoints(sunX, sunY, r, r, 28, rnd, 1.5, 0, Math.PI * 2, 1) })
    }
    // Clouds.
    for (let i = 0; i < 9; i++) {
        const y = H * (0.14 + rnd() * 0.32)
        const x = rnd() * W * 0.8
        const len = W * (0.12 + rnd() * 0.22)
        const t = y / horizon
        const under = mix("#ffb37a", "#ffd9c2", rnd())
        const over = mix(ramp(SKY, t), "#f7a8bd", 0.55)
        sky.push({ brush: PAINT, color: over, size: H * 0.02, opacity: 0.8, points: wobbleLine(x, y, x + len, y - H * 0.008, H * 0.006, rnd, 18) })
        sky.push({ brush: PAINT, color: under, size: H * 0.012, opacity: 0.85, points: wobbleLine(x + len * 0.1, y + H * 0.012, x + len * 0.95, y + H * 0.006, H * 0.004, rnd, 14) })
    }
    // Horizon haze.
    sky.push({ brush: AIRBRUSH, color: "#ffb36b", size: H * 0.12, opacity: 0.22, points: wobbleLine(-W * 0.1, horizon - H * 0.03, W * 1.1, horizon - H * 0.03, H * 0.01, rnd, 20, 1) })

    // Hills, back to front.
    const hills: StrokeSpec[] = []
    const ridges: Array<{ base: number; amp: number; freq: number; phase: number; color: string; ridge: string }> = [
        { base: horizon + H * 0.02, amp: H * 0.05, freq: 1.7, phase: 0.6, color: "#5b3f86", ridge: "#9a6cc4" },
        { base: horizon + H * 0.12, amp: H * 0.06, freq: 1.2, phase: 2.9, color: "#8f3f6a", ridge: "#d47c9a" },
        { base: horizon + H * 0.24, amp: H * 0.05, freq: 0.9, phase: 4.4, color: "#2b1c3f", ridge: "#5a4070" },
    ]
    for (const r of ridges) {
        const top = (x: number) => r.base + Math.sin((x / W) * Math.PI * 2 * r.freq + r.phase) * r.amp + Math.sin((x / W) * Math.PI * 2 * r.freq * 2.7 + r.phase * 1.3) * r.amp * 0.25
        fillBelow(hills, PAINT, top, H, -H * 0.05, W + H * 0.05, H * 0.022, H * 0.03,
            (x, y) => shade(mix(r.color, r.ridge, Math.max(0, 1 - (y - top(x)) / (H * 0.12))), (rnd() - 0.5) * 0.08), rnd)
        // Ridge line catching the low sun.
        hills.push({ brush: CHALK, color: r.ridge, size: H * 0.008, opacity: 0.55, points: curve(-H * 0.02, W + H * 0.02, x => top(x) - H * 0.002, 60, 0.7) })
    }

    // Balloon, then Light (rim highlights, sparkles, birds).
    const balloon: StrokeSpec[] = []
    const light: StrokeSpec[] = []
    paintBalloon(balloon, W * 0.33, H * 0.3, W / 1536, rnd, light)
    for (let i = 0; i < 14; i++) {
        const x = rnd() * W, y = rnd() * H * 0.3
        light.push({ brush: AIRBRUSH, color: "#fff7e0", size: 4 + rnd() * 5, opacity: 0.7, points: [{ x, y, pressure: 1 }, { x: x + 1, y: y + 1, pressure: 1 }] })
    }
    for (let i = 0; i < 5; i++) {
        const x = W * (0.5 + rnd() * 0.4), y = H * (0.2 + rnd() * 0.2), s = 8 + rnd() * 8
        light.push({ brush: PENCIL, color: "#3a2450", size: 2, opacity: 0.85, points: [
            { x: x - s, y: y - s * 0.3, pressure: 0.6 }, { x, y: y + s * 0.2, pressure: 0.9 }, { x: x + s, y: y - s * 0.35, pressure: 0.6 },
        ] })
    }

    return [
        { id: "layer-sky", name: "Sky", base: "#3a2a6a", strokes: sky },
        { id: "layer-hills", name: "Hills", strokes: hills },
        { id: "layer-balloon", name: "Balloon", strokes: balloon },
        { id: "layer-light", name: "Light", strokes: light },
    ]
}

// The input for the Remove Background shot.
export function balloonStudyLayers(W: number, H: number): PaintLayerSpec[] {
    const rnd = mulberry32(7331)
    const paper: StrokeSpec[] = []
    // A real painted sheet, not a flat fill: that is what the cutout has to
    // separate.
    for (let y = H * 0.05; y < H; y += H * 0.09) {
        paper.push({ brush: CHALK, color: mix("#fbf6ec", "#efe3cc", rnd()), size: H * 0.035, opacity: 0.35, points: wobbleLine(-W * 0.05, y, W * 1.05, y + (rnd() - 0.5) * H * 0.02, H * 0.006, rnd, 18) })
    }
    const balloon: StrokeSpec[] = []
    paintBalloon(balloon, W * 0.5, H * 0.38, W / 1024 * 1.35, rnd, balloon)
    return [
        { id: "layer-paper", name: "Paper", base: "#fbf6ec", strokes: paper },
        { id: "layer-balloon", name: "Balloon", strokes: balloon },
    ]
}

export const BOUNCING_BALL_FRAMES = 8

/** One transparent pencil layer per frame (paper comes from the node). */
export function bouncingBallFrames(W: number, H: number): StrokeSpec[][] {
    const frames: StrokeSpec[][] = []
    const ground = H * 0.83
    const r = W * 0.075
    for (let f = 0; f < BOUNCING_BALL_FRAMES; f++) {
        const rnd = mulberry32(1000 + f)
        const strokes: StrokeSpec[] = []
        const t = f / (BOUNCING_BALL_FRAMES - 1)
        const x = W * 0.16 + (W * 0.68) * t
        const arc = Math.abs(Math.sin(t * Math.PI))
        const squash = arc < 0.12 ? 1 - (0.12 - arc) * 2.4 : 1     // flatten on contact
        const ry = r * squash
        const rx = r / squash
        const cy = ground - ry
        // Ground.
        strokes.push({ brush: PEN, color: "#4a4a4a", size: 3, opacity: 0.9, points: wobbleLine(W * 0.06, ground + 4, W * 0.94, ground + 6, 2, rnd, 20, 1) })
        // Motion arc.
        for (let d = 1; d <= 3; d++) {
            const tt = t - d * 0.045
            if (tt < 0) break
            const ax = W * 0.16 + (W * 0.68) * tt
            const ay = ground - r - (H * 0.42) * Math.abs(Math.sin(tt * Math.PI))
            strokes.push({ brush: PEN, color: "#9a9a9a", size: 2.5, opacity: 0.8 - d * 0.15, points: wobbleLine(ax - 12, ay, ax + 12, ay - 2, 1, rnd, 6, 1) })
        }
        const by = cy - (H * 0.42) * arc
        // Contour, drawn twice like a real sketch.
        strokes.push({ brush: PEN, color: "#2e2e2e", size: 4, opacity: 1, points: ellipsePoints(x, by, rx, ry, 40, rnd, 2.5, -Math.PI * 0.6, Math.PI * 1.45, 1) })
        strokes.push({ brush: PENCIL, color: "#2e2e2e", size: 6, opacity: 0.9, points: ellipsePoints(x, by, rx * 1.02, ry * 1.02, 36, rnd, 3, Math.PI * 0.3, Math.PI * 2.2, 1) })
        // Hatching.
        for (let h = 0; h < 6; h++) {
            const a0 = Math.PI * (0.55 + h * 0.07)
            const rr = rx * (0.55 + h * 0.07)
            strokes.push({ brush: PENCIL, color: "#5a5a5a", size: 5, opacity: 0.85, points: ellipsePoints(x, by, rr, ry * (rr / rx), 10, rnd, 1.5, a0, a0 + Math.PI * 0.45, 1) })
        }
        // Cast shadow.
        const shadowW = rx * (0.6 + 0.5 * (1 - arc))
        for (let k = 0; k < 3; k++) strokes.push({ brush: PENCIL, color: "#7a7a7a", size: 7, opacity: 0.5 + 0.3 * (1 - arc), points: ellipsePoints(x, ground + 5, shadowW * (1 - k * 0.25), 6 - k, 16, rnd, 1.5, 0, Math.PI * 2, 1) })
        frames.push(strokes)
    }
    return frames
}
