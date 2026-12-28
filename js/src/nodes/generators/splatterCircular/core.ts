// Radial placement for Circular Splatter. Shares the scatter RNG + instance
// packing, so both nodes have the same determinism contract.
//
// Seed once and consume a FIXED set of rolls per instance in a fixed order,
// so tweaking one jitter leaves every other instance stable. Positions are
// RELATIVE (radius as a fraction of min-dim), so a (params, seed) lays out
// proportionally the same at any resolution.

import { hsvToRgb, mulberry32 } from "../../../utils"
import { instanceColor, SCATTER_INSTANCE_FLOATS, type ScatterPlacement } from "../scatter"

/** The Count slider's max: a saved or scripted count past it is clamped. */
const SPLATTER_MAX_COUNT = 256

export interface SplatterCircularPlacementParams {
    count?: number
    radius?: number            // 0-1 fraction of half-min-dimension
    radialJitter?: number      // 0-1, fraction of radius
    tangentialJitter?: number  // 0-1, fraction of the inter-instance angular gap
    startAngle?: number        // deg
    angleSpread?: number       // deg (360 = full circle; < 360 = arc)
    phaseOffset?: number       // deg
    distribution?: string      // "even" | "golden-angle" | "random"
    rotationMode?: string      // "follow-tangent" | "fixed" | "random"
    rotationJitter?: number    // deg
    stampScale?: number
    scaleJitter?: number       // 0-1
    aspectJitter?: number      // 0-1, per-instance squash/stretch (area-preserving)
    tintJitter?: number        // 0-1, per-instance hue tint (0 = no tint)
    offsetX?: number           // circle-centre offset, fraction of canvas (default 0)
    offsetY?: number
    luminanceJitter?: number   // 0-1, dims a fraction of instances (via opacity)
    dropProbability?: number   // 0-1
    seed?: number
}

const DEG = Math.PI / 180
// Golden-ratio conjugate: successive multiples mod 1 fill [0,1) as evenly as
// possible without ever repeating - the arc-friendly form of the golden angle.
const GOLDEN_CONJUGATE = 0.6180339887498949


/** Per-axis scale (Aspect Jitter, area-preserving) + a tint (a random hue
 *  at saturation = Tint Jitter, so 0 = white = none). Its two rolls come AFTER
 *  the base roll set so old seeds stay stable. */
function aspectTint(scale: number, rAspect: number, rTint: number, aspectJitter: number, tintJitter: number):
    { scaleX: number; scaleY: number; tintR: number; tintG: number; tintB: number } {
    const f = Math.max(0.1, 1 + (rAspect - 0.5) * 2 * aspectJitter)
    const tint = hsvToRgb(rTint, Math.max(0, Math.min(1, tintJitter)), 1)
    return { scaleX: scale * f, scaleY: scale / f, tintR: tint.r, tintG: tint.g, tintB: tint.b }
}

