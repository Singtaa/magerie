// Ken Perlin's improved noise (2002).

// Shuffled 0-255, repeated twice so PERM[PERM[X] + Y] never overflows.
const PERM = new Uint8Array(512)
const GRAD3 = [
    [1, 1, 0], [-1, 1, 0], [1, -1, 0], [-1, -1, 0],
    [1, 0, 1], [-1, 0, 1], [1, 0, -1], [-1, 0, -1],
    [0, 1, 1], [0, -1, 1], [0, 1, -1], [0, -1, -1],
]

let currentSeed = -1

/** Reshuffles only when the seed changes. */
function initPermutation(seed: number): void {
    if (seed === currentSeed) return
    currentSeed = seed

    const p = new Uint8Array(256)
    for (let i = 0; i < 256; i++) p[i] = i

    // Fisher-Yates over an LCG.
    let s = seed
    for (let i = 255; i > 0; i--) {
        s = (s * 1664525 + 1013904223) >>> 0
        const j = s % (i + 1)
        const tmp = p[i]
        p[i] = p[j]
        p[j] = tmp
    }

    for (let i = 0; i < 512; i++) {
        PERM[i] = p[i & 255]
    }
}

/** Wrap a lattice id into [0, period); period 0 = no wrap. */
function wrapLattice(c: number, period: number): number {
    if (period <= 0) return c
    const m = c % period
    return m < 0 ? m + period : m
}

/** 6t^5 - 15t^4 + 10t^3 */
function fade(t: number): number {
    return t * t * t * (t * (t * 6 - 15) + 10)
}

function lerp(t: number, a: number, b: number): number {
    return a + t * (b - a)
}

function grad(hash: number, x: number, y: number): number {
    const g = GRAD3[hash % 12]
    return g[0] * x + g[1] * y
}

/** [-1, 1]. A period > 0 tiles the field every `period` cells. */
export function perlin2D(x: number, y: number, seed: number, periodX = 0, periodY = 0): number {
    initPermutation(seed)

    // With a period, each corner id wraps individually
    // so the last cell's far corners are the first cell's near corners and
    // the field tiles (CPU twin of the kernel's wrapCell).
    const cx = Math.floor(x)
    const cy = Math.floor(y)
    const X = wrapLattice(cx, periodX) & 255
    const Y = wrapLattice(cy, periodY) & 255
    const X1 = wrapLattice(cx + 1, periodX) & 255
    const Y1 = wrapLattice(cy + 1, periodY) & 255

    const xf = x - cx
    const yf = y - cy

    const u = fade(xf)
    const v = fade(yf)

    const aa = PERM[PERM[X] + Y]
    const ab = PERM[PERM[X] + Y1]
    const ba = PERM[PERM[X1] + Y]
    const bb = PERM[PERM[X1] + Y1]

    const x1 = lerp(u, grad(aa, xf, yf), grad(ba, xf - 1, yf))
    const x2 = lerp(u, grad(ab, xf, yf - 1), grad(bb, xf - 1, yf - 1))

    return lerp(v, x1, x2)
}

/** Octave sum, normalised to about [-1, 1]; each octave gets seed + i * 1000. */
export function perlin2DFbm(
    x: number,
    y: number,
    seed: number,
    octaves: number = 1,
    persistence: number = 0.5
): number {
    let total = 0
    let amplitude = 1
    let frequency = 1
    let maxValue = 0

    for (let i = 0; i < octaves; i++) {
        total += perlin2D(x * frequency, y * frequency, seed + i * 1000) * amplitude
        maxValue += amplitude
        amplitude *= persistence
        frequency *= 2
    }

    return total / maxValue
}
