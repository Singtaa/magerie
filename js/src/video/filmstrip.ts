import type { FilmstripCell, FilmstripDensityMul } from "./types"
// Filmstrip cell layout - pure math for the timeline clip-pill thumbnails.
//
// A filmstrip is ONE horizontal strip texture of N frames sampled uniformly
// across a SOURCE's full duration (magerie.video.filmstrip). Thumbnails belong
// to the source media, not to clips or descriptors: every clip referencing the
// same source shares one strip, and a trim / speed / split / zoom only remaps
// which tiles show where - no regeneration.
//
// Display model (matches conventional NLE filmstrips): a clip pill is packed
// with fixed-width CELLS at the tile's NATURAL aspect (cellW = pillH * aspect,
// so frames are never stretched by zoom), and each cell shows the strip tile
// nearest the source time at that cell's position in the clip's source window.
// Zooming the timeline changes how many cells fit (finer / coarser time
// sampling), never the cell shape. Cells outside the timeline's visible
// content range are culled so a wide clip at high zoom stays cheap.
//
// This module is a LEAF (same rule as timelineOps.ts); the fetch/cache side
// lives in js/src/node-graph/video/videoFilmstrip.ts with the other view caches.

/** BASE tile sampling density: ~1 frame per source-second, clamped so short
 *  sources still read as a strip and long sources stay bounded (the native
 *  side additionally clamps the strip texture to 8192 px wide). Must be a
 *  PURE function of the source duration - it is part of the cache key. */
export function filmstripTileCount(durationSec: number): number {
    if (!(durationSec > 0)) return 8
    return Math.max(4, Math.min(32, Math.ceil(durationSec)))
}

/** Requested tile count for a density step (JS-side cap 64; the native side
 *  still clamps by strip width). PURE - part of the cache key. */
export function filmstripTileCountAt(durationSec: number, mul: FilmstripDensityMul): number {
    return Math.min(64, filmstripTileCount(durationSec) * mul)
}

/** Which density step a source WANTS at the current zoom: how many
 *  aspect-correct cells each BASE tile spans across. Over 2 cells per tile
 *  the frames visibly repeat -> step up; over 4 -> step to max. Returns 1
 *  for degenerate inputs. */
export function filmstripDensityMul(pxPerSec: number, srcDurSec: number, cellW: number): FilmstripDensityMul {
    if (!(pxPerSec > 0) || !(srcDurSec > 0) || !(cellW > 0)) return 1
    const tileSpanPx = (srcDurSec / filmstripTileCount(srcDurSec)) * pxPerSec
    const cellsPerTile = tileSpanPx / cellW
    if (cellsPerTile > 4) return 4
    if (cellsPerTile > 2) return 2
    return 1
}

/** Requested tile height in strip-texture px. Lane pills are laneHeight-6 =
 *  42 logical px tall; 84 keeps them crisp at 2x backing scale. */
export const FILMSTRIP_TILE_HEIGHT = 84

/** Floor for the cell width so an extreme portrait aspect cannot explode the
 *  cell count. */
const MIN_CELL_W = 16
/** Hard cap on returned cells - the visible range is already bounded by the
 *  node's content width, this is a safety net. */
const MAX_CELLS = 128

/** Lay out the visible thumbnail cells for a clip pill.
 *  - `clipW`/`clipH`: pill content size in px (clipW already reflects zoom).
 *  - `srcDurSec` + `sourceInSec` + `windowSec`: the clip's source window
 *    (windowSec = duration * speed).
 *  - `tileAspect`: strip tileWidth / strip height (post-rotation).
 *  - `visibleLeft`/`visibleRight`: the clip-local px range currently inside
 *    the timeline's content viewport; cells fully outside are culled.
 *  - `loop`: the clip loops (#477), so a cell past the source end shows the
 *    pass it is in, as playback does. Otherwise such a cell clamps to the
 *    LAST tile (a freeze-frame beats an empty cell).
 *  Degenerate inputs yield []. */
export function filmstripCells(opts: {
    clipW: number
    clipH: number
    srcDurSec: number
    sourceInSec: number
    windowSec: number
    tileAspect: number
    tileCount: number
    visibleLeft: number
    visibleRight: number
    loop?: boolean
}): FilmstripCell[] {
    const { clipW, clipH, srcDurSec, sourceInSec, windowSec, tileAspect, tileCount } = opts
    if (!(clipW > 0) || !(clipH > 0) || !(srcDurSec > 0) || !(windowSec > 0)) return []
    if (!(tileAspect > 0) || !(tileCount >= 1)) return []
    if (opts.visibleRight <= opts.visibleLeft) return []
    const cellW = Math.max(MIN_CELL_W, clipH * tileAspect)
    const lastCell = Math.ceil(clipW / cellW) - 1
    const first = Math.max(0, Math.floor(opts.visibleLeft / cellW))
    const last = Math.min(lastCell, Math.ceil(opts.visibleRight / cellW) - 1)
    const out: FilmstripCell[] = []
    for (let i = first; i <= last && out.length < MAX_CELLS; i++) {
        // Source time at the cell's horizontal center, mapped through the
        // clip's source window, picks the nearest uniform strip tile.
        const unwrapped = sourceInSec + (((i + 0.5) * cellW) / clipW) * windowSec
        const midSrc = opts.loop ? unwrapped % srcDurSec : unwrapped
        const tileIndex = Math.max(0, Math.min(tileCount - 1, Math.floor((midSrc / srcDurSec) * tileCount)))
        out.push({
            index: i,
            left: i * cellW,
            width: cellW,
            tileIndex,
            imageLeft: -tileIndex * cellW,
            imageWidth: tileCount * cellW,
        })
    }
    return out
}
