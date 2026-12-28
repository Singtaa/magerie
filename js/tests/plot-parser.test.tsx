// Plot parser tests.
// Covers tokenization, operator precedence, implicit multiplication, unary
// vs ^ precedence, function calls, and multi-line parsing with comments.

import { describe, test, expect } from "./framework"
import { parsePlotSource } from "../src/nodes/generators/plot/parser"
import type { Expr, EquationAst, ParsedStatement } from "../src/nodes/generators/plot/ast"
import { isEquation } from "../src/nodes/generators/plot/ast"

function parseOne(src: string): ParsedStatement {
    const { statements, errors } = parsePlotSource(src)
    if (errors.length > 0) throw new Error(`unexpected parse error: ${JSON.stringify(errors)}`)
    if (statements.length !== 1) throw new Error(`expected 1 statement, got ${statements.length}`)
    return statements[0]
}

function exprOf(s: ParsedStatement): Expr {
    if (isEquation(s.ast)) throw new Error("expected expression, got equation")
    return s.ast
}

function eqOf(s: ParsedStatement): EquationAst {
    if (!isEquation(s.ast)) throw new Error("expected equation")
    return s.ast
}

describe("plot parser — primaries", () => {
    test("integer literal", () => {
        const e = exprOf(parseOne("5"))
        expect(e).toEqual({ kind: "number", value: 5 })
    })
    test("decimal literal", () => {
        const e = exprOf(parseOne("3.14"))
        expect(e).toEqual({ kind: "number", value: 3.14 })
    })
    test("leading-dot decimal", () => {
        const e = exprOf(parseOne(".5"))
        expect(e).toEqual({ kind: "number", value: 0.5 })
    })
    test("scientific notation", () => {
        const e = exprOf(parseOne("1.5e-2"))
        expect(e).toEqual({ kind: "number", value: 0.015 })
    })
    test("identifier", () => {
        const e = exprOf(parseOne("x"))
        expect(e).toEqual({ kind: "ident", name: "x" })
    })
})

describe("plot parser — operator precedence", () => {
    test("+ associates left", () => {
        const e = exprOf(parseOne("1 + 2 + 3"))
        // ((1 + 2) + 3)
        expect(e.kind).toBe("binary")
        if (e.kind !== "binary") return
        expect(e.op).toBe("+")
        expect(e.right).toEqual({ kind: "number", value: 3 })
        expect(e.left.kind).toBe("binary")
    })
    test("* binds tighter than +", () => {
        const e = exprOf(parseOne("1 + 2 * 3"))
        // (1 + (2 * 3))
        if (e.kind !== "binary") throw new Error("expected binary")
        expect(e.op).toBe("+")
        expect(e.left).toEqual({ kind: "number", value: 1 })
        expect(e.right.kind).toBe("binary")
        if (e.right.kind !== "binary") return
        expect(e.right.op).toBe("*")
    })
    test("^ binds tighter than unary minus", () => {
        // -x^2 → -(x^2), not (-x)^2
        const e = exprOf(parseOne("-x^2"))
        expect(e.kind).toBe("unary")
        if (e.kind !== "unary") return
        expect(e.op).toBe("-")
        expect(e.arg.kind).toBe("binary")
        if (e.arg.kind !== "binary") return
        expect(e.arg.op).toBe("^")
    })
    test("^ is right-associative", () => {
        // 2^3^4 → 2^(3^4)
        const e = exprOf(parseOne("2^3^4"))
        if (e.kind !== "binary") throw new Error("expected binary")
        expect(e.op).toBe("^")
        expect(e.left).toEqual({ kind: "number", value: 2 })
        expect(e.right.kind).toBe("binary")
        if (e.right.kind !== "binary") return
        expect(e.right.op).toBe("^")
    })
    test("unary on RHS of ^ binds tight (2^-3)", () => {
        const e = exprOf(parseOne("2^-3"))
        if (e.kind !== "binary") throw new Error("expected binary")
        expect(e.op).toBe("^")
        expect(e.right.kind).toBe("unary")
    })
})