/** Cheap: RNG + trig only. */
export function computeSplatterPlacements(
    params: SplatterCircularPlacementParams,
    outW: number,
    outH: number,
): ScatterPlacement[] {
    const count = Math.max(1, Math.min(SPLATTER_MAX_COUNT, Math.round(params.count ?? 24)))
    const radius = Math.max(0, params.radius ?? 0.72)
    const radialJitter = Math.max(0, params.radialJitter ?? 0)
    const tangentialJitter = Math.max(0, params.tangentialJitter ?? 0)
    const startAngle = (params.startAngle ?? 0) * DEG
    const angleSpread = (params.angleSpread ?? 360) * DEG
    const phaseOffset = (params.phaseOffset ?? 0) * DEG
    const distribution = params.distribution ?? "even"
    const rotationMode = params.rotationMode ?? "follow-tangent"
    const rotationJitter = (params.rotationJitter ?? 0) * DEG
    const stampScale = Math.max(0, params.stampScale ?? 1)
    const scaleJitter = Math.max(0, params.scaleJitter ?? 0)
    const aspectJitter = Math.max(0, params.aspectJitter ?? 0)
    const tintJitter = Math.max(0, params.tintJitter ?? 0)
    const luminanceJitter = Math.max(0, Math.min(1, params.luminanceJitter ?? 0))
    const dropProbability = Math.max(0, Math.min(1, params.dropProbability ?? 0))
    const seed = params.seed ?? 42

    // A full circle repeats the last instance onto the first, so distribute over
    // count; a partial arc spans the full spread inclusive.
    const isFull = angleSpread >= Math.PI * 2 - 1e-6
    const gap = angleSpread / count                 // inter-instance angular step
    // Fractions of canvas, so a ring can sit off-centre.
    const cx0 = outW * (0.5 + (params.offsetX ?? 0))
    const cy0 = outH * (0.5 + (params.offsetY ?? 0))
    const halfMin = Math.min(outW, outH) * 0.5

    const rand = mulberry32(seed)
    const placements: ScatterPlacement[] = []

    for (let i = 0; i < count; i++) {
        // Fixed roll order per instance: stable layout under param tweaks.
        const rAngle = rand()
        const rDrop = rand()
        const rAngleJit = rand()
        const rRadius = rand()
        const rRot = rand()
        const rRotJit = rand()
        const rScale = rand()
        const rLum = rand()

        let frac: number
        if (distribution === "golden-angle") {
            frac = (i * GOLDEN_CONJUGATE) % 1
        } else if (distribution === "random") {
            frac = rAngle
        } else {
            // even: full circle divides by count; an arc spans endpoints inclusive.
            frac = isFull ? i / count : (count === 1 ? 0.5 : i / (count - 1))
        }
        let angle = startAngle + phaseOffset + frac * angleSpread
        // Tangential jitter: nudge within the inter-instance gap.
        angle += (rAngleJit - 0.5) * tangentialJitter * gap

        const r = Math.max(0, radius * (1 + (rRadius - 0.5) * 2 * radialJitter))
        const R = r * halfMin
        const cx = cx0 + R * Math.cos(angle)
        const cy = cy0 + R * Math.sin(angle)

        let rotation: number
        if (rotationMode === "random") {
            rotation = rRot * Math.PI * 2
        } else if (rotationMode === "fixed") {
            rotation = 0
        } else {
            rotation = angle + Math.PI * 0.5   // follow-tangent
        }
        rotation += (rRotJit - 0.5) * 2 * rotationJitter

        const rAspect = rand()   // after the base rolls, so old seeds stay stable
        const rTint = rand()

        const scale = Math.max(0, stampScale * (1 + (rScale - 0.5) * 2 * scaleJitter))
        const opacity = Math.max(0, 1 - rLum * luminanceJitter)
        const at = aspectTint(scale, rAspect, rTint, aspectJitter, tintJitter)

        if (rDrop < dropProbability) continue   // rolls already consumed -> stable
        placements.push({ cx, cy, scale: at.scaleX, scaleY: at.scaleY, rotation, opacity, idx: i, tintR: at.tintR, tintG: at.tintG, tintB: at.tintB })
    }
    return placements
}

// A readback of the distance field REMAPPED so 0.5 = the d=isoOffset
// contour (a raw signed-px distance cannot survive the 16F->8bit readback).
export interface IsoField { data: Uint8Array | Uint8ClampedArray; w: number; h: number }

function sampleField(f: IsoField, x: number, y: number): number {
    const xi = Math.max(0, Math.min(f.w - 1, x)), yi = Math.max(0, Math.min(f.h - 1, y))
    const x0 = Math.floor(xi), y0 = Math.floor(yi)
    const x1 = Math.min(f.w - 1, x0 + 1), y1 = Math.min(f.h - 1, y0 + 1)
    const fx = xi - x0, fy = yi - y0
    const at = (px: number, py: number) => f.data[(py * f.w + px) * 4] / 255
    const a = at(x0, y0), b = at(x1, y0), c = at(x0, y1), d = at(x1, y1)
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy
}

// Marching squares, native (magerie.imaging.isoContour, src/core/imaging,
// #1309): it handles non-convex silhouettes (crescents, crosses) a centre
// ray-march cannot reach, and returns the longest closed contour (the outer
// silhouette) in field coords. In QuickJS the walk cost about 53 ms at
// 512x512, paid on every drag value of the frame shape. Bad dimensions give
// no contour.
export function extractContour(field: IsoField): Array<{ x: number; y: number }> {
    const buf = typeof magerie !== "undefined" ? magerie.imaging?.isoContour(field.data, field.w, field.h) : undefined
    if (!buf) return []
    const xy = new Float64Array(buf)
    const pts = new Array<{ x: number; y: number }>(xy.length / 2)
    for (let i = 0; i < pts.length; i++) pts[i] = { x: xy[2 * i], y: xy[2 * i + 1] }
    return pts
}

export function computeIsoLinePlacements(
    params: SplatterCircularPlacementParams,
    field: IsoField,
    outW: number,
    outH: number,
): ScatterPlacement[] {
    return placeAlongContour(params, { points: extractContour(field), w: field.w, h: field.h }, outW, outH)
}

/** The outer contour of an iso field, in field coords (extractContour). */
export interface IsoContour { points: Array<{ x: number; y: number }>; w: number; h: number }

/** Placements along a contour already extracted: the node keeps one per
 *  distance field (#1309), so only a new field pays for the readback. */
