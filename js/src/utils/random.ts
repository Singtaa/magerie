// The one JS mulberry32 (32-bit state, period 2^32, passes BigCrush). Integer
// ops only: same sequence in QuickJS, V8 and every platform. Every seeded
// layout, fill and brush dab draws from it, so changing one op re-rolls saved
// documents (pinned by js/tests/random-utils.test.tsx). GPU kernels carry
// their own `mulberry32_next` in MSL / HLSL.

/** Uniform floats in [0, 1); the seed is taken as a 32-bit integer. */
export function mulberry32(seed: number): () => number {
    let s = seed | 0
    return () => {
        s = (s + 0x6D2B79F5) | 0
        let t = Math.imul(s ^ (s >>> 15), s | 1)
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
}
