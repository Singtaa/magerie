// A byte read leaves no exception pending (#1093).
//
// Bindings that take bytes read an ArrayBuffer with JS_GetArrayBuffer and, when
// that fails, a typed array's view into its buffer. JS_GetArrayBuffer on a
// Uint8Array does not just fail: it throws "ArrayBuffer object expected", and
// the fallback then read the bytes and returned a good result with that
// exception still pending. Nothing took it, so the next unrelated call to look
// for an exception found it, and at a reload it was a root that kept the whole
// runtime (#1092's golden: the MCP thumbnail's base64Encode). Each case reads
// through a binding and then takes whatever is pending: there must be nothing.

import { describe, test, expect } from "./framework"

const pending = () => magerie._takePendingExceptionForTests()
const after = (what: string) => `pending after ${what}: ${pending() || "nothing"}`

describe("a byte read leaves no exception pending (#1093)", () => {
    test("sha256 of a Uint8Array reads its bytes and leaves nothing pending", () => {
        pending()
        expect(magerie.crypto.sha256(new Uint8Array([97, 98, 99])))
            .toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        expect(after("sha256")).toBe("pending after sha256: nothing")
    })

    test("base64Encode of a view into the middle of a buffer reads only the view", () => {
        pending()
        const buf = new Uint8Array([9, 1, 2, 3, 9]).buffer
        expect(magerie.crypto.base64Encode(new Uint8Array(buf, 1, 3))).toBe("AQID")
        expect(after("base64Encode")).toBe("pending after base64Encode: nothing")
    })

    test("an ArrayBuffer still reads, and a value with no bytes reads as none, both with nothing pending", () => {
        pending()
        expect(magerie.crypto.base64Encode(new Uint8Array([1, 2, 3]).buffer)).toBe("AQID")
        expect(after("an ArrayBuffer")).toBe("pending after an ArrayBuffer: nothing")
        magerie.crypto.sha256(42 as unknown as ArrayBuffer)
        expect(after("a number")).toBe("pending after a number: nothing")
    })
})
