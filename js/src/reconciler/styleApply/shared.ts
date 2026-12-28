// Parsing helpers, previous-style maps and transform logic shared by the
// apply functions.

import type { Element } from "../../magerie"
import type {
    ViewStyle,
    TextStyle,
    PathStyle,
    ImageStyle,
    TransformOperation,
    TransformOrigin,
    DimensionValue,
    AlignSelf,
    PositionType,
    BoxShadowObject,
    BackgroundGradientObject,
    LinearGradientObject,
    RadialGradientObject,
} from "../../styles"
import {
    parseAngle,
    parseTransformOrigin,
    resolvePosition,
    resolveAlignSelf,
} from "../enumResolvers"

// Re-export types needed by element-specific modules
export type {
    ViewStyle,
    TextStyle,
    PathStyle,
    ImageStyle,
    TransformOperation,
    TransformOrigin,
    DimensionValue,
    BoxShadowObject,
    BackgroundGradientObject,
    LinearGradientObject,
    RadialGradientObject,
}

// CSS String Parsing Helpers

/**
 * Parse CSS box-shadow string into object format
 * Supports: "0 4px 8px rgba(0,0,0,0.3)" or "2px 2px 4px 1px #000"
 */
export function parseBoxShadowString(shadow: string): BoxShadowObject | null {
    // Match: inset? offsetX offsetY blurRadius? spreadRadius? color? inset?
    // Color can be at start or end, and can include rgba/hsla with parens
    const trimmed = shadow.trim()
    if (!trimmed) return null

    // Detect and strip "inset" keyword (valid at start or end in CSS)
    let inset = false
    let remaining = trimmed
    if (/^inset\s/i.test(remaining)) {
        inset = true
        remaining = remaining.replace(/^inset\s+/i, "")
    } else if (/\sinset$/i.test(remaining)) {
        inset = true
        remaining = remaining.replace(/\s+inset$/i, "")
    }

    // Try to extract color first (it can contain spaces in rgba/hsla)
    let color: string | undefined

    const rgbaMatch = remaining.match(/rgba?\([^)]+\)|hsla?\([^)]+\)/i)
    if (rgbaMatch) {
        color = rgbaMatch[0]
        remaining = remaining.replace(color, "").trim()
    } else {
        const parts = remaining.split(/\s+/)
        const lastPart = parts[parts.length - 1]
        if (lastPart && (lastPart.startsWith("#") || /^[a-z]+$/i.test(lastPart))) {
            color = lastPart
            remaining = parts.slice(0, -1).join(" ")
        }
    }

    const numericParts = remaining.split(/\s+/).filter(p => p)
    const values = numericParts.map(p => parseFloat(p))

    if (values.length < 2 || values.some(isNaN)) return null

    return {
        offsetX: values[0],
        offsetY: values[1],
        blurRadius: values[2] ?? 0,
        spreadRadius: values[3] ?? 0,
        color,
        inset,
    }
}

/**
 * Split a CSS function's argument list on top-level commas. Nested parens
 * matter: split on every comma, `rgba(255,255,255,0)` falls apart into an
 * invalid colour that resolves to white, and the gradient renders as a flat
 * white ramp with no error (#578).
 */
export function splitTopLevelArgs(input: string): string[] {
    const out: string[] = []
    let depth = 0
    let current = ""
    for (const ch of input) {
        if (ch === "(") depth++
        else if (ch === ")") depth--
        if (ch === "," && depth === 0) {
            out.push(current.trim())
            current = ""
            continue
        }
        current += ch
    }
    const tail = current.trim()
    if (tail.length > 0) out.push(tail)
    return out
}

/** Extract the argument text between a CSS function's outermost parens.
 *  Returns null when the parens are unbalanced or absent. */
function functionArgs(input: string, name: string): string | null {
    const open = input.indexOf("(")
    if (open < 0) return null
    if (input.slice(0, open).trim().toLowerCase() !== name) return null
    let depth = 0
    for (let i = open; i < input.length; i++) {
        if (input[i] === "(") depth++
        else if (input[i] === ")") {
            depth--
            if (depth === 0) return input.slice(open + 1, i)
        }
    }
    return null
}

