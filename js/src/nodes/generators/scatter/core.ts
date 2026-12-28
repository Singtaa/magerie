// Shared by the Scatter executor and magerie.generators.scatter: same
// (params, outW, outH), same placements, same output.

import { mulberry32 } from "../../../utils"
import type { ScatterLayoutRecipe, ScatterPlacement, ScatterPlacementParams } from "./types"

/** FloodFill's colour hash: same RGB = same instance downstream. */
export function instanceColor(seed: number, idx: number): [number, number, number] {
    const rand = mulberry32((seed * 0xF3A1) ^ ((idx + 1) * 0x9E3779B1))
    rand()  // decorrelates the low bits
    return [
        Math.floor(rand() * 256),
        Math.floor(rand() * 256),
        Math.floor(rand() * 256),
    ]
}

/** The most cells an atlas side is cut into. */
export const SCATTER_ATLAS_MAX = 16

/** The atlas grid for these params: whole cells across and down, 1..16. */
export function scatterAtlasGrid(params: { atlasCols?: number; atlasRows?: number }): [number, number] {
    const side = (v: number | undefined) => Math.min(SCATTER_ATLAS_MAX, Math.max(1, Math.round(v ?? 1)))
    return [side(params.atlasCols), side(params.atlasRows)]
}

/** The layout with its defaults applied and its counts rounded and capped:
 *  the one set of numbers computeScatterPlacements (the JS twin) and the
 *  native builder (gpu.applyScatter, ScatterLayout.cpp) both lay out from. */
export function scatterLayoutRecipe(params: ScatterPlacementParams): ScatterLayoutRecipe {
    const [atlasCols, atlasRows] = scatterAtlasGrid(params)
    return {
        grid: params.layout === "grid",
        seed: params.seed ?? 42,
        count: Math.min(SCATTER_COUNT_ENTRY_MAX, Math.max(1, Math.round(params.count ?? 20))),
        gridX: Math.min(SCATTER_GRID_MAX, Math.max(1, Math.round(params.gridX ?? 8))),
        gridY: Math.min(SCATTER_GRID_MAX, Math.max(1, Math.round(params.gridY ?? 8))),
        jitter: Math.max(0, Math.min(1, params.positionJitter ?? 0.5)),
        scaleMin: params.scaleMin ?? 0.5,
        scaleMax: params.scaleMax ?? 1.0,
        rotationRange: params.rotationRange ?? 360,
        rotationCentred: !!params.rotationCentred,
        opacityMin: params.opacityMin ?? 0.5,
        opacityMax: params.opacityMax ?? 1.0,
        softnessMin: params.softnessMin ?? 0,
        softnessMax: params.softnessMax ?? 0,
        atlasCols,
        atlasRows,
        place: params.maskMode === "place" && params.layout !== "grid",
        spacing: params.layout === "grid" || params.maskMode === "place" ? 0 : Math.max(0, params.spacing ?? 0),
        spacingWraps: !!params.spacingWraps,
    }
}

/** Tries per copy for Spacing, its own place first: kScatterSpacingTries in
 *  ScatterLayout.h. */
const SCATTER_SPACING_TRIES = 30

/** The copies kept so far for Spacing, bucketed by cells at least the
 *  spacing wide (at most 1024 a side), so a test reads the 3 x 3 cells
 *  around a spot. Doubles throughout, as ScatterLayout.cpp's twin. */
