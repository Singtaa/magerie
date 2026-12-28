// Native magerie.crypto.sha256 binding tests.
//
// Pinned BEFORE swapping the pure-JS implementation in nodePackage/assets.ts.
// Once asset.ts is migrated, this stays as the canonical contract test for
// the binding.

import { describe, test, expect } from "./framework"

function stringToBuffer(s: string): ArrayBuffer {
    const bytes = new Uint8Array(s.length)
    for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i)
    return bytes.buffer
}

describe("magerie.crypto.sha256", () => {
    test("empty input → known digest", () => {
        const hash = magerie.crypto.sha256(new ArrayBuffer(0))
        expect(hash).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
    })

    test("'abc' → known digest", () => {
        const hash = magerie.crypto.sha256(stringToBuffer("abc"))
        expect(hash).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
    })

    test("FIPS 180-2 multi-block vector", () => {
        const input = "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"
        const hash = magerie.crypto.sha256(stringToBuffer(input))
        expect(hash).toBe("248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1")
    })

    test("'The quick brown fox jumps over the lazy dog' → known digest", () => {
        const hash = magerie.crypto.sha256(stringToBuffer("The quick brown fox jumps over the lazy dog"))
        expect(hash).toBe("d7a8fbb307d7809469ca9abcb0082e4f8d5651e46d3cdb762d02d0bf37c9e592")
    })

    test("100×'a' (crosses 64-byte boundary)", () => {
        const hash = magerie.crypto.sha256(stringToBuffer("a".repeat(100)))
        expect(hash).toBe("2816597888e4a0d3a36b82b83316ab32680eb8f00f8cd3b904d681246d285a0e")
    })

    test("1MB of zeros (sustained throughput)", () => {
        const bytes = new Uint8Array(1024 * 1024)
        const hash = magerie.crypto.sha256(bytes.buffer)
        expect(hash).toBe("30e14955ebf1352266dc2ff8067e68104607e750abb9d3b36582b8af909fcb58")
    })

    test("accepts Uint8Array directly", () => {
        const bytes = new Uint8Array([97, 98, 99]) // "abc"
        const hash = magerie.crypto.sha256(bytes)
        expect(hash).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
    })

    test("Uint8Array view honors byteOffset/byteLength", () => {
        // Larger buffer with "abc" at offset 3.
        const buf = new Uint8Array([0, 0, 0, 97, 98, 99, 99, 99]).buffer
        const view = new Uint8Array(buf, 3, 3)
        const hash = magerie.crypto.sha256(view)
        expect(hash).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
    })

    test("different inputs → different hashes", () => {
        expect(magerie.crypto.sha256(stringToBuffer("hello")))
            .not.toBe(magerie.crypto.sha256(stringToBuffer("world")))
    })

    test("returns 64-char lowercase hex", () => {
        const hash = magerie.crypto.sha256(stringToBuffer("anything"))
        expect(hash.length).toBe(64)
        expect(hash).toBe(hash.toLowerCase())
        expect(/^[0-9a-f]{64}$/.test(hash)).toBe(true)
    })
})
