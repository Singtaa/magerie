import type { FontSpec, RoundRectPathSink } from "./types"
// ctx.font parsing and roundRect() geometry (#422 P2, #120), shared by
// context.ts and recorder.ts so both read a font string the same way and
// build roundRect from their own moveTo / lineTo / arcTo (no native op).
//
// parseFont takes only the shorthand SUBSET canvas code uses: optional
// style / weight tokens, a px / pt / em size, then the family list.

export const DEFAULT_FONT_SPEC: FontSpec = {
    sizePx: 10,
    family: "sans-serif",
    weight: 400,
    italic: false,
}

/** Size token: number + px/pt/em (bare rem/`%` etc. are not supported). */
const SIZE_RE = /^(\d+(?:\.\d+)?)(px|pt|em)$/

/**
 * Null without a valid size token: the caller keeps its prior font, as the
 * browser setter does. A line-height suffix (`16px/1.5`) is ignored.
 */
export function parseFont(font: string): FontSpec | null {
    const tokens = font.trim().split(/\s+/)
    if (tokens.length === 0) return null

    let weight = 400
    let italic = false
    let sizePx: number | null = null
    let familyStart = -1

    for (let i = 0; i < tokens.length; i++) {
        const raw = tokens[i]
        const t = raw.includes("/") ? raw.slice(0, raw.indexOf("/")) : raw
        const lower = t.toLowerCase()
        const sizeMatch = SIZE_RE.exec(lower)
        if (sizeMatch) {
            const n = parseFloat(sizeMatch[1])
            const unit = sizeMatch[2]
            sizePx = unit === "pt" ? n * (4 / 3) : unit === "em" ? n * 16 : n
            familyStart = i + 1
            break
        }
        if (lower === "italic" || lower === "oblique") { italic = true; continue }
        if (lower === "bold" || lower === "bolder") { weight = 700; continue }
        if (/^[1-9]00$/.test(lower)) { weight = parseInt(lower, 10); continue }
        // "normal", "small-caps", "lighter" and the like: accepted, no effect.
    }

    if (sizePx === null || sizePx <= 0) return null

    let family = DEFAULT_FONT_SPEC.family
    if (familyStart >= 0 && familyStart < tokens.length) {
        const rest = tokens.slice(familyStart).join(" ")
        const first = rest.split(",")[0].trim().replace(/^["']|["']$/g, "")
        if (first.length > 0) family = first
    }

    return { sizePx, family, weight, italic }
}

/** Drawn text is single-line per the W3C algorithm: tabs, newlines and form
 *  feeds render as spaces. */
export function normalizeDrawnText(text: string): string {
    return String(text).replace(/[\t\n\r\f\v]/g, " ")
}

/**
 * Per-corner radii [topLeft, topRight, bottomRight, bottomLeft], scaled down
 * per spec when adjacent radii overflow a side. Unlike the spec, negative
 * radii and unsupported shapes clamp to 0 instead of throwing.
 */
export function normalizeRoundRectRadii(
    w: number,
    h: number,
    radii: number | ReadonlyArray<number> = 0,
): [number, number, number, number] {
    const list = Array.isArray(radii) ? radii : [radii]
    const r = list.map(v => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0))
    let tl = 0, tr = 0, br = 0, bl = 0
    switch (r.length) {
        case 1: tl = tr = br = bl = r[0]; break
        case 2: tl = br = r[0]; tr = bl = r[1]; break
        case 3: tl = r[0]; tr = bl = r[1]; br = r[2]; break
        default: tl = r[0] ?? 0; tr = r[1] ?? 0; br = r[2] ?? 0; bl = r[3] ?? 0; break
    }
    const absW = Math.abs(w), absH = Math.abs(h)
    // Spec scale-down: no pair of adjacent radii may exceed its side.
    const scale = Math.min(
        1,
        absW / Math.max(1e-6, tl + tr),
        absH / Math.max(1e-6, tr + br),
        absW / Math.max(1e-6, br + bl),
        absH / Math.max(1e-6, bl + tl),
    )
    return [tl * scale, tr * scale, br * scale, bl * scale]
}

/**
 * Clockwise from the top edge. A zero-radius corner is a plain lineTo, not
 * an arcTo with r = 0.
 */
export function emitRoundRectPath(
    sink: RoundRectPathSink,
    x: number,
    y: number,
    w: number,
    h: number,
    radii: number | ReadonlyArray<number> = 0,
): void {
    const [tl, tr, br, bl] = normalizeRoundRectRadii(w, h, radii)
    const x2 = x + w, y2 = y + h
    sink.moveTo(x + tl, y)
    if (tr > 0) {
        sink.lineTo(x2 - tr, y)
        sink.arcTo(x2, y, x2, y + tr, tr)
    } else {
        sink.lineTo(x2, y)
    }
    if (br > 0) {
        sink.lineTo(x2, y2 - br)
        sink.arcTo(x2, y2, x2 - br, y2, br)
    } else {
        sink.lineTo(x2, y2)
    }
    if (bl > 0) {
        sink.lineTo(x + bl, y2)
        sink.arcTo(x, y2, x, y2 - bl, bl)
    } else {
        sink.lineTo(x, y2)
    }
    if (tl > 0) {
        sink.lineTo(x, y + tl)
        sink.arcTo(x, y, x + tl, y, tl)
    } else {
        sink.lineTo(x, y)
    }
    sink.closePath()
}
