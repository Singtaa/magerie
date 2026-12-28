// The take's own PNGs (take_cursors): stored, uncompressed deflate blocks.
// Cursors and drag icons are small, and the core has no PNG codec of its own;
// the decoder reads only what the encoder writes.

#include "record/StoredPng.h"

#include <algorithm>

namespace magerie {

namespace {

uint32_t Crc32(const uint8_t* data, size_t n, uint32_t crc = 0xffffffffu) {
    static uint32_t table[256];
    static bool ready = false;
    if (!ready) {
        for (uint32_t i = 0; i < 256; ++i) {
            uint32_t c = i;
            for (int k = 0; k < 8; ++k) c = (c & 1) ? 0xedb88320u ^ (c >> 1) : c >> 1;
            table[i] = c;
        }
        ready = true;
    }
    for (size_t i = 0; i < n; ++i) crc = table[(crc ^ data[i]) & 0xff] ^ (crc >> 8);
    return crc;
}

void PutU32(std::string& out, uint32_t v) {
    out.push_back(static_cast<char>((v >> 24) & 0xff));
    out.push_back(static_cast<char>((v >> 16) & 0xff));
    out.push_back(static_cast<char>((v >> 8) & 0xff));
    out.push_back(static_cast<char>(v & 0xff));
}

void PutChunk(std::string& out, const char* type, const std::string& data) {
    PutU32(out, static_cast<uint32_t>(data.size()));
    std::string body(type, 4);
    body += data;
    out += body;
    PutU32(out, Crc32(reinterpret_cast<const uint8_t*>(body.data()), body.size()) ^ 0xffffffffu);
}

}  // namespace

std::string EncodeStoredPng(const uint8_t* rgba, int w, int h) {
    std::string raw;
    raw.reserve(static_cast<size_t>(h) * (static_cast<size_t>(w) * 4 + 1));
    for (int y = 0; y < h; ++y) {
        raw.push_back(0);
        raw.append(reinterpret_cast<const char*>(rgba + static_cast<size_t>(y) * w * 4), static_cast<size_t>(w) * 4);
    }
    std::string z;
    z.push_back(0x78);
    z.push_back(0x01);
    size_t pos = 0;
    do {
        const size_t len = std::min<size_t>(65535, raw.size() - pos);
        const bool last = pos + len >= raw.size();
        z.push_back(last ? 1 : 0);
        z.push_back(static_cast<char>(len & 0xff));
        z.push_back(static_cast<char>((len >> 8) & 0xff));
        z.push_back(static_cast<char>(~len & 0xff));
        z.push_back(static_cast<char>((~len >> 8) & 0xff));
        z.append(raw, pos, len);
        pos += len;
    } while (pos < raw.size());
    uint32_t a = 1, b = 0;
    for (unsigned char c : raw) {
        a = (a + c) % 65521;
        b = (b + a) % 65521;
    }
    PutU32(z, (b << 16) | a);
    std::string png("\x89PNG\r\n\x1a\n", 8);
    std::string ihdr;
    PutU32(ihdr, static_cast<uint32_t>(w));
    PutU32(ihdr, static_cast<uint32_t>(h));
    ihdr += std::string("\x08\x06\x00\x00\x00", 5);
    PutChunk(png, "IHDR", ihdr);
    PutChunk(png, "IDAT", z);
    PutChunk(png, "IEND", "");
    return png;
}

namespace {

uint32_t GetU32(const std::string& s, size_t at) {
    return (static_cast<uint32_t>(static_cast<uint8_t>(s[at])) << 24) | (static_cast<uint32_t>(static_cast<uint8_t>(s[at + 1])) << 16) |
           (static_cast<uint32_t>(static_cast<uint8_t>(s[at + 2])) << 8) | static_cast<uint32_t>(static_cast<uint8_t>(s[at + 3]));
}

}  // namespace

bool DecodeStoredPng(const std::string& png, std::vector<uint8_t>* rgba, int* width, int* height) {
    if (png.size() < 8 || png.compare(0, 8, std::string("\x89PNG\r\n\x1a\n", 8)) != 0) return false;
    uint32_t w = 0, h = 0;
    std::string z;
    for (size_t at = 8; at + 12 <= png.size();) {
        const uint32_t len = GetU32(png, at);
        if (at + 12 + len > png.size()) return false;
        const std::string type = png.substr(at + 4, 4);
        if (type == "IHDR") {
            if (len < 13) return false;
            w = GetU32(png, at + 8);
            h = GetU32(png, at + 12);
            // 8-bit RGBA, no interlace: what EncodeStoredPng writes.
            if (png[at + 16] != 8 || png[at + 17] != 6 || png[at + 20] != 0) return false;
        } else if (type == "IDAT") {
            z.append(png, at + 8, len);
        }
        at += 12 + len;
    }
    if (w == 0 || h == 0 || w > 16384 || h > 16384 || z.size() < 2) return false;
    // zlib header, then stored blocks only.
    std::string raw;
    size_t pos = 2;
    for (bool last = false; !last;) {
        if (pos + 5 > z.size()) return false;
        const uint8_t head = static_cast<uint8_t>(z[pos]);
        if ((head & 0x06) != 0) return false;  // compressed: not ours
        last = (head & 1) != 0;
        const size_t len = static_cast<uint8_t>(z[pos + 1]) | (static_cast<size_t>(static_cast<uint8_t>(z[pos + 2])) << 8);
        pos += 5;
        if (pos + len > z.size()) return false;
        raw.append(z, pos, len);
        pos += len;
    }
    const size_t row = static_cast<size_t>(w) * 4;
    if (raw.size() < static_cast<size_t>(h) * (row + 1)) return false;
    rgba->resize(static_cast<size_t>(h) * row);
    for (uint32_t y = 0; y < h; ++y) {
        if (raw[y * (row + 1)] != 0) return false;  // filter none, as written
        std::copy_n(raw.data() + y * (row + 1) + 1, row, reinterpret_cast<char*>(rgba->data() + y * row));
    }
    *width = static_cast<int>(w);
    *height = static_cast<int>(h);
    return true;
}

}  // namespace magerie
