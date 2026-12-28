import type { ParsedSvg, SvgPathData, SvgViewBox } from "./types"

// "minX minY width height"
function parseViewBox(viewBox: string): SvgViewBox {
    const parts = viewBox.trim().split(/[\s,]+/).map(Number)
    return {
        minX: parts[0] || 0,
        minY: parts[1] || 0,
        width: parts[2] || 24,
        height: parts[3] || 24,
    }
}

// "fill:#007acc;stroke:#000", keys camelCased.
function parseStyleAttribute(style: string): Record<string, string> {
    const result: Record<string, string> = {}
    const declarations = style.split(";")

    for (const decl of declarations) {
        const colonIndex = decl.indexOf(":")
        if (colonIndex > 0) {
            const property = decl.slice(0, colonIndex).trim()
            const value = decl.slice(colonIndex + 1).trim()
            const camelProperty = property.replace(/-([a-z])/g, (_, c) => c.toUpperCase())
            result[camelProperty] = value
        }
    }

    return result
}

function getAttribute(element: string, attrName: string): string | null {
    const regex = new RegExp(`${attrName}\\s*=\\s*["']([^"']*)["']`, "i")
    const match = element.match(regex)
    return match ? match[1] : null
}

interface SvgDefaults {
    fill?: string
    stroke?: string
    strokeWidth?: number
    strokeLinecap?: "butt" | "round" | "square"
    strokeLinejoin?: "miter" | "round" | "bevel"
}

function parsePath(pathElement: string, currentColor: string, defaults?: SvgDefaults): SvgPathData | null {
    const d = getAttribute(pathElement, "d")
    if (!d) return null

    const result: SvgPathData = { d }

    // null = unspecified, unlike "none".
    let fill = getAttribute(pathElement, "fill")
    let stroke = getAttribute(pathElement, "stroke")
    const strokeWidth = getAttribute(pathElement, "stroke-width")
    const strokeLinecap = getAttribute(pathElement, "stroke-linecap")
    const strokeLinejoin = getAttribute(pathElement, "stroke-linejoin")
    const opacity = getAttribute(pathElement, "opacity")
    const fillOpacity = getAttribute(pathElement, "fill-opacity")
    const strokeOpacity = getAttribute(pathElement, "stroke-opacity")

    // Inline style wins over attributes.
    const styleAttr = getAttribute(pathElement, "style")
    if (styleAttr) {
        const styleProps = parseStyleAttribute(styleAttr)
        if (styleProps.fill) fill = styleProps.fill
        if (styleProps.stroke) stroke = styleProps.stroke
        if (styleProps.strokeWidth) result.strokeWidth = parseFloat(styleProps.strokeWidth)
        if (styleProps.strokeLinecap) result.strokeLinecap = styleProps.strokeLinecap as SvgPathData["strokeLinecap"]
        if (styleProps.strokeLinejoin) result.strokeLinejoin = styleProps.strokeLinejoin as SvgPathData["strokeLinejoin"]
        if (styleProps.opacity) result.opacity = parseFloat(styleProps.opacity)
        if (styleProps.fillOpacity) result.fillOpacity = parseFloat(styleProps.fillOpacity)
        if (styleProps.strokeOpacity) result.strokeOpacity = parseFloat(styleProps.strokeOpacity)
    }

    if (fill === "currentColor") fill = currentColor
    if (stroke === "currentColor") stroke = currentColor

    if (fill && fill !== "none") {
        result.fill = fill
    } else if (fill === null && defaults?.fill && defaults.fill !== "none") {
        result.fill = defaults.fill
    } else if (fill !== "none" && !stroke && !defaults?.stroke) {
        // Default fill to black if no stroke anywhere and fill not explicitly "none"
        result.fill = "#000000"
    }

    if (stroke && stroke !== "none") {
        result.stroke = stroke
    } else if (stroke === null && defaults?.stroke && defaults.stroke !== "none") {
        result.stroke = defaults.stroke
    }

    if (strokeWidth && result.strokeWidth === undefined) {
        result.strokeWidth = parseFloat(strokeWidth)
    } else if (result.strokeWidth === undefined && defaults?.strokeWidth) {
        result.strokeWidth = defaults.strokeWidth
    }

    if (strokeLinecap && !result.strokeLinecap) {
        result.strokeLinecap = strokeLinecap as SvgPathData["strokeLinecap"]
    } else if (!result.strokeLinecap && defaults?.strokeLinecap) {
        result.strokeLinecap = defaults.strokeLinecap
    }
    if (strokeLinejoin && !result.strokeLinejoin) {
        result.strokeLinejoin = strokeLinejoin as SvgPathData["strokeLinejoin"]
    } else if (!result.strokeLinejoin && defaults?.strokeLinejoin) {
        result.strokeLinejoin = defaults.strokeLinejoin
    }

    if (opacity && result.opacity === undefined) {
        result.opacity = parseFloat(opacity)
    }
    if (fillOpacity && result.fillOpacity === undefined) {
        result.fillOpacity = parseFloat(fillOpacity)
    }
    if (strokeOpacity && result.strokeOpacity === undefined) {
        result.strokeOpacity = parseFloat(strokeOpacity)
    }

    return result
}

