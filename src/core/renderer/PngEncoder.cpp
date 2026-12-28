// PNG encoder, one for every platform (store-once): AppKit's
// NSBitmapImageRep and WIC wrote different bytes for the same pixels, always
// 8-bit RGBA, so a layer came back bigger than the photo it held. This one
// writes about a quarter smaller than AppKit at about 1.3x its time (a
// 1400x1400 photo, M4 Pro, one thread).
//
// - RGB when every alpha is 255, else RGBA with straight alpha. The input is
//   a texture readback, so it is PREMULTIPLIED: it is un-premultiplied with
//   rounding to nearest. Every decoder premultiplies on load (ImageIO, WIC),
//   which then gives back exactly the bytes that came in (pinned per
//   (alpha, value) pair in png-encoder.test.tsx).
// - Each row takes the filter (None, Sub, Up, Average, Paeth) whose output
//   has the least sum of absolute values as signed bytes, libpng's choice.
// - Deflate is libdeflate (MIT, src/core/renderer/libdeflate) at level 3:
//   level 1 is 4% bigger, 6 under 2% smaller for 1.6x the time; zlib and
//   miniz at 6 take about 8x AppKit's time.
// - An sRGB chunk, as AppKit wrote: the pixels are sRGB, and a decoder that
//   colour-manages reads them so.
// - EncodeStraightRGBAToPng (design v2) takes straight samples and writes
//   them as given, with an iCCP chunk in place of sRGB when given a profile.
// - EncodeMaskToPng writes a 1-bit indexed image (a timelapse patch's mask):
//   a 32nd of an RGBA mask's samples, the same filters and deflate.

#include "renderer/PngEncoder.h"

#include "renderer/libdeflate/libdeflate.h"

#include <algorithm>
#include <cstdlib>
#include <cstring>
#include <limits>
#include <memory>
#include <utility>

