// Tests for the 2D affine transform helper.

import { describe, test, expect } from "./framework"
import {
    identity,
    multiply,
    translate,
    rotate,
    scale,
    transform,
    setTransform,
    transformPoint,
    invert,
    isAxisAligned,
    isIdentity,
} from "../src/canvas2d"

describe("affine transform — identity + basic ops", () => {
    test("identity matrix leaves points unchanged", () => {
        const m = identity()
        const p = transformPoint(m, 7, 13)
        expect(p.x).toBe(7)
        expect(p.y).toBe(13)
    })

    test("translate moves origin only", () => {
        const m = translate(identity(), 5, 10)
        const p = transformPoint(m, 0, 0)
        expect(p.x).toBe(5)
        expect(p.y).toBe(10)
    })

    test("scale stretches axes", () => {
        const m = scale(identity(), 2, 3)
        const p = transformPoint(m, 4, 5)
        expect(p.x).toBe(8)
        expect(p.y).toBe(15)
    })

    test("rotate(π/2) sends (1, 0) to (0, 1)", () => {
        const m = rotate(identity(), Math.PI / 2)
        const p = transformPoint(m, 1, 0)
        expect(p.x).toBeCloseTo(0, 9)
        expect(p.y).toBeCloseTo(1, 9)
    })
})

describe("affine transform — composition", () => {
    test("translate then scale matches scale-then-translate-by-scaled-amount", () => {
        // ctx semantics: translate(5, 5).scale(2, 2) → point (1, 1) lands at (5+2, 5+2) = (7, 7).
        let m = translate(identity(), 5, 5)
        m = scale(m, 2, 2)
        const p = transformPoint(m, 1, 1)
        expect(p.x).toBe(7)
        expect(p.y).toBe(7)
    })

    test("multiply combines two matrices in left-then-right order", () => {
        const a = translate(identity(), 10, 0)
        const b = scale(identity(), 2, 2)
        const ab = multiply(a, b)
        const p = transformPoint(ab, 1, 1)
        expect(p.x).toBe(12)
        expect(p.y).toBe(2)
    })

    test("rotate then rotate back is identity (within epsilon)", () => {
        let m = rotate(identity(), Math.PI / 3)
        m = rotate(m, -Math.PI / 3)
        const p = transformPoint(m, 5, 5)
        expect(p.x).toBeCloseTo(5, 9)
        expect(p.y).toBeCloseTo(5, 9)
    })

    test("transform(...) post-multiplies by an arbitrary matrix", () => {
        const base = translate(identity(), 1, 2)
        const m = transform(base, 1, 0, 0, 1, 10, 20)  // additional translate
        const p = transformPoint(m, 0, 0)
        expect(p.x).toBe(11)
        expect(p.y).toBe(22)
    })

    test("setTransform replaces, doesn't compose", () => {
        const m = setTransform(2, 0, 0, 2, 0, 0)
        expect(m.a).toBe(2)
        expect(m.d).toBe(2)
    })
})

describe("affine transform — invert + predicates", () => {
    test("invert reverses translate", () => {
        const m = translate(identity(), 5, 7)
        const inv = invert(m)!
        const p = transformPoint(inv, 5, 7)
        expect(p.x).toBeCloseTo(0, 9)
        expect(p.y).toBeCloseTo(0, 9)
    })

    test("invert of singular returns null", () => {
        const m = scale(identity(), 0, 1)
        expect(invert(m)).toBeNull()
    })

    test("isIdentity true for fresh identity, false after any op", () => {
        expect(isIdentity(identity())).toBe(true)
        expect(isIdentity(translate(identity(), 1, 0))).toBe(false)
    })

    test("isAxisAligned true for translate + scale, false for rotation", () => {
        expect(isAxisAligned(identity())).toBe(true)
        expect(isAxisAligned(translate(identity(), 5, 5))).toBe(true)
        expect(isAxisAligned(scale(identity(), 2, 3))).toBe(true)
        expect(isAxisAligned(rotate(identity(), Math.PI / 4))).toBe(false)
    })
})