export function placeAlongContour(
    params: SplatterCircularPlacementParams,
    iso: IsoContour,
    outW: number,
    outH: number,
): ScatterPlacement[] {
    const count = Math.max(1, Math.min(SPLATTER_MAX_COUNT, Math.round(params.count ?? 24)))
    const radialJitter = Math.max(0, params.radialJitter ?? 0)
    const tangentialJitter = Math.max(0, params.tangentialJitter ?? 0)
    const distribution = params.distribution ?? "even"
    const rotationMode = params.rotationMode ?? "follow-tangent"
    const rotationJitter = (params.rotationJitter ?? 0) * DEG
    const stampScale = Math.max(0, params.stampScale ?? 1)
    const scaleJitter = Math.max(0, params.scaleJitter ?? 0)
    const aspectJitter = Math.max(0, params.aspectJitter ?? 0)
    const tintJitter = Math.max(0, params.tintJitter ?? 0)
    const luminanceJitter = Math.max(0, Math.min(1, params.luminanceJitter ?? 0))
    const dropProbability = Math.max(0, Math.min(1, params.dropProbability ?? 0))
    const seed = params.seed ?? 42

    const fcx = iso.w * 0.5, fcy = iso.h * 0.5   // for the outward-normal sign below
    const maxR = Math.min(iso.w, iso.h) * 0.5
    const contour = iso.points
    if (contour.length < 3) return []

    // Cumulative arc length around the closed contour (field space).
    const n = contour.length
    const cum = new Array<number>(n + 1)
    cum[0] = 0
    for (let i = 0; i < n; i++) {
        const p = contour[i], q = contour[(i + 1) % n]
        cum[i + 1] = cum[i] + Math.hypot(q.x - p.x, q.y - p.y)
    }
    const total = cum[n]
    const sx = outW / iso.w, sy = outH / iso.h

    // Resample to `count` arc-length-uniform points; jitter / rotate / drop per
    // instance.
    const rand = mulberry32(seed)
    const placements: ScatterPlacement[] = []
    for (let i = 0; i < count; i++) {
        const rAngle = rand(), rDrop = rand(), rAngleJit = rand(), rRadius = rand()
        const rRot = rand(), rRotJit = rand(), rScale = rand(), rLum = rand()

        let frac: number
        if (distribution === "golden-angle") frac = (i * GOLDEN_CONJUGATE) % 1
        else if (distribution === "random") frac = rAngle
        else frac = i / count
        // Tangential jitter walks along the contour by a fraction of the gap.
        frac += (rAngleJit - 0.5) * tangentialJitter * (1 / count)
        frac = ((frac % 1) + 1) % 1

        // Locate the arc-length position -> segment + local tangent.
        let target = frac * total
        let seg = 0
        while (seg < n && cum[seg + 1] < target) seg++
        const p = contour[seg % n], q = contour[(seg + 1) % n]
        const segLen = Math.max(1e-6, cum[seg + 1] - cum[seg])
        const lt = (target - cum[seg]) / segLen
        let px = p.x + (q.x - p.x) * lt, py = p.y + (q.y - p.y) * lt
        // Tangent + outward normal (field space).
        const tx = q.x - p.x, ty = q.y - p.y
        const tlen = Math.max(1e-6, Math.hypot(tx, ty))
        const nx = ty / tlen, ny = -tx / tlen   // perpendicular; sign disambiguated below
        // Radial jitter: offset along the normal, pointing away from centre.
        const outward = ((px - fcx) * nx + (py - fcy) * ny) >= 0 ? 1 : -1
        const jr = (rRadius - 0.5) * 2 * radialJitter * (maxR * 0.15)
        px += nx * outward * jr
        py += ny * outward * jr

        const contourAngle = Math.atan2(ty * sy, tx * sx)   // tangent in out space
        let rotation: number
        if (rotationMode === "random") rotation = rRot * Math.PI * 2
        else if (rotationMode === "fixed") rotation = 0
        else rotation = contourAngle   // follow-contour: stamp x-axis along the tangent
        rotation += (rRotJit - 0.5) * 2 * rotationJitter

        const rAspect = rand(), rTint = rand()   // appended, so old seeds stay stable
        const scale = Math.max(0, stampScale * (1 + (rScale - 0.5) * 2 * scaleJitter))
        const opacity = Math.max(0, 1 - rLum * luminanceJitter)
        const at = aspectTint(scale, rAspect, rTint, aspectJitter, tintJitter)

        if (rDrop < dropProbability) continue
        placements.push({ cx: px * sx, cy: py * sy, scale: at.scaleX, scaleY: at.scaleY, rotation, opacity, idx: i, tintR: at.tintR, tintG: at.tintG, tintB: at.tintB })
    }
    return placements
}

export const SPLATTER_BLEND_INDEX: Record<string, number> = { over: 0, max: 1, add: 2 }

/** The flat 16-float layout applyScatter expects (splatter passes softness
 *  0). */
export function flattenSplatterInstances(placements: ScatterPlacement[], seed: number): number[] {
    const n = placements.length
    const flat = new Array<number>(n * SCATTER_INSTANCE_FLOATS).fill(0)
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
        flat[o + 8] = p.scaleY ?? p.scale   // per-axis scale
        flat[o + 9] = p.tintR ?? 1          // per-instance tint
        flat[o + 10] = p.tintG ?? 1
        flat[o + 11] = p.tintB ?? 1
    }
    return flat
}
