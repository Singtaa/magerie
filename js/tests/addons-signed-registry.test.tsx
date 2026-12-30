// Addons — signed-registry trust gate (#364): verifyAndParseSignedRegistry.
//
// The fixture below was produced offline with Node's Ed25519
// (scripts/sign-registry.mjs uses the same primitive), so the "native crypto"
// block proves the Node signer interoperates with the native TweetNaCl verifier.
// The "logic" block stubs the verifier to exercise expiry / rollback / origin /
// schema / key-selection independently of the crypto.

import { describe, describeIf, test, expect } from "./framework"
import { verifyAndParseSignedRegistry } from "../src/addons"
import type { Ed25519Verifier } from "../src/addons"

declare const magerie:
    | { crypto?: { verifyEd25519?: (m: string | ArrayBuffer | Uint8Array, sig: string, pub: string) => boolean } }
    | undefined

const NATIVE = typeof magerie !== "undefined" && typeof magerie.crypto?.verifyEd25519 === "function"

const KEY_ID = "magerie-test"
const PUB_B64 = "lOrspHHlvEu9iH5OnOST+Sjv82qmML40uWQYumZ/UXw="
const SIG_B64 = "kE3ETslwKOiWGyWKtKNUEyMqIh1X6TDumrbj8n1bb76iXOJvrP5jVqJvQ5DCs6ABS40g3XcFdmTvyQtWMgo5Cg=="
const SIGNED = `{"indexVersion":5,"publishedAt":"2026-06-23T00:00:00Z","expires":"2030-01-01T00:00:00Z","addons":[{"id":"esrgan-upscale","name":"Upscale","kind":"model","op":"upscale","version":"1.0.0","license":"BSD-3-Clause","builds":[{"platform":"mac","runtime":"coreml","totalBytes":10,"files":[{"path":"m.mlpackage","url":"https://dl.magerie.com/models/esrgan-upscale/1.0.0/m.mlpackage","sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","bytes":10}]}]}]}`

const TRUSTED = { [KEY_ID]: PUB_B64 }
const PREFIX = "https://dl.magerie.com/"
const BEFORE_EXPIRY = Date.parse("2027-01-01T00:00:00Z")
const AFTER_EXPIRY = Date.parse("2031-01-01T00:00:00Z")

function outer(over: Record<string, unknown> = {}): string {
    return JSON.stringify({ schema: 2, keyId: KEY_ID, signature: SIG_B64, signed: SIGNED, ...over })
}
const okVerify: Ed25519Verifier = () => true
const noVerify: Ed25519Verifier = () => false

