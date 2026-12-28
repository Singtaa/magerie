// Shared Rec.601 luma (0.299 / 0.587 / 0.114) for shader sources: interpolate
// the prelude once near the top, then call `luma(rgb)`, so a coefficient
// change touches one place. Rec.601 matches the codebase's grayscale fallback
// and the Luminance node's `rec601` mode. The HLSL side's twin is
// kLumaHLSLPrelude in `src/platform/windows/D2DRenderer.cpp`.

export const LUMA_PRELUDE_MSL = `\
inline float luma(float3 rgb) {
    return dot(rgb, float3(0.299, 0.587, 0.114));
}
`

// Same coefficients, without `inline` (not an HLSL concept).
export const LUMA_PRELUDE_HLSL = `\
float luma(float3 rgb) {
    return dot(rgb, float3(0.299, 0.587, 0.114));
}
`
