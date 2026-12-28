#pragma once

// The ONE CPU definition of a gradient ramp (#639 phase A2).
//
// A gradient reaches the screen by two routes: `GenerateGradientTexture` (the
// GPU kernel behind `<Image gradient>`, which the board draws a gradient path
// with) and `RenderVectorPathsToTexture` (the Frame node's raster, which is a
// CoreGraphics bitmap on Mac and a Direct2D target on Windows - neither of
// them a place a compute texture can be sampled from without a readback).
//
// Reaching for the platforms' own gradient brushes (CGGradient,
// ID2D1LinearGradientBrush) would be three implementations of one ramp, and
// the two rasters would each drift from the board in their own direction. So
// the raster evaluates the ramp on the CPU, here, from a port of the
// `generateGradient` kernel in MetalRenderer+Gradient.mm - same `t`, same premultiplied
// interpolation, same Bayer dither - and both backends draw the result clipped
// to the path. One definition, and the board and the raster agree by
// construction.
//
// Keep this file and that kernel in step. The D2D CPU fallback in
// `D2DRenderer::GenerateGradientTexture` is the third copy of the same maths
// and predates this header; it stays where it is because it emits STRAIGHT
// colours for `UploadRGBA` rather than the premultiplied bytes a raster wants.

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <vector>

namespace magerie {

/** A gradient ramp: the `GenerateGradientTexture` parameters, so a ramp drawn
 *  into a path and one generated for an `<Image gradient>` are the same ramp. */
struct GradientRamp {
    /** 0 = linear, 1 = radial, 2 = angular. */
    int type = 0;
    /** Radians. Linear: the axis (0 = left to right). Angular: the offset. */
    float angle = 0.0f;
    /** Centre in 0..1 of the painted box. Radial and angular only. */
    float centerX = 0.5f;
    float centerY = 0.5f;
    /** Flat [pos, r, g, b, a] x N, STRAIGHT colours, positions sorted in 0..1.
     *  Up to 16 stops (the kernel's cap); excess is ignored. */
    std::vector<float> stops;

    int StopCount() const {
        return std::min(16, static_cast<int>(stops.size() / 5));
    }
    /** A ramp with no stop paints nothing; one stop is a solid fill, which is
     *  still a legal ramp (and what a degenerate import produces). */
    bool IsVisible() const { return StopCount() >= 1; }
};

/** A Canvas 2D gradient's own geometry (#125), for `GenerateGradientTexture`'s
 *  user-space mode: the gradient's points and circles under the canvas
 *  transform place the ramp, instead of the normalized angle and centre.
 *  `p` by kind: linear x0, y0, x1, y1; radial x0, y0, r0, x1, y1, r1 (the
 *  spec's two circles); angular cx, cy, startAngle. `toUser` maps a canvas
 *  pixel into user space, x' = a x + c y + e and y' = b x + d y + f, stored
 *  a, b, c, d, e, f. `origin` (#794) is the canvas pixel the texture's pixel
 *  (0, 0) stands for. The kernels add it to the integer pixel before
 *  anything else, both for the centre they map and for the dither they key
 *  on, so a rect-sized texture at the rect's origin holds, byte for byte,
 *  the canvas-sized texture's pixels there. */
struct GradientGeometry {
    float p[6] = {};
    float toUser[6] = { 1.0f, 0.0f, 0.0f, 1.0f, 0.0f, 0.0f };
    int origin[2] = { 0, 0 };

