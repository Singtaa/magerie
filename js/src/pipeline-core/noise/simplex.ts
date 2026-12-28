// Ken Perlin's simplex noise: fewer directional artifacts than Perlin.

const PERM = new Uint8Array(512)
const PERM_MOD12 = new Uint8Array(512)

const GRAD2 = [
    [1, 1], [-1, 1], [1, -1], [-1, -1],
    [1, 0], [-1, 0], [0, 1], [0, -1],
]

const F2 = 0.5 * (Math.sqrt(3) - 1) // ~0.366
const G2 = (3 - Math.sqrt(3)) / 6   // ~0.211

let currentSeed = -1

/** Reshuffles only when the seed changes. */
function initPermutation(seed: number): void {
    if (seed === currentSeed) return
    currentSeed = seed

    const p = new Uint8Array(256)
    for (let i = 0; i < 256; i++) p[i] = i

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
        PERM_MOD12[i] = PERM[i] % 8
    }
}

function dot2(g: number[], x: number, y: number): number {
    return g[0] * x + g[1] * y
}

/** [-1, 1]. No period: the skewed lattice has no rectangular tile. */
export function simplex2D(x: number, y: number, seed: number): number {
    initPermutation(seed)

    let n0 = 0, n1 = 0, n2 = 0

    // Skew to find the simplex cell.
    const s = (x + y) * F2
    const i = Math.floor(x + s)
    const j = Math.floor(y + s)

    const t = (i + j) * G2
    const X0 = i - t
    const Y0 = j - t
    const x0 = x - X0
    const y0 = y - Y0

    let i1: number, j1: number
    if (x0 > y0) {
        i1 = 1; j1 = 0 // lower triangle
    } else {
        i1 = 0; j1 = 1 // upper triangle
    }

    const x1 = x0 - i1 + G2
    const y1 = y0 - j1 + G2
    const x2 = x0 - 1 + 2 * G2
    const y2 = y0 - 1 + 2 * G2

    const ii = i & 255
    const jj = j & 255
    const gi0 = PERM_MOD12[ii + PERM[jj]]
    const gi1 = PERM_MOD12[ii + i1 + PERM[jj + j1]]
    const gi2 = PERM_MOD12[ii + 1 + PERM[jj + 1]]

    let t0 = 0.5 - x0 * x0 - y0 * y0
    if (t0 >= 0) {
        t0 *= t0
        n0 = t0 * t0 * dot2(GRAD2[gi0], x0, y0)
    }

    let t1 = 0.5 - x1 * x1 - y1 * y1
    if (t1 >= 0) {
        t1 *= t1
        n1 = t1 * t1 * dot2(GRAD2[gi1], x1, y1)
    }

    let t2 = 0.5 - x2 * x2 - y2 * y2
    if (t2 >= 0) {
        t2 *= t2
        n2 = t2 * t2 * dot2(GRAD2[gi2], x2, y2)
    }

    // 70: the standard 2D scale to [-1, 1].
    return 70 * (n0 + n1 + n2)
}

/** Octave sum, normalised to about [-1, 1]; each octave gets seed + i * 1000. */
export function simplex2DFbm(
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
        total += simplex2D(x * frequency, y * frequency, seed + i * 1000) * amplitude
        maxValue += amplitude
        amplitude *= persistence
        frequency *= 2
    }

    return total / maxValue
}
