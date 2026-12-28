#include "crypto/Ed25519.h"

#include <cstdlib>
#include <cstring>
#include <vector>

// TweetNaCl is C; give its declarations C linkage to match the symbols emitted
// by tweetnacl.c (compiled as C). The header has no extern "C" guard of its own.
extern "C" {
#include "crypto/tweetnacl.h"
}

// TweetNaCl references `randombytes` from its key-generation paths only
// (crypto_*_keypair); signature verification never calls it. This is a
// verify-only build (keygen + signing run offline in Node), so provide a stub
// that aborts loudly if those paths are ever exercised natively rather than
// pulling in / depending on a native CSPRNG.
extern "C" void randombytes(unsigned char*, unsigned long long) {
    std::abort();
}

namespace magerie {

bool Ed25519::Verify(const uint8_t* msg, size_t msgLen, const uint8_t* sig64, const uint8_t* pubkey32) {
    if (!sig64 || !pubkey32) return false;

    // crypto_sign_open verifies a signed message `sm = signature(64) || message`
    // and writes the recovered plaintext into an output buffer of the same size.
    const unsigned long long smlen = 64ull + static_cast<unsigned long long>(msgLen);
    std::vector<unsigned char> sm(static_cast<size_t>(smlen));
    std::memcpy(sm.data(), sig64, 64);
    if (msgLen > 0 && msg != nullptr) {
        std::memcpy(sm.data() + 64, msg, msgLen);
    }

    std::vector<unsigned char> recovered(static_cast<size_t>(smlen));
    unsigned long long recoveredLen = 0;
    const int rc = crypto_sign_open(recovered.data(), &recoveredLen, sm.data(), smlen, pubkey32);
    return rc == 0;
}

} // namespace magerie
