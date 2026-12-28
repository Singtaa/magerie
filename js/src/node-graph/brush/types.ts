// node-graph/brush: the module's public types (#926 A8).

/** Node param and settings default. */
export interface PreviewStrokeValue {
    points: Array<{ x: number; y: number; pressure: number; t?: number; tiltX?: number; tiltY?: number }>
    sizeRatio: number
    aspect: number
    opacity: number
    strokeId?: string
}
