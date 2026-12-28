// Unlike Scatter's bitmap stamps, each particle is an analytic disc, ring or
// streak with a per-pixel smoothstep edge: softness is exact at any size (no
// mip blockiness). The instances are a storage buffer, so thousands are fine;
// `applyParticles` (MetalRenderer.mm / D2DRenderer.cpp) tile-culls them per
// 16x16 threadgroup.

import { instanceColor } from "../scatter"
import { mulberry32 } from "../../../utils"
import type { Particle, ParticlePlacementParams, ParticleShape } from "./types"

export const PARTICLE_SHAPE_INDEX: Record<ParticleShape, number> = { disc: 0, ring: 1, streak: 2 }
export const PARTICLE_BLEND_INDEX: Record<string, number> = { over: 0, max: 1, add: 2 }

/** Floats per particle in the flat layout `applyParticles` expects (48-byte
 *  stride on both GPU twins): cx, cy, radius (px), softness, opacity,
 *  rotation (rad), extra (streak length ratio / ring thickness), idR, idG,
 *  idB, pad, pad. */
export const PARTICLE_FLOATS = 12

/** The node's per-node `capabilities.timeDependent`. */
export function isParticleMotionOn(params: { motion?: unknown }): boolean {
    return params.motion === "flow" || params.motion === "burst"
}

/** `time` in seconds. Flow and Burst are closed-form in time (no simulation
 *  state), so scrubbing, playback and a bake agree frame for frame. */
export function computeParticles(params: ParticlePlacementParams, outW: number, outH: number, time = 0): Particle[] {
    const field = buildField(params, outW, outH)
    field.move?.(time)
    return field.particles
}

/** A field's particles plus `move(t)`, which sets each one's time-dependent
 *  values (position, and opacity / rotation where motion drives them) and
 *  nothing else. Everything else (placement, motion draws) is fixed at build.
 *  Still has no `move`. */
interface ParticleField {
    particles: Particle[]
    move: ((t: number) => void) | null
}

function buildField(params: ParticlePlacementParams, outW: number, outH: number): ParticleField {
    if (params.motion === "flow") return flowField(params, outW, outH)
    const still = computeStillParticles(params, outW, outH)
    if (params.motion === "burst") return { particles: still, move: burstMove(params, outW, outH, still) }
    return { particles: still, move: null }
}

// A playback tick re-runs a moving Particles node up to ~30 times a second
// with only the time changed, so the GPU path keeps each field it built (and
// its flat list with the ID colours already in) and per tick only moves the
// particles and copies the four moving floats. Keyed on every placement
// param and the size; colours and blend mode are not placement. A few
// entries: one per moving Particles node on a board, and a slider drag
// replaces one per step.

const FIELD_CACHE_CAP = 4

/** Every placement param, so the compiler fails here when one is added. */
const PLACEMENT_KEYS: Record<keyof ParticlePlacementParams, true> = {
    seed: true, count: true, distribution: true, spread: true, falloff: true,
    sizeMin: true, sizeMax: true, softnessMin: true, softnessMax: true,
    opacityMin: true, opacityMax: true, rotationRange: true, shape: true,
    streakLength: true, ringThickness: true, originX: true, originY: true,
    motion: true, direction: true, speedMin: true, speedMax: true,
    angleVariation: true, gravity: true, life: true, sway: true,
    alignToMotion: true, loop: true,
}
const PLACEMENT_KEY_LIST = Object.keys(PLACEMENT_KEYS) as (keyof ParticlePlacementParams)[]

interface CachedField extends ParticleField {
    flat: Float32Array
}

const fieldCache = new Map<string, CachedField>()

/** `flattenParticles(computeParticles(params, outW, outH, time), seed)` as
 *  float32, from a cached field: the same values bit for bit. The array is
 *  reused by the next call with the same params, so hand it straight to the
 *  GPU (which copies it) and do not keep it. */
