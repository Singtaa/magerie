// Style property schemas and I/O for the inspector's live style editor
//
// Reads computed styles from native elements via getStyle() and typed getters.
// Writes edited values directly to native elements via typed setters.
// Changes bypass React — they're applied immediately but will be overwritten
// on next React re-render (same as browser DevTools behavior).

import type { Element, BoxElement, TextElement, PathElement, ImageElement, Color } from "../magerie"
import { resolveColor } from "../styles"

// Types

export type ValueKind = "number" | "color" | "enum" | "string"

export interface StylePropertyDef {
    key: string
    type: ValueKind
    category: string
    options?: string[]
}

export interface ComputedStyle {
    def: StylePropertyDef
    value: string
    isDefault: boolean
}

export type HostType = "view" | "text" | "path" | "image" | "icon" | "textinput"

// Element type detection

export function getHostType(treeName: string): HostType | null {
    switch (treeName) {
        case "View": return "view"
        case "Text": return "text"
        case "Path": return "path"
        case "Image": return "image"
        case "Icon": return "icon"
        case "TextInput": return "textinput"
        default: return null
    }
}

// Color utilities

export function colorToString(c: Color): string {
    const r = Math.round(c.r * 255)
    const g = Math.round(c.g * 255)
    const b = Math.round(c.b * 255)
    if (c.a < 1) {
        return `rgba(${r}, ${g}, ${b}, ${c.a.toFixed(2)})`
    }
    return "#" + [r, g, b].map(v => v.toString(16).padStart(2, "0")).join("")
}

function isColorObj(val: unknown): val is Color {
    return val !== null && typeof val === "object" &&
        "r" in (val as object) && "g" in (val as object) &&
        "b" in (val as object) && "a" in (val as object)
}

// CSS named colors → hex (subset covering common names)
const NAMED_COLORS: Record<string, string> = {
    black: "#000000", white: "#ffffff", red: "#ff0000", green: "#008000",
    blue: "#0000ff", yellow: "#ffff00", cyan: "#00ffff", magenta: "#ff00ff",
    orange: "#ffa500", purple: "#800080", pink: "#ffc0cb", brown: "#a52a2a",
    gray: "#808080", grey: "#808080", silver: "#c0c0c0", gold: "#ffd700",
    navy: "#000080", teal: "#008080", maroon: "#800000", olive: "#808000",
    lime: "#00ff00", aqua: "#00ffff", fuchsia: "#ff00ff", coral: "#ff7f50",
    salmon: "#fa8072", tomato: "#ff6347", crimson: "#dc143c", indigo: "#4b0082",
    violet: "#ee82ee", khaki: "#f0e68c", plum: "#dda0dd", orchid: "#da70d6",
    turquoise: "#40e0d0", tan: "#d2b48c", sienna: "#a0522d", peru: "#cd853f",
    linen: "#faf0e6", beige: "#f5f5dc", wheat: "#f5deb3", chocolate: "#d2691e",
    firebrick: "#b22222", darkred: "#8b0000", darkgreen: "#006400",
    darkblue: "#00008b", darkcyan: "#008b8b", darkgray: "#a9a9a9",
    darkgrey: "#a9a9a9", darkmagenta: "#8b008b", darkorange: "#ff8c00",
    darkorchid: "#9932cc", darkviolet: "#9400d3", deeppink: "#ff1493",
    deepskyblue: "#00bfff", dodgerblue: "#1e90ff", hotpink: "#ff69b4",
    lightblue: "#add8e6", lightcoral: "#f08080", lightcyan: "#e0ffff",
    lightgray: "#d3d3d3", lightgrey: "#d3d3d3", lightgreen: "#90ee90",
    lightpink: "#ffb6c1", lightyellow: "#ffffe0", mediumblue: "#0000cd",
    royalblue: "#4169e1", skyblue: "#87ceeb", slategray: "#708090",
    slategrey: "#708090", steelblue: "#4682b4", springgreen: "#00ff7f",
    whitesmoke: "#f5f5f5", yellowgreen: "#9acd32",
}