function spacingField(outW: number, outH: number, minPx: number, wraps: boolean) {
    const cell = Math.max(minPx, Math.max(outW, outH) / 1024)
    const cols = Math.max(1, Math.ceil(outW / cell))
    const rows = Math.max(1, Math.ceil(outH / cell))
    const head = new Int32Array(cols * rows).fill(-1)
    const next: number[] = []
    const xs: number[] = []
    const ys: number[] = []
    const min2 = minPx * minPx
    const cellOf = (v: number, n: number) => Math.min(n - 1, Math.max(0, Math.floor(v / cell)))
    return {
        free(x: number, y: number): boolean {
            const cx = cellOf(x, cols), cy = cellOf(y, rows)
            for (let oy = -1; oy <= 1; oy++) {
                let gy = cy + oy
                if (wraps) gy = (gy + rows) % rows
                else if (gy < 0 || gy >= rows) continue
                for (let ox = -1; ox <= 1; ox++) {
                    let gx = cx + ox
                    if (wraps) gx = (gx + cols) % cols
                    else if (gx < 0 || gx >= cols) continue
                    for (let k = head[gy * cols + gx]; k >= 0; k = next[k]) {
                        let dx = Math.abs(xs[k] - x), dy = Math.abs(ys[k] - y)
                        if (wraps) {
                            dx = Math.min(dx, outW - dx)
                            dy = Math.min(dy, outH - dy)
                        }
                        if (dx * dx + dy * dy < min2) return false
                    }
                }
            }
            return true
        },
        add(x: number, y: number): void {
            const c = cellOf(y, rows) * cols + cellOf(x, cols)
            next.push(head[c])
            head[c] = xs.length
            xs.push(x)
            ys.push(y)
        },
    }
}

export function computeScatterPlacements(
    params: ScatterPlacementParams,
    outW: number,
    outH: number,
): ScatterPlacement[] {
    const r = scatterLayoutRecipe(params)
    const { seed, scaleMin, scaleMax, rotationRange, opacityMin, opacityMax, softnessMin, softnessMax } = r
    // The same draw either way, so a map never moves a copy (#1396).
    const rotationBase = r.rotationCentred ? -0.5 * rotationRange : 0
    const DEG_TO_RAD = Math.PI / 180

    const placements: ScatterPlacement[] = []
    const rand = mulberry32(seed)
    // Its OWN stream: one more draw per instance from `rand` would shift every
    // later position and change every saved scatter.
    const softnessFor = (idx: number): number => {
        if (softnessMax <= 0 && softnessMin <= 0) return 0
        const r = mulberry32((seed * 0x2F6B) ^ ((idx + 1) * 0x9E3779B1))()
        return softnessMin + r * (softnessMax - softnessMin)
    }

    if (r.grid) {
        const { gridX, gridY, jitter } = r
        const cellW = outW / gridX
        const cellH = outH / gridY
        let idx = 0
        for (let gy = 0; gy < gridY; gy++) {
            for (let gx = 0; gx < gridX; gx++) {
                const baseCx = (gx + 0.5) * cellW
                const baseCy = (gy + 0.5) * cellH
                const jx = (rand() - 0.5) * 2 * jitter * (cellW * 0.5)
                const jy = (rand() - 0.5) * 2 * jitter * (cellH * 0.5)
                const scale = scaleMin + rand() * (scaleMax - scaleMin)
                const rotation = (rotationBase + rand() * rotationRange) * DEG_TO_RAD
                const opacity = opacityMin + rand() * (opacityMax - opacityMin)
                placements.push({ cx: baseCx + jx, cy: baseCy + jy, scale, rotation, opacity, idx, softness: softnessFor(idx) })
                idx++
            }
        }
    } else {
        const minPx = r.spacing * Math.max(outW, outH)
        const field = minPx > 0 ? spacingField(outW, outH, minPx, r.spacingWraps) : null
        for (let n = 0; n < r.count; n++) {
            let cx = rand() * outW
            let cy = rand() * outH
            const scale = scaleMin + rand() * (scaleMax - scaleMin)
            const rotation = (rotationBase + rand() * rotationRange) * DEG_TO_RAD
            const opacity = opacityMin + rand() * (opacityMax - opacityMin)
            if (field) {
                // Its own place first, so only a crowded copy moves; then
                // tries from its OWN stream, so the rest keep their draws. A
                // copy with no room is dropped.
                if (!field.free(cx, cy)) {
                    const tries = mulberry32((seed * 0x3C6E) ^ ((n + 1) * 0x9E3779B1))
                    let found = false
                    for (let t = 1; t < SCATTER_SPACING_TRIES && !found; t++) {
                        cx = tries() * outW
                        cy = tries() * outH
                        found = field.free(cx, cy)
                    }
                    if (!found) continue
                }
                field.add(cx, cy)
            }
            placements.push({ cx, cy, scale, rotation, opacity, idx: n, softness: softnessFor(n) })
        }
    }
    // Each copy's atlas cell, its OWN stream like softness, so cutting the
    // stamp into cells never moves a copy.
    const cells = r.atlasCols * r.atlasRows
    if (cells > 1) {
        for (const p of placements) {
            const r = mulberry32((seed * 0x7A3D) ^ ((p.idx + 1) * 0x9E3779B1))()
            p.cell = Math.min(cells - 1, Math.floor(r * cells))
        }
    }
    return placements
}