function parseCircle(element: string, currentColor: string, defaults?: SvgDefaults): SvgPathData | null {
    const cx = parseFloat(getAttribute(element, "cx") || "0")
    const cy = parseFloat(getAttribute(element, "cy") || "0")
    const r = parseFloat(getAttribute(element, "r") || "0")

    if (r <= 0) return null

    const d = `M ${cx - r} ${cy} A ${r} ${r} 0 1 0 ${cx + r} ${cy} A ${r} ${r} 0 1 0 ${cx - r} ${cy} Z`

    let fill = getAttribute(element, "fill")
    let stroke = getAttribute(element, "stroke")
    const strokeWidth = getAttribute(element, "stroke-width")
    const styleAttr = getAttribute(element, "style")

    const result: SvgPathData = { d }

    if (styleAttr) {
        const styleProps = parseStyleAttribute(styleAttr)
        if (styleProps.fill) fill = styleProps.fill
        if (styleProps.stroke) stroke = styleProps.stroke
        if (styleProps.strokeWidth) result.strokeWidth = parseFloat(styleProps.strokeWidth)
    }

    if (fill === "currentColor") fill = currentColor
    if (stroke === "currentColor") stroke = currentColor

    if (fill && fill !== "none") {
        result.fill = fill
    } else if (fill === null && defaults?.fill && defaults.fill !== "none") {
        result.fill = defaults.fill
    }

    if (stroke && stroke !== "none") {
        result.stroke = stroke
    } else if (stroke === null && defaults?.stroke && defaults.stroke !== "none") {
        result.stroke = defaults.stroke
    }

    if (strokeWidth && result.strokeWidth === undefined) {
        result.strokeWidth = parseFloat(strokeWidth)
    } else if (result.strokeWidth === undefined && defaults?.strokeWidth) {
        result.strokeWidth = defaults.strokeWidth
    }

    return result
}

