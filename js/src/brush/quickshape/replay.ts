import type { BrushSettings, Dab, DynamicsMapping } from ".."
import { evalMapping } from ".."
import type { RecognizedShape, StrokePoint, Vec2, ReplayOptions } from "./types"
import { shapeToPath, isClosedShape } from "./shapePath"

/**
 * World-space dabs along a recognized shape, carrying the original stroke's
 * pressure profile by arclength. Spacing follows the effective (post-dynamics)
 * size, as in StrokeCoordinator, and dabOpacity includes flow. No scatter,
 * jitter, fall-off or wet-mix: a snapped shape should be clean. Rotation is
 * kept, since textured tips depend on it.
 */
export function replayShape(
    shape: RecognizedShape,
    originalPoints: StrokePoint[],
    settings: BrushSettings,
    options: ReplayOptions = {},
): Dab[] {
    const path = shapeToPath(shape, settings.size)
    if (path.length < 2) return []

    const cum: number[] = [0]
    for (let i = 1; i < path.length; i++) {
        const dx = path[i].x - path[i - 1].x
        const dy = path[i].y - path[i - 1].y
        cum.push(cum[i - 1] + Math.sqrt(dx * dx + dy * dy))
    }
    const total = cum[cum.length - 1]
    if (total < 1e-6) return []

    const profile = buildPressureProfile(originalPoints)
    const closed = isClosedShape(shape)
    const startOffset = options.startOffset ?? 0
    const startS = (((startOffset % 1) + 1) % 1) * total

    const dabs: Dab[] = []
    let prevX = path[0].x
    let prevY = path[0].y
    let walked = 0
    let s = startS
    const minStep = Math.max(0.5, settings.size * settings.spacing * 0.25)
    const maxIter = Math.ceil(total / minStep) + 16

    for (let iter = 0; iter < maxIter && walked < total; iter++) {
        if (closed) {
            if (s >= total) s -= total
            else if (s < 0) s += total
        } else if (s > total) break

        // Linear scan: paths have < 100 points.
        let segIdx = 1
        while (segIdx < cum.length - 1 && cum[segIdx] < s) segIdx++

        const a = path[segIdx - 1]
        const b = path[segIdx]
        const segLen = cum[segIdx] - cum[segIdx - 1]
        const u = segLen > 1e-9 ? (s - cum[segIdx - 1]) / segLen : 0
        const x = a.x + (b.x - a.x) * u
        const y = a.y + (b.y - a.y) * u

        const frac = closed ? walked / total : s / total
        const pressure = samplePressureProfile(profile, frac)

        const dyn = applyDynamics(settings, pressure)
        const rotation = computeRotation(settings, x - prevX, y - prevY, options.deterministicRotation === true, options.random)

        dabs.push({
            x, y,
            pressure,
            size: dyn.size,
            dabOpacity: dyn.dabOpacity * dyn.flow,
            rotation,
            flow: dyn.flow,
        })

        prevX = x
        prevY = y

        const stepSize = Math.max(1, dyn.size * 2 * settings.spacing)
        s += stepSize
        walked += stepSize
    }

    // An open shape ends exactly on its endpoint, not a spacing short.
    if (!closed) {
        const endX = path[path.length - 1].x
        const endY = path[path.length - 1].y
        const lastDab = dabs[dabs.length - 1]
        const gap = lastDab
            ? Math.sqrt((lastDab.x - endX) ** 2 + (lastDab.y - endY) ** 2)
            : Infinity
        if (gap > 0.5 * settings.size * settings.spacing) {
            const endPressure = samplePressureProfile(profile, 1)
            const endDyn = applyDynamics(settings, endPressure)
            const endRot = computeRotation(settings, endX - prevX, endY - prevY, options.deterministicRotation === true, options.random)
            dabs.push({
                x: endX,
                y: endY,
                pressure: endPressure,
                size: endDyn.size,
                dabOpacity: endDyn.dabOpacity * endDyn.flow,
                rotation: endRot,
                flow: endDyn.flow,
            })
        }
    }

    return dabs
}

// Pressure profile (arclength-parameterized resampling of the original stroke)

interface PressureProfile {
    /** Strictly increasing. */
    fracs: number[]
    pressures: number[]
}

function buildPressureProfile(points: StrokePoint[]): PressureProfile {
    if (points.length === 0) return { fracs: [0, 1], pressures: [1, 1] }
    if (points.length === 1) return { fracs: [0, 1], pressures: [points[0].pressure, points[0].pressure] }

    const cum: number[] = [0]
    for (let i = 1; i < points.length; i++) {
        const dx = points[i].x - points[i - 1].x
        const dy = points[i].y - points[i - 1].y
        cum.push(cum[i - 1] + Math.sqrt(dx * dx + dy * dy))
    }
    const total = cum[cum.length - 1]
    if (total < 1e-9) {
        return { fracs: [0, 1], pressures: [points[0].pressure, points[0].pressure] }
    }
    return {
        fracs: cum.map(c => c / total),
        pressures: points.map(p => p.pressure),
    }
}

function samplePressureProfile(p: PressureProfile, frac: number): number {
    const f = Math.max(0, Math.min(1, frac))
    if (p.fracs.length < 2) return p.pressures[0] ?? 1
    if (f <= p.fracs[0]) return p.pressures[0]
    if (f >= p.fracs[p.fracs.length - 1]) return p.pressures[p.pressures.length - 1]
    let lo = 0, hi = p.fracs.length - 1
    while (hi - lo > 1) {
        const mid = (lo + hi) >> 1
        if (p.fracs[mid] <= f) lo = mid
        else hi = mid
    }
    const segLen = p.fracs[hi] - p.fracs[lo]
    const u = segLen > 1e-9 ? (f - p.fracs[lo]) / segLen : 0
    return p.pressures[lo] + (p.pressures[hi] - p.pressures[lo]) * u
}

// Dynamics + rotation (mirrors StrokeCoordinator)

function applyDynamics(s: BrushSettings, pressure: number): { size: number; dabOpacity: number; flow: number } {
    // Pressure rows only: a snapped shape is clean.
    const ev = (m: DynamicsMapping | undefined, base: number): number =>
        m ? base * evalMapping(m, pressure) : base
    const baseFlow = s.flow ?? 1
    return {
        size: ev(s.dynamics?.size, s.size),
        dabOpacity: s.dynamics?.opacity
            ? Math.max(0, Math.min(1, ev(s.dynamics.opacity, 1.0)))
            : 1.0,
        flow: s.dynamics?.flow
            ? Math.max(0, Math.min(1, ev(s.dynamics.flow, baseFlow)))
            : baseFlow,
    }
}

function computeRotation(s: BrushSettings, dx: number, dy: number, deterministic: boolean, random: () => number = Math.random): number {
    const mode = s.rotationMode ?? "random"
    if (deterministic) return s.rotation ?? 0
    if (mode === "fixed") return s.rotation ?? 0
    if (mode === "followStroke") {
        return dx * dx + dy * dy > 0.01 ? Math.atan2(dy, dx) : 0
    }
    return random() * Math.PI * 2
}

export { shapeToPath, isClosedShape, pathArclength, spacingFor } from "./shapePath"
export type { Vec2 }
