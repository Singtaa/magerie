// A soft value noise that tiles over the picture, for the painted-texture
// nodes (Paint Mottle, Hue Patches): written once in the kernel's dialect
// (PAINT_NOISE_PRELUDE, the _kernel.ts subset) and once here as the CPU twin
// their tests hold the GPU to.
//
// The noise is a lattice of hashed values, smoothstep-interpolated, summed
// over octaves that double the lattice each time. The lattice's period is a
// whole number of cells across the picture (and a whole number down it, as
// near square cells as the picture's shape allows), so the noise always tiles
// over the picture. It is stretched about its middle so a few octaves still
// spread across most of 0..1, then clamped.

/** The cells across and down for a scale on a w x h picture: whole numbers,
 *  at least 1, as square as they can be. */
export function paintNoisePeriod(scale: number, w: number, h: number): [number, number] {
    const px = Math.max(1, Math.round(scale))
    const py = Math.max(1, Math.round(scale * h / w))
    return [px, py]
}

/** pnFbm(uv, period, octaves, seed): uv 0..1 over the picture (any value:
 *  the lattice wraps), period the cells across and down, octaves 1..4. */
export const PAINT_NOISE_PRELUDE = `
uint pnHash(uint n) {
    n = (n << 13u) ^ n;
    return n * (n * n * 15731u + 789221u) + 1376312589u;
}
float pnLattice(int2 c, int2 period, uint seed) {
    int2 w = ((c % period) + period) % period;
    uint k = pnHash(uint(w.x) ^ seed);
    return float(pnHash(k + uint(w.y) * 7919u) & 65535u) / 65535.0;
}
float pnValue(float2 uv, int2 period, uint seed) {
    float2 t = uv * float2(period);
    float2 i = floor(t);
    float2 f = t - i;
    float2 s = f * f * (float2(3.0, 3.0) - 2.0 * f);
    int2 c = int2(i);
    float a = pnLattice(c, period, seed);
    float b = pnLattice(c + int2(1, 0), period, seed);
    float d = pnLattice(c + int2(0, 1), period, seed);
    float e = pnLattice(c + int2(1, 1), period, seed);
    return lerp(lerp(a, b, s.x), lerp(d, e, s.x), s.y);
}
float pnFbm(float2 uv, int2 period, int octaves, uint seed) {
    float sum = 0.0;
    float amp = 1.0;
    float total = 0.0;
    int2 p = period;
    for (int o = 0; o < octaves; o++) {
        sum += pnValue(uv, p, seed + uint(o) * 1013u) * amp;
        total += amp;
        amp *= 0.5;
        p *= 2;
    }
    return clamp((sum / total - 0.5) * 2.2 + 0.5, 0.0, 1.0);
}
`

const f32 = Math.fround

function hash(n: number): number {
    n = ((n << 13) ^ n) >>> 0
    return (Math.imul(n, (Math.imul(Math.imul(n, n), 15731) + 789221) >>> 0) + 1376312589) >>> 0
}

function lattice(cx: number, cy: number, px: number, py: number, seed: number): number {
    const wx = ((cx % px) + px) % px, wy = ((cy % py) + py) % py
    const k = hash((wx ^ seed) >>> 0)
    return (hash((k + Math.imul(wy, 7919)) >>> 0) & 65535) / 65535
}

function value(u: number, v: number, px: number, py: number, seed: number): number {
    const tx = f32(u * px), ty = f32(v * py)
    const ix = Math.floor(tx), iy = Math.floor(ty)
    const fx = tx - ix, fy = ty - iy
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy)
    const a = lattice(ix, iy, px, py, seed), b = lattice(ix + 1, iy, px, py, seed)
    const d = lattice(ix, iy + 1, px, py, seed), e = lattice(ix + 1, iy + 1, px, py, seed)
    const top = a + (b - a) * sx, bottom = d + (e - d) * sx
    return top + (bottom - top) * sy
}

/** The prelude's pnFbm on the CPU. */
export function paintNoiseFbm(u: number, v: number, period: [number, number], octaves: number, seed: number): number {
    let sum = 0, amp = 1, total = 0
    let px = period[0], py = period[1]
    for (let o = 0; o < octaves; o++) {
        sum += value(u, v, px, py, (seed + o * 1013) >>> 0) * amp
        total += amp
        amp *= 0.5
        px *= 2; py *= 2
    }
    return Math.min(1, Math.max(0, (sum / total - 0.5) * 2.2 + 0.5))
}
