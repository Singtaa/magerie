import type { HSL, HSV, OKLAB, OKLCH, RGB, RGBA } from "./types"
// The one JS colour module: HSV / HSL / RGB / hex / OKLCH.
//
// Every channel and h/s/l/v is 0-1; colours are objects. Callers scale to
// degrees or 0-255 at the call site (`hslToRgb(deg / 360, s, l)`), so the unit
// shows where the number is used. Hue wraps: any finite h lands on the wheel.
//
// HSL / HSV conversions take an optional `out`: per-pixel loops reuse one
// scratch object. Omit it elsewhere.

export function hsvToRgb(h: number, s: number, v: number, out: RGB = { r: 0, g: 0, b: 0 }): RGB {
    const i = Math.floor(h * 6)
    const f = h * 6 - i
    const p = v * (1 - s)
    const q = v * (1 - f * s)
    const t = v * (1 - (1 - f) * s)
    // Double modulo keeps a negative hue on the wheel.
    switch (((i % 6) + 6) % 6) {
        case 0: out.r = v; out.g = t; out.b = p; break
        case 1: out.r = q; out.g = v; out.b = p; break
        case 2: out.r = p; out.g = v; out.b = t; break
        case 3: out.r = p; out.g = q; out.b = v; break
        case 4: out.r = t; out.g = p; out.b = v; break
        default: out.r = v; out.g = p; out.b = q; break
    }
    return out
}

/** Achromatic: h = 0; black: s = 0. */
export function rgbToHsv(r: number, g: number, b: number, out: HSV = { h: 0, s: 0, v: 0 }): HSV {
    const max = Math.max(r, g, b)
    const min = Math.min(r, g, b)
    const d = max - min

    let h = 0
    if (d !== 0) {
        if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6
        else if (max === g) h = ((b - r) / d + 2) / 6
        else h = ((r - g) / d + 4) / 6
    }
    out.h = h
    out.s = max === 0 ? 0 : d / max
    out.v = max
    return out
}

/** Achromatic: h = s = 0. Mirrors the kernels' `rgb2hsl`, so CPU fallbacks
 *  match the GPU. */
export function rgbToHsl(r: number, g: number, b: number, out: HSL = { h: 0, s: 0, l: 0 }): HSL {
    const max = Math.max(r, g, b)
    const min = Math.min(r, g, b)
    const l = (max + min) / 2
    out.l = l
    if (max === min) {
        out.h = 0
        out.s = 0
        return out
    }
    const d = max - min
    out.s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
    if (max === r) out.h = ((g - b) / d + (g < b ? 6 : 0)) / 6
    else if (max === g) out.h = ((b - r) / d + 2) / 6
    else out.h = ((r - g) / d + 4) / 6
    return out
}

function hueChannel(p: number, q: number, t: number): number {
    if (t < 0) t += 1
    if (t > 1) t -= 1
    if (t < 1 / 6) return p + (q - p) * 6 * t
    if (t < 1 / 2) return q
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6
    return p
}

export function hslToRgb(h: number, s: number, l: number, out: RGB = { r: 0, g: 0, b: 0 }): RGB {
    if (s === 0) {
        out.r = l; out.g = l; out.b = l
        return out
    }
    // In-range hues pass through untouched (1 is a valid alias of 0).
    if (h < 0 || h > 1) h -= Math.floor(h)
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s
    const p = 2 * l - q
    out.r = hueChannel(p, q, h + 1 / 3)
    out.g = hueChannel(p, q, h)
    out.b = hueChannel(p, q, h - 1 / 3)
    return out
}

/**
 * Convert a pure hue (0-1) to its fully saturated RGB color.
 * Equivalent to hsvToRgb(h, 1, 1).
 */
export function hueToRgb(h: number): RGB {
    return hsvToRgb(h, 1, 1)
}

// Hex

function hexDigit(code: number): number {
    if (code >= 48 && code <= 57) return code - 48         // 0-9
    if (code >= 97 && code <= 102) return code - 87        // a-f
    if (code >= 65 && code <= 70) return code - 55         // A-F
    return -1
}

/**
 * The one hex parser: "#rgb", "#rgba", "#rrggbb", "#rrggbbaa" ('#' optional,
 * whitespace trimmed); alpha 1 when absent. Anything else ("none" too): null.
 */
