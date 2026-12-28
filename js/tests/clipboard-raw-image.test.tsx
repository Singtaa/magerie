// The raw image a paste takes from another app's clipboard (#520): an
// animated GIF, APNG or WebP keeps its frames only byte for byte, so the
// Windows reader takes one of these before the bitmap that flattens it. The
// pick is pure (src/core/clipboard/RawImage.h), so it runs on both platforms.

import { describe, test, expect } from "./framework"

const pick = (candidates: ArrayBuffer[]) => magerie._clipboardRawImageForTests(candidates)

const bytes = (...parts: (string | number[])[]): ArrayBuffer => {
    const out: number[] = []
    for (const part of parts) {
        if (typeof part === "string") for (const ch of part) out.push(ch.charCodeAt(0))
        else out.push(...part)
    }
    return new Uint8Array(out).buffer
}

const GIF = bytes("GIF89a", [1, 0, 1, 0, 0x80, 0, 0])
const GIF87 = bytes("GIF87a", [1, 0, 1, 0, 0, 0, 0])
const PNG = bytes([0x89], "PNG", [0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13], "IHDR")
const WEBP = bytes("RIFF", [26, 0, 0, 0], "WEBPVP8L")
const JPEG = bytes([0xff, 0xd8, 0xff, 0xe0, 0, 16], "JFIF")
const BMP = bytes("BM", [0x36, 0, 0, 0, 0, 0, 0, 0])

describe("clipboard raw image: what a Windows paste takes before the bitmap (#520)", () => {
    test("a GIF before a PNG before a WebP, whatever order the clipboard lists them in", () => {
        expect(pick([PNG, WEBP, GIF])).toBe(2)
        expect(pick([WEBP, PNG])).toBe(1)
        expect(pick([WEBP])).toBe(0)
        expect(pick([GIF87, PNG])).toBe(0)
    })

    test("judged by the bytes: a JPEG or a bitmap under an image format's name is not taken", () => {
        expect(pick([JPEG, BMP])).toBe(-1)
        expect(pick([JPEG, WEBP])).toBe(1)
    })

    test("a cut-off signature is no image", () => {
        expect(pick([bytes([0x89], "PNG"), bytes("GIF8"), bytes("RIFF", [26, 0, 0, 0], "WEB")])).toBe(-1)
    })

    test("of two of a kind, the first; nothing to pick, -1", () => {
        expect(pick([PNG, bytes([0x89], "PNG", [0x0d, 0x0a, 0x1a, 0x0a])])).toBe(0)
        expect(pick([])).toBe(-1)
        expect(pick([null as unknown as ArrayBuffer, PNG])).toBe(1)
    })
})
