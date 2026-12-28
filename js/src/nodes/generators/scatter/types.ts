// nodes/generators/scatter: the module's public types (#926 A8).

export interface ScatterPlacement {
    cx: number
    cy: number
    scale: number
    rotation: number
    opacity: number
    idx: number
    // Default: uniform scale, no tint.
    scaleY?: number
    tintR?: number
    tintG?: number
    tintB?: number
    /** 0..1: 0 = the stamp as-is, >0 = sampled from its mip chain at a
     *  fractional LOD, a soft blob. */
    softness?: number
    /** The stamp atlas cell this copy draws, row by row from the top left
     *  (scatterAtlasGrid). Absent = 0, the whole stamp with no atlas. */
    cell?: number
}

/** The layout with defaults applied and counts rounded (scatterLayoutRecipe):
 *  what computeScatterPlacements and the native builder (ScatterLayout.cpp,
 *  through gpu.applyScatter) both start from. */
export interface ScatterLayoutRecipe {
    grid: boolean
    seed: number
    count: number
    gridX: number
    gridY: number
    /** 0..1. */
    jitter: number
    scaleMin: number
    scaleMax: number
    rotationRange: number
    rotationCentred: boolean
    opacityMin: number
    opacityMax: number
    softnessMin: number
    softnessMax: number
    atlasCols: number
    atlasRows: number
    /** The Mask picks where copies land (Mask "Place"). */
    place: boolean
    /** The least distance between copies' centres, a share of the longer
     *  side; 0 when off (Grid, Place, or no Spacing). */
    spacing: number
    /** Spacing measures across the wrapped edges (the copies wrap). */
    spacingWraps: boolean
}

export interface ScatterPlacementParams {
    layout?: string
    seed?: number
    /** 0..1. */
    softnessMin?: number
    softnessMax?: number
    count?: number
    gridX?: number
    gridY?: number
    positionJitter?: number
    scaleMin?: number
    scaleMax?: number
    rotationRange?: number
    /** With an angle map (#1396): the random part spreads either side of
     *  the map's angle, (rand - 0.5) x Range, the same draw. */
    rotationCentred?: boolean
    opacityMin?: number
    opacityMax?: number
    /** The Stamp as a sheet of equal cells, Columns x Rows; each copy draws
     *  one at random. 1 x 1 (or absent) is the whole stamp. */
    atlasCols?: number
    atlasRows?: number
    /** "place": the Mask picks where copies land; "thin" (default): it
     *  thins them where they fall. */
    maskMode?: string
    /** Random layout: the least distance between copies' centres, a share of
     *  the longer side. Off with Mask "Place", which moves copies after. */
    spacing?: number
    /** Spacing measures across the edges: the copies wrap (Edges). */
    spacingWraps?: boolean
}
