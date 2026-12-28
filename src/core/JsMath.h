#pragma once

// JavaScript's number semantics, exactly as QuickJS computes them (#770).
//
// The native stroke engine is held to the JS engine's dab stream byte for
// byte (js/tests/dab-oracle.test.tsx). Doubles and IEEE + - * / sqrt agree on
// their own; these are the places where C++ and JS differ:
//
//   Math.round   rounds half toward +Infinity (std::round: away from zero),
//                and keeps the sign of a zero result (-0.4 -> -0)
//   Math.min/max NaN wins, and -0 < +0 (std::fmin/fmax may pick either zero)
//   Math.pow, ** NaN for (+-1) ** +-Infinity (C pow returns 1)
//   x | 0, >>> 0 modular ToInt32 / ToUint32 (a C cast of an out-of-range
//                double is undefined behaviour)
//   Math.imul    32-bit wrapping multiply
//
// Every other Math function QuickJS exposes calls the C library directly
// (sin, cos, atan2, hypot, exp, log, floor, ceil, sqrt, trunc), so the
// engine calls the same functions and gets the same bits on the same
// platform: through the wrappers below (Sin, Cos, ...), never std:: directly.
// They are kept out of line, so an auto-vectorizer cannot swap a loop's calls
// for a vector math library whose last bits differ (MSVC /O2 would use
// __vdecl_cos2 in a loop over cos). Sources that use this header compile with
// floating-point contraction off (CMakeLists.txt): JS never fuses a * b + c
// into one FMA.
//
// Mirrors js_math_round, js_fmin, js_fmax, js_math_pow, JS_ToInt32 in
// src/core/scripting/quickjs/quickjs.c.

#include <cmath>
#include <cstdint>
#include <cstring>
#include <limits>

#if defined(_MSC_VER)
#define MAGERIE_JSMATH_OUT_OF_LINE __declspec(noinline)
#else
#define MAGERIE_JSMATH_OUT_OF_LINE __attribute__((noinline))
#endif

