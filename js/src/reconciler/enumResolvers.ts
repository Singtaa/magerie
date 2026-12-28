// String style values to native magerie enums.

import type {
    FlexDirection,
    JustifyContent,
    AlignItems,
    AlignSelf,
    FlexWrap,
    StrokeCap,
    StrokeJoin,
    FillRule,
    Overflow,
    PositionType,
    FontWeight,
    FontStyleValue,
    TextDecorationLine,
    ImageResizeMode,
    TransformOrigin,
} from "../styles"

// Layout Enums

export function resolveFlexDirection(value: FlexDirection | undefined): number | undefined {
    if (value === undefined) return undefined
    switch (value) {
        case "row": return magerie.FlexDirection.Row
        case "row-reverse": return magerie.FlexDirection.RowReverse
        case "column": return magerie.FlexDirection.Column
        case "column-reverse": return magerie.FlexDirection.ColumnReverse
        default: return undefined
    }
}

export function resolveJustifyContent(value: JustifyContent | undefined): number | undefined {
    if (value === undefined) return undefined
    switch (value) {
        case "flex-start": return magerie.Justify.FlexStart
        case "flex-end": return magerie.Justify.FlexEnd
        case "center": return magerie.Justify.Center
        case "space-between": return magerie.Justify.SpaceBetween
        case "space-around": return magerie.Justify.SpaceAround
        case "space-evenly": return magerie.Justify.SpaceEvenly
        default: return undefined
    }
}

export function resolveAlignItems(value: AlignItems | undefined): number | undefined {
    if (value === undefined) return undefined
    switch (value) {
        case "flex-start": return magerie.Align.FlexStart
        case "flex-end": return magerie.Align.FlexEnd
        case "center": return magerie.Align.Center
        case "stretch": return magerie.Align.Stretch
        case "baseline": return magerie.Align.Baseline
        default: return undefined
    }
}

export function resolveAlignSelf(value: AlignSelf | undefined): number | undefined {
    if (value === undefined) return undefined
    switch (value) {
        case "auto": return magerie.Align.Auto
        case "flex-start": return magerie.Align.FlexStart
        case "flex-end": return magerie.Align.FlexEnd
        case "center": return magerie.Align.Center
        case "stretch": return magerie.Align.Stretch
        case "baseline": return magerie.Align.Baseline
        default: return undefined
    }
}

export function resolveFlexWrap(value: FlexWrap | undefined): number | undefined {
    if (value === undefined) return undefined
    switch (value) {
        case "nowrap": return magerie.FlexWrap.NoWrap
        case "wrap": return magerie.FlexWrap.Wrap
        case "wrap-reverse": return magerie.FlexWrap.WrapReverse
        default: return undefined
    }
}

export function resolveOverflow(value: Overflow | undefined): number | undefined {
    if (value === undefined) return undefined
    switch (value) {
        case "visible": return magerie.Overflow.Visible
        case "hidden": return magerie.Overflow.Hidden
        default: return undefined
    }
}

export function resolvePosition(value: PositionType | undefined): number | undefined {
    if (value === undefined) return undefined
    switch (value) {
        case "relative": return magerie.Position.Relative
        case "absolute": return magerie.Position.Absolute
        case "fixed": return magerie.Position.Fixed
        default: return undefined
    }
}

// Path/Stroke Enums

export function resolveStrokeCap(value: StrokeCap | undefined): number | undefined {
    if (value === undefined) return undefined
    switch (value) {
        case "butt": return magerie.StrokeCap.Butt
        case "round": return magerie.StrokeCap.Round
        case "square": return magerie.StrokeCap.Square
        default: return undefined
    }
}

export function resolveStrokeJoin(value: StrokeJoin | undefined): number | undefined {
    if (value === undefined) return undefined
    switch (value) {
        case "miter": return magerie.StrokeJoin.Miter
        case "round": return magerie.StrokeJoin.Round
        case "bevel": return magerie.StrokeJoin.Bevel
        default: return undefined
    }
}

export function resolveFillRule(value: FillRule | undefined): number | undefined {
    if (value === undefined) return undefined
    switch (value) {
        case "nonzero": return magerie.FillRule.NonZero
        case "evenodd": return magerie.FillRule.EvenOdd
        default: return undefined
    }
}

// Text/Font Enums

export function resolveFontWeight(value: FontWeight | undefined): number | undefined {
    if (value === undefined) return undefined
    if (typeof value === "number") {
        switch (value) {
            case 100: return magerie.FontWeight.Thin
            case 200: return magerie.FontWeight.ExtraLight
            case 300: return magerie.FontWeight.Light
            case 400: return magerie.FontWeight.Regular
            case 500: return magerie.FontWeight.Medium
            case 600: return magerie.FontWeight.SemiBold
            case 700: return magerie.FontWeight.Bold
            case 800: return magerie.FontWeight.ExtraBold
            case 900: return magerie.FontWeight.Black
            default: return magerie.FontWeight.Regular
        }
    }
    switch (value) {
        case "thin": return magerie.FontWeight.Thin
        case "extralight": return magerie.FontWeight.ExtraLight
        case "light": return magerie.FontWeight.Light
        case "normal": return magerie.FontWeight.Regular
        case "medium": return magerie.FontWeight.Medium
        case "semibold": return magerie.FontWeight.SemiBold
        case "bold": return magerie.FontWeight.Bold
        case "extrabold": return magerie.FontWeight.ExtraBold
        case "black": return magerie.FontWeight.Black
        default: return undefined
    }
}

export function resolveFontStyle(value: FontStyleValue | undefined): number | undefined {
    if (value === undefined) return undefined
    switch (value) {
        case "normal": return 0  // FontStyle::Normal
        case "italic": return 1  // FontStyle::Italic
        default: return undefined
    }
}

export function resolveTextDecoration(value: TextDecorationLine | undefined): number | undefined {
    if (value === undefined) return undefined
    switch (value) {
        case "none": return 0
        case "underline": return 1
        case "line-through": return 2
        case "underline line-through": return 3
        default: return 0
    }
}

// Image Enums

export function resolveResizeMode(value: ImageResizeMode | undefined): number | undefined {
    if (value === undefined) return undefined
    switch (value) {
        case "cover": return magerie.ImageResizeMode.Cover
        case "contain": return magerie.ImageResizeMode.Contain
        case "stretch": return magerie.ImageResizeMode.Stretch
        case "center": return magerie.ImageResizeMode.Center
        default: return undefined
    }
}

// Transform Helpers

/** Parse angle string (e.g., '45deg', '0.5rad') to radians */
export function parseAngle(value: string): number {
    if (value.endsWith("deg")) {
        return parseFloat(value) * (Math.PI / 180)
    } else if (value.endsWith("rad")) {
        return parseFloat(value)
    }
    return parseFloat(value) * (Math.PI / 180) // default to degrees
}

/** Parse transform origin (e.g., '50% 50%', [0.5, 0.5]) */
export function parseTransformOrigin(value: TransformOrigin | undefined): [number, number] {
    if (value === undefined) return [0.5, 0.5] // center
    if (Array.isArray(value)) return value
    const parts = value.split(/\s+/)
    const parseOriginPart = (part: string, defaultVal: number): number => {
        if (part === "center") return 0.5
        if (part === "left" || part === "top") return 0
        if (part === "right" || part === "bottom") return 1
        if (part.endsWith("%")) return parseFloat(part) / 100
        return defaultVal
    }
    const x = parts[0] ? parseOriginPart(parts[0], 0.5) : 0.5
    const y = parts[1] ? parseOriginPart(parts[1], 0.5) : 0.5
    return [x, y]
}
