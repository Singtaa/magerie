// magerie.crypto.verifyEd25519 — native Ed25519 verification (TweetNaCl), the
// trust gate for the addon registry (#364).
//
// Correctness is pinned against RFC 8032 §7.1 test vectors (the canonical
// Ed25519 reference vectors). Vector 2's message is the single byte 0x72 = "r",
// so it doubles as a real string-message round-trip through the binding.

import { describeIf, test, expect } from "./framework"

declare const magerie:
    | { crypto?: { verifyEd25519?: (m: string | ArrayBuffer | Uint8Array, sig: string, pub: string) => boolean } }
    | undefined

const HAS = typeof magerie !== "undefined" && typeof magerie.crypto?.verifyEd25519 === "function"
const verify = (m: string | ArrayBuffer | Uint8Array, sig: string, pub: string) => magerie!.crypto!.verifyEd25519!(m, sig, pub)

function hexBytes(h: string): Uint8Array {
    const a = new Uint8Array(h.length / 2)
    for (let i = 0; i < a.length; i++) a[i] = parseInt(h.substr(i * 2, 2), 16)
    return a
}
function b64(bytes: Uint8Array): string {
    const T = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
    let out = ""
    for (let i = 0; i < bytes.length; i += 3) {
        const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0)
        out += T[(n >> 18) & 63] + T[(n >> 12) & 63]
        out += i + 1 < bytes.length ? T[(n >> 6) & 63] : "="
        out += i + 2 < bytes.length ? T[n & 63] : "="
    }
    return out
}
const hexB64 = (h: string) => b64(hexBytes(h))

// RFC 8032 §7.1 — TEST 1 (empty message) + TEST 2 (1-byte message 0x72).
const PUB1 = hexB64("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a")
const SIG1 = hexB64("e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e06522490155" +
    "5fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b")
const PUB2 = hexB64("3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c")
const SIG2 = hexB64("92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da" +
    "085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00")

describeIf(HAS, "magerie.crypto.verifyEd25519 (RFC 8032 vectors)", () => {
    test("accepts RFC 8032 vector 1 (empty message)", () => {
        expect(verify("", SIG1, PUB1)).toBe(true)
    })

    test("accepts RFC 8032 vector 2 (message 0x72 = 'r') as a string", () => {
        expect(verify("r", SIG2, PUB2)).toBe(true)
    })

    test("accepts vector 2 message passed as a Uint8Array", () => {
        expect(verify(hexBytes("72"), SIG2, PUB2)).toBe(true)
    })

    test("rejects a tampered message", () => {
        expect(verify("s", SIG2, PUB2)).toBe(false)
    })

    test("rejects a wrong public key", () => {
        expect(verify("r", SIG2, PUB1)).toBe(false)
    })

    test("rejects a tampered signature", () => {
        const sig = hexBytes("92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da" +
            "085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c01") // last byte 00 -> 01
        expect(verify("r", b64(sig), PUB2)).toBe(false)
    })

    test("rejects malformed base64 lengths (not 64 sig / 32 key)", () => {
        expect(verify("r", "AAAA", PUB2)).toBe(false)
        expect(verify("r", SIG2, "AAAA")).toBe(false)
    })
})