function parseRect(element: string, currentColor: string, defaults?: SvgDefaults): SvgPathData | null {
    const x = parseFloat(getAttribute(element, "x") || "0")
    const y = parseFloat(getAttribute(element, "y") || "0")
    const width = parseFloat(getAttribute(element, "width") || "0")
    const height = parseFloat(getAttribute(element, "height") || "0")
    const rx = parseFloat(getAttribute(element, "rx") || "0")
    const ry = parseFloat(getAttribute(element, "ry") || rx.toString())

    if (width <= 0 || height <= 0) return null

    let d: string
    if (rx > 0 || ry > 0) {
        const clampedRx = Math.min(rx, width / 2)
        const clampedRy = Math.min(ry, height / 2)
        d = `M ${x + clampedRx} ${y} ` +
            `H ${x + width - clampedRx} ` +
            `A ${clampedRx} ${clampedRy} 0 0 1 ${x + width} ${y + clampedRy} ` +
            `V ${y + height - clampedRy} ` +
            `A ${clampedRx} ${clampedRy} 0 0 1 ${x + width - clampedRx} ${y + height} ` +
            `H ${x + clampedRx} ` +
            `A ${clampedRx} ${clampedRy} 0 0 1 ${x} ${y + height - clampedRy} ` +
            `V ${y + clampedRy} ` +
            `A ${clampedRx} ${clampedRy} 0 0 1 ${x + clampedRx} ${y} Z`
    } else {
        d = `M ${x} ${y} H ${x + width} V ${y + height} H ${x} Z`
    }

    const result: SvgPathData = { d }

    let fill = getAttribute(element, "fill")
    let stroke = getAttribute(element, "stroke")
    const strokeWidth = getAttribute(element, "stroke-width")
    const styleAttr = getAttribute(element, "style")

    if (styleAttr) {
        const styleProps = parseStyleAttribute(styleAttr)
        if (styleProps.fill) fill = styleProps.fill
        if (styleProps.stroke) stroke = styleProps.stroke
        if (styleProps.strokeWidth) result.strokeWidth = parseFloat(styleProps.strokeWidth)
    }

    if (fill === "currentColor") fill = currentColor
    if (stroke === "currentColor") stroke = currentColor

    if (fill && fill !== "none") {
        result.fill = fill
    } else if (fill === null && defaults?.fill && defaults.fill !== "none") {
        result.fill = defaults.fill
    } else if (fill !== "none" && !stroke && !defaults?.stroke) {
        result.fill = "#000000"
    }

    if (stroke && stroke !== "none") {
        result.stroke = stroke
    } else if (stroke === null && defaults?.stroke && defaults.stroke !== "none") {
        result.stroke = defaults.stroke
    }

    if (strokeWidth && result.strokeWidth === undefined) {
        result.strokeWidth = parseFloat(strokeWidth)
    } else if (result.strokeWidth === undefined && defaults?.strokeWidth) {
        result.strokeWidth = defaults.strokeWidth
    }

    return result
}

function parseEllipse(element: string, currentColor: string, defaults?: SvgDefaults): SvgPathData | null {
    const cx = parseFloat(getAttribute(element, "cx") || "0")
    const cy = parseFloat(getAttribute(element, "cy") || "0")
    const rx = parseFloat(getAttribute(element, "rx") || "0")
    const ry = parseFloat(getAttribute(element, "ry") || "0")

    if (rx <= 0 || ry <= 0) return null

    const d = `M ${cx - rx} ${cy} A ${rx} ${ry} 0 1 0 ${cx + rx} ${cy} A ${rx} ${ry} 0 1 0 ${cx - rx} ${cy} Z`

    const result: SvgPathData = { d }

    let fill = getAttribute(element, "fill")
    let stroke = getAttribute(element, "stroke")
    const strokeWidth = getAttribute(element, "stroke-width")

    if (fill === "currentColor") fill = currentColor
    if (stroke === "currentColor") stroke = currentColor

    if (fill && fill !== "none") {
        result.fill = fill
    } else if (fill === null && defaults?.fill && defaults.fill !== "none") {
        result.fill = defaults.fill
    }

    if (stroke && stroke !== "none") {
        result.stroke = stroke
    } else if (stroke === null && defaults?.stroke && defaults.stroke !== "none") {
        result.stroke = defaults.stroke
    }

    if (strokeWidth) {
        result.strokeWidth = parseFloat(strokeWidth)
    } else if (defaults?.strokeWidth) {
        result.strokeWidth = defaults.strokeWidth
    }

    return result
}

function parseLine(element: string, currentColor: string, defaults?: SvgDefaults): SvgPathData | null {
    const x1 = parseFloat(getAttribute(element, "x1") || "0")
    const y1 = parseFloat(getAttribute(element, "y1") || "0")
    const x2 = parseFloat(getAttribute(element, "x2") || "0")
    const y2 = parseFloat(getAttribute(element, "y2") || "0")

    const d = `M ${x1} ${y1} L ${x2} ${y2}`

    const result: SvgPathData = { d }

    let stroke = getAttribute(element, "stroke")
    const strokeWidth = getAttribute(element, "stroke-width")
    const strokeLinecap = getAttribute(element, "stroke-linecap")
    const strokeLinejoin = getAttribute(element, "stroke-linejoin")

    if (stroke === "currentColor") stroke = currentColor

    if (stroke && stroke !== "none") {
        result.stroke = stroke
    } else if (stroke === null && defaults?.stroke && defaults.stroke !== "none") {
        result.stroke = defaults.stroke
    } else {
        result.stroke = "#000000" // Lines need stroke to be visible
    }

    if (strokeWidth) {
        result.strokeWidth = parseFloat(strokeWidth)
    } else if (defaults?.strokeWidth) {
        result.strokeWidth = defaults.strokeWidth
    }

    if (strokeLinecap) {
        result.strokeLinecap = strokeLinecap as SvgPathData["strokeLinecap"]
    } else if (defaults?.strokeLinecap) {
        result.strokeLinecap = defaults.strokeLinecap
    }

    if (strokeLinejoin) {
        result.strokeLinejoin = strokeLinejoin as SvgPathData["strokeLinejoin"]
    } else if (defaults?.strokeLinejoin) {
        result.strokeLinejoin = defaults.strokeLinejoin
    }

    return result
}

