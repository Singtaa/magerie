// The exact sRGB transfer both ways, for a kernel's `prelude` (_kernel.ts):
// `srgbToLinear(rgb)` and `linearToSrgb(rgb)`. The CPU's twins are in
// utils/color.ts.

export const KERNEL_SRGB_PRELUDE = `float3 srgbToLinear(float3 c) {
    float3 lo = c * (1.0 / 12.92);
    float3 hi = pow(max((c + 0.055) * (1.0 / 1.055), 0.0), float3(2.4, 2.4, 2.4));
    return SELECT3(lo, hi, c > 0.04045);
}

float3 linearToSrgb(float3 c) {
    c = max(c, 0.0);
    float3 lo = c * 12.92;
    float3 hi = 1.055 * pow(c, float3(1.0 / 2.4, 1.0 / 2.4, 1.0 / 2.4)) - 0.055;
    return SELECT3(lo, hi, c > 0.0031308);
}
`