/**
 * CSS angle -> engine angle (#578). CSS measures clockwise from "to top"
 * (0deg = to top, 90deg = to right); the engine measures 0 = left-to-right,
 * 90 = top-to-bottom (`LinearGradientObject.angle` in styles/types.ts): a
 * quarter turn apart.
 */
export function cssAngleToEngineAngle(cssDeg: number): number {
    return ((cssDeg - 90) % 360 + 360) % 360
}

/** CSS keyword directions, in CSS degrees. Converted like any other angle so
 *  the two paths cannot drift. */
const CSS_KEYWORD_ANGLES: Record<string, number> = {
    "to top": 0,
    "to right": 90,
    "to bottom": 180,
    "to left": 270,
    "to top right": 45,
    "to bottom right": 135,
    "to bottom left": 225,
    "to top left": 315,
}

/**
 * Parse CSS linear-gradient into object format.
 *
 * Supports: "linear-gradient(135deg, #667eea, #764ba2)",
 *           "linear-gradient(to right, red, blue)",
 *           "linear-gradient(to bottom, #fff, rgba(255,255,255,0))",
 *           and the direction-less "linear-gradient(red, blue)" (CSS defaults
 *           to `to bottom`).
 *
 * More than two stops is not representable: a View's background gradient
 * (setLinearGradient) takes two colours, as the object form's type does, so
 * the FIRST and LAST are used and the middles dropped.
 */
export function parseLinearGradientString(gradient: string): LinearGradientObject | null {
    const args = functionArgs(gradient.trim(), "linear-gradient")
    if (args === null) return null
    const parts = splitTopLevelArgs(args)
    if (parts.length < 2) return null

    // A leading angle / keyword is optional. Anything that is not one is a
    // colour, and the gradient then runs top-to-bottom per CSS.
    let cssAngle = 180
    let colorStart = 0
    const head = parts[0].toLowerCase()
    if (/^-?[\d.]+deg$/.test(head)) {
        cssAngle = parseFloat(head)
        colorStart = 1
    } else if (head.startsWith("to ")) {
        const mapped = CSS_KEYWORD_ANGLES[head.replace(/\s+/g, " ").trim()]
        // An unrecognised keyword is malformed, not a silent top-to-bottom
        // gradient: refuse it so the caller falls through.
        if (mapped === undefined) return null
        cssAngle = mapped
        colorStart = 1
    }

    const colors = parts.slice(colorStart)
    if (colors.length < 2) return null

    return {
        type: "linear",
        angle: cssAngleToEngineAngle(cssAngle),
        colors: [colors[0], colors[colors.length - 1]],
    }
}

/**
 * Parse CSS radial-gradient into object format.
 * Supports: "radial-gradient(circle, white, black)" and the shapeless form.
 */
function parseRadialGradientString(gradient: string): RadialGradientObject | null {
    const args = functionArgs(gradient.trim(), "radial-gradient")
    if (args === null) return null
    const parts = splitTopLevelArgs(args)
    if (parts.length < 2) return null

    // Drop a leading shape / sizing token; everything after it is a colour.
    const head = parts[0].toLowerCase()
    const isShape = head === "circle" || head === "ellipse"
        || head.startsWith("circle ") || head.startsWith("ellipse ")
        || head.startsWith("closest-") || head.startsWith("farthest-")
    const colors = isShape ? parts.slice(1) : parts
    if (colors.length < 2) return null

    return {
        type: "radial",
        colors: [colors[0], colors[colors.length - 1]],
    }
}

/**
 * Parse CSS gradient string (linear or radial)
 */
export function parseGradientString(gradient: string): BackgroundGradientObject | null {
    const trimmed = gradient.trim()
    if (trimmed.toLowerCase().startsWith("linear-gradient")) {
        return parseLinearGradientString(trimmed)
    }
    if (trimmed.toLowerCase().startsWith("radial-gradient")) {
        return parseRadialGradientString(trimmed)
    }
    return null
}

// Dimension Parsing Helper

/** Parse a dimension value and return { value, isPercent } */
export function parseDimension(value: DimensionValue): { value: number; isPercent: boolean } {
    if (typeof value === "string" && value.endsWith("%")) {
        return { value: parseFloat(value), isPercent: true }
    }
    return { value: value as number, isPercent: false }
}

