// CSS colour strings to 0..1 float RGBA. Not the node-graph colour control's
// `parseColorString`: that one normalises to hex for the editor and accepts
// fewer CSS forms.
//
// Null on bad input: Canvas2D ignores an invalid fillStyle / strokeStyle
// assignment, so callers keep the previous style.

import { parseHex, hslToRgb } from "../utils"
import type { ColorRGBA } from "./types"

const NAMED_COLORS: Record<string, [number, number, number, number]> = {
    transparent: [0, 0, 0, 0],
    black: [0, 0, 0, 1],
    white: [1, 1, 1, 1],
    red: [1, 0, 0, 1],
    green: [0, 0.5019607843, 0, 1],
    blue: [0, 0, 1, 1],
    yellow: [1, 1, 0, 1],
    cyan: [0, 1, 1, 1],
    aqua: [0, 1, 1, 1],
    magenta: [1, 0, 1, 1],
    fuchsia: [1, 0, 1, 1],
    silver: [0.7529411765, 0.7529411765, 0.7529411765, 1],
    gray: [0.5019607843, 0.5019607843, 0.5019607843, 1],
    grey: [0.5019607843, 0.5019607843, 0.5019607843, 1],
    maroon: [0.5019607843, 0, 0, 1],
    olive: [0.5019607843, 0.5019607843, 0, 1],
    lime: [0, 1, 0, 1],
    teal: [0, 0.5019607843, 0.5019607843, 1],
    navy: [0, 0, 0.5019607843, 1],
    purple: [0.5019607843, 0, 0.5019607843, 1],
    orange: [1, 0.6470588235, 0, 1],
    pink: [1, 0.7529411765, 0.7960784314, 1],
    brown: [0.6470588235, 0.1647058824, 0.1647058824, 1],
}

/**
 * Null on unrecognised input. Supported formats:
 *   - #rgb, #rgba, #rrggbb, #rrggbbaa (case-insensitive)
 *   - rgb(r, g, b) / rgba(r, g, b, a) — integers or percentages
 *   - rgb(r g b / a) — modern space-separated form
 *   - hsl(h, s%, l%) / hsla(h, s%, l%, a) — h in degrees (no unit, deg, rad, turn)
 *   - Named colors (24-color basic set + transparent)
 */
export function parseCanvasColor(input: string): ColorRGBA | null {
    if (typeof input !== "string") return null
    const s = input.trim().toLowerCase()
    if (s === "") return null

    if (s in NAMED_COLORS) {
        const [r, g, b, a] = NAMED_COLORS[s]
        return { r, g, b, a }
    }

    if (s.charCodeAt(0) === 35 /* # */) {
        return parseHex(s)
    }

    if (s.startsWith("rgb")) {
        return parseRgbForm(s)
    }

    if (s.startsWith("hsl")) {
        return parseHslForm(s)
    }

    return null
}


// Commas or whitespace; the modern form's slash alpha is split off first.
function splitFunctionArgs(s: string, name: string): { args: string[]; alphaArg: string | null } | null {
    const open = s.indexOf("(")
    if (open === -1 || s.charCodeAt(s.length - 1) !== 41 /* ) */) return null
    const head = s.slice(0, open)
    if (head !== name && head !== `${name}a`) return null
    const inside = s.slice(open + 1, -1).trim()

    let alphaArg: string | null = null
    let body = inside
    const slash = inside.indexOf("/")
    if (slash !== -1) {
        body = inside.slice(0, slash).trim()
        alphaArg = inside.slice(slash + 1).trim()
    }

    const tokens = body.includes(",")
        ? body.split(",").map(t => t.trim()).filter(t => t.length > 0)
        : body.split(/\s+/).filter(t => t.length > 0)

    if (alphaArg === null && tokens.length === 4) {
        alphaArg = tokens[3]
        tokens.length = 3
    }
    return { args: tokens, alphaArg }
}

function parseRgbForm(s: string): ColorRGBA | null {
    const split = splitFunctionArgs(s, "rgb")
    if (!split || split.args.length !== 3) return null
    const r = parseRgbChannel(split.args[0])
    const g = parseRgbChannel(split.args[1])
    const b = parseRgbChannel(split.args[2])
    const a = split.alphaArg !== null ? parseAlpha(split.alphaArg) : 1
    if (r === null || g === null || b === null || a === null) return null
    return { r, g, b, a }
}

function parseRgbChannel(token: string): number | null {
    if (token.endsWith("%")) {
        const n = parseFloat(token.slice(0, -1))
        if (!isFinite(n)) return null
        return clamp01(n / 100)
    }
    const n = parseFloat(token)
    if (!isFinite(n)) return null
    return clamp01(n / 255)
}

function parseAlpha(token: string): number | null {
    if (token.endsWith("%")) {
        const n = parseFloat(token.slice(0, -1))
        if (!isFinite(n)) return null
        return clamp01(n / 100)
    }
    const n = parseFloat(token)
    if (!isFinite(n)) return null
    return clamp01(n)
}

function parseHslForm(s: string): ColorRGBA | null {
    const split = splitFunctionArgs(s, "hsl")
    if (!split || split.args.length !== 3) return null
    const h = parseHue(split.args[0])
    const sat = parsePercent(split.args[1])
    const light = parsePercent(split.args[2])
    const a = split.alphaArg !== null ? parseAlpha(split.alphaArg) : 1
    if (h === null || sat === null || light === null || a === null) return null
    const { r, g, b } = hslToRgb(h, sat, light)
    return { r, g, b, a }
}

function parseHue(token: string): number | null {
    let raw = token
    let scale = 1 / 360
    if (raw.endsWith("turn")) { raw = raw.slice(0, -4); scale = 1 }
    else if (raw.endsWith("rad")) { raw = raw.slice(0, -3); scale = 1 / (Math.PI * 2) }
    else if (raw.endsWith("grad")) { raw = raw.slice(0, -4); scale = 1 / 400 }
    else if (raw.endsWith("deg")) { raw = raw.slice(0, -3); scale = 1 / 360 }
    const n = parseFloat(raw)
    if (!isFinite(n)) return null
    let normalized = n * scale
    normalized = normalized - Math.floor(normalized)
    if (normalized < 0) normalized += 1
    return normalized
}

function parsePercent(token: string): number | null {
    const t = token.endsWith("%") ? token.slice(0, -1) : token
    const n = parseFloat(t)
    if (!isFinite(n)) return null
    return clamp01(n / 100)
}

function clamp01(v: number): number {
    if (v < 0) return 0
    if (v > 1) return 1
    return v
}

