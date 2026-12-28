/**
 * Smooths heavily at low speed (tremor) and passes raw input at high speed
 * (lag). Casiez et al., "1€ Filter", CHI 2012.
 */
export class OneEuroFilter {
    private x: number = 0
    private dx: number = 0
    private lastTime: number = -1

    constructor(
        private minCutoff: number,
        private beta: number,
        private dCutoff: number = 1.0,
    ) {}

    filter(value: number, timestamp: number): number {
        if (this.lastTime < 0) {
            this.x = value
            this.dx = 0
            this.lastTime = timestamp
            return value
        }

        const dt = Math.max(1e-6, timestamp - this.lastTime)
        this.lastTime = timestamp

        const edx = (value - this.x) / dt
        const adx = smoothingFactor(dt, this.dCutoff)
        this.dx = adx * edx + (1 - adx) * this.dx

        const cutoff = this.minCutoff + this.beta * Math.abs(this.dx)
        const alpha = smoothingFactor(dt, cutoff)
        this.x = alpha * value + (1 - alpha) * this.x
        return this.x
    }

    reset(value: number, timestamp: number): void {
        this.x = value
        this.dx = 0
        this.lastTime = timestamp
    }
}

export function smoothingFactor(dt: number, cutoff: number): number {
    const tau = 1 / (2 * Math.PI * cutoff)
    return 1 / (1 + tau / dt)
}

/**
 * One cutoff from the 2D speed, shared by both axes. Per-axis filters give
 * each axis its own cutoff; on a curve the slow axis over-smooths and the
 * point wobbles off the path (~10 px on a 300 px arc, vs < 0.5 px shared).
 * Pinned by brush-smoothing-lag.test.
 */
export class OneEuroFilter2D {
    private x: number = 0
    private y: number = 0
    private dSpeed: number = 0
    private lastTime: number = -1

    constructor(
        private minCutoff: number,
        private beta: number,
        private dCutoff: number = 1.0,
    ) {}

    filter(x: number, y: number, timestamp: number): { x: number; y: number } {
        if (this.lastTime < 0) {
            this.x = x; this.y = y; this.dSpeed = 0; this.lastTime = timestamp
            return { x, y }
        }
        // A 180-200 Hz pen on a 120 Hz display delivers same-millisecond
        // pairs; at dt ~ 0 the second sample is swallowed and fast circles
        // render as chords between frames. 4 ms sits below a 200 Hz pen's
        // real 5 ms spacing, so genuine streams never clamp.
        const dt = Math.max(0.004, timestamp - this.lastTime)
        this.lastTime = timestamp

        const eSpeed = Math.sqrt((x - this.x) ** 2 + (y - this.y) ** 2) / dt
        const aSpeed = smoothingFactor(dt, this.dCutoff)
        this.dSpeed = aSpeed * eSpeed + (1 - aSpeed) * this.dSpeed

        const cutoff = this.minCutoff + this.beta * this.dSpeed
        const a = smoothingFactor(dt, cutoff)
        this.x = a * x + (1 - a) * this.x
        this.y = a * y + (1 - a) * this.y
        return { x: this.x, y: this.y }
    }

    reset(x: number, y: number, timestamp: number): void {
        this.x = x; this.y = y; this.dSpeed = 0; this.lastTime = timestamp
    }
}

/**
 * A brush's 0-1 `smoothing` to the position filter's (minCutoff, beta).
 * beta sets how fast the filter lets go as the pen speeds up, and it
 * dominates the feel: too small and the line trails the pen further the
 * faster you draw. It decreases with smoothing, so more smoothing reads as
 * smoother (and laggier); minCutoff is the at-rest tremor floor. Less lag
 * always lets a little more slow tremor through. Pinned by
 * brush-smoothing-lag.test.
 */
export function positionFilterParams(smoothing: number): { minCutoff: number; beta: number } {
    return {
        minCutoff: 3.5 - smoothing * 2.5,
        beta: 0.045 - smoothing * 0.035,
    }
}

/**
 * Centripetal Catmull-Rom (alpha 0.5, Barry & Goldman's pyramid) at u in
 * [0,1] between P1 and P2. Uniform CR overshoots and cusps at the sharp turns
 * of a fast circle; centripetal doesn't.
 */
export function centripetalCR(
    u: number,
    p0x: number, p0y: number, p0p: number,
    p1x: number, p1y: number, p1p: number,
    p2x: number, p2y: number, p2p: number,
    p3x: number, p3y: number, p3p: number,
    t0: number, t1: number, t2: number, t3: number,
): { x: number; y: number; p: number } {
    const t = t1 + u * (t2 - t1)

    const dt10 = t1 - t0 || 1e-6
    const dt21 = t2 - t1 || 1e-6
    const dt32 = t3 - t2 || 1e-6

    const w01a = (t1 - t) / dt10, w01b = (t - t0) / dt10
    const w12a = (t2 - t) / dt21, w12b = (t - t1) / dt21
    const w23a = (t3 - t) / dt32, w23b = (t - t2) / dt32

    const a1x = p0x * w01a + p1x * w01b
    const a1y = p0y * w01a + p1y * w01b
    const a1p = p0p * w01a + p1p * w01b
    const a2x = p1x * w12a + p2x * w12b
    const a2y = p1y * w12a + p2y * w12b
    const a2p = p1p * w12a + p2p * w12b
    const a3x = p2x * w23a + p3x * w23b
    const a3y = p2y * w23a + p3y * w23b
    const a3p = p2p * w23a + p3p * w23b

    const dt20 = t2 - t0 || 1e-6
    const dt31 = t3 - t1 || 1e-6

    const w02a = (t2 - t) / dt20, w02b = (t - t0) / dt20
    const w13a = (t3 - t) / dt31, w13b = (t - t1) / dt31

    const b1x = a1x * w02a + a2x * w02b
    const b1y = a1y * w02a + a2y * w02b
    const b1p = a1p * w02a + a2p * w02b
    const b2x = a2x * w13a + a3x * w13b
    const b2y = a2y * w13a + a3y * w13b
    const b2p = a2p * w13a + a3p * w13b

    const cx = b1x * w12a + b2x * w12b
    const cy = b1y * w12a + b2y * w12b
    const cp = b1p * w12a + b2p * w12b

    return { x: cx, y: cy, p: cp }
}

/** t_i = t_{i-1} + |P_i - P_{i-1}|^0.5 */
export function knotInterval(prevT: number, ax: number, ay: number, bx: number, by: number): number {
    const dx = bx - ax
    const dy = by - ay
    const distSq = dx * dx + dy * dy
    // A zero span zeroes the weight denominators and yields (0,0).
    if (distSq < 1e-8) return prevT + 1e-4
    return prevT + Math.sqrt(Math.sqrt(distSq))
}