// Previous Style WeakMaps (for change detection)

export const previousStyles = new WeakMap<Element, ViewStyle>()
export const previousPathStyles = new WeakMap<Element, PathStyle>()
export const previousTextStyles = new WeakMap<Element, TextStyle>()
export const previousImageStyles = new WeakMap<Element, ImageStyle>()
export const previousIconStyles = new WeakMap<Element, ViewStyle>()
export const previousGridStyles = new WeakMap<Element, ViewStyle>()

// Identity Transform Constant & Helper

/** Identity transform parameters: no translation, unit scale, no rotation/skew, center origin */
const IDENTITY_TRANSFORM = {
    tx: 0, ty: 0, sx: 1, sy: 1, rot: 0, skX: 0, skY: 0, ox: 0.5, oy: 0.5
} as const

/** Reset an element's transform to identity */
export function resetTransform(element: Element): void {
    element.setTransform(
        IDENTITY_TRANSFORM.tx, IDENTITY_TRANSFORM.ty,
        IDENTITY_TRANSFORM.sx, IDENTITY_TRANSFORM.sy,
        IDENTITY_TRANSFORM.rot,
        IDENTITY_TRANSFORM.skX, IDENTITY_TRANSFORM.skY,
        IDENTITY_TRANSFORM.ox, IDENTITY_TRANSFORM.oy
    )
}

// Edge Property Helper (Padding/Margin)

/** Edge variant names for padding/margin shorthand properties */
const EDGE_VARIANTS = [
    { suffix: "", edge: () => magerie.Edge.All },
    { suffix: "Top", edge: () => magerie.Edge.Top },
    { suffix: "Right", edge: () => magerie.Edge.Right },
    { suffix: "Bottom", edge: () => magerie.Edge.Bottom },
    { suffix: "Left", edge: () => magerie.Edge.Left },
    { suffix: "Horizontal", edge: () => magerie.Edge.Horizontal },
    { suffix: "Vertical", edge: () => magerie.Edge.Vertical },
] as const

interface PaddingProps {
    padding?: number; paddingTop?: number; paddingRight?: number; paddingBottom?: number
    paddingLeft?: number; paddingHorizontal?: number; paddingVertical?: number
}

interface MarginProps {
    margin?: number; marginTop?: number; marginRight?: number; marginBottom?: number
    marginLeft?: number; marginHorizontal?: number; marginVertical?: number
}

/**
 * Apply padding or margin edge property with all variants (All, Top, Right, Bottom, Left, Horizontal, Vertical).
 * Handles setting values when present and resetting to 0 when removed (if prevStyle had a value).
 */
export function applyEdgeProperty(
    element: Element,
    style: PaddingProps & MarginProps,
    prevStyle: (PaddingProps & MarginProps) | undefined,
    propName: "padding" | "margin",
    setter: (edge: number, value: number) => unknown
): void {
    for (const variant of EDGE_VARIANTS) {
        const key = (propName + variant.suffix) as keyof (PaddingProps & MarginProps)
        const value = style[key]
        if (value !== prevStyle?.[key]) {
            setter.call(element, variant.edge(), value ?? 0)
        }
    }
}

// Positioning Helper (position type + left/top/right/bottom)

/** Position edge names mapped to native Edge enum accessors */
const POSITION_EDGES = [
    { prop: "left", edge: () => magerie.Edge.Left },
    { prop: "top", edge: () => magerie.Edge.Top },
    { prop: "right", edge: () => magerie.Edge.Right },
    { prop: "bottom", edge: () => magerie.Edge.Bottom },
] as const

/**
 * Apply position type (absolute/relative/fixed) and positional edges (left/top/right/bottom)
 * with dimension parsing (percent vs value). Resets position to Relative when removed.
 */
