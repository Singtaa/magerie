export type Expr =
    | { kind: "number"; value: number }
    | { kind: "ident"; name: string }
    | { kind: "unary"; op: "-" | "+"; arg: Expr }
    | { kind: "binary"; op: "+" | "-" | "*" | "/" | "^"; left: Expr; right: Expr }
    | { kind: "call"; name: string; args: Expr[] }

/** `classifier.ts` decides from the AST shape, not the parser:
 *   - equation: `lhs = rhs`, typically `y = f(x)`.
 *   - expression: a bare one, read as `y = expr` if it uses `x` but not `y`.
 *   - definition: `name = expr`, name a single identifier other than x, y, t;
 *     a constant or slider. */
export interface ParsedStatement {
    source: string
    /** 1-based. */
    line: number
    ast: Expr | EquationAst
}

/** Statement-level only: `(a = b)` inside an expression is a parse error. */
export interface EquationAst {
    kind: "equation"
    lhs: Expr
    rhs: Expr
}

export function isEquation(node: Expr | EquationAst): node is EquationAst {
    return (node as { kind: string }).kind === "equation"
}

/** Excludes known math constants, functions and aliases. */
export function collectFreeIdentifiers(
    expr: Expr,
    isKnown: (name: string) => boolean,
    out: Set<string> = new Set(),
): Set<string> {
    switch (expr.kind) {
        case "number":
            return out
        case "ident":
            if (!isKnown(expr.name)) out.add(expr.name)
            return out
        case "unary":
            return collectFreeIdentifiers(expr.arg, isKnown, out)
        case "binary":
            collectFreeIdentifiers(expr.left, isKnown, out)
            collectFreeIdentifiers(expr.right, isKnown, out)
            return out
        case "call":
            for (const arg of expr.args) collectFreeIdentifiers(arg, isKnown, out)
            return out
    }
}
