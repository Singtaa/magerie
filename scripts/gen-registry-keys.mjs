#!/usr/bin/env node
// Generate an Ed25519 signing key pair for the addon registry (#364).
//
// The PRIVATE key signs registry.json (scripts/sign-registry.mjs). The PUBLIC
// key is compiled into the app (js/src/addons/trustedKeys.ts) so the client
// trusts only registries Magerie signed. This key is SEPARATE from the Sparkle
// app-update key on purpose: different blast radius, different custody.
//
// Usage:
//   node scripts/gen-registry-keys.mjs [--out registry-signing-key.pem] [--key-id magerie-2026]
//
// Then:
//   1. Move the .pem OFFLINE (1Password / HSM). Do NOT commit it.
//   2. Paste the printed public-key line into TRUSTED_REGISTRY_KEYS.
//   3. Sign with: REGISTRY_SIGNING_KEY_FILE=... scripts/publish-models.sh

import { generateKeyPairSync } from "node:crypto"
import { writeFileSync } from "node:fs"

function parseArgs(argv) {
    const a = { out: "registry-signing-key.pem", keyId: "magerie-2026" }
    for (let i = 2; i < argv.length; i++) {
        const next = argv[i + 1]
        switch (argv[i]) {
            case "--out": a.out = next; i++; break
            case "--key-id": a.keyId = next; i++; break
            case "-h": case "--help":
                console.log("Usage: gen-registry-keys.mjs [--out key.pem] [--key-id id]")
                process.exit(0)
                break
            default: throw new Error(`unknown arg: ${argv[i]}`)
        }
    }
    return a
}

function main() {
    const opts = parseArgs(process.argv)
    const { publicKey, privateKey } = generateKeyPairSync("ed25519")
    // SPKI DER for Ed25519 is a fixed 12-byte prefix + the raw 32-byte key.
    const pubDer = publicKey.export({ format: "der", type: "spki" })
    const pubB64 = Buffer.from(pubDer.subarray(pubDer.length - 32)).toString("base64")
    const pem = privateKey.export({ format: "pem", type: "pkcs8" })

    writeFileSync(opts.out, pem, { mode: 0o600 })
    console.log(`Wrote PRIVATE key (PKCS8 PEM) -> ${opts.out}`)
    console.log("  KEEP OFFLINE (1Password / HSM). Do NOT commit. Do NOT reuse the Sparkle app key.")
    console.log("")
    console.log("Paste into js/src/addons/trustedKeys.ts -> TRUSTED_REGISTRY_KEYS:")
    console.log("")
    console.log(`    "${opts.keyId}": "${pubB64}",`)
    console.log("")
}

main()