namespace magerie::jsmath {

constexpr double PI = 3.141592653589793;  // Math.PI

// Math.sin, cos, tan, atan, atan2, asin, acos, hypot (two arguments), exp,
// log: the C library's scalar functions, out of line (see the header note).
MAGERIE_JSMATH_OUT_OF_LINE inline double Sin(double a) { return std::sin(a); }
MAGERIE_JSMATH_OUT_OF_LINE inline double Cos(double a) { return std::cos(a); }
MAGERIE_JSMATH_OUT_OF_LINE inline double Tan(double a) { return std::tan(a); }
MAGERIE_JSMATH_OUT_OF_LINE inline double Atan(double a) { return std::atan(a); }
MAGERIE_JSMATH_OUT_OF_LINE inline double Atan2(double y, double x) { return std::atan2(y, x); }
MAGERIE_JSMATH_OUT_OF_LINE inline double Asin(double a) { return std::asin(a); }
MAGERIE_JSMATH_OUT_OF_LINE inline double Acos(double a) { return std::acos(a); }
MAGERIE_JSMATH_OUT_OF_LINE inline double Hypot(double a, double b) { return std::hypot(a, b); }
MAGERIE_JSMATH_OUT_OF_LINE inline double Exp(double a) { return std::exp(a); }
MAGERIE_JSMATH_OUT_OF_LINE inline double Log(double a) { return std::log(a); }

// Math.sqrt, floor, ceil, trunc, abs: exact in every form (IEEE), so plain.
inline double Sqrt(double a) { return std::sqrt(a); }
inline double Floor(double a) { return std::floor(a); }
inline double Ceil(double a) { return std::ceil(a); }
inline double Trunc(double a) { return std::trunc(a); }
inline double Abs(double a) { return std::fabs(a); }

inline uint64_t Bits(double d) {
    uint64_t u;
    std::memcpy(&u, &d, sizeof u);
    return u;
}

inline double FromBits(uint64_t u) {
    double d;
    std::memcpy(&d, &u, sizeof d);
    return d;
}

// Math.round (js_math_round).
inline double Round(double a) {
    uint64_t u = Bits(a);
    const unsigned e = static_cast<unsigned>((u >> 52) & 0x7ff);
    if (e < 1023) {
        // |a| < 1
        if (e == 1023 - 1 && u != 0xbfe0000000000000ull) {
            // |a| > 0.5, or a == 0.5: +-1
            u = (u & (1ull << 63)) | (1023ull << 52);
        } else {
            // +-0
            u &= 1ull << 63;
        }
    } else if (e < 1023 + 52) {
        const unsigned s = static_cast<unsigned>(u >> 63);
        const uint64_t one = 1ull << (52 - (e - 1023));
        const uint64_t fracMask = one - 1;
        u += (one >> 1) - s;
        u &= ~fracMask;
    }
    // |a| >= 2^52, NaN, +-Infinity: unchanged
    return FromBits(u);
}

// Math.min of two (js_fmin after the NaN check).
inline double Min(double a, double b) {
    if (std::isnan(a)) return a;
    if (std::isnan(b)) return b;
    if (a == 0 && b == 0) return FromBits(Bits(a) | Bits(b));
    return std::fmin(a, b);
}

// Math.max of two (js_fmax after the NaN check).
inline double Max(double a, double b) {
    if (std::isnan(a)) return a;
    if (std::isnan(b)) return b;
    if (a == 0 && b == 0) return FromBits(Bits(a) & Bits(b));
    return std::fmax(a, b);
}

// Math.min / Math.max of three or more, left to right like QuickJS.
inline double Min(double a, double b, double c) { return Min(Min(a, b), c); }
inline double Max(double a, double b, double c) { return Max(Max(a, b), c); }

// Math.pow and ** (js_math_pow), out of line like the other transcendentals.
MAGERIE_JSMATH_OUT_OF_LINE inline double Pow(double a, double b) {
    if (!std::isfinite(b) && std::fabs(a) == 1) return std::numeric_limits<double>::quiet_NaN();
    return std::pow(a, b);
}

// ToInt32: what x | 0 yields.
inline int32_t ToInt32(double d) {
    if (!std::isfinite(d)) return 0;
    double t = std::trunc(d);
    t = std::fmod(t, 4294967296.0);
    if (t < 0) t += 4294967296.0;
    return static_cast<int32_t>(static_cast<uint32_t>(t));
}

// ToUint32: what x >>> 0 yields.
inline uint32_t ToUint32(double d) {
    return static_cast<uint32_t>(ToInt32(d));
}

// Math.imul.
inline int32_t Imul(int32_t a, int32_t b) {
    return static_cast<int32_t>(static_cast<uint32_t>(a) * static_cast<uint32_t>(b));
}

// Math.sign.
inline double Sign(double a) {
    if (std::isnan(a) || a == 0.0) return a;
    return a < 0 ? -1.0 : 1.0;
}

// Number.isFinite.
inline bool IsFinite(double a) { return std::isfinite(a); }

// utils/random.ts mulberry32: the JS seeded random, one stream per seed.
// Shared by the stroke engine (stroke::Rng) and Scatter's layout.
class Mulberry32 {
public:
    explicit Mulberry32(uint32_t seed = 0) : _state(seed) {}

    // Uniform in [0, 1).
    double Next() {
        _state = static_cast<uint32_t>(_state + 0x6D2B79F5u);
        int32_t t = static_cast<int32_t>(_state);
        t = Imul(t ^ static_cast<int32_t>(static_cast<uint32_t>(t) >> 15), t | 1);
        t ^= static_cast<int32_t>(static_cast<uint32_t>(t) + static_cast<uint32_t>(
                 Imul(t ^ static_cast<int32_t>(static_cast<uint32_t>(t) >> 7), t | 61)));
        return static_cast<double>(static_cast<uint32_t>(t ^ static_cast<int32_t>(static_cast<uint32_t>(t) >> 14))) / 4294967296.0;
    }

private:
    uint32_t _state;
};

}  // namespace magerie::jsmath