describe("plot parser — implicit multiplication", () => {
    test("number times identifier (2x)", () => {
        const e = exprOf(parseOne("2x"))
        if (e.kind !== "binary") throw new Error("expected binary")
        expect(e.op).toBe("*")
        expect(e.left).toEqual({ kind: "number", value: 2 })
        expect(e.right).toEqual({ kind: "ident", name: "x" })
    })
    test("number times parenthesized expression (2(x+1))", () => {
        const e = exprOf(parseOne("2(x+1)"))
        if (e.kind !== "binary") throw new Error("expected binary")
        expect(e.op).toBe("*")
        expect(e.left).toEqual({ kind: "number", value: 2 })
    })
    test("adjacent parentheses ((x+1)(x-1))", () => {
        const e = exprOf(parseOne("(x+1)(x-1)"))
        if (e.kind !== "binary") throw new Error("expected binary")
        expect(e.op).toBe("*")
    })
    test("ident times function call (a*sin(x) implicit)", () => {
        // `a sin(x)` would be a*sin(x). `asin(x)` is a function (no implicit
        // mult). Test the implicit form via space-separated identifiers:
        const e = exprOf(parseOne("a sin(x)"))
        if (e.kind !== "binary") throw new Error("expected binary")
        expect(e.op).toBe("*")
        expect(e.left).toEqual({ kind: "ident", name: "a" })
        expect(e.right.kind).toBe("call")
    })
})

describe("plot parser — function calls", () => {
    test("sin(x)", () => {
        const e = exprOf(parseOne("sin(x)"))
        expect(e).toEqual({ kind: "call", name: "sin", args: [{ kind: "ident", name: "x" }] })
    })
    test("atan2(y, x)", () => {
        const e = exprOf(parseOne("atan2(y, x)"))
        if (e.kind !== "call") throw new Error("expected call")
        expect(e.name).toBe("atan2")
        expect(e.args.length).toBe(2)
    })
    test("nested calls (sqrt(abs(x)))", () => {
        const e = exprOf(parseOne("sqrt(abs(x))"))
        if (e.kind !== "call") throw new Error("expected call")
        expect(e.name).toBe("sqrt")
        expect(e.args[0].kind).toBe("call")
    })
    test("unknown function name parses as ident * call-via-implicit-mult? No — unknown ident followed by paren is NOT a call; parser falls through", () => {
        // `foo(x)` where foo isn't a known function: parsed as `foo * (x)`.
        const e = exprOf(parseOne("foo(x)"))
        if (e.kind !== "binary") throw new Error(`expected implicit-mult binary, got ${e.kind}`)
        expect(e.op).toBe("*")
        expect(e.left).toEqual({ kind: "ident", name: "foo" })
        expect(e.right).toEqual({ kind: "ident", name: "x" })
    })
})

describe("plot parser — equations", () => {
    test("y = sin(x)", () => {
        const eq = eqOf(parseOne("y = sin(x)"))
        expect(eq.lhs).toEqual({ kind: "ident", name: "y" })
        expect(eq.rhs.kind).toBe("call")
    })
    test("a = 5", () => {
        const eq = eqOf(parseOne("a = 5"))
        expect(eq.lhs).toEqual({ kind: "ident", name: "a" })
        expect(eq.rhs).toEqual({ kind: "number", value: 5 })
    })
})

describe("plot parser — multi-line + comments", () => {
    test("skips blank lines and comments", () => {
        const { statements, errors } = parsePlotSource(`
            // this is a comment
            y = sin(x)

            y = cos(x)
            // another comment
        `)
        expect(errors).toEqual([])
        expect(statements.length).toBe(2)
    })
})

describe("plot parser — error recovery", () => {
    test("bad token on line 2 doesn't stop line 1 or 3", () => {
        const { statements, errors } = parsePlotSource(`y = sin(x)
y = @@@
y = cos(x)`)
        expect(statements.length).toBe(2)  // lines 1 + 3 OK
        expect(errors.length).toBeGreaterThanOrEqual(1)
        expect(errors[0].line).toBe(2)
    })
    test("unmatched paren surfaces an error", () => {
        const { errors } = parsePlotSource(`y = sin(x`)
        expect(errors.length).toBeGreaterThanOrEqual(1)
    })
})
