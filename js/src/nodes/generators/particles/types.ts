// nodes/generators/particles: the module's public types (#926 A8).

export type ParticleShape = "disc" | "ring" | "streak"

export interface Particle {
    cx: number
    cy: number
    /** Radius in output pixels. */
    radius: number
    /** 0 = hard edge (1 px AA), 1 = falloff from the centre. */
    softness: number
    opacity: number
    /** Radians; only the streak shape uses it. */
    rotation: number
    /** Streak: length as a multiple of the radius. Ring: thickness as a
     *  fraction of the radius. Disc: unused. */
    extra: number
    idx: number
}

export interface ParticlePlacementParams {
    seed?: number
    count?: number
    distribution?: "fill" | "radial"
    /** Radial only: reach of the cloud as a fraction of the half-extent. */
    spread?: number
    /** Radial only: 0 = uniform over the disc, 1 = strongly centre-weighted. */
    falloff?: number
    /** Radius range as a fraction of min(width, height). */
    sizeMin?: number
    sizeMax?: number
    softnessMin?: number
    softnessMax?: number
    opacityMin?: number
    opacityMax?: number
    /** Degrees; streak orientation. */
    rotationRange?: number
    shape?: ParticleShape
    streakLength?: number
    ringThickness?: number
    /** Radial only: the cloud's centre as a share of width / height. */
    originX?: number
    originY?: number
    /** Still (the default) places a fixed spray; Flow drifts the field and
     *  wraps it; Burst births particles that fly, fall and fade. */
    motion?: ParticleMotion
    /** Degrees, 0 = right, 90 = straight down. */
    direction?: number
    /** Share of the image's shorter side per second. */
    speedMin?: number
    speedMax?: number
    /** Degrees of per-particle deviation from `direction`. */
    angleVariation?: number
    /** Burst: share of the shorter side per second squared, down (+) or up (-). */
    gravity?: number
    /** Burst: seconds each particle lives. */
    life?: number
    /** Side-to-side drift, share of the shorter side. */
    sway?: number
    /** Streaks point along their velocity while moving. */
    alignToMotion?: boolean
    /** Seamless loop length in seconds; 0 = off. */
    loop?: number
}

export type ParticleMotion = "still" | "flow" | "burst"
