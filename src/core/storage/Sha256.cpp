#include "storage/Sha256.h"
#include <cstring>
#include <algorithm>

namespace magerie {

static constexpr uint32_t K[64] = {
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
};

static inline uint32_t rotr(uint32_t x, int n) { return (x >> n) | (x << (32 - n)); }

Sha256::Sha256() {
    _state[0] = 0x6a09e667; _state[1] = 0xbb67ae85;
    _state[2] = 0x3c6ef372; _state[3] = 0xa54ff53a;
    _state[4] = 0x510e527f; _state[5] = 0x9b05688c;
    _state[6] = 0x1f83d9ab; _state[7] = 0x5be0cd19;
    _bitLen = 0;
    _bufferLen = 0;
    _finalized = false;
    std::memset(_digest, 0, sizeof(_digest));
}

void Sha256::Transform(const uint8_t* chunk) {
    uint32_t w[64];
    for (int i = 0; i < 16; i++) {
        w[i] = (static_cast<uint32_t>(chunk[i * 4]) << 24) |
               (static_cast<uint32_t>(chunk[i * 4 + 1]) << 16) |
               (static_cast<uint32_t>(chunk[i * 4 + 2]) << 8)  |
                static_cast<uint32_t>(chunk[i * 4 + 3]);
    }
    for (int i = 16; i < 64; i++) {
        uint32_t s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >> 3);
        uint32_t s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >> 10);
        w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }

    uint32_t a = _state[0], b = _state[1], c = _state[2], d = _state[3];
    uint32_t e = _state[4], f = _state[5], g = _state[6], h = _state[7];

    for (int i = 0; i < 64; i++) {
        uint32_t S1    = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        uint32_t ch    = (e & f) ^ (~e & g);
        uint32_t temp1 = h + S1 + ch + K[i] + w[i];
        uint32_t S0    = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        uint32_t mj    = (a & b) ^ (a & c) ^ (b & c);
        uint32_t temp2 = S0 + mj;

        h = g; g = f; f = e;
        e = d + temp1;
        d = c; c = b; b = a;
        a = temp1 + temp2;
    }

    _state[0] += a; _state[1] += b; _state[2] += c; _state[3] += d;
    _state[4] += e; _state[5] += f; _state[6] += g; _state[7] += h;
}

void Sha256::Update(const void* data, size_t length) {
    const uint8_t* bytes = static_cast<const uint8_t*>(data);
    _bitLen += static_cast<uint64_t>(length) * 8;
    while (length > 0) {
        size_t take = std::min<size_t>(64 - _bufferLen, length);
        std::memcpy(_buffer + _bufferLen, bytes, take);
        _bufferLen += take;
        bytes      += take;
        length     -= take;
        if (_bufferLen == 64) {
            Transform(_buffer);
            _bufferLen = 0;
        }
    }
}

void Sha256::Finalize() {
    if (_finalized) return;
    uint64_t totalBits = _bitLen;

    _buffer[_bufferLen++] = 0x80;
    if (_bufferLen > 56) {
        while (_bufferLen < 64) _buffer[_bufferLen++] = 0;
        Transform(_buffer);
        _bufferLen = 0;
    }
    while (_bufferLen < 56) _buffer[_bufferLen++] = 0;

    for (int i = 7; i >= 0; i--) {
        _buffer[_bufferLen++] = static_cast<uint8_t>((totalBits >> (i * 8)) & 0xff);
    }
    Transform(_buffer);

    for (int i = 0; i < 8; i++) {
        _digest[i * 4]     = static_cast<uint8_t>((_state[i] >> 24) & 0xff);
        _digest[i * 4 + 1] = static_cast<uint8_t>((_state[i] >> 16) & 0xff);
        _digest[i * 4 + 2] = static_cast<uint8_t>((_state[i] >>  8) & 0xff);
        _digest[i * 4 + 3] = static_cast<uint8_t>( _state[i]        & 0xff);
    }
    _finalized = true;
}

std::string Sha256::HexDigest() const {
    static const char* hex = "0123456789abcdef";
    std::string result;
    result.reserve(64);
    for (int i = 0; i < 32; i++) {
        result.push_back(hex[_digest[i] >> 4]);
        result.push_back(hex[_digest[i] & 0xf]);
    }
    return result;
}

std::string Sha256::Compute(const void* data, size_t length) {
    Sha256 s;
    s.Update(data, length);
    s.Finalize();
    return s.HexDigest();
}

} // namespace magerie