/**
 * Resolve a user-typed color string to a native Color.
 * Adds CSS named color support on top of resolveColor() (which handles
 * hex, rgba, and "transparent"). resolveColor itself validates hex format
 * before calling native code, so invalid strings return undefined rather
 * than crashing.
 */
function safeResolveColor(value: string): Color | undefined {
    if (!value) return undefined
    const v = value.trim().toLowerCase()
    // Named CSS color → hex
    const named = NAMED_COLORS[v]
    if (named) return resolveColor(named)
    // Everything else (hex, rgba, transparent) — resolveColor validates
    return resolveColor(v)
}

// Reverse enum maps (native enum number → display string)
// Built lazily from magerie.* namespace at first access.

let _enumMaps: {
    forward: Record<string, Record<string, number>>
    reverse: Record<string, Record<number, string>>
} | null = null

function getEnumMaps() {
    if (_enumMaps) return _enumMaps

    const pairs: Record<string, Record<string, number>> = {
        flexDirection: {
            "column": magerie.FlexDirection.Column,
            "column-reverse": magerie.FlexDirection.ColumnReverse,
            "row": magerie.FlexDirection.Row,
            "row-reverse": magerie.FlexDirection.RowReverse,
        },
        justifyContent: {
            "flex-start": magerie.Justify.FlexStart,
            "flex-end": magerie.Justify.FlexEnd,
            "center": magerie.Justify.Center,
            "space-between": magerie.Justify.SpaceBetween,
            "space-around": magerie.Justify.SpaceAround,
            "space-evenly": magerie.Justify.SpaceEvenly,
        },
        alignItems: {
            "flex-start": magerie.Align.FlexStart,
            "flex-end": magerie.Align.FlexEnd,
            "center": magerie.Align.Center,
            "stretch": magerie.Align.Stretch,
            "baseline": magerie.Align.Baseline,
        },
        alignSelf: {
            "auto": magerie.Align.Auto,
            "flex-start": magerie.Align.FlexStart,
            "flex-end": magerie.Align.FlexEnd,
            "center": magerie.Align.Center,
            "stretch": magerie.Align.Stretch,
            "baseline": magerie.Align.Baseline,
        },
        flexWrap: {
            "nowrap": magerie.FlexWrap.NoWrap,
            "wrap": magerie.FlexWrap.Wrap,
            "wrap-reverse": magerie.FlexWrap.WrapReverse,
        },
        overflow: {
            "visible": magerie.Overflow.Visible,
            "hidden": magerie.Overflow.Hidden,
        },
        position: {
            "relative": magerie.Position.Relative,
            "absolute": magerie.Position.Absolute,
            "fixed": magerie.Position.Fixed,
        },
    }

    const reverse: Record<string, Record<number, string>> = {}
    for (const [key, map] of Object.entries(pairs)) {
        reverse[key] = {}
        for (const [name, val] of Object.entries(map)) {
            reverse[key][val] = name
        }
    }

    _enumMaps = { forward: pairs, reverse }
    return _enumMaps
}

function reverseEnum(enumKey: string, value: number): string {
    return getEnumMaps().reverse[enumKey]?.[value] ?? String(value)
}

function forwardEnum(enumKey: string, value: string): number | undefined {
    return getEnumMaps().forward[enumKey]?.[value]
}

// Font weight maps

let _fontWeightReverse: Record<number, string> | null = null
let _fontWeightForward: Record<string, number> | null = null

function getFontWeightMaps() {
    if (_fontWeightReverse) return { reverse: _fontWeightReverse, forward: _fontWeightForward! }

    const fw = magerie.FontWeight
    const pairs: [string, number][] = [
        ["thin", fw.Thin], ["extralight", fw.ExtraLight], ["light", fw.Light],
        ["normal", fw.Regular], ["medium", fw.Medium], ["semibold", fw.SemiBold],
        ["bold", fw.Bold], ["extrabold", fw.ExtraBold], ["black", fw.Black],
    ]

    _fontWeightReverse = {}
    _fontWeightForward = {}
    for (const [name, val] of pairs) {
        _fontWeightReverse[val] = name
        _fontWeightForward[name] = val
    }
    return { reverse: _fontWeightReverse, forward: _fontWeightForward }
}

