// Frequency Split's kernel and its CPU twin. t0 the picture, t3 its blur
// (the broad light), t4 a 1x1 mean of the blur. params.x Base, params.y
// Detail, params.z channels (0 Luma, 1 Each channel), params.w which output
// (0 the recombined picture, 1 the detail alone). Straight colour in and out;
// a fully transparent pixel is left as it is.
//
//   picture  mean + (blur - mean) * Base + (picture - blur) * Detail
//   detail   0.5 + (picture - blur) * Detail
//
// Luma splits the luma and sets it back with setLuma (SET_LUMA_HELPER), so
// each pixel keeps its colour; Each channel splits R, G and B apart.

export const FREQUENCY_SPLIT_BODY = `
    float4 px = READ_INPUT(gid);
    float a = px.a;
    if (a < 0.5 / 255.0) {
        WRITE_OUTPUT(px);
        return;
    }
    float3 one = float3(1.0, 1.0, 1.0);
    float3 zero = float3(0.0, 0.0, 0.0);
    float3 s = clamp(px.rgb / max(a, 1e-5), zero, one);
    float4 bp = READ_INPUT_N(3, gid);
    float3 b = clamp(bp.rgb / max(bp.a, 1e-5), zero, one);
    float4 mp = READ_INPUT_N(4, uint2(0u, 0u));
    float3 m = clamp(mp.rgb / max(mp.a, 1e-5), zero, one);
    float3 o;
    if (params.z < 0.5) {
        float l = luma(s);
        float lb = luma(b);
        float lm = luma(m);
        if (params.w > 0.5) {
            float v = 0.5 + (l - lb) * params.y;
            o = float3(v, v, v);
        } else {
            o = setLuma(s, clamp(lm + (lb - lm) * params.x + (l - lb) * params.y, 0.0, 1.0));
        }
    } else {
        if (params.w > 0.5) {
            o = float3(0.5, 0.5, 0.5) + (s - b) * params.y;
        } else {
            o = m + (b - m) * params.x + (s - b) * params.y;
        }
    }
    o = clamp(o, zero, one);
    WRITE_OUTPUT(float4(o * a, a));`

const luma = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b
const clamp01 = (v: number) => Math.min(1, Math.max(0, v))

function setLuma(s: [number, number, number], l: number): [number, number, number] {
    const d = l - luma(s[0], s[1], s[2])
    let c: [number, number, number] = [s[0] + d, s[1] + d, s[2] + d]
    const n = Math.min(...c), m = Math.max(...c)
    if (n < 0) c = c.map(v => l + (v - l) * (l / (l - n))) as [number, number, number]
    if (m > 1) c = c.map(v => l + (v - l) * ((1 - l) / (m - l))) as [number, number, number]
    return c
}

/** One straight pixel through the kernel, all values 0..1: `s` the picture,
 *  `b` its blur, `m` the mean. The tests hold the GPU to it. */
export function frequencySplitPixel(
    s: [number, number, number], b: [number, number, number], m: [number, number, number],
    base: number, detail: number, eachChannel: boolean, detailOnly: boolean,
): [number, number, number] {
    let o: [number, number, number]
    if (!eachChannel) {
        const l = luma(...s), lb = luma(...b), lm = luma(...m)
        if (detailOnly) {
            const v = 0.5 + (l - lb) * detail
            o = [v, v, v]
        } else {
            o = setLuma(s, clamp01(lm + (lb - lm) * base + (l - lb) * detail))
        }
    } else {
        o = [0, 1, 2].map(c => detailOnly
            ? 0.5 + (s[c] - b[c]) * detail
            : m[c] + (b[c] - m[c]) * base + (s[c] - b[c]) * detail) as [number, number, number]
    }
    return o.map(clamp01) as [number, number, number]
}