    /** From the canvas transform `ctm` (user space to texture pixels, a..f).
     *  False when it has no inverse, where a canvas paints nothing. */
    static bool FromCanvas(const float* geometry, const float* ctm, GradientGeometry& out) {
        const double a = ctm[0], b = ctm[1], c = ctm[2], d = ctm[3], e = ctm[4], f = ctm[5];
        const double det = a * d - b * c;
        if (!std::isfinite(det) || std::fabs(det) < 1e-12) return false;
        for (int i = 0; i < 6; i++) out.p[i] = geometry[i];
        out.toUser[0] = static_cast<float>(d / det);
        out.toUser[1] = static_cast<float>(-b / det);
        out.toUser[2] = static_cast<float>(-c / det);
        out.toUser[3] = static_cast<float>(a / det);
        out.toUser[4] = static_cast<float>((c * f - d * e) / det);
        out.toUser[5] = static_cast<float>((b * e - a * f) / det);
        return true;
    }
};

/**
 * The ramp position `t` (unclamped) of the canvas pixel centre (px, py), the
 * texture pixel plus `g.origin` plus 0.5, under `g`, or false where the
 * gradient paints nothing: a linear gradient whose points coincide, two equal
 * circles, or a point no circle of the two-circle cone passes through. The
 * kernels' user-space branch is the same maths (`generateGradient` in
 * MetalRenderer+Gradient.mm, `csGenerateGradient` in D2DRenderer+Gradient.cpp);
 * keep the three in step.
 */
inline bool GradientGeometryT(int type, const GradientGeometry& g, float px, float py, float& t) {
    const float* m = g.toUser;
    const float ux = m[0] * px + m[2] * py + m[4];
    const float uy = m[1] * px + m[3] * py + m[5];
    const float* p = g.p;
    if (type == 0) {
        const float dx = p[2] - p[0], dy = p[3] - p[1];
        const float dd = dx * dx + dy * dy;
        if (dd == 0.0f) return false;
        t = ((ux - p[0]) * dx + (uy - p[1]) * dy) / dd;
        return true;
    }
    if (type == 1) {
        // The largest omega whose circle, centre c0 + omega (c1 - c0) and
        // radius r0 + omega (r1 - r0), passes through the point with a
        // radius >= 0: a omega^2 - 2 b omega + c = 0.
        const float cdx = p[3] - p[0], cdy = p[4] - p[1], dr = p[5] - p[2];
        if (cdx == 0.0f && cdy == 0.0f && dr == 0.0f) return false;
        const float pdx = ux - p[0], pdy = uy - p[1];
        const float a = cdx * cdx + cdy * cdy - dr * dr;
        const float b = pdx * cdx + pdy * cdy + p[2] * dr;
        const float c = pdx * pdx + pdy * pdy - p[2] * p[2];
        float w = 0.0f;
        if (std::fabs(a) < 1e-6f) {
            if (std::fabs(b) < 1e-6f) return false;
            w = c / (2.0f * b);
            if (p[2] + w * dr < 0.0f) return false;
        } else {
            const float disc = b * b - a * c;
            if (disc < 0.0f) return false;
            const float s = std::sqrt(disc);
            const float w1 = (b + s) / a, w2 = (b - s) / a;
            const float hi = std::max(w1, w2), lo = std::min(w1, w2);
            if (p[2] + hi * dr >= 0.0f) w = hi;
            else if (p[2] + lo * dr >= 0.0f) w = lo;
            else return false;
        }
        t = w;
        return true;
    }
    constexpr float kTwoPi = 6.28318530718f;
    const float ta = (std::atan2(uy - p[1], ux - p[0]) - p[2]) / kTwoPi;
    t = ta - std::floor(ta);
    return true;
}

namespace detail {

/** Bayer 4x4, +/-0.5 LSB, position-only - the twin of `magerieDither8` in the
 *  Metal shader source. Ordered rather than hash or blue noise so the same
 *  ramp quantizes the same way on both platforms and across re-renders. */
inline float DitherOffset(int x, int y) {
    static const float kBayer4[16] = {
         0.0f/16.0f,  8.0f/16.0f,  2.0f/16.0f, 10.0f/16.0f,
        12.0f/16.0f,  4.0f/16.0f, 14.0f/16.0f,  6.0f/16.0f,
         3.0f/16.0f, 11.0f/16.0f,  1.0f/16.0f,  9.0f/16.0f,
        15.0f/16.0f,  7.0f/16.0f, 13.0f/16.0f,  5.0f/16.0f,
    };
    return (kBayer4[(y & 3) * 4 + (x & 3)] - 0.5f) / 255.0f;
}

} // namespace detail

/**
 * Rasterize `ramp` into `width` x `height` PREMULTIPLIED RGBA8 bytes
 * (row-major, `width * height * 4` written, row 0 at the TOP).
 *
 * Premultiplied because that is what both rasters' bitmaps hold and what the
 * kernel writes, and because the interpolation has to happen premultiplied
 * anyway (#578): mixing straight colours drags RGB toward a stop's colour as
 * its alpha falls, so a `#fff -> transparent` fade dips darker before it
 * vanishes.
 */
inline void EvaluateGradientRamp(const GradientRamp& ramp, int width, int height, uint8_t* out) {
    if (!out || width <= 0 || height <= 0) return;
    const int n = ramp.StopCount();
    if (n <= 0) {
        std::fill(out, out + static_cast<size_t>(width) * height * 4, static_cast<uint8_t>(0));
        return;
    }
    constexpr float kPi = 3.14159265359f;
    constexpr float kTwoPi = 2.0f * kPi;
    const float* s = ramp.stops.data();
    const float cosA = std::cos(ramp.angle);
    const float sinA = std::sin(ramp.angle);

    // A CONSTANT ramp has no bands, so dithering it is pure harm - a Levels
    // histogram of a solid fill must land in one bin (the kernel's `isFlat`).
    bool flat = true;
    for (int i = 1; i < n && flat; i++) {
        const float* a = s + (i - 1) * 5;
        const float* b = s + i * 5;
        if (a[1] != b[1] || a[2] != b[2] || a[3] != b[3] || a[4] != b[4]) flat = false;
    }

    for (int y = 0; y < height; ++y) {
        for (int x = 0; x < width; ++x) {
            // Pixel CENTRE (#575): without the +0.5 the ramp is biased half a
            // texel and `t` never reaches 1, so the end stop is never reached.
            const float u = (static_cast<float>(x) + 0.5f) / static_cast<float>(width);
            const float v = (static_cast<float>(y) + 0.5f) / static_cast<float>(height);
            float t = 0.0f;
            if (ramp.type == 0) {
                t = (u - 0.5f) * cosA + (v - 0.5f) * sinA + 0.5f;
            } else if (ramp.type == 1) {
                const float dx = u - ramp.centerX;
                const float dy = v - ramp.centerY;
                t = std::sqrt(dx * dx + dy * dy) * 2.0f;
            } else {
                const float dx = u - ramp.centerX;
                const float dy = v - ramp.centerY;
                float ta = (std::atan2(dy, dx) + kPi) / kTwoPi + ramp.angle / kTwoPi;
                t = ta - std::floor(ta);
            }
            t = std::max(0.0f, std::min(1.0f, t));

            // Premultiplied lerp of the bracketing stop pair (#578).
            float pr, pg, pb, pa;
            auto premul = [&](const float* c, float& r, float& g, float& b, float& a) {
                a = c[4]; r = c[1] * a; g = c[2] * a; b = c[3] * a;
            };
            if (n == 1 || t <= s[0]) {
                premul(s, pr, pg, pb, pa);
            } else if (t >= s[(n - 1) * 5]) {
                premul(s + (n - 1) * 5, pr, pg, pb, pa);
            } else {
                premul(s + (n - 1) * 5, pr, pg, pb, pa);
                for (int k = 0; k < n - 1; ++k) {
                    const float p0 = s[k * 5];
                    const float p1 = s[(k + 1) * 5];
                    if (t >= p0 && t <= p1) {
                        const float range = p1 - p0;
                        const float tt = range > 0.0f ? (t - p0) / range : 0.0f;
                        float ar, ag, ab, aa, br, bg, bb, ba;
                        premul(s + k * 5, ar, ag, ab, aa);
                        premul(s + (k + 1) * 5, br, bg, bb, ba);
                        pr = ar + (br - ar) * tt;
                        pg = ag + (bg - ag) * tt;
                        pb = ab + (bb - ab) * tt;
                        pa = aa + (ba - aa) * tt;
                        break;
                    }
                }
            }

            // Dither before the 8-bit store (#574); a shallow ramp otherwise
            // lands in flat bands with a hard step between. The output is
            // premultiplied, so the dithered RGB is clamped back to alpha - a
            // fully transparent pixel must not round up to a stray rgb=1/255.
            if (!flat) {
                const float d = detail::DitherOffset(x, y);
                pr = std::min(std::max(pr + d, 0.0f), pa);
                pg = std::min(std::max(pg + d, 0.0f), pa);
                pb = std::min(std::max(pb + d, 0.0f), pa);
            }
            const size_t i = (static_cast<size_t>(y) * width + x) * 4;
            out[i + 0] = static_cast<uint8_t>(std::min(255.0f, std::max(0.0f, pr * 255.0f)));
            out[i + 1] = static_cast<uint8_t>(std::min(255.0f, std::max(0.0f, pg * 255.0f)));
            out[i + 2] = static_cast<uint8_t>(std::min(255.0f, std::max(0.0f, pb * 255.0f)));
            out[i + 3] = static_cast<uint8_t>(std::min(255.0f, std::max(0.0f, pa * 255.0f)));
        }
    }
}

} // namespace magerie