// Property definitions per element type

const VIEW_PROPS: StylePropertyDef[] = [
    // Dimensions
    { key: "width", type: "number", category: "Dimensions" },
    { key: "height", type: "number", category: "Dimensions" },
    { key: "minWidth", type: "number", category: "Dimensions" },
    { key: "minHeight", type: "number", category: "Dimensions" },
    { key: "maxWidth", type: "number", category: "Dimensions" },
    { key: "maxHeight", type: "number", category: "Dimensions" },
    // Spacing
    { key: "paddingTop", type: "number", category: "Spacing" },
    { key: "paddingRight", type: "number", category: "Spacing" },
    { key: "paddingBottom", type: "number", category: "Spacing" },
    { key: "paddingLeft", type: "number", category: "Spacing" },
    { key: "marginTop", type: "number", category: "Spacing" },
    { key: "marginRight", type: "number", category: "Spacing" },
    { key: "marginBottom", type: "number", category: "Spacing" },
    { key: "marginLeft", type: "number", category: "Spacing" },
    { key: "gap", type: "number", category: "Spacing" },
    // Flex Container
    { key: "flexDirection", type: "enum", category: "Flexbox", options: ["column", "column-reverse", "row", "row-reverse"] },
    { key: "justifyContent", type: "enum", category: "Flexbox", options: ["flex-start", "flex-end", "center", "space-between", "space-around", "space-evenly"] },
    { key: "alignItems", type: "enum", category: "Flexbox", options: ["flex-start", "flex-end", "center", "stretch", "baseline"] },
    { key: "flexWrap", type: "enum", category: "Flexbox", options: ["nowrap", "wrap", "wrap-reverse"] },
    // Flex Item
    { key: "flexGrow", type: "number", category: "Flex Item" },
    { key: "flexShrink", type: "number", category: "Flex Item" },
    { key: "flexBasis", type: "number", category: "Flex Item" },
    { key: "alignSelf", type: "enum", category: "Flex Item", options: ["auto", "flex-start", "flex-end", "center", "stretch", "baseline"] },
    // Position
    { key: "position", type: "enum", category: "Position", options: ["relative", "absolute", "fixed"] },
    { key: "top", type: "number", category: "Position" },
    { key: "right", type: "number", category: "Position" },
    { key: "bottom", type: "number", category: "Position" },
    { key: "left", type: "number", category: "Position" },
    // Appearance
    { key: "backgroundColor", type: "color", category: "Appearance" },
    { key: "opacity", type: "number", category: "Appearance" },
    { key: "borderColor", type: "color", category: "Appearance" },
    { key: "borderWidth", type: "number", category: "Appearance" },
    { key: "borderRadius", type: "number", category: "Appearance" },
    { key: "overflow", type: "enum", category: "Appearance", options: ["visible", "hidden"] },
    // Effects
    { key: "blur", type: "number", category: "Effects" },
    { key: "backdropBlur", type: "number", category: "Effects" },
]

const TEXT_PROPS: StylePropertyDef[] = [
    // Typography
    { key: "color", type: "color", category: "Typography" },
    { key: "fontSize", type: "number", category: "Typography" },
    { key: "fontWeight", type: "enum", category: "Typography", options: ["thin", "extralight", "light", "normal", "medium", "semibold", "bold", "extrabold", "black"] },
    { key: "fontFamily", type: "string", category: "Typography" },
    { key: "letterSpacing", type: "number", category: "Typography" },
    { key: "lineHeight", type: "number", category: "Typography" },
    { key: "numberOfLines", type: "number", category: "Typography" },
    // Layout
    { key: "width", type: "number", category: "Layout" },
    { key: "height", type: "number", category: "Layout" },
    { key: "opacity", type: "number", category: "Layout" },
    // Spacing
    { key: "paddingTop", type: "number", category: "Spacing" },
    { key: "paddingRight", type: "number", category: "Spacing" },
    { key: "paddingBottom", type: "number", category: "Spacing" },
    { key: "paddingLeft", type: "number", category: "Spacing" },
    { key: "marginTop", type: "number", category: "Spacing" },
    { key: "marginRight", type: "number", category: "Spacing" },
    { key: "marginBottom", type: "number", category: "Spacing" },
    { key: "marginLeft", type: "number", category: "Spacing" },
    // Flex Item
    { key: "flexGrow", type: "number", category: "Flex Item" },
    { key: "flexShrink", type: "number", category: "Flex Item" },
    { key: "alignSelf", type: "enum", category: "Flex Item", options: ["auto", "flex-start", "flex-end", "center", "stretch", "baseline"] },
]

