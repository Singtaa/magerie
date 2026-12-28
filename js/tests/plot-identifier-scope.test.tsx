// Plot expression identifiers must not reach the prototype chain.
//
// compiler.ts's emitIdent documents its contract as "unknown identifier ->
// parameter", but it decided membership with `name in MATH_CONSTANTS` /
// `in MATH_FUNCTIONS`. `in` walks the prototype chain, so every Object.prototype
// member was treated as a math name and emitted as `M.<name>`:
//
//   y = constructor  ->  M.constructor  ->  function Object() { [native code] }
//   y = toString     ->  M.toString     ->  function toString() { ... }
//   y = __proto__    ->  M.__proto__    ->  Object.prototype
//
// The sampler then receives a function where it expects a number. Not a
// security hole - the grammar has no member access and no call-on-arbitrary-
// expression, so there is no chain to Function - but the compiled expression
// silently stops meaning what the source says.
//
// The `params` fallback had the same hole from the other side: `params` is a
// plain object, so params["constructor"] also resolves through the prototype.
// Both sides need own-property semantics for the contract to hold.

import { describe, test, expect } from "./framework"
import { parsePlotSource } from "../src/nodes/generators/plot/parser"
import { compileExpression } from "../src/nodes/generators/plot/compiler"
import { _resetPlotCompileCacheForTests } from "../src/nodes/testing"
import type { Expr } from "../src/nodes/generators/plot/ast"

/** Compile `y = <src>` and evaluate it at x=1, y=1, t=0 with no params. */
function evalExpr(src: string, params: Record<string, number> = {}): unknown {
    _resetPlotCompileCacheForTests()
    const res = parsePlotSource(`y = ${src}`)
    expect(res.errors).toHaveLength(0)
    const ast = res.statements[0]?.ast as { rhs?: Expr } | undefined
    const rhs = ast?.rhs
    expect(!!rhs).toBe(true)
    if (!rhs) return undefined
    const compiled = compileExpression(rhs) as { fn?: (x: number, y: number, t: number, p: Record<string, number>) => number }
    expect(!!compiled.fn).toBe(true)
    return compiled.fn?.(1, 1, 0, params)
}

describe("plot identifiers resolve by own property, not the prototype chain", () => {
    const INHERITED = ["constructor", "toString", "valueOf", "hasOwnProperty", "isPrototypeOf"]

    test("an Object.prototype name behaves exactly like any unknown identifier", () => {
        // Liveness: a real math name still resolves, so "everything is
        // undefined" cannot pass this suite.
        expect(evalExpr("pi")).toBeCloseTo(Math.PI, 5)
        expect(evalExpr("sin(0)")).toBe(0)

        // The contract is "unknown identifier -> parameter", and an absent
        // parameter reads undefined (which becomes NaN through any arithmetic -
        // the documented failure mode). So the right assertion is that these
        // names are indistinguishable from an ordinary unknown one, rather than
        // any particular value. Before the fix they were native functions.
        const control = evalExpr("zzz_definitely_unknown")
        for (const name of [...INHERITED, "__proto__"]) {
            expect(`${name}:${typeof evalExpr(name)}`).toBe(`${name}:${typeof control}`)
        }
    })

    test("an inherited name still participates in arithmetic as NaN", () => {
        // The downstream half of the contract: a broken polyline, not a crash
        // and not a native function leaking into the sampler.
        expect(Number.isNaN(evalExpr("constructor + 1") as number)).toBe(true)
        expect(Number.isNaN(evalExpr("toString * 2") as number)).toBe(true)
    })

    test("a real parameter with an inherited name still works when supplied", () => {
        // The flip side: naming a parameter `constructor` is legal - it is just
        // an identifier - and supplying it must win over anything inherited.
        expect(evalExpr("constructor", { constructor: 7 })).toBe(7)
        expect(evalExpr("toString", { toString: 2.5 })).toBe(2.5)
    })

    test("ordinary parameters and math names are unaffected", () => {
        expect(evalExpr("a", { a: 3 })).toBe(3)
        expect(evalExpr("a + b", { a: 1, b: 2 })).toBe(3)
        expect(evalExpr("cos(0)")).toBe(1)
        expect(evalExpr("e")).toBeCloseTo(Math.E, 5)
        expect(evalExpr("2x")).toBe(2)
    })
})
