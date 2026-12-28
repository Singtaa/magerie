// Addons — compiled-in trust anchor for the registry signing gate (#364).
//
// The addon registry is Ed25519-signed by Magerie; the client trusts only these
// public keys. Because the JS bundle is compiled into the binary, a key pasted
// here is as tamper-resistant as native code for the threat we defend against
// (a malicious/MITM'd remote registry serving hash-consistent but unauthorized
// bytes). The verification MATH runs in native (`magerie.crypto.verifyEd25519`),
// not here.
//
// Rotation: ship >= 2 keys so one can be retired without a flag day. Each
// registry names the `keyId` it was signed with; the verifier looks it up here.
//
// To populate: run `node scripts/gen-registry-keys.mjs`, keep the printed
// PRIVATE key offline (1Password / HSM, NOT in this repo, NOT the Sparkle app
// key), and paste the printed PUBLIC key (base64, 32 raw bytes) below.
//
// SECURITY: an EMPTY map means no registry can be trusted, so the app rejects
// every registry until a real key is configured. That is the intended
// gate-first default - do not "temporarily" disable the check; inject a custom
// verifier in tests instead (AddonsManagerOptions.verifyRegistry).

/** keyId -> base64-encoded 32-byte Ed25519 public key. */
export const TRUSTED_REGISTRY_KEYS: Record<string, string> = {
    "magerie-2026": "s8A/fJB2hzLKkjORVWmnlaVhEKqUPDeHr/up2d3i18M=",
}

/** Every `file.url` in a trusted registry must start with this. Origin is the
 *  only anchor for the file bytes (they are SHA-256-checked against the signed
 *  manifest, but the manifest only authorizes downloads from our host). */
export const TRUSTED_REGISTRY_URL_PREFIX = "https://dl.magerie.com/"

/** The registry `schema` number that carries a signature. Schema 1 (unsigned)
 *  is no longer accepted by the app; the generator emits schema 2 once signed. */
export const SIGNED_REGISTRY_SCHEMA = 2
