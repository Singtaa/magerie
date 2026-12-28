#include "imaging/ImagingOps.h"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <unordered_map>

// Semantics NOTE: the inpaint functions here are 1:1 ports of the JS twins
// in js/src/inference/ops/inpaint.ts (dilateMask / sampleCrop / boxBlur +
// composite). Keep them in lockstep - the parity test compares outputs of
// the two paths byte-for-byte (+-1 for float rounding). ImagingIsoContour
// has no JS twin (#1309).

namespace magerie {

namespace {

inline float Clamp01(float v) { return v < 0.f ? 0.f : (v > 1.f ? 1.f : v); }

inline uint8_t Clamp255(float v) {
    // JS Math.round(): half rounds toward +infinity; values here are >= 0 so
    // floor(v + 0.5) matches.
    float r = std::floor(v + 0.5f);
    return r < 0.f ? 0 : (r > 255.f ? 255 : (uint8_t)r);
}

// Bilinear-sample one channel of an RGBA buffer at normalized (u, v) - the
// JS sampleRGBA twin.
inline float SampleRGBA(const uint8_t* data, int w, int h, float u, float v, int ch) {
    float fx = Clamp01(u) * (w - 1);
    float fy = Clamp01(v) * (h - 1);
    int x0 = (int)std::floor(fx), y0 = (int)std::floor(fy);
    int x1 = std::min(x0 + 1, w - 1), y1 = std::min(y0 + 1, h - 1);
    float dx = fx - x0, dy = fy - y0;
    float a = data[(y0 * w + x0) * 4 + ch];
    float b = data[(y0 * w + x1) * 4 + ch];
    float c = data[(y1 * w + x0) * 4 + ch];
    float d = data[(y1 * w + x1) * 4 + ch];
    return a * (1 - dx) * (1 - dy) + b * dx * (1 - dy) + c * (1 - dx) * dy + d * dx * dy;
}

std::vector<float> BoxBlur(const std::vector<float>& mask, int w, int h, int r) {
    if (r <= 0) return mask;
    std::vector<float> tmp((size_t)w * h), out((size_t)w * h);
    float inv = 1.f / (2 * r + 1);
    for (int y = 0; y < h; y++) {
        for (int x = 0; x < w; x++) {
            float sum = 0;
            for (int k = -r; k <= r; k++) {
                int xx = x + k < 0 ? 0 : (x + k >= w ? w - 1 : x + k);
                sum += mask[(size_t)y * w + xx];
            }
            tmp[(size_t)y * w + x] = sum * inv;
        }
    }
    for (int y = 0; y < h; y++) {
        for (int x = 0; x < w; x++) {
            float sum = 0;
            for (int k = -r; k <= r; k++) {
                int yy = y + k < 0 ? 0 : (y + k >= h ? h - 1 : y + k);
                sum += tmp[(size_t)yy * w + x];
            }
            out[(size_t)y * w + x] = sum * inv;
        }
    }
    return out;
}

} // namespace

std::vector<uint8_t> ImagingDilateMask(const uint8_t* mask, int w, int h, int r) {
    std::vector<uint8_t> out((size_t)w * h);
    if (r <= 0) {
        std::copy(mask, mask + (size_t)w * h, out.begin());
        return out;
    }
    std::vector<uint8_t> tmp((size_t)w * h);
    for (int y = 0; y < h; y++) {
        for (int x = 0; x < w; x++) {
            uint8_t m = 0;
            for (int k = -r; k <= r; k++) {
                int xx = x + k < 0 ? 0 : (x + k >= w ? w - 1 : x + k);
                if (mask[(size_t)y * w + xx] >= 128) { m = 255; break; }
            }
            tmp[(size_t)y * w + x] = m;
        }
    }
    for (int y = 0; y < h; y++) {
        for (int x = 0; x < w; x++) {
            uint8_t m = 0;
            for (int k = -r; k <= r; k++) {
                int yy = y + k < 0 ? 0 : (y + k >= h ? h - 1 : y + k);
                if (tmp[(size_t)yy * w + x] >= 128) { m = 255; break; }
            }
            out[(size_t)y * w + x] = m;
        }
    }
    return out;
}

LamaPackResult ImagingLamaPack(const uint8_t* rgba, int w, int h,
                               const uint8_t* fill,
                               int x0, int y0, int x1, int y1, int s) {
    LamaPackResult result;
    size_t sN = (size_t)s * s;
    result.image.resize(3 * sN);
    result.mask.resize(sN);

    int cw = x1 - x0, ch = y1 - y0;
    for (int Y = 0; Y < s; Y++) {
        float sy = y0 + ((Y + 0.5f) / s) * ch - 0.5f;
        float v = h > 1 ? Clamp01(sy / (h - 1)) : 0.f;
        int myi = std::min(h - 1, std::max(0, (int)std::floor(sy + 0.5f)));
        for (int X = 0; X < s; X++) {
            float sx = x0 + ((X + 0.5f) / s) * cw - 0.5f;
            float u = w > 1 ? Clamp01(sx / (w - 1)) : 0.f;
            int mx = std::min(w - 1, std::max(0, (int)std::floor(sx + 0.5f)));
            size_t idx = (size_t)Y * s + X;
            result.image[idx] = SampleRGBA(rgba, w, h, u, v, 0) / 255.f;
            result.image[sN + idx] = SampleRGBA(rgba, w, h, u, v, 1) / 255.f;
            result.image[2 * sN + idx] = SampleRGBA(rgba, w, h, u, v, 2) / 255.f;
            result.mask[idx] = fill[(size_t)myi * w + mx] >= 128 ? 1.f : 0.f;
        }
    }
    return result;
}

std::vector<uint8_t> ImagingInpaintComposite(const uint8_t* rgba, int w, int h,
                                             const uint8_t* fill,
                                             int x0, int y0, int x1, int y1,
                                             const float* pred, int s,
                                             bool lamaRange) {
    std::vector<uint8_t> out(rgba, rgba + (size_t)w * h * 4);
    int cw = x1 - x0, ch = y1 - y0;
    size_t sN = (size_t)s * s;

    std::vector<float> cropFill((size_t)cw * ch);
    for (int y = 0; y < ch; y++) {
        for (int x = 0; x < cw; x++) {
            cropFill[(size_t)y * cw + x] =
                fill[(size_t)(y0 + y) * w + (x0 + x)] >= 128 ? 1.f : 0.f;
        }
    }
    std::vector<float> blurred = BoxBlur(cropFill, cw, ch, 4);

    for (int y = 0; y < ch; y++) {
        float v = (y + 0.5f) / ch;
        for (int x = 0; x < cw; x++) {
            float b = cropFill[(size_t)y * cw + x] > 0 ? 1.f : blurred[(size_t)y * cw + x];
            if (b <= 0) continue;
            float u = (x + 0.5f) / cw;
            float fx = Clamp01(u) * (s - 1), fy = Clamp01(v) * (s - 1);
            int px0 = (int)std::floor(fx), py0 = (int)std::floor(fy);
            int px1 = std::min(px0 + 1, s - 1), py1 = std::min(py0 + 1, s - 1);
            float ddx = fx - px0, ddy = fy - py0;
            size_t oi = ((size_t)(y0 + y) * w + (x0 + x)) * 4;
            for (int c = 0; c < 3; c++) {
                size_t base = (size_t)c * sN;
                float s00 = pred[base + (size_t)py0 * s + px0];
                float s01 = pred[base + (size_t)py0 * s + px1];
                float s10 = pred[base + (size_t)py1 * s + px0];
                float s11 = pred[base + (size_t)py1 * s + px1];
                float o = s00 * (1 - ddx) * (1 - ddy) + s01 * ddx * (1 - ddy) +
                          s10 * (1 - ddx) * ddy + s11 * ddx * ddy;
                float outRGB = lamaRange ? o * 255.f : (o * 0.5f + 0.5f) * 255.f;
                out[oi + c] = Clamp255(out[oi + c] * (1 - b) + outRGB * b);
            }
            out[oi + 3] = Clamp255(out[oi + 3] * (1 - b) + 255.f * b);
        }
    }
    return out;
}

std::vector<double> ImagingIsoContour(const uint8_t* rgba, int w, int h) {
    // Segments in scan order, then each linked once; the longest loop wins.
    auto at = [&](int x, int y) { return rgba[((size_t)y * w + x) * 4] / 255.0; };
    auto cross = [](double a, double b) { return (0.5 - a) / (b - a); };
    struct Seg { double x1, y1, x2, y2; };
    std::vector<Seg> segs;
    for (int j = 0; j < h - 1; j++) {
        for (int i = 0; i < w - 1; i++) {
            const double tl = at(i, j), tr = at(i + 1, j), br = at(i + 1, j + 1), bl = at(i, j + 1);
            const int code = (tl >= 0.5 ? 8 : 0) | (tr >= 0.5 ? 4 : 0) | (br >= 0.5 ? 2 : 0) | (bl >= 0.5 ? 1 : 0);
            if (code == 0 || code == 15) continue;
            const double T[2] = { i + cross(tl, tr), (double)j };
            const double R[2] = { (double)(i + 1), j + cross(tr, br) };
            const double B[2] = { i + cross(bl, br), (double)(j + 1) };
            const double L[2] = { (double)i, j + cross(tl, bl) };
            auto add = [&](const double* p, const double* q) { segs.push_back({ p[0], p[1], q[0], q[1] }); };
            switch (code) {
                case 1: case 14: add(L, B); break;
                case 2: case 13: add(B, R); break;
                case 3: case 12: add(L, R); break;
                case 4: case 11: add(T, R); break;
                case 6: case 9: add(T, B); break;
                case 7: case 8: add(T, L); break;
                case 5: add(T, L); add(B, R); break;     // saddle
                case 10: add(L, B); add(T, R); break;    // saddle
                default: break;
            }
        }
    }
    if (segs.empty()) return {};
    // JS keys "round(x*4),round(y*4)"; Math.round is floor(v + 0.5). The
    // coords lie in [0, w) x [0, h), so both halves fit 32 bits.
    auto key = [](double x, double y) {
        const int64_t kx = (int64_t)std::floor(x * 4 + 0.5), ky = (int64_t)std::floor(y * 4 + 0.5);
        return (kx << 32) ^ (ky & 0xffffffff);
    };
    std::vector<int64_t> k1(segs.size()), k2(segs.size());
    std::unordered_map<int64_t, std::vector<int>> byPoint;
    byPoint.reserve(segs.size() * 2);
    for (size_t si = 0; si < segs.size(); si++) {
        k1[si] = key(segs[si].x1, segs[si].y1);
        k2[si] = key(segs[si].x2, segs[si].y2);
        byPoint[k1[si]].push_back((int)si);
        byPoint[k2[si]].push_back((int)si);
    }
    std::vector<char> used(segs.size(), 0);
    std::vector<double> best, loop;
    for (size_t s0 = 0; s0 < segs.size(); s0++) {
        if (used[s0]) continue;
        loop.clear();
        int si = (int)s0;
        int64_t entry = k1[s0];
        while (si >= 0 && !used[si]) {
            used[si] = 1;
            const Seg& e = segs[si];
            const bool fromFirst = entry == k1[si];
            const int64_t exitKey = fromFirst ? k2[si] : k1[si];
            if (fromFirst) { loop.push_back(e.x2); loop.push_back(e.y2); }
            else { loop.push_back(e.x1); loop.push_back(e.y1); }
            int nxt = -1;
            auto it = byPoint.find(exitKey);
            if (it != byPoint.end()) for (int cs : it->second) if (!used[cs]) { nxt = cs; break; }
            si = nxt; entry = exitKey;
        }
        if (loop.size() > best.size()) best.swap(loop);
    }
    return best;
}

std::vector<uint8_t> ImagingZoomNearest(const uint8_t* rgba, int w, int h, int factor) {
    if (!rgba || w <= 0 || h <= 0 || factor < 1 || factor > 16) return {};
    const int64_t ow = int64_t(w) * factor, oh = int64_t(h) * factor;
    if (ow > 16384 || oh > 16384) return {};
    std::vector<uint8_t> out(size_t(ow * oh * 4));
    const size_t rowBytes = size_t(ow) * 4;
    for (int y = 0; y < h; ++y) {
        const uint32_t* src = reinterpret_cast<const uint32_t*>(rgba) + size_t(y) * w;
        uint8_t* first = out.data() + size_t(y) * factor * rowBytes;
        uint32_t* row = reinterpret_cast<uint32_t*>(first);
        for (int x = 0; x < w; ++x) {
            uint32_t px;
            std::memcpy(&px, src + x, 4);
            for (int k = 0; k < factor; ++k) row[size_t(x) * factor + k] = px;
        }
        for (int k = 1; k < factor; ++k) std::memcpy(first + size_t(k) * rowBytes, first, rowBytes);
    }
    return out;
}

} // namespace magerie
