export interface SvgViewBox {
    minX: number
    minY: number
    width: number
    height: number
}

export interface SvgPathData {
    d: string
    /** Default black; "none" for no fill. */
    fill?: string
    stroke?: string
    strokeWidth?: number
    strokeLinecap?: "butt" | "round" | "square"
    strokeLinejoin?: "miter" | "round" | "bevel"
    /** 0-1, fill and stroke. */
    opacity?: number
    /** Times `opacity`. */
    fillOpacity?: number
    /** Times `opacity`. */
    strokeOpacity?: number
}

export interface ParsedSvg {
    viewBox: SvgViewBox
    width?: number
    height?: number
    paths: SvgPathData[]
}