/** Scatter's angle map mode for these params (#1396): undefined = random,
 *  as with no map wired. */
export function scatterAngleMode(params: { rotationMode?: string }, hasMap: boolean): "value" | "along" | undefined {
    if (!hasMap) return undefined
    if (params.rotationMode === "map") return "value"
    if (params.rotationMode === "along") return "along"
    return undefined
}

/** The angle map's turn for one copy, the CPU twin of the kernels'
 *  scatterResolveAngle: `map` is RGBA bytes (premultiplied, as read back),
 *  read at the centre wrapped into the canvas and scaled to the map. "value":
 *  luma x turn; "along": atan2 of the gradient over half the copy's size
 *  either side (at least a texel), 0 where the map is flat. Radians. */
export function scatterMapAngle(
    map: Uint8Array, mapW: number, mapH: number, outW: number, outH: number,
    p: { cx: number; cy: number; scale: number; scaleY?: number },
    stampW: number, stampH: number, mode: "value" | "along", turnRad: number, wrap: boolean,
): number {
    const luma = (tx: number, ty: number): number => {
        let ix = Math.floor(tx), iy = Math.floor(ty)
        if (wrap) {
            ix -= mapW * Math.floor(ix / mapW)
            iy -= mapH * Math.floor(iy / mapH)
        }
        ix = Math.min(mapW - 1, Math.max(0, ix))
        iy = Math.min(mapH - 1, Math.max(0, iy))
        const i = (iy * mapW + ix) * 4
        return (0.2126 * map[i] + 0.7152 * map[i + 1] + 0.0722 * map[i + 2]) / 255
    }
    const toMapX = mapW / outW, toMapY = mapH / outH
    const tx = (p.cx - outW * Math.floor(p.cx / outW)) * toMapX
    const ty = (p.cy - outH * Math.floor(p.cy / outH)) * toMapY
    if (mode === "value") return luma(tx, ty) * turnRad
    const half = 0.5 * Math.max(stampW * p.scale, stampH * (p.scaleY ?? p.scale))
    const kx = Math.max(1, half * toMapX), ky = Math.max(1, half * toMapY)
    const gx = (luma(tx + kx, ty) - luma(tx - kx, ty)) / (2 * kx)
    const gy = (luma(tx, ty + ky) - luma(tx, ty - ky)) / (2 * ky)
    return Math.hypot(gx, gy) >= 1 / 1024 ? Math.atan2(gy * toMapY, gx * toMapX) : 0
}

/** The Count slider's top (Grid's 64 x 64). Typed, Count goes on to
 *  SCATTER_COUNT_ENTRY_MAX. */
export const SCATTER_MAX_COUNT = 4096

/** The most copies Count takes, typed: a forest at 2048. The copies are
 *  built natively (ScatterLayout.cpp), a few ms at this count; the kernel
 *  has no cap (#1146) and culls the list per tile. */
export const SCATTER_COUNT_ENTRY_MAX = 65536

/** Grid X and Grid Y's top as the layout reads them (the sliders stop at 64). */
const SCATTER_GRID_MAX = 1024

/** Tries per copy for Mask "Place": kScatterPlaceTries in ScatterOptions.h. */
const SCATTER_PLACE_TRIES = 64

