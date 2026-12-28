// SVG colour values (#619): CSS colour strings for the importer.

import { parseHex, hslToRgb } from "../utils"

const NAMED_COLORS: Record<string, string> = {
    aliceblue: "#f0f8ff", antiquewhite: "#faebd7", aqua: "#00ffff", aquamarine: "#7fffd4", azure: "#f0ffff",
    beige: "#f5f5dc", bisque: "#ffe4c4", black: "#000000", blanchedalmond: "#ffebcd", blue: "#0000ff",
    blueviolet: "#8a2be2", brown: "#a52a2a", burlywood: "#deb887", cadetblue: "#5f9ea0", chartreuse: "#7fff00",
    chocolate: "#d2691e", coral: "#ff7f50", cornflowerblue: "#6495ed", cornsilk: "#fff8dc", crimson: "#dc143c",
    cyan: "#00ffff", darkblue: "#00008b", darkcyan: "#008b8b", darkgoldenrod: "#b8860b", darkgray: "#a9a9a9",
    darkgreen: "#006400", darkgrey: "#a9a9a9", darkkhaki: "#bdb76b", darkmagenta: "#8b008b", darkolivegreen: "#556b2f",
    darkorange: "#ff8c00", darkorchid: "#9932cc", darkred: "#8b0000", darksalmon: "#e9967a", darkseagreen: "#8fbc8f",
    darkslateblue: "#483d8b", darkslategray: "#2f4f4f", darkslategrey: "#2f4f4f", darkturquoise: "#00ced1",
    darkviolet: "#9400d3", deeppink: "#ff1493", deepskyblue: "#00bfff", dimgray: "#696969", dimgrey: "#696969",
    dodgerblue: "#1e90ff", firebrick: "#b22222", floralwhite: "#fffaf0", forestgreen: "#228b22", fuchsia: "#ff00ff",
    gainsboro: "#dcdcdc", ghostwhite: "#f8f8ff", gold: "#ffd700", goldenrod: "#daa520", gray: "#808080",
    green: "#008000", greenyellow: "#adff2f", grey: "#808080", honeydew: "#f0fff0", hotpink: "#ff69b4",
    indianred: "#cd5c5c", indigo: "#4b0082", ivory: "#fffff0", khaki: "#f0e68c", lavender: "#e6e6fa",
    lavenderblush: "#fff0f5", lawngreen: "#7cfc00", lemonchiffon: "#fffacd", lightblue: "#add8e6", lightcoral: "#f08080",
    lightcyan: "#e0ffff", lightgoldenrodyellow: "#fafad2", lightgray: "#d3d3d3", lightgreen: "#90ee90", lightgrey: "#d3d3d3",
    lightpink: "#ffb6c1", lightsalmon: "#ffa07a", lightseagreen: "#20b2aa", lightskyblue: "#87cefa", lightslategray: "#778899",
    lightslategrey: "#778899", lightsteelblue: "#b0c4de", lightyellow: "#ffffe0", lime: "#00ff00", limegreen: "#32cd32",
    linen: "#faf0e6", magenta: "#ff00ff", maroon: "#800000", mediumaquamarine: "#66cdaa", mediumblue: "#0000cd",
    mediumorchid: "#ba55d3", mediumpurple: "#9370db", mediumseagreen: "#3cb371", mediumslateblue: "#7b68ee",
    mediumspringgreen: "#00fa9a", mediumturquoise: "#48d1cc", mediumvioletred: "#c71585", midnightblue: "#191970",
    mintcream: "#f5fffa", mistyrose: "#ffe4e1", moccasin: "#ffe4b5", navajowhite: "#ffdead", navy: "#000080",
    oldlace: "#fdf5e6", olive: "#808000", olivedrab: "#6b8e23", orange: "#ffa500", orangered: "#ff4500",
    orchid: "#da70d6", palegoldenrod: "#eee8aa", palegreen: "#98fb98", paleturquoise: "#afeeee", palevioletred: "#db7093",
    papayawhip: "#ffefd5", peachpuff: "#ffdab9", peru: "#cd853f", pink: "#ffc0cb", plum: "#dda0dd",
    powderblue: "#b0e0e6", purple: "#800080", rebeccapurple: "#663399", red: "#ff0000", rosybrown: "#bc8f8f",
    royalblue: "#4169e1", saddlebrown: "#8b4513", salmon: "#fa8072", sandybrown: "#f4a460", seagreen: "#2e8b57",
    seashell: "#fff5ee", sienna: "#a0522d", silver: "#c0c0c0", skyblue: "#87ceeb", slateblue: "#6a5acd",
    slategray: "#708090", slategrey: "#708090", snow: "#fffafa", springgreen: "#00ff7f", steelblue: "#4682b4",
    tan: "#d2b48c", teal: "#008080", thistle: "#d8bfd8", tomato: "#ff6347", turquoise: "#40e0d0",
    violet: "#ee82ee", wheat: "#f5deb3", white: "#ffffff", whitesmoke: "#f5f5f5", yellow: "#ffff00",
    yellowgreen: "#9acd32",
}