namespace magerie {

namespace {

constexpr int kDeflateLevel = 3;

void PutU32(std::vector<uint8_t>& out, uint32_t v) {
    const uint8_t b[4] = { uint8_t(v >> 24), uint8_t(v >> 16), uint8_t(v >> 8), uint8_t(v) };
    out.insert(out.end(), b, b + 4);
}

void PutChunk(std::vector<uint8_t>& out, const char type[4], const uint8_t* data, size_t length) {
    PutU32(out, static_cast<uint32_t>(length));
    const size_t start = out.size();
    out.insert(out.end(), type, type + 4);
    if (length) out.insert(out.end(), data, data + length);
    PutU32(out, libdeflate_crc32(0, out.data() + start, out.size() - start));
}

inline uint8_t Paeth(int a, int b, int c) {
    const int p = a + b - c;
    const int pa = std::abs(p - a), pb = std::abs(p - b), pc = std::abs(p - c);
    return static_cast<uint8_t>(pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
}

// Row `y` as PNG samples: RGB, or straight-alpha RGBA (divided out of a
// premultiplied row, or copied from a `straight` one).
void SampleRow(const uint8_t* rgba, int width, int y, bool opaque, bool straight, uint8_t* out) {
    const uint8_t* src = rgba + static_cast<size_t>(y) * static_cast<size_t>(width) * 4;
    if (opaque) {
        for (int x = 0; x < width; x++) {
            out[x * 3 + 0] = src[x * 4 + 0];
            out[x * 3 + 1] = src[x * 4 + 1];
            out[x * 3 + 2] = src[x * 4 + 2];
        }
        return;
    }
    if (straight) {
        std::memcpy(out, src, static_cast<size_t>(width) * 4);
        return;
    }
    for (int x = 0; x < width; x++) {
        const unsigned a = src[x * 4 + 3];
        for (int k = 0; k < 3; k++) {
            const unsigned c = src[x * 4 + k];
            unsigned s = c;
            if (a == 0) s = 0;
            else if (a != 255) {
                s = (c * 255u + a / 2) / a;
                if (s > 255u) s = 255u;
            }
            out[x * 4 + k] = static_cast<uint8_t>(s);
        }
        out[x * 4 + 3] = static_cast<uint8_t>(a);
    }
}

// The filter's prediction for byte i of the row.
inline int Predict(int filter, const uint8_t* cur, const uint8_t* prev, size_t i, size_t bpp) {
    const int left = i >= bpp ? cur[i - bpp] : 0;
    const int up = prev[i];
    switch (filter) {
        case 1: return left;
        case 2: return up;
        case 3: return (left + up) >> 1;
        case 4: return Paeth(left, up, i >= bpp ? prev[i - bpp] : 0);
        default: return 0;
    }
}

// Filter row `cur` (`stride` bytes, `bpp` per pixel) against `prev` into
// `out`: its filter byte, then the filtered bytes.
void FilterRow(const uint8_t* cur, const uint8_t* prev, size_t stride, size_t bpp, uint8_t* out) {
    int best = 0;
    uint64_t bestScore = std::numeric_limits<uint64_t>::max();
    for (int f = 0; f < 5; f++) {
        uint64_t score = 0;
        for (size_t i = 0; i < stride && score < bestScore; i++) {
            const uint8_t v = static_cast<uint8_t>(cur[i] - Predict(f, cur, prev, i, bpp));
            score += v < 128 ? v : 256 - v;
        }
        if (score < bestScore) { bestScore = score; best = f; }
    }
    out[0] = static_cast<uint8_t>(best);
    for (size_t i = 0; i < stride; i++) {
        out[1 + i] = static_cast<uint8_t>(cur[i] - Predict(best, cur, prev, i, bpp));
    }
}

// The filtered scanlines as a PNG: IHDR (`bitDepth`, `colorType`), sRGB (or
// iCCP with `icc`), the chunks in `extra` (type, bytes; a palette goes
// after sRGB), IDAT, IEND. Empty on failure.
std::vector<uint8_t> WritePng(std::vector<uint8_t>& raw, int width, int height, uint8_t bitDepth, uint8_t colorType,
                              const std::vector<std::pair<const char*, std::vector<uint8_t>>>& extra,
                              const std::vector<uint8_t>* icc = nullptr) {
    std::unique_ptr<libdeflate_compressor, decltype(&libdeflate_free_compressor)> compressor(
        libdeflate_alloc_compressor(kDeflateLevel), libdeflate_free_compressor);
    if (!compressor) return {};
    std::vector<uint8_t> idat;
    try {
        idat.resize(libdeflate_zlib_compress_bound(compressor.get(), raw.size()));
    } catch (...) {
        return {};
    }
    const size_t packed = libdeflate_zlib_compress(compressor.get(), raw.data(), raw.size(), idat.data(), idat.size());
    if (packed == 0 || packed > std::numeric_limits<uint32_t>::max()) return {};
    std::vector<uint8_t>().swap(raw);

    std::vector<uint8_t> out = { 137, 80, 78, 71, 13, 10, 26, 10 };
    out.reserve(out.size() + packed + 64);
    const uint8_t ihdr[13] = {
        uint8_t(width >> 24), uint8_t(width >> 16), uint8_t(width >> 8), uint8_t(width),
        uint8_t(height >> 24), uint8_t(height >> 16), uint8_t(height >> 8), uint8_t(height),
        bitDepth, colorType, 0, 0, 0,
    };
    PutChunk(out, "IHDR", ihdr, sizeof(ihdr));
    if (icc) {
        // iCCP: a name, a NUL, method 0 (zlib), the profile compressed.
        static const char kName[] = "ICC Profile";
        std::vector<uint8_t> chunk(kName, kName + sizeof(kName));
        chunk.push_back(0);
        const size_t at = chunk.size();
        chunk.resize(at + libdeflate_zlib_compress_bound(compressor.get(), icc->size()));
        const size_t n = libdeflate_zlib_compress(compressor.get(), icc->data(), icc->size(), chunk.data() + at, chunk.size() - at);
        if (n == 0) return {};
        chunk.resize(at + n);
        PutChunk(out, "iCCP", chunk.data(), chunk.size());
    } else {
        const uint8_t srgb = 0;   // perceptual
        PutChunk(out, "sRGB", &srgb, 1);
    }
    for (const auto& [type, bytes] : extra) PutChunk(out, type, bytes.data(), bytes.size());
    PutChunk(out, "IDAT", idat.data(), packed);
    PutChunk(out, "IEND", nullptr, 0);
    return out;
}

std::vector<uint8_t> EncodePng(const uint8_t* rgba, int width, int height, bool straight, const std::vector<uint8_t>* icc) {
    if (!rgba || width <= 0 || height <= 0) return {};
    const size_t pixels = static_cast<size_t>(width) * static_cast<size_t>(height);
    if (pixels > std::numeric_limits<size_t>::max() / 4) return {};

    bool opaque = true;
    for (size_t i = 3; i < pixels * 4; i += 4) {
        if (rgba[i] != 255) { opaque = false; break; }
    }
    const size_t bpp = opaque ? 3 : 4;
    const size_t stride = static_cast<size_t>(width) * bpp;

    // The filtered scanlines, each led by its filter byte.
    std::vector<uint8_t> raw;
    try {
        raw.resize((stride + 1) * static_cast<size_t>(height));
    } catch (...) {
        return {};
    }
    std::vector<uint8_t> prev(stride, 0), cur(stride);
    for (int y = 0; y < height; y++) {
        SampleRow(rgba, width, y, opaque, straight, cur.data());
        FilterRow(cur.data(), prev.data(), stride, bpp, raw.data() + (stride + 1) * static_cast<size_t>(y));
        prev.swap(cur);
    }
    return WritePng(raw, width, height, 8, static_cast<uint8_t>(opaque ? 2 : 6), {}, icc);
}

}  // namespace

std::vector<uint8_t> EncodeRGBAToPng(const uint8_t* rgba, int width, int height) {
    return EncodePng(rgba, width, height, false, nullptr);
}

std::vector<uint8_t> EncodeStraightRGBAToPng(const uint8_t* rgba, int width, int height, const std::vector<uint8_t>* icc) {
    return EncodePng(rgba, width, height, true, icc);
}

std::vector<uint8_t> EncodeMaskToPng(const uint8_t* mask, int width, int height) {
    if (!mask || width <= 0 || height <= 0) return {};
    const size_t stride = (static_cast<size_t>(width) + 7) / 8;
    std::vector<uint8_t> raw;
    try {
        raw.resize((stride + 1) * static_cast<size_t>(height));
    } catch (...) {
        return {};
    }
    std::vector<uint8_t> prev(stride, 0), cur(stride);
    for (int y = 0; y < height; y++) {
        std::fill(cur.begin(), cur.end(), uint8_t{0});
        const uint8_t* src = mask + static_cast<size_t>(y) * static_cast<size_t>(width);
        for (int x = 0; x < width; x++) {
            if (src[x]) cur[static_cast<size_t>(x) >> 3] |= static_cast<uint8_t>(0x80u >> (x & 7));
        }
        FilterRow(cur.data(), prev.data(), stride, 1, raw.data() + (stride + 1) * static_cast<size_t>(y));
        prev.swap(cur);
    }
    // Index 0 transparent, index 1 opaque, both black.
    return WritePng(raw, width, height, 1, 3, {
        { "PLTE", { 0, 0, 0, 0, 0, 0 } },
        { "tRNS", { 0, 255 } },
    });
}

}  // namespace magerie