export function applyPositioning(
    element: Element,
    style: { position?: PositionType; left?: DimensionValue; top?: DimensionValue; right?: DimensionValue; bottom?: DimensionValue },
    prevStyle: { position?: PositionType; left?: DimensionValue; top?: DimensionValue; right?: DimensionValue; bottom?: DimensionValue } | undefined
): void {
    if (style.position !== prevStyle?.position) {
        const position = resolvePosition(style.position)
        element.setPosition(position ?? magerie.Position.Relative)
    }

    for (const { prop, edge } of POSITION_EDGES) {
        const key = prop as keyof typeof style
        const value = style[key] as DimensionValue | undefined
        const prev = prevStyle?.[key] as DimensionValue | undefined
        if (value !== prev && value !== undefined) {
            const { value: v, isPercent } = parseDimension(value)
            if (isPercent) element.setPositionPercent(edge(), v)
            else element.setPositionValue(edge(), v)
        }
    }
}

// Flex Item Property Helper

/**
 * Apply flex item properties: flex, flexGrow, flexShrink, flexBasis, alignSelf.
 * Handles the `flex` shorthand (sets grow/shrink/basis together) and resets when removed.
 */
export function applyFlexItemProps(
    element: Element,
    style: { flex?: number; flexGrow?: number; flexShrink?: number; flexBasis?: number; alignSelf?: AlignSelf },
    prevStyle: { flex?: number; flexGrow?: number; flexShrink?: number; flexBasis?: number; alignSelf?: AlignSelf } | undefined
): void {
    // The flex shorthand and explicit flexGrow/Shrink/Basis interact: the
    // explicit ones win by being set after it, so a change to any of the four
    // re-runs the whole block.
    if (style.flex !== prevStyle?.flex ||
        style.flexGrow !== prevStyle?.flexGrow ||
        style.flexShrink !== prevStyle?.flexShrink ||
        style.flexBasis !== prevStyle?.flexBasis) {
        if (style.flex !== undefined) {
            element.setFlexGrow(style.flex)
            element.setFlexShrink(style.flex > 0 ? 1 : 0)
            element.setFlexBasis(0)
        } else if (prevStyle?.flex !== undefined) {
            element.setFlexGrow(0)
            element.setFlexShrink(0)
            element.setFlexBasis(0)
        }
        if (style.flexGrow !== undefined) element.setFlexGrow(style.flexGrow)
        else if (prevStyle?.flexGrow !== undefined) element.setFlexGrow(0)
        if (style.flexShrink !== undefined) element.setFlexShrink(style.flexShrink)
        else if (prevStyle?.flexShrink !== undefined) element.setFlexShrink(0)
        if (style.flexBasis !== undefined) element.setFlexBasis(style.flexBasis)
        else if (prevStyle?.flexBasis !== undefined) element.setFlexBasis(0)
    }
    if (style.alignSelf !== prevStyle?.alignSelf) {
        const alignSelf = resolveAlignSelf(style.alignSelf)
        element.setAlignSelf(alignSelf ?? magerie.Align.Auto)
    }
}

// Transform Helper

/**
 * Apply transform array to an element (non-animated).
 * Caller passes prev values so the helper can short-circuit when nothing changed.
 */
export function applyTransform(
    element: Element,
    transform: TransformOperation[] | undefined,
    origin: TransformOrigin | undefined,
    prevTransform?: TransformOperation[] | undefined,
    prevOrigin?: TransformOrigin | undefined
): void {
    if (transform === prevTransform && origin === prevOrigin) return

    if (!transform || transform.length === 0) {
        if (prevTransform !== undefined) resetTransform(element)
        return
    }

    let tx = 0, ty = 0, sx = 1, sy = 1, rot = 0, skX = 0, skY = 0

    for (const op of transform) {
        if ("translateX" in op) tx += op.translateX
        else if ("translateY" in op) ty += op.translateY
        else if ("scale" in op) { sx *= op.scale; sy *= op.scale }
        else if ("scaleX" in op) sx *= op.scaleX
        else if ("scaleY" in op) sy *= op.scaleY
        else if ("rotate" in op) rot += parseAngle(op.rotate)
        else if ("rotateZ" in op) rot += parseAngle(op.rotateZ)
        else if ("skewX" in op) skX += parseAngle(op.skewX)
        else if ("skewY" in op) skY += parseAngle(op.skewY)
    }

    const [ox, oy] = parseTransformOrigin(origin)
    element.setTransform(tx, ty, sx, sy, rot, skX, skY, ox, oy)
}
