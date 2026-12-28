// Dynamics table: a row maps a 0..1 source through min/max/curve to a
// multiplier on a target; rows sharing a target multiply. The live path and
// QuickShape replay both go through evalMapping, so the curve math can't drift
// between them. Native receives the resolved scalars.

import type { BrushSettings, DynamicsMapping, DynamicsRow, DynamicsSource, DynamicsTarget } from "./types"

/**
 * Brush diameters per second that the velocity source normalizes to, which
 * makes it size, zoom and replay invariant. High on purpose: normal drawing
 * (~15-55) stays near the row's min; only flicks reach max.
 */
export const VELOCITY_REFERENCE_DIAM_PER_SEC = 160

/**
 * Size multiplier at full tilt signal and tiltSize 1. The slider's % is not
 * Procreate's internal scale; `_BRUSHES.md` values are relative references.
 * A normal grip rarely passes ~0.6-0.7 altitude, so every tilt effect ramps
 * gently; `tiltSignal`'s saturation is the lever to reach full sooner.
 */
export const TILT_SIZE_MULTIPLIER_AT_FULL = 4.0

// No default velocity rows, on purpose: width is pressure-driven (a fast flick
// keeps full width, as in Procreate), and an always-on velocity taper made the
// end-taper snap worse. Velocity stays a source for a per-brush dynamic, and
// still drives the end-taper gate in StrokeCoordinator.

/**
 * Below this altitude tilt does nothing. People sketch with the pen already
 * tilted ~30° (altitude ~0.5), so tilt must start above the normal grip or
 * every stroke reads as charcoal. Measured on an Intuos Pro: normal drawing
 * tops out at ~0.53, deliberate tilt starts at ~0.78.
 */
export const TILT_DEADZONE_ALTITUDE = 0.55

/** Altitude where a tilt effect reaches full strength: the top of the
 *  measured deliberate-tilt range. */
export const TILT_SATURATION_ALTITUDE = 0.9

/**
 * 0..1: altitude, hypot(tiltX, tiltY) (0 upright, ~1 flat), ramped from the
 * deadzone to saturation. `tiltAngleDeg` raises the deadzone toward
 * saturation. Every tilt effect, per dab and per stroke, gates on this.
 */
export function tiltSignal(tiltX: number, tiltY: number, tiltAngleDeg: number): number {
    const altitude = Math.min(1, Math.hypot(tiltX, tiltY))
    const angleFrac = Math.min(1, Math.max(0, tiltAngleDeg / 90))
    const low = TILT_DEADZONE_ALTITUDE + angleFrac * (TILT_SATURATION_ALTITUDE - TILT_DEADZONE_ALTITUDE)
    const denom = Math.max(1e-4, TILT_SATURATION_ALTITUDE - low)
    return Math.max(0, Math.min(1, (altitude - low) / denom))
}

/** Eases grain depth toward 1 by tiltGradation x signal. */
export function applyTiltGradation(baseGrainDepth: number, signal: number, tiltGradation: number): number {
    if (tiltGradation <= 0 || signal <= 0) return baseGrainDepth
    return baseGrainDepth + tiltGradation * signal * (1 - baseGrainDepth)
}

/**
 * Tilt's grain gradation, per stroke because native grain is per stroke.
 * `tiltX`/`tiltY` are a representative stroke tilt: touch-down when live, the
 * path average in preview replay.
 */
export function applyTiltToStrokeSettings(settings: BrushSettings, tiltX: number, tiltY: number): BrushSettings {
    const grad = settings.tiltGradation ?? 0
    if (grad <= 0) return settings
    const sig = tiltSignal(tiltX, tiltY, settings.tiltAngle ?? 0)
    return { ...settings, grainDepth: applyTiltGradation(settings.grainDepth ?? 0, sig, grad) }
}

/** Height mode: the share of the press tilt takes off before the opacity
 *  curve (opacity is the cut depth: the side of the stick spreads the press). */
export function heightTiltPress(s: BrushSettings): number {
    return s.grainApply === "height" ? Math.max(0, Math.min(1, s.tiltOpacity ?? 0)) : 0
}

/** `rotation` turned toward the azimuth by `t` (0-1) the short way, modulo a
 *  half turn: an oval is the same either way round. */
export function tiltOvalRotation(rotation: number, azimuth: number, t: number): number {
    let d = azimuth - rotation
    d -= Math.PI * Math.round(d / Math.PI)
    return rotation + d * t
}

/** min + (max - min) * clamp(input, 0, 1)^curve. */
export function evalMapping(m: DynamicsMapping, input: number): number {
    const clamped = Math.max(0, Math.min(1, input))
    // Hot path (~100k calls per stroke-second with catch-up). pow(t, 1) === t
    // exactly, so curve 1 skips it.
    const t = m.curve === 1 ? clamped : Math.pow(clamped, m.curve)
    return m.min + (m.max - m.min) * t
}

/** Flow's multiplier for the brush's size (flowSizeGain): 1 below
 *  flowSizeFrom, 1 + flowSizeGain at flowSizeTo and above, straight between,
 *  on the diameter `size * 2`. 1 exactly when the brush sets no gain, so a
 *  brush without it lays the same bits. */
export function flowSizeFactor(s: BrushSettings): number {
    const gain = s.flowSizeGain ?? 0
    if (gain === 0) return 1
    const from = s.flowSizeFrom ?? 0
    const to = s.flowSizeTo ?? from
    const diameter = s.size * 2
    const t = to > from ? Math.max(0, Math.min(1, (diameter - from) / (to - from))) : (diameter >= from ? 1 : 0)
    return 1 + gain * t
}

/** 1 for a target with no rows; a missing input reads as 0 (the row's min). */
export function resolveMultiplier(
    rows: readonly DynamicsRow[],
    target: DynamicsTarget,
    inputs: Partial<Record<DynamicsSource, number>>,
): number {
    let mult = 1
    for (const r of rows) {
        if (r.target === target) mult *= evalMapping(r, inputs[r.source] ?? 0)
    }
    return mult
}

/**
 * The brush's pressure rows, plus tilt rows when the brush opts in. Tilt rows
 * have min 1, so at signal 0 they change nothing, and a brush with tiltSize 0
 * adds no row at all.
 */
export function buildDynamicsRows(s: BrushSettings): DynamicsRow[] {
    const rows: DynamicsRow[] = []
    const d = s.dynamics
    if (d?.size) rows.push({ source: "pressure", target: "size", ...d.size })
    if (d?.opacity) rows.push({ source: "pressure", target: "opacity", ...d.opacity })
    if (d?.flow) rows.push({ source: "pressure", target: "flow", ...d.flow })
    const tiltSize = s.tiltSize ?? 0
    if (tiltSize > 0) {
        rows.push({
            source: "tilt",
            target: "size",
            min: 1,
            max: 1 + tiltSize * (TILT_SIZE_MULTIPLIER_AT_FULL - 1),
            curve: 1,
        })
    }
    // Height mode: tilt lowers the press into the curve instead (heightTiltPress).
    const tiltOpacity = s.grainApply === "height" ? 0 : s.tiltOpacity ?? 0
    if (tiltOpacity > 0) {
        rows.push({
            source: "tilt",
            target: "opacity",
            min: 1,
            max: Math.max(0, 1 - tiltOpacity),
            curve: 1,
        })
    }
    return rows
}
