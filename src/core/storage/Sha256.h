#pragma once

#include <cstdint>
#include <cstddef>
#include <string>
#include <vector>

namespace magerie {

// Minimal SHA-256 implementation used for content-addressed blob storage.
class Sha256 {
public:
    Sha256();

    void Update(const void* data, size_t length);
    void Finalize();
    std::string HexDigest() const;

    static std::string Compute(const void* data, size_t length);
    static std::string Compute(const std::vector<uint8_t>& data) {
        return Compute(data.data(), data.size());
    }

private:
    void Transform(const uint8_t* chunk);

    uint32_t _state[8];
    uint8_t  _buffer[64];
    uint64_t _bitLen;
    size_t   _bufferLen;
    uint8_t  _digest[32];
    bool     _finalized;
};

} // namespace magerie
