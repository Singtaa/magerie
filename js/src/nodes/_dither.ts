// Ordered-dither prelude for MSL/HLSL shader sources.
//
// Every write to an RGBA8 target rounds to 1/255, which shows as banding on a
// smooth field (a 1024px ramp from 0.10 to 0.16 luma lands in 16 flat bands
// 68px wide), compounding at every hop. A sub-LSB offset before the write
// makes pixels near a band edge round to EITHER side in a fixed pattern,
// which the eye integrates back to the true value. Storage and format are
// unchanged.
//
// ORDERED (Bayer 4x4) rather than hash / blue noise, deliberately:
//   * Deterministic and position-only, so kernel-parity fixtures and readPixel
//     pins stay reproducible.
//   * Byte-identical across MSL and HLSL: no RNG to match between twins.
//   * No temporal shimmer: re-rendering an unchanged node gives the same
//     bytes, so nothing downstream sees a spurious change.
//
// Amplitude is +/-0.5 LSB: exactly where the rounding is ambiguous, so it
// removes banding without moving the mean or a value by a whole level.
//
// USE: interpolate the prelude once near the top of a shader template
// literal, then wrap the final colour at the point of write:
//
//     outTex.write(float4(magerieDither8(rgb, gid), a), gid);
//
// Only where the write is the LAST step before 8-bit storage: dithering an
// intermediate a later pass reads adds noise the next stage amplifies (use
// ShaderOutputFormat.RGBA16F there).
//
// The Windows twin must stay byte-identical (the kernel-parity harness covers
// JS-supplied twins).

/** Normalised to [0,1) and centred at the call site. Shared by both twins so
 *  they cannot drift numerically. */
const BAYER_4X4 = `
    const float bayer4[16] = {
         0.0/16.0,  8.0/16.0,  2.0/16.0, 10.0/16.0,
        12.0/16.0,  4.0/16.0, 14.0/16.0,  6.0/16.0,
         3.0/16.0, 11.0/16.0,  1.0/16.0,  9.0/16.0,
        15.0/16.0,  7.0/16.0, 13.0/16.0,  5.0/16.0
    };`

export const DITHER_PRELUDE_MSL = `\
inline float3 magerieDither8(float3 c, uint2 gid) {${BAYER_4X4}
    uint idx = (gid.y & 3u) * 4u + (gid.x & 3u);
    // Centre on 0 so the mean is unchanged, and scale to one 8-bit level.
    float t = (bayer4[idx] - 0.5) / 255.0;
    return saturate(c + t);
}
`

export const DITHER_PRELUDE_HLSL = `\
float3 magerieDither8(float3 c, uint2 gid) {${BAYER_4X4}
    uint idx = (gid.y & 3u) * 4u + (gid.x & 3u);
    float t = (bayer4[idx] - 0.5) / 255.0;
    return saturate(c + t);
}
`
