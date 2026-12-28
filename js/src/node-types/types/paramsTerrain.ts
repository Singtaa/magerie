// The map nodes' params (nodes/filters/stamp and path, the map generator): nodes that
// shape a height. Places and sizes are shares of the picture, never pixels,
// so the Working Size (Full, Half, ...) changes only how soft a picture is.

/** How a stamp's height meets the height under it. */
export type StampCombine = "override" | "max" | "min" | "add" | "subtract" | "blend"

export interface StampParams {
    /** The footprint, and the shape when no picture is wired to Shape. */
    shape: "radial" | "box"
    combine: StampCombine
    /** The centre, a share of the picture's width and height (0.5 the middle). */
    centerX: number
    centerY: number
    /** The footprint's width, a share of the picture's longer side. */
    size: number
    /** Width over height: 1 round or square, 2 twice as wide. */
    aspect: number
    /** Degrees, clockwise. */
    rotation: number
    /** The stamp's height runs from base to base + span (absolute, 0-1). */
    base: number
    span: number
    /** The share of the radius the edge eases over: 0 a hard edge, 1 all of it. */
    falloff: number
    ease: "smooth" | "linear"
    /** 0-1: how far the stamp goes toward its combine. */
    strength: number
    /** How far the rim wanders, a share of the radius. 0 a clean edge. */
    edgeNoise: number
    /** Bumps across the stamp. */
    edgeScale: number
    seed: number
}

export interface PathParams {
    /** A point's width when it has none, a share of the picture's longer side. */
    width: number
    /** The most the line's height may change over the picture's longer side. */
    maxSlope: number
    /** When the ground is steeper: dig through (cut), bridge (fill), or halfway. */
    grade: "cut" | "fill" | "both"
}

export interface TerrainParamsMap {
    stamp: StampParams
    path: PathParams
}
