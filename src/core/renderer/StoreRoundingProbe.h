#pragma once

// How this device's float texture stores round a float (#767,
// docs/brush-stamp-batch.md). The fused dab stamp rounds a pixel between two
// dabs in registers exactly as the target's store would, and whether a
// register emulation IS exact depends on how the GPU's store rounds, which
// neither Metal nor D3D11 pins down. So each renderer measures it once per
// device: a probe kernel stores Inputs() into an RGBA16F and an RGBA32F
// texture and writes its own toward-zero and nearest-even emulations beside
// them; the renderer reads all four back and hands them to Classify(). Only a
// clean match turns register rounding on; anything else keeps the texture
// round trip (the fence).
//
// The platform-free half lives here so the Metal and D3D11 renderers share
// one set of probe values and one classifier; each renderer owns only its
// dispatch and readback.

#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

namespace magerie {

struct StoreRoundingProbe {
    enum class Half { Unprobed, Failed, TowardZero, NearestEven, Other };
    Half half = Half::Unprobed;
    bool float32Exact = false;   // an RGBA32F store returned every probe value unchanged
    std::string device;          // the GPU the probe ran on
    std::string detail;          // why a probe failed or classified Other
    struct Value { float input, stored16, towardZero, nearestEven, stored32; };
    std::vector<Value> values;   // per probe value, for tests and bug reports
};

namespace storeprobe {

// Four floats per pixel. Each group separates the rounding modes: exact half
// ties with an even and an odd neighbour below, values just either side of a
// tie, the same negated (toward zero vs toward -inf), half subnormals with a
// tie, the smallest normal and the largest finite half, the overflow region,
// paint-range values, signed zeros, and inf and NaN passing through.
inline std::vector<float> Inputs() {
    const float t1 = std::ldexp(1.0f, -11);      // half a half-ulp at 1.0
    const float e = std::ldexp(1.0f, -20);       // well inside one half-ulp
    const float s = std::ldexp(1.0f, -24);       // the smallest half subnormal
    return {
        1.0f + t1, 1.0f + 3.0f * t1, 1.0f + t1 + e, 1.0f + t1 - e,
        0.5f + t1 * 0.5f, 0.5f + t1 * 1.5f, 0.25f + t1 * 0.25f + e * 0.25f, 0.75f + t1 * 0.5f - e * 0.5f,
        -(1.0f + t1), -(1.0f + 3.0f * t1), -(1.0f + t1 + e), -(1.0f + t1 - e),
        1.5f * s, 2.5f * s, 0.75f * s, 0.25f * s,
        -1.5f * s, -0.75f * s, std::ldexp(1.0f, -14) - 0.5f * s, std::ldexp(1.0f, -14) + std::ldexp(1.0f, -25),
        std::ldexp(1.0f, -14), 65504.0f, 65519.0f, 65520.0f,
        70000.0f, -70000.0f, 1.0e9f, -65519.0f,
        92.4f / 255.0f, 0.333333343f, 0.7f, 0.1f,
        0.0f, -0.0f, 1.0f, 0.36078432f,
        INFINITY, -INFINITY, NAN, -NAN,
    };
}

inline uint32_t FloatBits(float f) { uint32_t u; std::memcpy(&u, &f, 4); return u; }
inline float BitsFloat(uint32_t u) { float f; std::memcpy(&f, &u, 4); return f; }
// Bit tests, not std::isnan: callers may build with fast math.
inline bool IsNaNBits(float f) {
    const uint32_t u = FloatBits(f);
    return (u & 0x7F800000u) == 0x7F800000u && (u & 0x007FFFFFu);
}

// Exact half -> float (no rounding involved).
inline float HalfToFloat(uint16_t h) {
    const uint32_t sign = uint32_t(h & 0x8000u) << 16;
    const uint32_t exp = (h >> 10) & 0x1Fu;
    const uint32_t man = h & 0x3FFu;
    if (exp == 0) return BitsFloat(sign | FloatBits(std::ldexp(float(man), -24)));
    if (exp == 31) return BitsFloat(sign | 0x7F800000u | (man << 13));
    return BitsFloat(sign | ((exp + 112u) << 23) | (man << 13));
}

// The same stored value for the stamp: NaN matches NaN, and the two zeros
// match (no blend term tells them apart).
inline bool SameStored(float a, float b) {
    if (IsNaNBits(a) || IsNaNBits(b)) return IsNaNBits(a) && IsNaNBits(b);
    return FloatBits(a) == FloatBits(b) || (a == 0.0f && b == 0.0f);
}

inline const char* HalfName(StoreRoundingProbe::Half h) {
    switch (h) {
        case StoreRoundingProbe::Half::Unprobed: return "unprobed";
        case StoreRoundingProbe::Half::Failed: return "failed";
        case StoreRoundingProbe::Half::TowardZero: return "toward-zero";
        case StoreRoundingProbe::Half::NearestEven: return "nearest-even";
        case StoreRoundingProbe::Half::Other: return "other";
    }
    return "?";
}

// Classify a probe from its readback, one entry per element of Inputs():
// stored16 = the RGBA16F store's raw halves, towardZero / nearestEven = the
// shader's emulations, stored32 = the RGBA32F store. Only an all-toward-zero
// or all-nearest-even match is clean; both (the ties failed to separate them)
// or neither is Other, with the first mismatch in `detail`.
inline void Classify(StoreRoundingProbe& probe, const std::vector<float>& inputs,
                     const uint16_t* stored16, const float* towardZero,
                     const float* nearestEven, const float* stored32) {
    bool allTz = true, allNe = true, all32 = true;
    std::string firstMismatch;
    probe.values.clear();
    for (size_t i = 0; i < inputs.size(); ++i) {
        StoreRoundingProbe::Value v{inputs[i], HalfToFloat(stored16[i]), towardZero[i], nearestEven[i], stored32[i]};
        probe.values.push_back(v);
        const bool okTz = SameStored(v.stored16, v.towardZero);
        const bool okNe = SameStored(v.stored16, v.nearestEven);
        allTz = allTz && okTz;
        allNe = allNe && okNe;
        all32 = all32 && SameStored(v.stored32, v.input);
        if (!okTz && !okNe && firstMismatch.empty()) {
            char buf[160];
            std::snprintf(buf, sizeof(buf), "input %.9g stored %.9g, toward zero %.9g, nearest even %.9g",
                          v.input, v.stored16, v.towardZero, v.nearestEven);
            firstMismatch = buf;
        }
    }
    probe.float32Exact = all32;
    if (allTz && !allNe) {
        probe.half = StoreRoundingProbe::Half::TowardZero;
    } else if (allNe && !allTz) {
        probe.half = StoreRoundingProbe::Half::NearestEven;
    } else {
        probe.half = StoreRoundingProbe::Half::Other;
        probe.detail = allTz ? "probe values did not separate the modes"
                             : (firstMismatch.empty() ? "mixed modes" : firstMismatch);
    }
}

// The startup log line, so a user's bug report carries the result.
inline std::string Describe(const StoreRoundingProbe& probe, bool registers16, bool registers32) {
    std::string s = "GPU float stores (" + probe.device + "): 16F " + HalfName(probe.half) +
        ", 32F " + (probe.float32Exact ? "exact" : "not exact") +
        "; fused dab stamp rounds in " + (registers16 ? "registers" : "the texture") + " (16F), " +
        (registers32 ? "registers" : "the texture") + " (32F)";
    if (!probe.detail.empty()) s += ": " + probe.detail;
    return s;
}

}  // namespace storeprobe
}  // namespace magerie
