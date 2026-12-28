#!/usr/bin/env node
// Sign an unsigned registry.json into the schema-2 signed form (#364).
//
// gen-model-registry.mjs emits an unsigned schema-1 `{ schema, publishedAt,
// addons }`. This wraps its payload into the signed envelope the app trusts:
//
//   { "schema": 2, "keyId": "...", "signature": "<base64>", "signed": "<json>" }
//
// where `signed` is the EXACT JSON string `{ indexVersion, publishedAt, expires,
// addons }` that was signed. We sign + transmit that verbatim string (rather
// than re-serializing an object) so the QuickJS verifier checks the same bytes
// the Node signer produced - no JSON canonicalization to keep in lockstep.
//
// Usage:
//   node scripts/sign-registry.mjs --key registry-signing-key.pem \
//       [--in build/model-registry/registry.json] [--out <same as --in>] \
//       [--key-id magerie-2026] [--index-version <n>] [--expires-days 180]
//
// --key may also come from REGISTRY_SIGNING_KEY_FILE. index-version defaults to
// the current epoch seconds (monotonic across publishes -> rollback protection).

import { createPrivateKey, sign } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"

function parseArgs(argv) {
    const a = {
        in: "build/model-registry/registry.json",
        out: null,
        key: process.env.REGISTRY_SIGNING_KEY_FILE || null,
        keyId: "magerie-2026",
        indexVersion: null,
        expiresDays: 180,
    }
    for (let i = 2; i < argv.length; i++) {
        const next = argv[i + 1]
        switch (argv[i]) {
            case "--in": a.in = next; i++; break
            case "--out": a.out = next; i++; break
            case "--key": a.key = next; i++; break
            case "--key-id": a.keyId = next; i++; break
            case "--index-version": a.indexVersion = Number(next); i++; break
            case "--expires-days": a.expiresDays = Number(next); i++; break
            case "-h": case "--help":
                console.log("Usage: sign-registry.mjs --key key.pem [--in f] [--out f] [--key-id id] [--index-version n] [--expires-days d]")
                process.exit(0)
                break
            default: throw new Error(`unknown arg: ${argv[i]}`)
        }
    }
    a.out = a.out || a.in
    if (!a.key) throw new Error("--key <private-key.pem> required (or set REGISTRY_SIGNING_KEY_FILE)")
    return a
}

function main() {
    const opts = parseArgs(process.argv)
    const priv = createPrivateKey(readFileSync(opts.key))

    const raw = JSON.parse(readFileSync(opts.in, "utf8"))
    if (!Array.isArray(raw.addons)) throw new Error(`${opts.in}: missing addons array`)

    const indexVersion = opts.indexVersion != null && !Number.isNaN(opts.indexVersion)
        ? opts.indexVersion
        : Math.floor(Date.now() / 1000)
    const expires = new Date(Date.now() + opts.expiresDays * 86400 * 1000).toISOString()

    // The signed inner document. Key order here is the byte order that gets
    // signed; the app reads it back verbatim, so ordering is irrelevant to it.
    const inner = {
        indexVersion,
        publishedAt: raw.publishedAt || new Date().toISOString(),
        expires,
        addons: raw.addons,
    }
    const signed = JSON.stringify(inner)
    const signature = sign(null, Buffer.from(signed, "utf8"), priv).toString("base64")

    const outDoc = { schema: 2, keyId: opts.keyId, signature, signed }
    writeFileSync(opts.out, JSON.stringify(outDoc, null, 2) + "\n")

    console.log(`Signed registry -> ${opts.out}`)
    console.log(`  keyId=${opts.keyId}  indexVersion=${indexVersion}  expires=${expires}  addons=${raw.addons.length}`)
}

main()