export function particlesFlatAt(params: ParticlePlacementParams, outW: number, outH: number, time = 0): Float32Array {
    const key = `${outW}x${outH}:${JSON.stringify(PLACEMENT_KEY_LIST.map(k => params[k] ?? null))}`
    let field = fieldCache.get(key)
    if (field) {
        fieldCache.delete(key)
    } else {
        const built = buildField(params, outW, outH)
        field = { ...built, flat: writeFlat(new Float32Array(built.particles.length * PARTICLE_FLOATS), built.particles, params.seed ?? 7) }
        if (fieldCache.size >= FIELD_CACHE_CAP) fieldCache.delete(fieldCache.keys().next().value!)
    }
    // Most recently used last.
    fieldCache.set(key, field)
    if (field.move) {
        field.move(time)
        const { particles, flat } = field
        for (let i = 0; i < particles.length; i++) {
            const p = particles[i]
            const o = i * PARTICLE_FLOATS
            flat[o] = p.cx
            flat[o + 1] = p.cy
            flat[o + 4] = p.opacity
            flat[o + 5] = p.rotation
        }
    }
    return field.flat
}

/** Every particle draws the same number of random values in the same order
 *  whatever the params, so changing a range or the distribution never
 *  reshuffles the others. */
function computeStillParticles(params: ParticlePlacementParams, outW: number, outH: number, countOverride?: number): Particle[] {
    const seed = params.seed ?? 7
    const count = countOverride ?? Math.max(0, Math.round(params.count ?? 400))
    const originX = params.originX ?? 0.5
    const originY = params.originY ?? 0.5
    const distribution = params.distribution ?? "radial"
    const spread = Math.max(0.01, Math.min(1, params.spread ?? 0.9))
    const falloff = Math.max(0, Math.min(1, params.falloff ?? 0.5))
    const minDim = Math.max(1, Math.min(outW, outH))
    const sizeMin = params.sizeMin ?? 0.005
    const sizeMax = params.sizeMax ?? 0.03
    const softMin = params.softnessMin ?? 0.1
    const softMax = params.softnessMax ?? 0.6
    const opMin = params.opacityMin ?? 0.7
    const opMax = params.opacityMax ?? 1
    const rotRange = (params.rotationRange ?? 360) * Math.PI / 180
    const shape = params.shape ?? "disc"
    const extra = shape === "streak" ? Math.max(1, params.streakLength ?? 4)
        : shape === "ring" ? Math.max(0.05, Math.min(1, params.ringThickness ?? 0.3))
        : 0

    const rand = mulberry32(seed)
    const out: Particle[] = []
    for (let n = 0; n < count; n++) {
        // Always six draws per particle, in this order.
        const u0 = rand(), u1 = rand(), u2 = rand(), u3 = rand(), u4 = rand(), u5 = rand()
        let cx: number, cy: number
        if (distribution === "fill") {
            cx = u0 * outW
            cy = u1 * outH
        } else {
            // Uniform-over-disc is r = sqrt(u); raising the exponent pulls the
            // mass toward the centre. Placed in the ellipse inscribed in the
            // output so a non-square texture still fills its frame.
            const angle = u0 * Math.PI * 2
            const r = Math.pow(u1, 0.5 + falloff * 2.5) * spread
            cx = outW * originX + Math.cos(angle) * r * outW * 0.5
            cy = outH * originY + Math.sin(angle) * r * outH * 0.5
        }
        out.push({
            cx, cy,
            radius: (sizeMin + u2 * (sizeMax - sizeMin)) * minDim,
            softness: softMin + u3 * (softMax - softMin),
            opacity: opMin + u4 * (opMax - opMin),
            rotation: u5 * rotRange,
            extra,
            idx: n,
        })
    }
    return out
}

// Motion draws come from a per-particle stream hashed from (seed, index,
// salt), separate from placement's six draws, so turning motion on never
// changes a particle's size, softness or opacity, and animating Count adds
// or removes particles without moving the rest.

const MOTION_SALT = 0x6d6f7465
const BIRTH_SALT = 0x62697274    // Burst: per life

/** murmur3 finalizer. */
function hash3(a: number, b: number, c: number): number {
    let h = (Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca77) ^ Math.imul(c | 0, 0xc2b2ae3d)) >>> 0
    h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b)
    h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35)
    h ^= h >>> 16
    return h >>> 0
}

interface MotionShared {
    minDim: number
    dirRad: number
    speedMin: number
    speedMax: number
    angleVar: number
    sway: number
    align: boolean
    loop: number
}