const PATH_PROPS: StylePropertyDef[] = [
    // Stroke
    { key: "stroke", type: "color", category: "Stroke" },
    { key: "strokeWidth", type: "number", category: "Stroke" },
    // Fill
    { key: "fill", type: "color", category: "Fill" },
    // Layout
    { key: "opacity", type: "number", category: "Layout" },
    { key: "width", type: "number", category: "Layout" },
    { key: "height", type: "number", category: "Layout" },
]

const IMAGE_PROPS: StylePropertyDef[] = [
    // Visual
    { key: "tintColor", type: "color", category: "Visual" },
    { key: "borderRadius", type: "number", category: "Visual" },
    { key: "opacity", type: "number", category: "Visual" },
    // Layout
    { key: "width", type: "number", category: "Layout" },
    { key: "height", type: "number", category: "Layout" },
    // Spacing
    { key: "marginTop", type: "number", category: "Spacing" },
    { key: "marginRight", type: "number", category: "Spacing" },
    { key: "marginBottom", type: "number", category: "Spacing" },
    { key: "marginLeft", type: "number", category: "Spacing" },
]

const ICON_PROPS: StylePropertyDef[] = [
    { key: "opacity", type: "number", category: "Layout" },
]

function getPropertyDefs(hostType: HostType): StylePropertyDef[] {
    switch (hostType) {
        case "view": return VIEW_PROPS
        case "text": return TEXT_PROPS
        case "textinput": return TEXT_PROPS
        case "path": return PATH_PROPS
        case "image": return IMAGE_PROPS
        case "icon": return ICON_PROPS
    }
}

// Default values (for dimming unchanged properties)

const ENUM_DEFAULTS: Record<string, string> = {
    flexDirection: "column",
    justifyContent: "flex-start",
    alignItems: "stretch",
    alignSelf: "auto",
    flexWrap: "nowrap",
    overflow: "visible",
    position: "relative",
    fontWeight: "normal",
}

const NUMBER_DEFAULTS: Record<string, number> = {
    width: 0, height: 0, minWidth: 0, minHeight: 0, maxWidth: 0, maxHeight: 0,
    paddingTop: 0, paddingRight: 0, paddingBottom: 0, paddingLeft: 0,
    marginTop: 0, marginRight: 0, marginBottom: 0, marginLeft: 0,
    gap: 0, flexGrow: 0, flexShrink: 0, flexBasis: 0,
    top: 0, right: 0, bottom: 0, left: 0,
    borderWidth: 0, borderRadius: 0, blur: 0, backdropBlur: 0,
    strokeWidth: 0, numberOfLines: 0, letterSpacing: 0, lineHeight: 0,
    fontSize: 0,
}

// Flatten React style prop (handles arrays, falsy values)

function flattenReactStyle(style: unknown): Record<string, unknown> {
    if (!style) return {}
    if (Array.isArray(style)) {
        let result: Record<string, unknown> = {}
        for (const s of style) {
            Object.assign(result, flattenReactStyle(s))
        }
        return result
    }
    if (typeof style === "object") return style as Record<string, unknown>
    return {}
}

// Read computed styles

