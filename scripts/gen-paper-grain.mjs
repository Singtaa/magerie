// Generate assets/brush-grains/paper.png — the bundled paper-tooth grain
// texture (#552 pencil realism).
//
// 256x256 grayscale, TILEABLE (the grain kernel wraps UVs with frac()).
// Grain semantics (sampleGrainLod, D2DRenderer/MetalRenderer): RED channel in
// [0,1]; 1 = paper peak, 0 = recess. Designed for HEIGHT-mode brushes
// (#552 rework): the value is a height field and the pressure-driven cut
// stencils fully-opaque paint onto everything above it — so the HISTOGRAM
// matters as much as the structure. The field is rank-EQUALIZED to an exact
// uniform histogram, which makes coverage track penetration linearly
// (cut at 0.6 covers exactly the top 40% of texels) — predictable pressure
// response by construction. Features ~3-8 px at native scale (grainScale JS
// 0.25 -> native 1.0 -> 1 texture px per canvas px), pore-biased so light
// strokes read as porous tooth, not fine fog.
//
// Deterministic (seeded LCG) so re-running reproduces the identical asset.
// Usage: node scripts/gen-paper-grain.mjs

import { deflateSync } from "node:zlib"
import { writeFileSync, mkdirSync } from "node:fs"

const SIZE = 256

// Seeded PRNG + periodic value-noise lattice
let seed = 0x5eed1234
const rand = () => {
    // LCG (Numerical Recipes) — deterministic across platforms.
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 0xffffffff
}

/** Periodic value noise: random lattice of `cells` x `cells`, smooth-interp,
 *  tiles because lattice indices wrap. */
function noiseLayer(cells) {
    const lattice = new Float64Array(cells * cells)
    for (let i = 0; i < lattice.length; i++) lattice[i] = rand()
    const smooth = (t) => t * t * (3 - 2 * t)
    return (x, y) => {
        const fx = (x / SIZE) * cells
        const fy = (y / SIZE) * cells
        const x0 = Math.floor(fx) % cells
        const y0 = Math.floor(fy) % cells
        const x1 = (x0 + 1) % cells
        const y1 = (y0 + 1) % cells
        const tx = smooth(fx - Math.floor(fx))
        const ty = smooth(fy - Math.floor(fy))
        const a = lattice[y0 * cells + x0]
        const b = lattice[y0 * cells + x1]
        const c = lattice[y1 * cells + x0]
        const d = lattice[y1 * cells + x1]
        return (a + (b - a) * tx) * (1 - ty) + (c + (d - c) * tx) * ty
    }
}

const n32 = noiseLayer(32)   // ~8 px features — the pore structure
const n64 = noiseLayer(64)   // ~4 px features — the main tooth
const n64b = noiseLayer(64)  // second 4 px layer: the product carves
                             // connected valleys (real cold-press look)
const n128 = noiseLayer(128) // ~2 px speckle

const field = new Float64Array(SIZE * SIZE)
for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
        // Pore-biased mix: the n64*n64b product pulls crossing recesses
        // down hard (both layers must be high for a peak), which is what
        // reads as "porous" once the height cut stencils it.
        const v = 0.4 * n32(x, y)
                + 0.4 * (n64(x, y) * n64b(x, y))
                + 0.2 * n128(x, y)
        field[y * SIZE + x] = v
    }
}

// Rank-equalize to an exactly uniform histogram (ties broken by index —
// deterministic). Coverage at cut c = exactly (1 - c) of the texels.
const order = Array.from(field.keys()).sort((a, b) => field[a] - field[b] || a - b)
const gray = new Uint8Array(SIZE * SIZE)
for (let rank = 0; rank < order.length; rank++) {
    gray[order[rank]] = Math.round((rank / (order.length - 1)) * 255)
}

// Minimal PNG writer (8-bit grayscale)
const crcTable = new Int32Array(256)
for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    crcTable[n] = c
}
const crc32 = (buf) => {
    let c = ~0
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8)
    return ~c >>> 0
}
const chunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length)
    out.writeUInt32BE(data.length, 0)
    out.write(type, 4, "ascii")
    data.copy(out, 8)
    out.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, "ascii"), data])), 8 + data.length)
    return out
}

const ihdr = Buffer.alloc(13)
ihdr.writeUInt32BE(SIZE, 0)
ihdr.writeUInt32BE(SIZE, 4)
ihdr[8] = 8  // bit depth
ihdr[9] = 0  // grayscale
// compression / filter / interlace all 0

const raw = Buffer.alloc(SIZE * (SIZE + 1))
for (let y = 0; y < SIZE; y++) {
    raw[y * (SIZE + 1)] = 0 // filter: none
    Buffer.from(gray.subarray(y * SIZE, (y + 1) * SIZE)).copy(raw, y * (SIZE + 1) + 1)
}

const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
])

mkdirSync("assets/brush-grains", { recursive: true })
writeFileSync("assets/brush-grains/paper.png", png)
console.log(`assets/brush-grains/paper.png written (${png.length} bytes)`)