function motionShared(params: ParticlePlacementParams, outW: number, outH: number): MotionShared {
    const minDim = Math.max(1, Math.min(outW, outH))
    const sMin = Math.max(0, params.speedMin ?? 0.4)
    const sMax = Math.max(sMin, params.speedMax ?? 0.8)
    return {
        minDim,
        dirRad: (params.direction ?? 90) * Math.PI / 180,
        speedMin: sMin * minDim,
        speedMax: sMax * minDim,
        angleVar: Math.max(0, Math.min(360, params.angleVariation ?? 10)) * Math.PI / 180,
        sway: Math.max(0, params.sway ?? 0) * minDim,
        align: (params.alignToMotion ?? true) && (params.shape ?? "disc") === "streak",
        loop: Math.max(0, params.loop ?? 0),
    }
}

/** Sway: amplitude (px), frequency (Hz) and phase from motion draws; the
 *  frequency rounds to whole cycles per loop so a loop closes. */
function swayOf(m: MotionShared, ra: number, rf: number, rp: number): { amp: number; freq: number; phase: number } {
    const amp = m.sway * (0.5 + 0.5 * ra)
    let freq = 0.25 + 0.5 * rf
    if (m.loop > 0) freq = Math.max(1, Math.round(freq * m.loop)) / m.loop
    return { amp, freq, phase: rp * Math.PI * 2 }
}

/** Flow: the field drifts along the Direction and wraps across a domain
 *  padded by the largest particle (and the sway), in the frame rotated to
 *  the Direction, so nothing pops at an edge whatever the heading. With a
 *  Loop, each particle's travel per loop rounds to whole domain lengths. */
function flowField(params: ParticlePlacementParams, outW: number, outH: number): ParticleField {
    const m = motionShared(params, outW, outH)
    const shape = params.shape ?? "disc"
    const extraMax = shape === "streak" ? Math.max(1, params.streakLength ?? 4) : 1
    const pad = (params.sizeMax ?? 0.03) * m.minDim * extraMax + m.sway + 2
    const c = Math.cos(m.dirRad), s = Math.sin(m.dirRad)
    const du = Math.abs(outW * c) + Math.abs(outH * s) + 2 * pad
    const dw = Math.abs(outW * s) + Math.abs(outH * c) + 2 * pad
    // Count means "about this many on screen": the domain is larger than the
    // frame (most for a diagonal heading), so it holds proportionally more.
    const visible = Math.max(0, Math.round(params.count ?? 400))
    const total = Math.min(Math.round(visible * (du * dw) / Math.max(1, outW * outH)), visible * 3)
    const base = computeStillParticles(params, outW, outH, total)
    const seed = params.seed ?? 7
    const wrap = (x: number, d: number) => ((x + d / 2) % d + d) % d - d / 2
    const cx0 = outW / 2, cy0 = outH / 2
    // Per particle: start (u0, w0), velocity (vu, vw), sway amplitude,
    // angular frequency, phase, and the sway velocity's factor.
    const K = 8
    const k = new Float64Array(base.length * K)
    for (let i = 0; i < base.length; i++) {
        const r = mulberry32(hash3(seed, base[i].idx, MOTION_SALT))
        const rSpeed = r(), rAngle = r(), rSwayA = r(), rSwayF = r(), rSwayP = r(), rU = r(), rW = r()
        const v = m.speedMin + rSpeed * (m.speedMax - m.speedMin)
        const dev = (rAngle - 0.5) * m.angleVar
        let vu = v * Math.cos(dev), vw = v * Math.sin(dev)
        if (m.loop > 0) {
            // Whole trips per loop on each axis, sign kept. A moving particle
            // never rounds to a standstill: it takes one trip on its main axis.
            let ku = Math.round(vu * m.loop / du)
            let kw = Math.round(vw * m.loop / dw)
            if (ku === 0 && kw === 0 && v > 0) {
                if (Math.abs(vu) >= Math.abs(vw)) ku = vu < 0 ? -1 : 1
                else kw = vw < 0 ? -1 : 1
            }
            vu = ku * du / m.loop
            vw = kw * dw / m.loop
        }
        const sw = swayOf(m, rSwayA, rSwayF, rSwayP)
        const o = i * K
        k[o] = (rU - 0.5) * du
        k[o + 1] = (rW - 0.5) * dw
        k[o + 2] = vu
        k[o + 3] = vw
        k[o + 4] = sw.amp
        k[o + 5] = 2 * Math.PI * sw.freq
        k[o + 6] = sw.phase
        k[o + 7] = sw.amp * 2 * Math.PI * sw.freq
    }
    const move = (t: number) => {
        for (let i = 0; i < base.length; i++) {
            const o = i * K
            const vu = k[o + 2], vw = k[o + 3]
            const swayArg = k[o + 5] * t + k[o + 6]
            const u = wrap(k[o] + vu * t, du)
            const w = wrap(k[o + 1] + vw * t, dw) + k[o + 4] * Math.sin(swayArg)
            const p = base[i]
            p.cx = cx0 + u * c - w * s
            p.cy = cy0 + u * s + w * c
            if (m.align) {
                const wv = vw + k[o + 7] * Math.cos(swayArg)
                p.rotation = Math.atan2(vu * s + wv * c, vu * c - wv * s)
            }
        }
    }
    return { particles: base, move }
}

