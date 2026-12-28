// Match Histogram's two halves. The table is built natively on the GPU
// (gpu.computeHistogramMatch, IRenderer::ComputeHistogramMatch): a 256x1
// texture whose texel i is the value an input of i / 255 becomes. The kernel
// below reads it. `buildMatchTable` is the table's JS twin, from bins read
// back with gpu.computeHistogram; the tests hold the native table to it.

/** params.x Amount, params.y mode (0 Luma, 1 Each channel); t3 the table;
 *  the prelude is SET_LUMA_HELPER.
 *  Luma sets the picture's luma to the table's, keeping hue and saturation
 *  as the Luminosity blend does (out-of-range colours pulled back toward
 *  grey); Each channel looks R, G and B up apart. Straight colour in and
 *  out; a fully transparent pixel is left as it is. */
export const MATCH_HISTOGRAM_BODY = `
    float4 px = READ_INPUT(gid);
    float a = px.a;
    if (a < 0.5 / 255.0) {
        WRITE_OUTPUT(px);
        return;
    }
    float3 s = clamp(px.rgb / max(a, 1e-5), float3(0.0, 0.0, 0.0), float3(1.0, 1.0, 1.0));
    float3 o = s;
    if (params.y < 0.5) {
        float y = luma(s);
        float x = y * 255.0;
        uint i0 = min(uint(floor(x)), 255u);
        uint i1 = min(i0 + 1u, 255u);
        float l = lerp(READ_INPUT_N(3, uint2(i0, 0u)).r, READ_INPUT_N(3, uint2(i1, 0u)).r, x - float(i0));
        o = setLuma(s, l);
    } else {
        float3 x = s * 255.0;
        uint3 i0 = min(uint3(floor(x)), uint3(255u, 255u, 255u));
        uint3 i1 = min(i0 + uint3(1u, 1u, 1u), uint3(255u, 255u, 255u));
        float3 f = x - float3(i0);
        o.r = lerp(READ_INPUT_N(3, uint2(i0.x, 0u)).r, READ_INPUT_N(3, uint2(i1.x, 0u)).r, f.x);
        o.g = lerp(READ_INPUT_N(3, uint2(i0.y, 0u)).g, READ_INPUT_N(3, uint2(i1.y, 0u)).g, f.y);
        o.b = lerp(READ_INPUT_N(3, uint2(i0.z, 0u)).b, READ_INPUT_N(3, uint2(i1.z, 0u)).b, f.z);
    }
    o = lerp(s, clamp(o, float3(0.0, 0.0, 0.0), float3(1.0, 1.0, 1.0)), params.x);
    WRITE_OUTPUT(float4(o * a, a));`

/** The quantile a level stands for with no reference: its share's middle,
 *  or the Mid (0.5), Low (0.1) or High (0.9) point when its share holds
 *  one, so a few-valued picture's median plane lands on Mid itself. */
function anchoredQuantile(below: number, n: number, total: number): number {
    const lo = below / total
    const hi = (below + n) / total
    if (n > 0) {
        if (lo <= 0.5 && 0.5 <= hi) return 0.5
        if (lo <= 0.1 && 0.1 <= hi) return 0.1
        if (lo <= 0.9 && 0.9 <= hi) return 0.9
    }
    return (below + 0.5 * n) / total
}

function targetQuantile(q: number, low: number, mid: number, high: number): number {
    const v = q <= 0.5 ? low + (q - 0.1) * (mid - low) / 0.4 : mid + (q - 0.5) * (high - mid) / 0.4
    return Math.min(1, Math.max(0, v))
}

/** The value (0..1) of the first level whose share of the pixels holds point `pt`. */
function levelAt(bins: number[], total: number, pt: number): number {
    let below = 0
    for (let k = 0; k < 256; k++) {
        const n = bins[k]
        if (n > 0 && below / total <= pt && pt <= (below + n) / total) return k / 255
        below += n
    }
    return 1
}

/** A level at quantile q and value x with no reference: on the quantile lines
 *  between the 10% and 90% points; past them on in value, at that side's
 *  slope from the picture's own 10%, 50% and 90% values (`at`), so a tail
 *  keeps its spread instead of being squeezed into a tenth of the line. */
function targetValue(q: number, x: number, at: [number, number, number], low: number, mid: number, high: number): number {
    const [v10, v50, v90] = at
    const clamp = (v: number) => Math.min(1, Math.max(0, v))
    if (q < 0.1 && v50 > v10) return clamp(low - (v10 - x) * (mid - low) / (v50 - v10))
    if (q > 0.9 && v90 > v50) return clamp(high + (x - v90) * (high - mid) / (v90 - v50))
    return targetQuantile(q, low, mid, high)
}

/** The native table on the CPU: `src` and `ref` are 256-bin histograms per
 *  table (one for Luma, R, G and B for Each channel), `ref` null for the
 *  Low / Mid / High targets. Returns [table][256] values in 0..1. */
export function buildMatchTable(
    src: number[][], ref: number[][] | null, low: number, mid: number, high: number,
): number[][] {
    return src.map((bins, t) => {
        const out: number[] = []
        const total = bins.reduce((a, b) => a + b, 0)
        const rbins = ref ? ref[t] : null
        const rtotal = rbins ? rbins.reduce((a, b) => a + b, 0) : 0
        const at: [number, number, number] = total > 0 ? [levelAt(bins, total, 0.1), levelAt(bins, total, 0.5), levelAt(bins, total, 0.9)] : [0, 0, 0]
        let below = 0
        for (let i = 0; i < 256; i++) {
            let v = i / 255
            if (total > 0) {
                const q = (below + 0.5 * bins[i]) / total
                if (!rbins) {
                    v = targetValue(anchoredQuantile(below, bins[i], total), v, at, low, mid, high)
                } else if (rtotal > 0) {
                    const target = q * rtotal
                    v = 1
                    let acc = 0
                    for (let k = 0; k < 256; k++) {
                        const n = rbins[k]
                        if (n > 0 && acc + n >= target) {
                            v = (k - 0.5 + (target - acc) / n) / 255
                            break
                        }
                        acc += n
                    }
                    v = Math.min(1, Math.max(0, v))
                }
            }
            below += bins[i]
            out.push(v)
        }
        return out
    })
}
