// One Fritsch-Carlson monotonic cubic for the Curves executor AND the
// ToneCurveEditor, so the drawn curve is EXACTLY the curve the LUT applies.
//
// Points are [[x, y], ...] in the 0..1 tone square (x = input, y = output).
// The spline never overshoots [0, 1].

export const TONE_CURVE_DEFAULT_POINTS: number[][] = [[0, 0], [0.25, 0.25], [0.5, 0.5], [0.75, 0.75], [1, 1]]

const EPS = 1e-4

/** Clamp to 0..1, sort by x, epsilon-dedupe (last write wins). Fewer than 2
 *  points falls back to identity: a degenerate curve samples as a constant. */
export function sanitizeTonePoints(pts: number[][]): number[][] {
    const clamped = pts
        .filter(p => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]))
        .map(p => [Math.max(0, Math.min(1, p[0])), Math.max(0, Math.min(1, p[1]))])
        .sort((a, b) => a[0] - b[0])
    const out: number[][] = []
    for (const p of clamped) {
        if (out.length > 0 && Math.abs(out[out.length - 1][0] - p[0]) <= EPS) out[out.length - 1] = p
        else out.push(p)
    }
    return out.length >= 2 ? out : TONE_CURVE_DEFAULT_POINTS.map(p => [...p])
}

/** Accepts the v2 array and the v1 JSON-string shape. Null on garbage. */
export function parseTonePoints(value: unknown): number[][] | null {
    let parsed: unknown = value
    if (typeof value === "string") {
        try { parsed = JSON.parse(value) } catch { return null }
    }
    if (!Array.isArray(parsed)) return null
    for (const p of parsed) {
        if (!Array.isArray(p) || p.length < 2 || typeof p[0] !== "number" || typeof p[1] !== "number") {
            return null
        }
    }
    return parsed as number[][]
}

/** Fritsch-Carlson tangent limiting keeps each segment's cubic inside its
 *  [min(y), max(y)]: no overshoot. */
export function createToneCurveSampler(points: number[][]): (t: number) => number {
    const sorted = points.slice().sort((a, b) => a[0] - b[0])
    const n = sorted.length

    if (n === 0) return (t) => Math.max(0, Math.min(1, t))
    if (n === 1) {
        const val = Math.max(0, Math.min(1, sorted[0][1]))
        return () => val
    }

    const x = sorted.map(p => p[0])
    const y = sorted.map(p => p[1])

    const delta = new Float64Array(n - 1)
    for (let i = 0; i < n - 1; i++) {
        const dx = x[i + 1] - x[i]
        delta[i] = dx > 1e-12 ? (y[i + 1] - y[i]) / dx : 0
    }

    // Average of adjacent slopes.
    const m = new Float64Array(n)
    m[0] = delta[0]
    m[n - 1] = delta[n - 2]
    for (let i = 1; i < n - 1; i++) {
        m[i] = (delta[i - 1] + delta[i]) / 2
    }

    for (let i = 0; i < n - 1; i++) {
        if (Math.abs(delta[i]) < 1e-12) {
            m[i] = 0
            m[i + 1] = 0
        } else {
            const alpha = m[i] / delta[i]
            const beta = m[i + 1] / delta[i]
            const sum = alpha * alpha + beta * beta
            if (sum > 9) {
                const tau = 3 / Math.sqrt(sum)
                m[i] = tau * alpha * delta[i]
                m[i + 1] = tau * beta * delta[i]
            }
        }
    }

    return (t: number): number => {
        if (t <= x[0]) return Math.max(0, Math.min(1, y[0]))
        if (t >= x[n - 1]) return Math.max(0, Math.min(1, y[n - 1]))
        let j = 0
        for (let k = 0; k < n - 1; k++) {
            if (t >= x[k] && t < x[k + 1]) { j = k; break }
        }
        const h = x[j + 1] - x[j]
        const s = h > 1e-12 ? (t - x[j]) / h : 0
        const s2 = s * s
        const s3 = s2 * s
        const h00 = 2 * s3 - 3 * s2 + 1
        const h10 = s3 - 2 * s2 + s
        const h01 = -2 * s3 + 3 * s2
        const h11 = s3 - s2
        const value = h00 * y[j] + h10 * h * m[j] + h01 * y[j + 1] + h11 * h * m[j + 1]
        return Math.max(0, Math.min(1, value))
    }
}

/** What the executor applies. */
export function buildToneLUT(points: number[][]): Uint8Array {
    const sample = createToneCurveSampler(points)
    const lut = new Uint8Array(256)
    for (let i = 0; i < 256; i++) {
        lut[i] = Math.max(0, Math.min(255, Math.round(sample(i / 255) * 255)))
    }
    return lut
}
