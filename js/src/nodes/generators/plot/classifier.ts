// Decides what a ParsedStatement describes:
//   - ExplicitY:  `y = f(x)`        sample x across viewport, plot y values
//   - BareExpr:   `f(x)`            same as `y = f(x)`
//   - Definition: `a = 5` or `a = b + 1` (no x/y on either side), a
//                                   variable for later statements
//   - Unsupported: anything else (implicit, parametric, polar, ...)

import { isEquation, type ParsedStatement, type Expr, type EquationAst } from "./ast"
import { KNOWN_IDENTIFIERS } from "./mathRuntime"

export type Classification =
    | { kind: "explicit-y"; rhs: Expr; source: string; line: number }
    | { kind: "definition"; name: string; expr: Expr; source: string; line: number }
    | { kind: "unsupported"; reason: string; source: string; line: number }

/** Every other free identifier is a parameter. */
const AXIS_NAMES: ReadonlySet<string> = new Set(["x", "y", "t"])

function isAxisOrKnown(name: string): boolean {
    return AXIS_NAMES.has(name) || KNOWN_IDENTIFIERS.has(name)
}

export function classify(statement: ParsedStatement): Classification {
    const { ast, source, line } = statement
    if (isEquation(ast)) {
        return classifyEquation(ast, source, line)
    }
    return classifyBareExpression(ast, source, line)
}

function classifyEquation(eq: EquationAst, source: string, line: number): Classification {
    if (isIdent(eq.lhs, "y")) {
        return { kind: "explicit-y", rhs: eq.rhs, source, line }
    }
    // A free identifier on the left (not x/y/t, not a math name) is a
    // definition.
    if (eq.lhs.kind === "ident" && !isAxisOrKnown(eq.lhs.name)) {
        return { kind: "definition", name: eq.lhs.name, expr: eq.rhs, source, line }
    }
    return {
        kind: "unsupported",
        reason: `Unsupported equation form (Phase 1 supports only "y = f(x)" and "<name> = <expr>")`,
        source,
        line,
    }
}

function classifyBareExpression(expr: Expr, source: string, line: number): Classification {
    // A bare expression is y = expr, unless it mentions `y` itself (implicit?
    // self-referential?): make the user write the form they mean.
    if (containsIdentifier(expr, "y")) {
        return {
            kind: "unsupported",
            reason: `Bare expression references "y"; use "y = ..." form instead`,
            source,
            line,
        }
    }
    return { kind: "explicit-y", rhs: expr, source, line }
}

function containsIdentifier(expr: Expr, name: string): boolean {
    switch (expr.kind) {
        case "number": return false
        case "ident":  return expr.name === name
        case "unary":  return containsIdentifier(expr.arg, name)
        case "binary": return containsIdentifier(expr.left, name) || containsIdentifier(expr.right, name)
        case "call":   return expr.args.some(a => containsIdentifier(a, name))
    }
}

function isIdent(expr: Expr, name: string): boolean {
    return expr.kind === "ident" && expr.name === name
}
