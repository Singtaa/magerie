// toEqual / toHaveBeenCalledWith / toMatchObject compare structurally.
//
// They used JSON.stringify, so any two Sets were equal (both "{}"), any two
// Maps too, NaN equalled null, and toMatchObject({}-like container) matched
// anything. Four Set assertions in the suite could never fail
// (HEALTH_REPORT 2026-09-30 H3). These pin the semantics in
// framework/deepEqual.ts, each case both ways, so a regression to the JSON
// comparison goes red here first.

import { describe, test, expect } from "./framework"
import { createSpy } from "./framework/test"
import { deepEqual, findDifference } from "./framework/deepEqual"

function throwsOn(fn: () => void): boolean {
    try { fn(); return false } catch { return true }
}

describe("framework equality: structural toEqual", () => {
    test("Sets compare by membership, not as {}", () => {
        expect(new Set(["a", "b"])).toEqual(new Set(["b", "a"]))
        expect(new Set(["a"])).not.toEqual(new Set(["b"]))
        expect(throwsOn(() => expect(new Set(["a"])).toEqual(new Set(["b"])))).toBe(true)
        expect(new Set([{ x: 1 }])).toEqual(new Set([{ x: 1 }]))
    })

    test("Maps compare by entries", () => {
        expect(new Map([["k", 1]])).toEqual(new Map([["k", 1]]))
        expect(new Map([["k", 1]])).not.toEqual(new Map([["k", 2]]))
        expect(new Map([["k", 1]])).not.toEqual(new Map([["j", 1]]))
    })

    test("NaN equals NaN and not null; 0 equals -0", () => {
        expect({ v: NaN }).toEqual({ v: NaN })
        expect<unknown>({ v: NaN }).not.toEqual({ v: null })
        expect([0]).toEqual([-0])
    })

    test("key order is irrelevant; an undefined-valued key equals an absent one", () => {
        expect({ a: 1, b: 2 }).toEqual({ b: 2, a: 1 })
        expect<unknown>({ a: 1, b: undefined }).toEqual({ a: 1 })
        expect<unknown>({ a: 1 }).not.toEqual({ a: 1, b: 2 })
    })

    test("arrays by index and length; typed arrays by kind and elements", () => {
        expect([1, 2]).not.toEqual([2, 1])
        expect([1]).not.toEqual([1, 1])
        expect(new Uint8Array([1, 2])).toEqual(new Uint8Array([1, 2]))
        expect(new Uint8Array([1, 2])).not.toEqual(new Uint8Array([1, 3]))
        expect(deepEqual(new Uint8Array([1]), new Float32Array([1]))).toBe(false)
    })

    test("the failure names the first differing path", () => {
        expect(findDifference({ a: { b: [1, 2] } }, { a: { b: [1, 3] } })).toBe("a.b[1]: 2 !== 3")
        let message = ""
        try { expect({ s: new Set([1]) }).toEqual({ s: new Set([2]) }) } catch (e) { message = String(e) }
        expect(message.includes("Set {1}")).toBe(true)
        expect(message.includes("first difference at s")).toBe(true)
    })

    test("toHaveBeenCalledWith compares arguments structurally", () => {
        const spy = createSpy()
        spy(new Set(["a"]))
        expect(spy).toHaveBeenCalledWith(new Set(["a"]))
        expect(spy).not.toHaveBeenCalledWith(new Set(["b"]))
    })

    test("toMatchObject does not wave through a Set or Map", () => {
        expect({ s: new Set([1]) }).toMatchObject({ s: new Set([1]) })
        expect({ s: new Set([1]) }).not.toMatchObject({ s: new Set([2]) })
        expect({ n: NaN }).not.toMatchObject({ n: null })
    })
})