function readSingleProperty(
    el: Element,
    hostType: HostType,
    def: StylePropertyDef,
    reactStyle: Record<string, unknown>
): string {
    const key = def.key

    // Color properties via typed getters
    if (def.type === "color") {
        if (hostType === "view") {
            const box = el as BoxElement
            if (key === "backgroundColor") return colorToString(box.getBackgroundColor())
            if (key === "borderColor") return colorToString(box.getBorderColor())
        }
        if (hostType === "text" || hostType === "textinput") {
            if (key === "color") return colorToString((el as TextElement).getTextColor())
        }
        // Path stroke/fill, Image tintColor — no native getters, use React props
        const reactVal = reactStyle[key]
        if (typeof reactVal === "string") return reactVal
        if (isColorObj(reactVal)) return colorToString(reactVal)
        // Try getStyle as last resort
        const styleVal = el.getStyle(key)
        if (isColorObj(styleVal)) return colorToString(styleVal)
        return "transparent"
    }

    // Text-specific typed getters
    if (hostType === "text" || hostType === "textinput") {
        const text = el as TextElement
        if (key === "fontSize") return String(text.getFontSize())
        if (key === "fontWeight") return getFontWeightMaps().reverse[text.getFontWeight()] ?? "normal"
        if (key === "fontFamily") return text.getFontFamily()
    }

    // View-specific typed getters
    if (hostType === "view") {
        const box = el as BoxElement
        if (key === "borderWidth") return String(box.getBorderWidth())
        if (key === "borderRadius") return String(box.getCornerRadius())
        if (key === "blur") return String(box.getBlurRadius())
        if (key === "backdropBlur") return String(box.getBackdropBlurRadius())
    }

    // Enum properties via getStyle
    if (def.type === "enum") {
        if (key === "fontWeight") {
            // Handled above for text, but safety fallback
            return "normal"
        }
        const val = el.getStyle(key)
        if (typeof val === "number") return reverseEnum(key, val)
        return String(val ?? "")
    }

    // Generic number/string via getStyle
    const val = el.getStyle(key)
    if (typeof val === "number") return String(val)
    if (val !== undefined && val !== null) return String(val)

    // Fallback to React props
    const reactVal = reactStyle[key]
    if (reactVal !== undefined && reactVal !== null) return String(reactVal)

    return "0"
}

function isDefaultValue(def: StylePropertyDef, value: string): boolean {
    if (def.type === "enum") {
        return ENUM_DEFAULTS[def.key] === value
    }
    if (def.type === "color") {
        return value === "transparent" || value === "#000000" || value === "rgba(0, 0, 0, 0.00)"
    }
    if (def.type === "number") {
        const numVal = parseFloat(value)
        if (def.key === "opacity") return numVal === 1
        return (NUMBER_DEFAULTS[def.key] ?? 0) === numVal
    }
    return value === ""
}

export function readComputedStyles(
    el: Element,
    hostType: HostType,
    reactProps: Record<string, unknown> | null
): ComputedStyle[] {
    const defs = getPropertyDefs(hostType)
    const reactStyle = flattenReactStyle(reactProps?.style)

    return defs.map(def => {
        const value = readSingleProperty(el, hostType, def, reactStyle)
        const isDefault = isDefaultValue(def, value)
        return { def, value, isDefault }
    })
}

// Write style value to native element