/** Parse a CSS colour to {r,g,b,a} in 0-255 / 0-1. `none` and `transparent`
 *  return null. Unknown values return null too (the caller treats the paint
 *  as absent rather than guessing black). Exported for tests. */
export function parseColor(value: string): { r: number; g: number; b: number; a: number } | null {
    const v = value.trim().toLowerCase()
    if (v === "" || v === "none" || v === "transparent") return null
    if (v[0] === "#") {
        const c = parseHex(v)
        return c ? { r: clamp255(c.r * 255), g: clamp255(c.g * 255), b: clamp255(c.b * 255), a: c.a } : null
    }
    const fn = /^(rgba?|hsla?)\s*\((.*)\)$/.exec(v)
    if (fn) {
        const parts = fn[2].split(/[\s,\/]+/).filter(p => p.length > 0)
        if (parts.length < 3) return null
        const channel = (p: string, max: number): number => {
            if (p.endsWith("%")) return (parseFloat(p) / 100) * max
            return parseFloat(p)
        }
        const alpha = parts.length >= 4 ? (parts[3].endsWith("%") ? parseFloat(parts[3]) / 100 : parseFloat(parts[3])) : 1
        if (fn[1].startsWith("rgb")) {
            const r = channel(parts[0], 255), g = channel(parts[1], 255), b = channel(parts[2], 255)
            if (![r, g, b].every(Number.isFinite)) return null
            return { r: clamp255(r), g: clamp255(g), b: clamp255(b), a: clamp01(Number.isFinite(alpha) ? alpha : 1) }
        }
        const h = parseFloat(parts[0]), s = channel(parts[1], 1), l = channel(parts[2], 1)
        if (![h, s, l].every(Number.isFinite)) return null
        const c = hslToRgb((((h % 360) + 360) % 360) / 360, s, l)
        return { r: clamp255(c.r * 255), g: clamp255(c.g * 255), b: clamp255(c.b * 255), a: clamp01(Number.isFinite(alpha) ? alpha : 1) }
    }
    const named = NAMED_COLORS[v]
    if (named) return parseColor(named)
    return null
}

function clamp255(n: number): number { return Math.max(0, Math.min(255, Math.round(n))) }
export function clamp01(n: number): number { return Math.max(0, Math.min(1, n)) }

/** "#rrggbb" or "#rrggbbaa" (alpha only when < 1). */
export function toHex(c: { r: number; g: number; b: number; a: number }): string {
    const h = (n: number) => n.toString(16).padStart(2, "0")
    const base = `#${h(c.r)}${h(c.g)}${h(c.b)}`
    return c.a >= 1 ? base : base + h(clamp255(c.a * 255))
}