/** Burst: each particle is born, flies along the Direction (plus its
 *  variation), falls under gravity, fades out and is born again elsewhere.
 *  Particles start at random points in their lives, so the stream is full
 *  from the first frame. With a Loop, each life rounds to loop / n and birth
 *  positions repeat every n lives, so the loop closes. Moves `base` in place;
 *  its opacities at build are the ones each life fades. */
function burstMove(params: ParticlePlacementParams, outW: number, outH: number, base: Particle[]): (t: number) => void {
    const m = motionShared(params, outW, outH)
    const seed = params.seed ?? 7
    const lifeBase = Math.max(0.05, params.life ?? 1.5)
    const gravity = (params.gravity ?? 0.5) * m.minDim
    const distribution = params.distribution ?? "radial"
    const spread = Math.max(0.01, Math.min(1, params.spread ?? 0.9))
    const falloff = Math.max(0, Math.min(1, params.falloff ?? 0.5))
    const originX = params.originX ?? 0.5
    const originY = params.originY ?? 0.5
    // Per particle: life, lives per loop, phase, opacity, sway amplitude,
    // angular frequency and phase; then the current life's key, birth point,
    // velocity and the sway's direction (redrawn when the key changes).
    const K = 14
    const k = new Float64Array(base.length * K)
    for (let i = 0; i < base.length; i++) {
        const r = mulberry32(hash3(seed, base[i].idx, MOTION_SALT))
        const rLife = r(), rPhase = r()
        let life = lifeBase * (0.6 + 0.4 * rLife)
        let lives = 0
        if (m.loop > 0) {
            lives = Math.max(1, Math.round(m.loop / life))
            life = m.loop / lives
        }
        const sr = mulberry32(hash3(seed, base[i].idx, MOTION_SALT ^ 1))
        const sw = swayOf(m, sr(), sr(), sr())
        const o = i * K
        k[o] = life
        k[o + 1] = lives
        k[o + 2] = rPhase
        k[o + 3] = base[i].opacity
        k[o + 4] = sw.amp
        k[o + 5] = 2 * Math.PI * sw.freq
        k[o + 6] = sw.phase
        k[o + 7] = NaN
    }
    return (t: number) => {
        for (let i = 0; i < base.length; i++) {
            const o = i * K
            const p = base[i]
            const life = k[o], lives = k[o + 1]
            const cyc = t / life + k[o + 2]
            const cycle = Math.floor(cyc)
            const age = (cyc - cycle) * life
            const birthKey = lives > 0 ? ((cycle % lives) + lives) % lives : cycle
            if (k[o + 7] !== birthKey) {
                k[o + 7] = birthKey
                const b = mulberry32(hash3(seed ^ BIRTH_SALT, p.idx, birthKey))
                const b0 = b(), b1 = b(), bSpeed = b(), bAngle = b()
                if (distribution === "fill") {
                    k[o + 8] = b0 * outW
                    k[o + 9] = b1 * outH
                } else {
                    const angle = b0 * Math.PI * 2
                    const rr = Math.pow(b1, 0.5 + falloff * 2.5) * spread
                    k[o + 8] = outW * originX + Math.cos(angle) * rr * outW * 0.5
                    k[o + 9] = outH * originY + Math.sin(angle) * rr * outH * 0.5
                }
                const v = m.speedMin + bSpeed * (m.speedMax - m.speedMin)
                const heading = m.dirRad + (bAngle - 0.5) * m.angleVar
                k[o + 10] = v * Math.cos(heading)
                k[o + 11] = v * Math.sin(heading)
                // Sway is side to side across the flight line.
                k[o + 12] = -Math.sin(heading)
                k[o + 13] = Math.cos(heading)
            }
            const vx = k[o + 10], vy = k[o + 11]
            const swayOff = k[o + 4] * Math.sin(k[o + 5] * age + k[o + 6])
            p.cx = k[o + 8] + vx * age + k[o + 12] * swayOff
            p.cy = k[o + 9] + vy * age + 0.5 * gravity * age * age + k[o + 13] * swayOff
            // A short fade in (no pop at birth) and a longer fade out.
            const fadeIn = Math.min(1, age / (0.05 * life))
            const fadeOut = Math.min(1, (life - age) / (0.4 * life))
            p.opacity = k[o + 3] * Math.max(0, Math.min(fadeIn, fadeOut))
            if (m.align) p.rotation = Math.atan2(vy + gravity * age, vx)
        }
    }
}

