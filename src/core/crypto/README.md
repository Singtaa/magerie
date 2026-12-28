# src/core/crypto/

Minimal, self-contained crypto vendored for the **addon registry signing gate**
(#364). Magerie verifies that the on-device-model registry was signed by Magerie
before trusting any addon listed in it (authenticity, not just SHA-256
integrity-vs-the-same-channel).

## Vendored: TweetNaCl

`tweetnacl.c` / `tweetnacl.h` are the canonical public-domain TweetNaCl reference
(Bernstein, van Gent, Lange, Schwabe, et al.). Kept **pristine** (do not edit) so
the bytes stay auditable against the upstream hash.

- Source: <https://tweetnacl.cr.yp.to/20140427/tweetnacl.c> (+ `.h`)
- `tweetnacl.c` SHA-256: `02e65bc3013ff2168983365e55906bc783c4c7e0a60d8100f17bb303a17175c4`
- `tweetnacl.h` SHA-256: `43f29ad721d9927b747b0100ab4160c119e7bb180c7c98a66e4bf79d31244287`
- License: public domain.

We use **only Ed25519 signature verification** (`crypto_sign_open`, which also
pulls in TweetNaCl's SHA-512). TweetNaCl declares `extern randombytes`, but it is
referenced only by the key-generation paths (`crypto_*_keypair`), never by
verification. `Ed25519.cpp` provides an `abort()` stub for that symbol so a
verify-only build links without a CSPRNG and fails loudly if keygen is ever
called natively (keygen + signing happen offline in Node, not in the app).

## Wrapper: Ed25519

`Ed25519.{h,cpp}` exposes one function:

```cpp
bool Ed25519::Verify(const uint8_t* msg, size_t msgLen,
                     const uint8_t* sig64, const uint8_t* pubkey32);
```

Detached verification: it reconstructs `sig || msg` and calls `crypto_sign_open`.
Bound to JS as `magerie.crypto.verifyEd25519(message, signatureBase64,
publicKeyBase64)` in `../scripting/bindings/CryptoBindings.cpp`.
