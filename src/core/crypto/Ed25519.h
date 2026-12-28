#pragma once

#include <cstddef>
#include <cstdint>

namespace magerie {

// Ed25519 signature verification over the vendored TweetNaCl reference.
// Verify-only: key generation + signing happen offline (Node), never in-app.
// Used by the addon registry signing gate (#364).
class Ed25519 {
public:
    // True iff `sig64` (64 bytes) is a valid Ed25519 signature of the `msgLen`
    // bytes at `msg` under the public key `pubkey32` (32 bytes). Constant-set
    // sizes: any other signature/key length is a caller error (validate first).
    static bool Verify(const uint8_t* msg, size_t msgLen, const uint8_t* sig64, const uint8_t* pubkey32);
};

} // namespace magerie