/** Pack into the flat 12-float layout; the ID colour is the FloodFill-family
 *  hash (same RGB = same particle, matching Scatter's `out-id`). */
export function flattenParticles(particles: Particle[], seed: number): number[] {
    return writeFlat(new Array<number>(particles.length * PARTICLE_FLOATS).fill(0), particles, seed)
}

function writeFlat<T extends { [i: number]: number }>(flat: T, particles: Particle[], seed: number): T {
    for (let i = 0; i < particles.length; i++) {
        const p = particles[i]
        const [ir, ig, ib] = instanceColor(seed, p.idx)
        const o = i * PARTICLE_FLOATS
        flat[o + 0] = p.cx
        flat[o + 1] = p.cy
        flat[o + 2] = p.radius
        flat[o + 3] = p.softness
        flat[o + 4] = p.opacity
        flat[o + 5] = p.rotation
        flat[o + 6] = p.extra
        flat[o + 7] = ir / 255
        flat[o + 8] = ig / 255
        flat[o + 9] = ib / 255
    }
    return flat
}

/**
 * Coverage (0..1) of one particle at pixel centre (px, py). The single source
 * of truth for the falloff the two GPU kernels reproduce:
 *   dist  = distance from the shape's core (disc centre / ring mid-circle /
 *           streak segment)
 *   band  = the radius the ramp spans (disc: r; ring: half thickness;
 *           streak: r)
 *   cov   = 1 - smoothstep(band * (1 - softness), band, dist), with the ramp
 *           never narrower than 1 px so a hard edge is still anti-aliased.
 */
export function particleCoverage(p: Particle, shape: ParticleShape, px: number, py: number): number {
    const dx = px - p.cx
    const dy = py - p.cy
    const r = Math.max(p.radius, 0.5)
    let dist: number
    let band = r
    if (shape === "streak") {
        const c = Math.cos(p.rotation), s = Math.sin(p.rotation)
        const lx = dx * c + dy * s
        const ly = -dx * s + dy * c
        const halfLen = r * (Math.max(p.extra, 1) - 1)
        const ax = Math.max(Math.abs(lx) - halfLen, 0)
        dist = Math.sqrt(ax * ax + ly * ly)
    } else if (shape === "ring") {
        const th = Math.max(0.05, Math.min(1, p.extra))
        const half = r * th * 0.5
        const rm = r - half
        dist = Math.abs(Math.sqrt(dx * dx + dy * dy) - rm)
        band = half
    } else {
        dist = Math.sqrt(dx * dx + dy * dy)
    }
    const edge1 = band
    let edge0 = band * (1 - Math.max(0, Math.min(1, p.softness)))
    if (edge1 - edge0 < 1) edge0 = edge1 - 1
    if (dist <= edge0) return 1
    if (dist >= edge1) return 0
    const t = (dist - edge0) / (edge1 - edge0)
    return 1 - t * t * (3 - 2 * t)
}

/** px */
export function particleExtent(p: Particle, shape: ParticleShape): number {
    const r = Math.max(p.radius, 0.5)
    return (shape === "streak" ? r * Math.max(p.extra, 1) : r) + 1
}