describe("verifyAndParseSignedRegistry (logic)", () => {
    test("accepts a well-formed signed registry (stub verify)", () => {
        const r = verifyAndParseSignedRegistry(outer(), { trustedKeys: TRUSTED, verify: okVerify, now: BEFORE_EXPIRY, trustedUrlPrefix: PREFIX })
        expect(r.ok).toBe(true)
        if (r.ok) {
            expect(r.manifest.addons[0].id).toBe("esrgan-upscale")
            expect(r.manifest.indexVersion).toBe(5)
            expect(r.manifest.keyId).toBe(KEY_ID)
        }
    })

    test("rejects when the signature does not verify", () => {
        const r = verifyAndParseSignedRegistry(outer(), { trustedKeys: TRUSTED, verify: noVerify, now: BEFORE_EXPIRY })
        expect(r.ok).toBe(false)
        if (!r.ok) expect(r.error).toContain("signature invalid")
    })

    test("rejects an unsigned schema-1 registry", () => {
        const r = verifyAndParseSignedRegistry(JSON.stringify({ schema: 1, addons: [] }), { trustedKeys: TRUSTED, verify: okVerify })
        expect(r.ok).toBe(false)
        if (!r.ok) expect(r.error).toContain("not signed")
    })

    test("rejects when the signing key is not trusted (empty key set)", () => {
        // The real gate-first case: the app ships with TRUSTED_REGISTRY_KEYS empty,
        // a registry arrives naming some keyId -> rejected as an unknown key.
        const withId = verifyAndParseSignedRegistry(outer(), { trustedKeys: {}, verify: okVerify })
        expect(withId.ok).toBe(false)
        if (!withId.ok) expect(withId.error).toContain("unknown signing key")
        // A registry with no keyId at all + empty key set hits the other branch.
        const noId = verifyAndParseSignedRegistry(outer({ keyId: undefined }), { trustedKeys: {}, verify: okVerify })
        expect(noId.ok).toBe(false)
        if (!noId.ok) expect(noId.error).toContain("no trusted signing keys")
    })

    test("rejects an unknown keyId", () => {
        const r = verifyAndParseSignedRegistry(outer({ keyId: "ghost" }), { trustedKeys: TRUSTED, verify: okVerify })
        expect(r.ok).toBe(false)
        if (!r.ok) expect(r.error).toContain("unknown signing key")
    })

    test("rejects an expired registry", () => {
        const r = verifyAndParseSignedRegistry(outer(), { trustedKeys: TRUSTED, verify: okVerify, now: AFTER_EXPIRY })
        expect(r.ok).toBe(false)
        if (!r.ok) expect(r.error).toContain("expired")
    })

    test("rejects a rolled-back indexVersion", () => {
        const r = verifyAndParseSignedRegistry(outer(), { trustedKeys: TRUSTED, verify: okVerify, now: BEFORE_EXPIRY, minIndexVersion: 6 })
        expect(r.ok).toBe(false)
        if (!r.ok) expect(r.error).toContain("rolled back")
    })

    test("drops an addon whose file url is off the trusted origin", () => {
        // Per-addon degrade (#365): the signature still authenticates the doc, but
        // an off-origin file is treated like any malformed descriptor — that addon
        // is skipped (never reaches install), siblings survive. Here the lone addon
        // is off-origin, so the verified registry parses with zero addons.
        const r = verifyAndParseSignedRegistry(outer(), { trustedKeys: TRUSTED, verify: okVerify, now: BEFORE_EXPIRY, trustedUrlPrefix: "https://evil.example/" })
        expect(r.ok).toBe(true)
        if (r.ok) expect(r.manifest.addons).toHaveLength(0)
    })

    test("a feature this version does not know is skipped, and the addons around it stay", () => {
        const list = JSON.parse(SIGNED)
        const model = list.addons[0]
        const speech = (feature: string) => ({ ...model, id: `speech-${feature}`, kind: "feature", feature, op: undefined, platforms: ["windows"] })
        // "speech": what 0.1.37 knows. A later app's feature is to this one what "voice-notes" is to 0.1.37.
        const signed = JSON.stringify({ ...list, addons: [speech("from-a-later-app"), model, speech("speech"), speech("voice-notes"), { ...model, id: "last" }] })
        const r = verifyAndParseSignedRegistry(outer({ signed }), { trustedKeys: TRUSTED, verify: okVerify, now: BEFORE_EXPIRY, trustedUrlPrefix: PREFIX })
        expect(r.ok).toBe(true)
        if (r.ok) expect(r.manifest.addons.map(d => d.id)).toEqual(["esrgan-upscale", "speech-voice-notes", "last"])
    })

    test("rejects a missing signature or signed payload", () => {
        const noSig = JSON.stringify({ schema: 2, keyId: KEY_ID, signed: SIGNED })
        const noPayload = JSON.stringify({ schema: 2, keyId: KEY_ID, signature: SIG_B64 })
        expect(verifyAndParseSignedRegistry(noSig, { trustedKeys: TRUSTED, verify: okVerify }).ok).toBe(false)
        expect(verifyAndParseSignedRegistry(noPayload, { trustedKeys: TRUSTED, verify: okVerify }).ok).toBe(false)
    })
})

describeIf(NATIVE, "verifyAndParseSignedRegistry (native crypto)", () => {
    const verify: Ed25519Verifier = (m, s, p) => magerie!.crypto!.verifyEd25519!(m, s, p)

    test("accepts the genuine Node-signed fixture via native verify", () => {
        const r = verifyAndParseSignedRegistry(outer(), { trustedKeys: TRUSTED, verify, now: BEFORE_EXPIRY, trustedUrlPrefix: PREFIX })
        expect(r.ok).toBe(true)
        if (r.ok) expect(r.manifest.addons[0].id).toBe("esrgan-upscale")
    })

    test("native verify rejects a tampered payload", () => {
        const tampered = SIGNED.replace("esrgan-upscale", "evil-upscale")
        const r = verifyAndParseSignedRegistry(outer({ signed: tampered }), { trustedKeys: TRUSTED, verify, now: BEFORE_EXPIRY })
        expect(r.ok).toBe(false)
        if (!r.ok) expect(r.error).toContain("signature invalid")
    })

    test("native verify rejects a tampered signature", () => {
        const badSig = SIG_B64.slice(0, -4) + (SIG_B64.endsWith("AAA=") ? "BBB=" : "AAA=")
        const r = verifyAndParseSignedRegistry(outer({ signature: badSig }), { trustedKeys: TRUSTED, verify, now: BEFORE_EXPIRY })
        expect(r.ok).toBe(false)
    })
})