export function parseHex(hex: string): RGBA | null {
    let s = hex.trim()
    if (s.charCodeAt(0) === 35 /* # */) s = s.slice(1)
    const n = s.length
    if (n !== 3 && n !== 4 && n !== 6 && n !== 8) return null
    const short = n <= 4
    const channels = short ? n : n / 2
    let r = 0, g = 0, b = 0, a = 255
    for (let c = 0; c < channels; c++) {
        let v: number
        if (short) {
            const d = hexDigit(s.charCodeAt(c))
            if (d < 0) return null
            v = d * 17
        } else {
            const hi = hexDigit(s.charCodeAt(c * 2))
            const lo = hexDigit(s.charCodeAt(c * 2 + 1))
            if (hi < 0 || lo < 0) return null
            v = hi * 16 + lo
        }
        if (c === 0) r = v
        else if (c === 1) g = v
        else if (c === 2) b = v
        else a = v
    }
    return { r: r / 255, g: g / 255, b: b / 255, a: a / 255 }
}

/** For values that must render (node params, theme colours): junk is opaque
 *  black, not null. */
export function hexToRgba(hex: string): RGBA {
    return parseHex(hex) ?? { r: 0, g: 0, b: 0, a: 1 }
}

/** Junk is black. */
export function hexToRgb(hex: string): RGB {
    const c = parseHex(hex)
    return c ? { r: c.r, g: c.g, b: c.b } : { r: 0, g: 0, b: 0 }
}

/** A hex colour as a CSS rgba() string at alpha `a`. */
export function hexAlpha(hex: string, a: number): string {
    const c = hexToRgb(hex)
    return `rgba(${Math.round(c.r * 255)}, ${Math.round(c.g * 255)}, ${Math.round(c.b * 255)}, ${a})`
}

/**
 * Convert RGB (0-1 range) to hex string "#rrggbb".
 */
export function rgbToHex(r: number, g: number, b: number): string {
    const toHex = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, "0")
    return `#${toHex(r)}${toHex(g)}${toHex(b)}`
}

// OKLCH color space
// OKLCH is a perceptually uniform color space where equal numeric changes
// produce equal perceived changes. This makes it ideal for:
// - Gradient interpolation (no muddy midpoints)
// - Uniform lightness control across hues
// - Predictable color adjustments

/**
 * sRGB (0-1) to linear RGB. Removes gamma encoding.
 */
export function srgbToLinear(v: number): number {
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)
}

/**
 * Linear RGB to sRGB (0-1). Applies gamma encoding.
 */
export function linearToSrgb(v: number): number {
    return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055
}

/**
 * sRGB (0-1) to OKLAB.
 * Reference: Björn Ottosson, https://bottosson.github.io/posts/oklab/
 */
export function srgbToOklab(r: number, g: number, b: number): OKLAB {
    const lr = srgbToLinear(r)
    const lg = srgbToLinear(g)
    const lb = srgbToLinear(b)

    const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb)
    const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb)
    const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb)

    return {
        L: 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
        a: 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
        b: 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
    }
}

/**
 * OKLAB to sRGB (0-1). Values may exceed 0-1 for out-of-gamut colors.
 */
export function oklabToSrgb(L: number, a: number, b: number): { r: number; g: number; b: number } {
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
    const s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3

    return {
        r: linearToSrgb(+4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
        g: linearToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
        b: linearToSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s),
    }
}

/**
 * sRGB (0-1) to OKLCH.
 * Returns { L: 0-1 lightness, C: 0-~0.37 chroma, H: 0-360 hue in degrees }.
 * Achromatic colors return H=0.
 */
export function srgbToOklch(r: number, g: number, b: number): OKLCH {
    const lab = srgbToOklab(r, g, b)
    const C = Math.sqrt(lab.a * lab.a + lab.b * lab.b)
    let H = Math.atan2(lab.b, lab.a) * 180 / Math.PI
    if (H < 0) H += 360
    return { L: lab.L, C, H: C < 1e-4 ? 0 : H }
}

/**
 * OKLCH to sRGB (0-1). Values may exceed 0-1 for out-of-gamut colors.
 * H is in degrees (0-360).
 */
export function oklchToSrgb(L: number, C: number, H: number): { r: number; g: number; b: number } {
    const hRad = H * Math.PI / 180
    return oklabToSrgb(L, C * Math.cos(hRad), C * Math.sin(hRad))
}

/**
 * Clamp an sRGB value to 0-1 range.
 */
export function clampRgb(rgb: { r: number; g: number; b: number }): { r: number; g: number; b: number } {
    return {
        r: Math.max(0, Math.min(1, rgb.r)),
        g: Math.max(0, Math.min(1, rgb.g)),
        b: Math.max(0, Math.min(1, rgb.b)),
    }
}