export function writeStyleValue(
    el: Element,
    hostType: HostType,
    key: string,
    value: string
): boolean {
    try {
        // Color writers (use safeResolveColor to validate before native call)
        if (key === "backgroundColor" && hostType === "view") {
            const c = safeResolveColor(value)
            if (c) (el as BoxElement).setBackgroundColor(c)
            return !!c
        }
        if (key === "borderColor" && hostType === "view") {
            const c = safeResolveColor(value)
            if (c) (el as BoxElement).setBorderColor(c)
            return !!c
        }
        if (key === "color" && (hostType === "text" || hostType === "textinput")) {
            const c = safeResolveColor(value)
            if (c) (el as TextElement).setTextColor(c)
            return !!c
        }
        if (key === "stroke" && hostType === "path") {
            const c = safeResolveColor(value)
            if (c) (el as PathElement).setStroke(c)
            return !!c
        }
        if (key === "fill" && hostType === "path") {
            if (value.trim().toLowerCase() === "none") {
                (el as PathElement).setFill(magerie.Color.transparent())
                return true
            }
            const c = safeResolveColor(value)
            if (c) (el as PathElement).setFill(c)
            return !!c
        }
        if (key === "tintColor" && hostType === "image") {
            const c = safeResolveColor(value)
            if (c) (el as ImageElement).setTintColor(c)
            return !!c
        }

        // Enum writers
        if (key === "flexDirection" || key === "justifyContent" || key === "alignItems" ||
            key === "alignSelf" || key === "flexWrap" || key === "overflow" || key === "position") {
            const native = forwardEnum(key, value)
            if (native === undefined) return false
            switch (key) {
                case "flexDirection": el.setFlexDirection(native); break
                case "justifyContent": el.setJustifyContent(native); break
                case "alignItems": el.setAlignItems(native); break
                case "alignSelf": el.setAlignSelf(native); break
                case "flexWrap": el.setFlexWrap(native); break
                case "overflow": (el as BoxElement).setOverflow(native); break
                case "position": el.setPosition(native); break
            }
            return true
        }
        if (key === "fontWeight") {
            const { forward } = getFontWeightMaps()
            const named = forward[value.toLowerCase()]
            if (named !== undefined) {
                (el as TextElement).setFontWeight(named)
                return true
            }
            // Try numeric (100-900)
            const num = parseInt(value, 10)
            if (!isNaN(num) && num >= 100 && num <= 900) {
                const fw = magerie.FontWeight
                const numMap: Record<number, number> = {
                    100: fw.Thin, 200: fw.ExtraLight, 300: fw.Light,
                    400: fw.Regular, 500: fw.Medium, 600: fw.SemiBold,
                    700: fw.Bold, 800: fw.ExtraBold, 900: fw.Black,
                }
                const w = numMap[num]
                if (w !== undefined) (el as TextElement).setFontWeight(w)
                return w !== undefined
            }
            return false
        }

        // String writers
        if (key === "fontFamily") {
            (el as TextElement).setFontFamily(value)
            return true
        }

        // Number writers
        const num = parseFloat(value)
        if (isNaN(num)) return false

        switch (key) {
            case "width": el.setWidth(num); break
            case "height": el.setHeight(num); break
            case "minWidth": el.setMinWidth(num); break
            case "minHeight": el.setMinHeight(num); break
            case "maxWidth": el.setMaxWidth(num); break
            case "maxHeight": el.setMaxHeight(num); break
            case "paddingTop": el.setPadding(magerie.Edge.Top, num); break
            case "paddingRight": el.setPadding(magerie.Edge.Right, num); break
            case "paddingBottom": el.setPadding(magerie.Edge.Bottom, num); break
            case "paddingLeft": el.setPadding(magerie.Edge.Left, num); break
            case "marginTop": el.setMargin(magerie.Edge.Top, num); break
            case "marginRight": el.setMargin(magerie.Edge.Right, num); break
            case "marginBottom": el.setMargin(magerie.Edge.Bottom, num); break
            case "marginLeft": el.setMargin(magerie.Edge.Left, num); break
            case "gap": el.setGap(num); break
            case "flexGrow": el.setFlexGrow(num); break
            case "flexShrink": el.setFlexShrink(num); break
            case "flexBasis": el.setFlexBasis(num); break
            case "opacity": el.setOpacity(num); break
            case "top": el.setPositionValue(magerie.Edge.Top, num); break
            case "right": el.setPositionValue(magerie.Edge.Right, num); break
            case "bottom": el.setPositionValue(magerie.Edge.Bottom, num); break
            case "left": el.setPositionValue(magerie.Edge.Left, num); break
            case "borderWidth": (el as BoxElement).setBorderWidth(num); break
            case "borderRadius":
                if (hostType === "image") (el as ImageElement).setCornerRadius(num)
                else (el as BoxElement).setCornerRadius(num)
                break
            case "blur": (el as BoxElement).setBlurRadius(num); break
            case "backdropBlur": (el as BoxElement).setBackdropBlurRadius(num); break
            case "fontSize": (el as TextElement).setFontSize(num); break
            case "letterSpacing": (el as TextElement).setLetterSpacing(num); break
            case "lineHeight": (el as TextElement).setLineHeight(num); break
            case "numberOfLines": (el as TextElement).setNumberOfLines(num); break
            case "strokeWidth": (el as PathElement).setStrokeWidth(num); break
            default: return false
        }
        return true
    } catch {
        return false
    }
}
