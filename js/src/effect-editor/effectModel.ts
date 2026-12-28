// The effect as the editor reads it: the native model's saved form
// (magerie.effect.toJson) parsed once a revision, and the ramps in the shapes
// the board's own controls take (the Gradient node's stops for colour and
// alpha, the Animation Curve's points for a number over life), and back.

import type { EffectRamp, EffectTexture } from "../magerie"
import type { GradientStop } from "../nodes"

export type EffectRange = [number, number]
export type EffectRgba = [number, number, number, number]

export interface EmitterView {
    name: string
    /** Absent: shown. Off, the part makes no particles. */
    shown?: boolean
    rate: number
    bursts: Array<[number, number]>
    delay: number
    duration: number
    max: number
    shape: { kind: "point" | "sphere" | "cone"; size: number; angle: number; surface: boolean }
    start: { life: EffectRange; speed: EffectRange; size: EffectRange; spin: EffectRange; colour: EffectRgba | [EffectRgba, EffectRgba] }
    life: { size: Array<[number, number]>; colour: Array<[number, number, number, number, number]>; speed: Array<[number, number]>; erosion: Array<[number, number]> }
    gravity: number
    blend: "additive" | "alpha"
    space: "world" | "local"
    softness: number
    stretch: number
    texture: EffectTexture
}

export interface EffectView {
    name: string
    length: number
    loop: boolean
    seed: number
    light: { colour: [number, number, number]; strength: number; reach: number; flicker: number; shown?: boolean }
    emitters: EmitterView[]
}

/** The effect's model now, or null when there is none. */
export function readEffect(effectId: string): EffectView | null {
    const json = magerie.effect?.toJson(effectId)
    if (!json) return null
    let view: EffectView
    try {
        view = JSON.parse(json) as EffectView
    } catch {
        return null
    }
    // The saved form writes a range whose ends agree as one number.
    for (const e of view.emitters) {
        const s = e.start as unknown as Record<string, number | EffectRange>
        for (const k of ["life", "speed", "size", "spin"]) {
            const v = s[k]
            s[k] = typeof v === "number" ? [v, v] : v
        }
    }
    return view
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v))

function hex2(v: number): string {
    return Math.round(clamp01(v) * 255).toString(16).padStart(2, "0")
}

/** "#rrggbb" for straight 0..1 RGB. */
export function rgbHex(r: number, g: number, b: number): string {
    return `#${hex2(r)}${hex2(g)}${hex2(b)}`
}

function hexRgb(hex: string): [number, number, number] {
    const h = hex.replace("#", "")
    const full = h.length === 3 ? h.split("").map(c => c + c).join("") : h
    const n = parseInt(full.slice(0, 6), 16)
    if (!Number.isFinite(n)) return [1, 1, 1]
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}

/** Over life, colour and alpha (one ramp) as the Gradient node's stops. An
 *  empty ramp is white, whole, throughout. */
export function colourStops(ramp: EmitterView["life"]["colour"]): GradientStop[] {
    if (ramp.length === 0) return [{ position: 0, color: rgbHex(1, 1, 1), alpha: 1 }, { position: 1, color: rgbHex(1, 1, 1), alpha: 1 }]
    return ramp.map(([t, r, g, b, a]) => ({ position: t, color: rgbHex(r, g, b), alpha: a }))
}

/** The stops back as a ramp (2 to 8 points, in order). */
export function stopsRamp(stops: readonly GradientStop[]): EffectRamp {
    return [...stops]
        .sort((a, b) => a.position - b.position)
        .slice(0, 8)
        .map(s => {
            const [r, g, b] = hexRgb(s.color)
            return [clamp01(s.position), r, g, b, clamp01(s.alpha ?? 1)] as [number, number, number, number, number]
        })
}

/** A number over life as the Animation Curve's points (t 0..1). An empty
 *  ramp is `rest` throughout: 1 for a multiplier, 0 for erosion. */
export function curvePoints(ramp: Array<[number, number]>, rest = 1): Array<{ t: number; v: number }> {
    if (ramp.length === 0) return [{ t: 0, v: rest }, { t: 1, v: rest }]
    return ramp.map(([t, v]) => ({ t, v }))
}

/** The points back as a ramp: at least 2 (one point holds), at most 8,
 *  values 0 to `top`. */
export function pointsRamp(points: ReadonlyArray<{ t: number; v: number }>, top = Infinity): EffectRamp {
    const sorted = [...points].sort((a, b) => a.t - b.t).slice(0, 8).map(p => [clamp01(p.t), Math.min(top, Math.max(0, p.v))] as [number, number])
    if (sorted.length === 1) return [[0, sorted[0][1]], [1, sorted[0][1]]]
    return sorted
}

/** The start colour's one value (a range's low end). */
export function startColour(e: EmitterView): EffectRgba {
    const c = e.start.colour
    return (Array.isArray(c[0]) ? c[0] : c) as EffectRgba
}
