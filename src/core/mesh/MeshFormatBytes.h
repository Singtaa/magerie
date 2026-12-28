#pragma once
// The .mmesh file's numbers as bytes, little-endian on every machine: the
// Put functions append one, a Reader takes them back and stops at the end
// of what it was given (`ok` false from then on, every value 0). Internal to
// MeshFormat.cpp and MeshFormatCorners.

#include <cstdint>
#include <cstring>
#include <string>
#include <vector>

namespace magerie::mesh::format {

inline void PutU8(std::vector<uint8_t>& o, uint8_t v) { o.push_back(v); }
inline void PutU16(std::vector<uint8_t>& o, uint16_t v) {
    o.push_back(static_cast<uint8_t>(v));
    o.push_back(static_cast<uint8_t>(v >> 8));
}
inline void PutU32(std::vector<uint8_t>& o, uint32_t v) {
    for (int i = 0; i < 4; ++i) o.push_back(static_cast<uint8_t>(v >> (8 * i)));
}
inline void PutF32(std::vector<uint8_t>& o, float f) {
    uint32_t u;
    std::memcpy(&u, &f, 4);
    PutU32(o, u);
}

struct Reader {
    const uint8_t* p;
    size_t n;
    size_t at = 0;
    bool ok = true;
    bool Need(size_t k) {
        if (!ok || n - at < k) ok = false;
        return ok;
    }
    uint8_t U8() { return Need(1) ? p[at++] : 0; }
    uint16_t U16() {
        if (!Need(2)) return 0;
        const uint16_t v = static_cast<uint16_t>(p[at] | (p[at + 1] << 8));
        at += 2;
        return v;
    }
    uint32_t U32() {
        if (!Need(4)) return 0;
        uint32_t v = 0;
        for (int i = 0; i < 4; ++i) v |= static_cast<uint32_t>(p[at + i]) << (8 * i);
        at += 4;
        return v;
    }
    std::string Text(size_t len) {
        if (!Need(len)) return {};
        std::string s(reinterpret_cast<const char*>(p + at), len);
        at += len;
        return s;
    }
    float F32() {
        const uint32_t u = U32();
        float f;
        std::memcpy(&f, &u, 4);
        return f;
    }
};

}  // namespace magerie::mesh::format
