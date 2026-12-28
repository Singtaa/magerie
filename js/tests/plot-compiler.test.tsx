// Plot compiler tests.
// Verifies the AST → JS function compilation produces correct numerical
// results, identifies free identifiers as parameters, and caches across
// equivalent ASTs.

import { describe, test, expect, beforeEach } from "./framework"
import { parsePlotSource } from "../src/nodes/generators/plot/parser"
import { compileExpression } from "../src/nodes/generators/plot/compiler"
import { _resetPlotCompileCacheForTests } from "../src/nodes/testing"
import { isEquation } from "../src/nodes/generators/plot/ast"
import { MATH_ALIASES, MATH_FUNCTIONS } from "../src/nodes/generators/plot/mathRuntime"

function compile(src: string) {
    const { statements, errors } = parsePlotSource(src)
    if (errors.length > 0) throw new Error(`parse error: ${JSON.stringify(errors)}`)
    if (statements.length !== 1) throw new Error("expected one statement")
    const ast = statements[0].ast
    if (isEquation(ast)) throw new Error("expected bare expression for compile()")
    return compileExpression(ast)
}

describe("plot compiler — numeric correctness", () => {
    beforeEach(() => { _resetPlotCompileCacheForTests() })

    test("constant", () => {
        expect(compile("42").fn(0, 0, 0, {})).toBe(42)
    })
    test("x reference", () => {
        expect(compile("x").fn(3.5, 0, 0, {})).toBe(3.5)
    })
    test("addition and multiplication", () => {
        expect(compile("x + 2 * x").fn(5, 0, 0, {})).toBe(15)
    })
    test("power via ^", () => {
        expect(compile("x^3").fn(2, 0, 0, {})).toBe(8)
    })
    test("unary minus has lower precedence than ^", () => {
        // -x^2 at x=3 → -(9) → -9, NOT 9
        expect(compile("-x^2").fn(3, 0, 0, {})).toBe(-9)
    })
    test("constants — pi", () => {
        expect(compile("pi").fn(0, 0, 0, {})).toBe(Math.PI)
    })
    test("functions — sin", () => {
        expect(compile("sin(pi/2)").fn(0, 0, 0, {})).toBe(1)
    })
    test("functions — log is base-10 (Desmos convention)", () => {
        expect(compile("log(100)").fn(0, 0, 0, {})).toBe(2)
    })
    test("functions — ln is natural log", () => {
        expect(compile("ln(e)").fn(0, 0, 0, {})).toBeCloseTo(1)
    })
    test("aliases — arcsin resolves to asin", () => {
        expect(compile("arcsin(1)").fn(0, 0, 0, {})).toBeCloseTo(Math.PI / 2)
    })
    test("implicit multiplication evaluates correctly", () => {
        expect(compile("2x + 1").fn(3, 0, 0, {})).toBe(7)
        expect(compile("3sin(0)").fn(0, 0, 0, {})).toBe(0)
    })
})

describe("plot compiler — parameters", () => {
    beforeEach(() => { _resetPlotCompileCacheForTests() })

    test("free identifiers become parameters", () => {
        const r = compile("a * x + b")
        expect(r.parameters.has("a")).toBe(true)
        expect(r.parameters.has("b")).toBe(true)
        expect(r.parameters.has("x")).toBe(false)
    })
    test("parameter values flow through", () => {
        const { fn } = compile("a * x + b")
        expect(fn(2, 0, 0, { a: 3, b: 5 })).toBe(11)
    })
    test("missing parameter resolves to NaN", () => {
        const { fn } = compile("a * x")
        expect(Number.isNaN(fn(2, 0, 0, {}))).toBe(true)
    })
})

describe("plot compiler — caching", () => {
    test("identical expressions reuse compiled closure", () => {
        _resetPlotCompileCacheForTests()
        const a = compile("sin(x) + cos(x)")
        const b = compile("sin(x) + cos(x)")
        expect(a.fn).toBe(b.fn)
    })
    test("cache survives whitespace edits", () => {
        // Different sources but same AST → same hash → cache hit.
        _resetPlotCompileCacheForTests()
        const a = compile("sin(x) + cos(x)")
        const b = compile("sin(x)+cos(x)")
        expect(a.fn).toBe(b.fn)
    })
})

describe("plot compiler — robustness", () => {
    test("divide by zero yields Infinity (not throw)", () => {
        expect(compile("1/0").fn(0, 0, 0, {})).toBe(Infinity)
    })
    test("log of zero is -Infinity (not throw)", () => {
        expect(compile("log(0)").fn(0, 0, 0, {})).toBe(-Infinity)
    })
})

describe("plot compiler — every alias resolves to a function", () => {
    beforeEach(() => { _resetPlotCompileCacheForTests() })

    test("each MATH_ALIASES target exists in MATH_FUNCTIONS", () => {
        // An alias to a missing function compiles, then yields NaN at every x,
        // so the curve silently plots nothing (arcsinh/arccosh/arctanh did).
        const missing = Object.entries(MATH_ALIASES)
            .filter(([, target]) => !Object.prototype.hasOwnProperty.call(MATH_FUNCTIONS, target))
            .map(([alias, target]) => `${alias}->${target}`)
        expect(missing).toEqual([])
    })

    test("inverse hyperbolic functions and their arc- spellings evaluate", () => {
        const cases: Array<[string, number, number]> = [
            ["asinh(x)", 1, Math.asinh(1)],
            ["arcsinh(x)", 1, Math.asinh(1)],
            ["acosh(x)", 2, Math.acosh(2)],
            ["arccosh(x)", 2, Math.acosh(2)],
            ["atanh(x)", 0.5, Math.atanh(0.5)],
            ["arctanh(x)", 0.5, Math.atanh(0.5)],
        ]
        for (const [src, x, want] of cases) {
            expect(`${src}=${compile(src).fn(x, 0, 0, {}).toFixed(9)}`).toBe(`${src}=${want.toFixed(9)}`)
        }
    })
})