/** 12 + softness + keepRand + atlas cell + 1 pad: a 64-byte stride on both
 *  GPU twins. */
export const SCATTER_INSTANCE_FLOATS = 16

/** Copy idx's own random for the keep mask: kept where the mask's luma at its
 *  centre beats it. Its own stream, so a mask never moves a placement. */
export function scatterKeepRand(seed: number, idx: number): number {
    return mulberry32((seed * 0x5BD1) ^ ((idx + 1) * 0x9E3779B1))()
}

/** Every placement, in order: the kernel has no instance cap (#1146), it
 *  culls the list per 16 x 16 tile. A Float32Array: the binding reads it in
 *  place. */
export function flattenScatterInstances(placements: ScatterPlacement[], seed: number): Float32Array {
    const n = placements.length
    const flat = new Float32Array(n * SCATTER_INSTANCE_FLOATS)
    for (let i = 0; i < n; i++) {
        const p = placements[i]
        const [ir, ig, ib] = instanceColor(seed, p.idx)
        const o = i * SCATTER_INSTANCE_FLOATS
        flat[o + 0] = p.cx
        flat[o + 1] = p.cy
        flat[o + 2] = p.scale
        flat[o + 3] = p.rotation
        flat[o + 4] = p.opacity
        flat[o + 5] = ir / 255
        flat[o + 6] = ig / 255
        flat[o + 7] = ib / 255
        flat[o + 8] = p.scaleY ?? p.scale
        flat[o + 9] = p.tintR ?? 1
        flat[o + 10] = p.tintG ?? 1
        flat[o + 11] = p.tintB ?? 1
        flat[o + 12] = p.softness ?? 0
        flat[o + 13] = scatterKeepRand(seed, p.idx)
        flat[o + 14] = p.cell ?? 0                      // 15: pad
    }
    return flat
}

/** lowbias32 (Wellons), the place pass's hash: scatterHash in both kernels. */
function placeHash(x: number): number {
    x = (x ^ (x >>> 16)) >>> 0
    x = Math.imul(x, 0x7feb352d) >>> 0
    x = (x ^ (x >>> 15)) >>> 0
    x = Math.imul(x, 0x846ca68b) >>> 0
    return (x ^ (x >>> 16)) >>> 0
}

/** Mask "Place", the CPU twin of the kernels' scatterPlace: where copy `i`
 *  lands, or null when its SCATTER_PLACE_TRIES tries all miss (dropped).
 *  Each try picks a pixel and a spot in it from the copy's own hash stream,
 *  reads the mask texel under that pixel, and takes the spot when the mask's
 *  luma (Rec. 709 in 1/65535ths, integer) beats the try's own random. `mask`
 *  is RGBA bytes as read back. Float32 centres, as the kernels store them. */
export function scatterPlaceCentre(
    seed: number, i: number, mask: Uint8Array, maskW: number, maskH: number, outW: number, outH: number,
): { cx: number; cy: number } | null {
    const h = placeHash(((seed | 0) >>> 0) ^ placeHash(i >>> 0))
    for (let k = 0; k < SCATTER_PLACE_TRIES; k++) {
        const a = placeHash((h + 3 * k + 1) >>> 0)
        const b = placeHash((h + 3 * k + 2) >>> 0)
        const c = placeHash((h + 3 * k + 3) >>> 0)
        const px = Math.floor(((a >>> 16) * outW) / 65536)
        const py = Math.floor(((b >>> 16) * outH) / 65536)
        const m = (Math.floor(py * maskH / outH) * maskW + Math.floor(px * maskW / outW)) * 4
        const luma = ((54 * mask[m] + 183 * mask[m + 1] + 19 * mask[m + 2]) * 257) >>> 8
        if (luma > (c >>> 16)) {
            return { cx: Math.fround(px + (a & 0xFFFF) / 65536), cy: Math.fround(py + (b & 0xFFFF) / 65536) }
        }
    }
    return null
}