function parsePolygon(element: string, currentColor: string, defaults?: SvgDefaults): SvgPathData | null {
    const points = getAttribute(element, "points")
    if (!points) return null

    const coords = points.trim().split(/[\s,]+/).map(Number)
    if (coords.length < 4) return null

    let d = `M ${coords[0]} ${coords[1]}`
    for (let i = 2; i < coords.length; i += 2) {
        d += ` L ${coords[i]} ${coords[i + 1]}`
    }
    d += " Z"

    const result: SvgPathData = { d }

    let fill = getAttribute(element, "fill")
    let stroke = getAttribute(element, "stroke")

    if (fill === "currentColor") fill = currentColor
    if (stroke === "currentColor") stroke = currentColor

    if (fill && fill !== "none") {
        result.fill = fill
    } else if (fill === null && defaults?.fill && defaults.fill !== "none") {
        result.fill = defaults.fill
    } else if (fill !== "none" && !stroke && !defaults?.stroke) {
        result.fill = "#000000"
    }

    if (stroke && stroke !== "none") {
        result.stroke = stroke
    } else if (stroke === null && defaults?.stroke && defaults.stroke !== "none") {
        result.stroke = defaults.stroke
    }

    return result
}

function parsePolyline(element: string, currentColor: string, defaults?: SvgDefaults): SvgPathData | null {
    const points = getAttribute(element, "points")
    if (!points) return null

    const coords = points.trim().split(/[\s,]+/).map(Number)
    if (coords.length < 4) return null

    let d = `M ${coords[0]} ${coords[1]}`
    for (let i = 2; i < coords.length; i += 2) {
        d += ` L ${coords[i]} ${coords[i + 1]}`
    }
    // Note: polyline does NOT close (unlike polygon)

    const result: SvgPathData = { d }

    let fill = getAttribute(element, "fill")
    let stroke = getAttribute(element, "stroke")
    const strokeWidth = getAttribute(element, "stroke-width")
    const strokeLinecap = getAttribute(element, "stroke-linecap")
    const strokeLinejoin = getAttribute(element, "stroke-linejoin")

    if (fill === "currentColor") fill = currentColor
    if (stroke === "currentColor") stroke = currentColor

    if (fill && fill !== "none") {
        result.fill = fill
    } else if (fill === null && defaults?.fill && defaults.fill !== "none") {
        result.fill = defaults.fill
    }

    if (stroke && stroke !== "none") {
        result.stroke = stroke
    } else if (stroke === null && defaults?.stroke && defaults.stroke !== "none") {
        result.stroke = defaults.stroke
    }

    if (strokeWidth) {
        result.strokeWidth = parseFloat(strokeWidth)
    } else if (defaults?.strokeWidth) {
        result.strokeWidth = defaults.strokeWidth
    }

    if (strokeLinecap) {
        result.strokeLinecap = strokeLinecap as SvgPathData["strokeLinecap"]
    } else if (defaults?.strokeLinecap) {
        result.strokeLinecap = defaults.strokeLinecap
    }

    if (strokeLinejoin) {
        result.strokeLinejoin = strokeLinejoin as SvgPathData["strokeLinejoin"]
    } else if (defaults?.strokeLinejoin) {
        result.strokeLinejoin = defaults.strokeLinejoin
    }

    return result
}

