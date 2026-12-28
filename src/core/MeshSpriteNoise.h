#pragma once

// The glow sprites' built-in picture (MeshView.h, MeshSprite::texture 0): a
// tileable fractal value noise, kMeshSpriteNoiseSize square, grey in RGB with
// alpha 1, made on the CPU so both renderers upload the same bytes. Four
// octaves on lattices of 4, 8, 16 and 32 cells (each tiles the square),
// halving in weight, stretched to fill 0..255. An Effect part's Noise picture:
// a window of it a particle, so no two flames tear alike.

#include <algorithm>
#include <cstdint>
#include <vector>

namespace magerie {

constexpr int kMeshSpriteNoiseSize = 128;

namespace sprite_noise_detail {

inline float Lattice(int x, int y, int period, uint32_t octave) {
    x = ((x % period) + period) % period;
    y = ((y % period) + period) % period;
    uint32_t h = static_cast<uint32_t>(x) * 374761393u + static_cast<uint32_t>(y) * 668265263u + octave * 2246822519u;
    h = (h ^ (h >> 13)) * 1274126177u;
    h ^= h >> 16;
    return static_cast<float>(h & 0xffffu) / 65535.0f;
}

inline float Smooth(float t) { return t * t * (3.0f - 2.0f * t); }

} // namespace sprite_noise_detail

// The noise as RGBA8 bytes, row by row from the top.
inline std::vector<uint8_t> MeshSpriteNoise() {
    using namespace sprite_noise_detail;
    const int n = kMeshSpriteNoiseSize;
    std::vector<float> v(static_cast<size_t>(n * n), 0.0f);
    const int periods[4] = {4, 8, 16, 32};
    float weight = 0.5f;
    for (uint32_t o = 0; o < 4; ++o, weight *= 0.5f) {
        const int p = periods[o];
        const float cell = static_cast<float>(n) / static_cast<float>(p);
        for (int y = 0; y < n; ++y) {
            const float fy = static_cast<float>(y) / cell;
            const int y0 = static_cast<int>(fy);
            const float ty = Smooth(fy - static_cast<float>(y0));
            for (int x = 0; x < n; ++x) {
                const float fx = static_cast<float>(x) / cell;
                const int x0 = static_cast<int>(fx);
                const float tx = Smooth(fx - static_cast<float>(x0));
                const float a = Lattice(x0, y0, p, o), b = Lattice(x0 + 1, y0, p, o);
                const float c = Lattice(x0, y0 + 1, p, o), d = Lattice(x0 + 1, y0 + 1, p, o);
                const float top = a + (b - a) * tx, bottom = c + (d - c) * tx;
                v[static_cast<size_t>(y * n + x)] += weight * (top + (bottom - top) * ty);
            }
        }
    }
    const auto [lo, hi] = std::minmax_element(v.begin(), v.end());
    const float span = std::max(*hi - *lo, 1e-6f);
    std::vector<uint8_t> out(static_cast<size_t>(n * n * 4));
    for (size_t i = 0; i < v.size(); ++i) {
        const auto g = static_cast<uint8_t>(std::clamp((v[i] - *lo) / span, 0.0f, 1.0f) * 255.0f + 0.5f);
        out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = g;
        out[i * 4 + 3] = 255;
    }
    return out;
}

} // namespace magerie
