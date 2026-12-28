#pragma once

// The glow sprites' built-in flame sheet (MeshView.h, kMeshSpriteFlame): a
// lick of flame over its life in kMeshSpriteFlameFrames frames, a
// kMeshSpriteFlameColumns-wide grid of kMeshSpriteFlameCell square cells,
// grey in RGB with alpha 1 (brightness is the shape), made on the CPU so both
// renderers upload the same bytes. A sprite plays it once over its life
// (MeshSprite::age), so the tongues inside a fire move with nothing wired.
//
// Each frame is a teardrop of flame, round ahead of the middle and tapering
// behind, its rim torn into licks and its inside streaked by noise in x, y
// and time: stretched along x, so its features are streaks, and drawn back
// along -x as the frames go, so they stream behind the way a sprite is
// going (its picture's x is along its streak). Over the frames the head
// shrinks, the licks grow more ragged and holes open in the tail.

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <vector>

namespace magerie {

constexpr int kMeshSpriteFlameCell = 128;
constexpr int kMeshSpriteFlameColumns = 4;
constexpr int kMeshSpriteFlameRows = 4;
constexpr int kMeshSpriteFlameFrames = 16;
constexpr int kMeshSpriteFlameWidth = kMeshSpriteFlameCell * kMeshSpriteFlameColumns;
constexpr int kMeshSpriteFlameHeight = kMeshSpriteFlameCell * kMeshSpriteFlameRows;

namespace sprite_flame_detail {

inline float Lattice(int x, int y, int z, uint32_t octave) {
    uint32_t h = static_cast<uint32_t>(x) * 374761393u + static_cast<uint32_t>(y) * 668265263u + static_cast<uint32_t>(z) * 2654435761u +
                 octave * 2246822519u;
    h = (h ^ (h >> 13)) * 1274126177u;
    h ^= h >> 16;
    return static_cast<float>(h & 0xffffu) / 65535.0f;
}

inline float Smooth(float t) { return t * t * (3.0f - 2.0f * t); }

// Value noise in three dimensions, 0..1.
inline float Noise(float x, float y, float z, uint32_t octave) {
    const float fx = std::floor(x), fy = std::floor(y), fz = std::floor(z);
    const int x0 = static_cast<int>(fx), y0 = static_cast<int>(fy), z0 = static_cast<int>(fz);
    const float tx = Smooth(x - fx), ty = Smooth(y - fy), tz = Smooth(z - fz);
    float v[2];
    for (int k = 0; k < 2; ++k) {
        const float a = Lattice(x0, y0, z0 + k, octave), b = Lattice(x0 + 1, y0, z0 + k, octave);
        const float c = Lattice(x0, y0 + 1, z0 + k, octave), d = Lattice(x0 + 1, y0 + 1, z0 + k, octave);
        const float top = a + (b - a) * tx, bottom = c + (d - c) * tx;
        v[k] = top + (bottom - top) * ty;
    }
    return v[0] + (v[1] - v[0]) * tz;
}

// Four octaves, halving in weight, 0..1.
inline float Fractal(float x, float y, float z) {
    float sum = 0, weight = 0.5f, total = 0;
    for (uint32_t o = 0; o < 4; ++o) {
        sum += weight * Noise(x, y, z, o);
        total += weight;
        x *= 2.03f;
        y *= 2.03f;
        z *= 1.7f;
        weight *= 0.5f;
    }
    return sum / total;
}

inline float Clamp01(float v) { return std::clamp(v, 0.0f, 1.0f); }

inline float SmoothStep(float a, float b, float v) {
    const float t = Clamp01((v - a) / (b - a));
    return t * t * (3.0f - 2.0f * t);
}

// Frame `f`'s brightness at (u, v), each -1..1 across its cell, x forward.
inline float Flame(float u, float v, int f) {
    const float t = static_cast<float>(f) / static_cast<float>(kMeshSpriteFlameFrames - 1);
    const float drift = 1.6f * t;
    // A teardrop: round ahead of the middle, tapering to a point behind,
    // the tail a little longer as the frames go.
    const float hx = 0.34f, hr = 0.38f - 0.06f * t;
    const float back = -0.92f;
    float half;
    if (u >= hx) half = std::sqrt(std::max(0.0f, hr * hr - (u - hx) * (u - hx)));
    else half = hr * std::pow(Clamp01((u - back) / (hx - back)), 1.1f);
    // Its rim torn by a fine noise stretched along x, more toward the tail
    // and as it ages: the licks.
    const float tailness = Clamp01((hx - u) / (hx - back));
    const float lick = Fractal((u + drift) * 2.2f + 11.0f, v * 7.0f + 5.0f, t * 1.8f);
    const float tear = (0.1f + 0.3f * tailness + 0.1f * t) * (lick - 0.45f) * 2.0f * SmoothStep(hx + hr, hx, u);
    const float edge = half + tear - std::fabs(v);
    float body = SmoothStep(-0.01f, 0.07f, edge) * SmoothStep(hx + hr + 0.02f, hx + hr - 0.05f, u);
    // Inside, streaks drawn back along x.
    const float n = Fractal((u + drift) * 1.4f + 3.0f, v * 9.0f + 17.0f, t * 2.0f + 4.0f);
    const float ridge = 1.0f - std::fabs(2.0f * n - 1.0f);
    body *= 0.55f + 0.45f * ridge * ridge;
    // Holes open in the tail as it ages.
    const float holes = Fractal((u + drift) * 3.0f + 23.0f, v * 4.0f + 29.0f, t * 2.2f + 9.0f);
    body *= SmoothStep(0.3f * tailness * (0.4f + t), 0.3f * tailness * (0.4f + t) + 0.1f, holes);
    // Nothing past the cell's rim.
    body *= SmoothStep(1.0f, 0.9f, std::sqrt(u * u + v * v));
    return Clamp01(body);
}

} // namespace sprite_flame_detail

// The sheet as RGBA8 bytes, row by row from the top: frame k at column
// k % kMeshSpriteFlameColumns, row k / kMeshSpriteFlameColumns.
inline std::vector<uint8_t> MeshSpriteFlame() {
    using namespace sprite_flame_detail;
    const int w = kMeshSpriteFlameWidth, h = kMeshSpriteFlameHeight, cell = kMeshSpriteFlameCell;
    std::vector<uint8_t> out(static_cast<size_t>(w * h * 4));
    for (int f = 0; f < kMeshSpriteFlameFrames; ++f) {
        const int cx = (f % kMeshSpriteFlameColumns) * cell, cy = (f / kMeshSpriteFlameColumns) * cell;
        for (int y = 0; y < cell; ++y) {
            const float v = 1.0f - 2.0f * (static_cast<float>(y) + 0.5f) / static_cast<float>(cell);
            for (int x = 0; x < cell; ++x) {
                const float u = 2.0f * (static_cast<float>(x) + 0.5f) / static_cast<float>(cell) - 1.0f;
                const auto g = static_cast<uint8_t>(Flame(u, v, f) * 255.0f + 0.5f);
                const size_t i = (static_cast<size_t>(cy + y) * static_cast<size_t>(w) + static_cast<size_t>(cx + x)) * 4;
                out[i] = out[i + 1] = out[i + 2] = g;
                out[i + 3] = 255;
            }
        }
    }
    return out;
}

} // namespace magerie