export function parseSvg(svg: string, currentColor: string = "#000000"): ParsedSvg {
    const svgMatch = svg.match(/<svg[^>]*>/i)
    if (!svgMatch) {
        return {
            viewBox: { minX: 0, minY: 0, width: 24, height: 24 },
            paths: [],
        }
    }

    const svgElement = svgMatch[0]

    const viewBoxAttr = getAttribute(svgElement, "viewBox")
    const viewBox = viewBoxAttr
        ? parseViewBox(viewBoxAttr)
        : { minX: 0, minY: 0, width: 24, height: 24 }

    const widthAttr = getAttribute(svgElement, "width")
    const heightAttr = getAttribute(svgElement, "height")
    const width = widthAttr ? parseFloat(widthAttr) : undefined
    const height = heightAttr ? parseFloat(heightAttr) : undefined

    if (!viewBoxAttr && width && height) {
        viewBox.width = width
        viewBox.height = height
    }

    const defaults: SvgDefaults = {}
    let svgFill = getAttribute(svgElement, "fill")
    let svgStroke = getAttribute(svgElement, "stroke")
    const svgStrokeWidth = getAttribute(svgElement, "stroke-width")
    const svgStrokeLinecap = getAttribute(svgElement, "stroke-linecap")
    const svgStrokeLinejoin = getAttribute(svgElement, "stroke-linejoin")

    if (svgFill === "currentColor") svgFill = currentColor
    if (svgStroke === "currentColor") svgStroke = currentColor

    if (svgFill) defaults.fill = svgFill
    if (svgStroke) defaults.stroke = svgStroke
    if (svgStrokeWidth) defaults.strokeWidth = parseFloat(svgStrokeWidth)
    if (svgStrokeLinecap) defaults.strokeLinecap = svgStrokeLinecap as SvgDefaults["strokeLinecap"]
    if (svgStrokeLinejoin) defaults.strokeLinejoin = svgStrokeLinejoin as SvgDefaults["strokeLinejoin"]

    const paths: SvgPathData[] = []

    const pathRegex = /<path[^>]*\/?>/gi
    let match
    while ((match = pathRegex.exec(svg)) !== null) {
        const pathData = parsePath(match[0], currentColor, defaults)
        if (pathData) paths.push(pathData)
    }

    const circleRegex = /<circle[^>]*\/?>/gi
    while ((match = circleRegex.exec(svg)) !== null) {
        const pathData = parseCircle(match[0], currentColor, defaults)
        if (pathData) paths.push(pathData)
    }

    const rectRegex = /<rect[^>]*\/?>/gi
    while ((match = rectRegex.exec(svg)) !== null) {
        const pathData = parseRect(match[0], currentColor, defaults)
        if (pathData) paths.push(pathData)
    }

    const ellipseRegex = /<ellipse[^>]*\/?>/gi
    while ((match = ellipseRegex.exec(svg)) !== null) {
        const pathData = parseEllipse(match[0], currentColor, defaults)
        if (pathData) paths.push(pathData)
    }

    const lineRegex = /<line[^>]*\/?>/gi
    while ((match = lineRegex.exec(svg)) !== null) {
        const pathData = parseLine(match[0], currentColor, defaults)
        if (pathData) paths.push(pathData)
    }

    const polygonRegex = /<polygon[^>]*\/?>/gi
    while ((match = polygonRegex.exec(svg)) !== null) {
        const pathData = parsePolygon(match[0], currentColor, defaults)
        if (pathData) paths.push(pathData)
    }

    const polylineRegex = /<polyline[^>]*\/?>/gi
    while ((match = polylineRegex.exec(svg)) !== null) {
        const pathData = parsePolyline(match[0], currentColor, defaults)
        if (pathData) paths.push(pathData)
    }

    return {
        viewBox,
        width,
        height,
        paths,
    }
}

const svgCache = new Map<string, ParsedSvg>()

export function parseSvgCached(svg: string, currentColor: string = "#000000"): ParsedSvg {
    const cacheKey = `${svg}::${currentColor}`

    let parsed = svgCache.get(cacheKey)
    if (!parsed) {
        parsed = parseSvg(svg, currentColor)
        svgCache.set(cacheKey, parsed)

        if (svgCache.size > 500) {
            const firstKey = svgCache.keys().next().value
            if (firstKey) svgCache.delete(firstKey)
        }
    }

    return parsed
}

