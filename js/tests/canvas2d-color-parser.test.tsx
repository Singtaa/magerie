// Tests for parseCanvasColor — CSS color string → RGBA floats.

import { describe, test, expect } from "./framework"
import { parseCanvasColor } from "../src/canvas2d"

describe("parseCanvasColor — hex forms", () => {
    test("3-digit hex (#f00) expands to opaque red", () => {
        const c = parseCanvasColor("#f00")
        expect(c).not.toBeNull()
        expect(c!.r).toBeCloseTo(1, 5)
        expect(c!.g).toBeCloseTo(0, 5)
        expect(c!.b).toBeCloseTo(0, 5)
        expect(c!.a).toBeCloseTo(1, 5)
    })

    test("4-digit hex (#f00a) carries alpha", () => {
        const c = parseCanvasColor("#f00a")
        expect(c!.r).toBeCloseTo(1, 5)
        expect(c!.a).toBeCloseTo(170 / 255, 5)
    })

    test("6-digit hex parses each byte", () => {
        const c = parseCanvasColor("#102030")
        expect(c!.r).toBeCloseTo(0x10 / 255, 5)
        expect(c!.g).toBeCloseTo(0x20 / 255, 5)
        expect(c!.b).toBeCloseTo(0x30 / 255, 5)
        expect(c!.a).toBe(1)
    })

    test("8-digit hex parses RGBA bytes", () => {
        const c = parseCanvasColor("#10203040")
        expect(c!.a).toBeCloseTo(0x40 / 255, 5)
    })

    test("invalid hex length returns null", () => {
        expect(parseCanvasColor("#12345")).toBeNull()
        expect(parseCanvasColor("#1234567")).toBeNull()
    })

    test("uppercase hex still parses", () => {
        const c = parseCanvasColor("#ABCDEF")
        expect(c).not.toBeNull()
        expect(c!.r).toBeCloseTo(0xAB / 255, 5)
    })
})

describe("parseCanvasColor — rgb / rgba forms", () => {
    test("rgb(r, g, b) integer form", () => {
        const c = parseCanvasColor("rgb(255, 128, 0)")
        expect(c!.r).toBe(1)
        expect(c!.g).toBeCloseTo(128 / 255, 5)
        expect(c!.b).toBe(0)
        expect(c!.a).toBe(1)
    })

    test("rgba(r, g, b, a) carries alpha", () => {
        const c = parseCanvasColor("rgba(255, 0, 0, 0.5)")
        expect(c!.r).toBe(1)
        expect(c!.a).toBeCloseTo(0.5, 5)
    })

    test("rgb(r% g% b%) percentage form", () => {
        const c = parseCanvasColor("rgb(50%, 100%, 0%)")
        expect(c!.r).toBeCloseTo(0.5, 5)
        expect(c!.g).toBeCloseTo(1, 5)
        expect(c!.b).toBe(0)
    })

    test("rgb(r g b / a) modern slash-separated alpha", () => {
        const c = parseCanvasColor("rgb(255 0 0 / 0.25)")
        expect(c!.r).toBe(1)
        expect(c!.a).toBeCloseTo(0.25, 5)
    })

    test("clamps out-of-range values", () => {
        const c = parseCanvasColor("rgb(300, -50, 128)")
        expect(c!.r).toBe(1)
        expect(c!.g).toBe(0)
        expect(c!.b).toBeCloseTo(128 / 255, 5)
    })
})

describe("parseCanvasColor — hsl / hsla forms", () => {
    test("hsl(0, 100%, 50%) is red", () => {
        const c = parseCanvasColor("hsl(0, 100%, 50%)")
        expect(c!.r).toBeCloseTo(1, 5)
        expect(c!.g).toBeCloseTo(0, 5)
        expect(c!.b).toBeCloseTo(0, 5)
    })

    test("hsl(120, 100%, 50%) is green", () => {
        const c = parseCanvasColor("hsl(120, 100%, 50%)")
        expect(c!.r).toBeCloseTo(0, 5)
        expect(c!.g).toBeCloseTo(1, 5)
        expect(c!.b).toBeCloseTo(0, 5)
    })

    test("hsl with rad unit", () => {
        const c = parseCanvasColor("hsl(0rad, 100%, 50%)")
        expect(c!.r).toBeCloseTo(1, 5)
    })

    test("hsl with turn unit", () => {
        const c = parseCanvasColor("hsl(0.333turn, 100%, 50%)")
        expect(c!.g).toBeCloseTo(1, 1)
    })

    test("hsla carries alpha", () => {
        const c = parseCanvasColor("hsla(0, 100%, 50%, 0.5)")
        expect(c!.a).toBeCloseTo(0.5, 5)
    })

    test("zero saturation → grayscale at lightness", () => {
        const c = parseCanvasColor("hsl(0, 0%, 25%)")
        expect(c!.r).toBeCloseTo(0.25, 5)
        expect(c!.g).toBeCloseTo(0.25, 5)
        expect(c!.b).toBeCloseTo(0.25, 5)
    })
})

describe("parseCanvasColor — named colors + transparent", () => {
    test("named 'red' is opaque red", () => {
        const c = parseCanvasColor("red")
        expect(c).toEqual({ r: 1, g: 0, b: 0, a: 1 })
    })

    test("'transparent' has alpha 0", () => {
        const c = parseCanvasColor("transparent")
        expect(c!.a).toBe(0)
    })

    test("'gray' and 'grey' alias", () => {
        expect(parseCanvasColor("gray")).toEqual(parseCanvasColor("grey"))
    })

    test("case-insensitive named lookup", () => {
        expect(parseCanvasColor("RED")).toEqual(parseCanvasColor("red"))
    })
})

describe("parseCanvasColor — invalid inputs return null", () => {
    test("empty string", () => { expect(parseCanvasColor("")).toBeNull() })
    test("garbage", () => { expect(parseCanvasColor("not-a-color")).toBeNull() })
    test("malformed rgb()", () => { expect(parseCanvasColor("rgb(1, 2)")).toBeNull() })
    test("malformed hsl()", () => { expect(parseCanvasColor("hsl(1, 2, 3, 4, 5)")).toBeNull() })
})
