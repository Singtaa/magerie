// Tokenizes + parses math-style expressions to an AST:
//
//   statement   := expression (`=` expression)?            (equation)
//   expression  := term (('+' | '-') term)*
//   term        := factor (('*' | '/') factor)*            (with implicit *)
//   factor      := unary ('^' factor)?                     (right-assoc)
//   unary       := ('-' | '+')? call                       (unary binds
//                                                            tighter than ^
//                                                            on RHS only)
//   call        := primary ('(' args ')')?                 (only if primary
//                                                            is an identifier
//                                                            in KNOWN_FUNCTION_NAMES)
//   primary     := number | identifier | '(' expression ')'
//
// Implicit multiplication rules:
//   `2x`             → 2 * x
//   `2(x+1)`         → 2 * (x+1)
//   `(x+1)(x-1)`     → (x+1) * (x-1)
//   `xy`             → x * y                    (two identifiers in a row)
//   `2sin(x)`        → 2 * sin(x)
//   `a(x+1)`         → a * (x+1)                (a is NOT a known function)
//   `sin(x)`         → call sin with arg x      (sin IS a known function)
//
// Unary precedence vs ^:
//   `-x^2`           → -(x^2)                   (unary lower than ^)
//   `2^-3`           → 2^(-3)                   (unary on RHS binds tightly)
//
// A parse error records the message + 1-based column and moves to the next
// line; callers show the list.

import { KNOWN_FUNCTION_NAMES } from "./mathRuntime"
import type { Expr, EquationAst, ParsedStatement } from "./ast"

export interface ParseError {
    line: number       // 1-based
    column: number     // 1-based
    message: string
}

export interface ParseResult {
    statements: ParsedStatement[]
    errors: ParseError[]
}

type TokenKind =
    | "number"
    | "ident"
    | "+" | "-" | "*" | "/" | "^" | "="
    | "lparen" | "rparen" | "comma"
    | "eof"

interface Token {
    kind: TokenKind
    value: string
    column: number  // 1-based
}

function tokenize(line: string, lineNo: number, errors: ParseError[]): Token[] {
    const tokens: Token[] = []
    let i = 0
    while (i < line.length) {
        const c = line[i]
        if (c === " " || c === "\t" || c === "\r" || c === "\n") { i++; continue }

        const col = i + 1
        // Numbers: 12, 12.5, .5, 1e3, 1.5e-2
        if ((c >= "0" && c <= "9") || (c === "." && line[i + 1] >= "0" && line[i + 1] <= "9")) {
            let j = i
            while (j < line.length && line[j] >= "0" && line[j] <= "9") j++
            if (line[j] === ".") {
                j++
                while (j < line.length && line[j] >= "0" && line[j] <= "9") j++
            }
            if (line[j] === "e" || line[j] === "E") {
                j++
                if (line[j] === "+" || line[j] === "-") j++
                while (j < line.length && line[j] >= "0" && line[j] <= "9") j++
            }
            tokens.push({ kind: "number", value: line.slice(i, j), column: col })
            i = j
            continue
        }

        // Identifiers: [_a-zA-Z][_a-zA-Z0-9]*
        if ((c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || c === "_") {
            let j = i + 1
            while (
                j < line.length &&
                ((line[j] >= "a" && line[j] <= "z")
                    || (line[j] >= "A" && line[j] <= "Z")
                    || (line[j] >= "0" && line[j] <= "9")
                    || line[j] === "_")
            ) j++
            tokens.push({ kind: "ident", value: line.slice(i, j), column: col })
            i = j
            continue
        }

        switch (c) {
            case "+": tokens.push({ kind: "+", value: c, column: col }); i++; continue
            case "-": tokens.push({ kind: "-", value: c, column: col }); i++; continue
            case "*": tokens.push({ kind: "*", value: c, column: col }); i++; continue
            case "/": tokens.push({ kind: "/", value: c, column: col }); i++; continue
            case "^": tokens.push({ kind: "^", value: c, column: col }); i++; continue
            case "=": tokens.push({ kind: "=", value: c, column: col }); i++; continue
            case "(": tokens.push({ kind: "lparen", value: c, column: col }); i++; continue
            case ")": tokens.push({ kind: "rparen", value: c, column: col }); i++; continue
            case ",": tokens.push({ kind: "comma", value: c, column: col }); i++; continue
        }

        errors.push({ line: lineNo, column: col, message: `Unexpected character "${c}"` })
        i++  // skip and continue, so one line can report several errors
    }
    tokens.push({ kind: "eof", value: "", column: line.length + 1 })
    return tokens
}

class Parser {
    private pos = 0
    constructor(
        private readonly tokens: readonly Token[],
        private readonly lineNo: number,
        private readonly errors: ParseError[],
    ) {}

    private peek(offset = 0): Token { return this.tokens[this.pos + offset] }
    private advance(): Token { return this.tokens[this.pos++] }
    private accept(kind: TokenKind): boolean {
        if (this.peek().kind === kind) { this.pos++; return true }
        return false
    }

    private error(message: string, token = this.peek()): void {
        this.errors.push({ line: this.lineNo, column: token.column, message })
    }

    parseStatement(): Expr | EquationAst | null {
        const lhs = this.parseExpression()
        if (!lhs) return null
        if (this.accept("=")) {
            const rhs = this.parseExpression()
            if (!rhs) return null
            if (this.peek().kind !== "eof") {
                this.error(`Unexpected "${this.peek().value}" after equation`)
                return null
            }
            return { kind: "equation", lhs, rhs }
        }
        if (this.peek().kind !== "eof") {
            this.error(`Unexpected "${this.peek().value}"`)
            return null
        }
        return lhs
    }

    // expression := term (('+' | '-') term)*
    private parseExpression(): Expr | null {
        let left = this.parseTerm()
        if (!left) return null
        while (this.peek().kind === "+" || this.peek().kind === "-") {
            const op = this.advance().kind as "+" | "-"
            const right = this.parseTerm()
            if (!right) return null
            left = { kind: "binary", op, left, right }
        }
        return left
    }

    // term := unary (('*' | '/' | implicit) unary)*
    // (unary is at term level so `-x*y` parses as `(-x)*y`, but unary
    // wraps factor — see below — so `-x^2` parses as `-(x^2)`.)
    private parseTerm(): Expr | null {
        let left = this.parseUnary()
        if (!left) return null
        while (true) {
            const next = this.peek()
            if (next.kind === "*" || next.kind === "/") {
                const op = this.advance().kind as "*" | "/"
                const right = this.parseUnary()
                if (!right) return null
                left = { kind: "binary", op, left, right }
                continue
            }
            // Implicit multiplication: `2x` `2(x+1)` `(x+1)(x-1)` `xy` `2sin(x)`
            // `a(x+1)`.
            if (this.canStartFactor(next)) {
                const right = this.parseUnary()
                if (!right) return null
                left = { kind: "binary", op: "*", left, right }
                continue
            }
            break
        }
        return left
    }

    private canStartFactor(t: Token): boolean {
        return t.kind === "number" || t.kind === "ident" || t.kind === "lparen"
    }

    // unary := ('-' | '+')? factor    (unary BELOW factor in the tree, so
    //                                  `-x^2` parses as `-(x^2)`)
    private parseUnary(): Expr | null {
        if (this.peek().kind === "-") {
            this.advance()
            const arg = this.parseUnary()
            if (!arg) return null
            return { kind: "unary", op: "-", arg }
        }
        if (this.peek().kind === "+") {
            this.advance()
            return this.parseUnary()
        }
        return this.parseFactor()
    }

    // factor := call ('^' unary)?       (right-assoc on ^ via unary →
    //                                    factor recursion; AND `2^-3`
    //                                    parses correctly because unary
    //                                    consumes the `-`.)
    private parseFactor(): Expr | null {
        const base = this.parseCall()
        if (!base) return null
        if (this.peek().kind === "^") {
            this.advance()
            const exp = this.parseUnary()  // unary → factor → ... gives right-assoc
            if (!exp) return null
            return { kind: "binary", op: "^", left: base, right: exp }
        }
        return base
    }

    private parseCall(): Expr | null {
        const prim = this.parsePrimary()
        if (!prim) return null
        // A call ONLY for a known function name directly followed by `(`; anything
        // else is implicit multiplication at the term level.
        if (
            prim.kind === "ident"
            && KNOWN_FUNCTION_NAMES.has(prim.name)
            && this.peek().kind === "lparen"
        ) {
            this.advance()
            const args: Expr[] = []
            if (this.peek().kind !== "rparen") {
                while (true) {
                    const arg = this.parseExpression()
                    if (!arg) return null
                    args.push(arg)
                    if (this.accept("comma")) continue
                    break
                }
            }
            if (!this.accept("rparen")) {
                this.error(`Expected ")" to close call to ${prim.name}`)
                return null
            }
            return { kind: "call", name: prim.name, args }
        }
        return prim
    }

    private parsePrimary(): Expr | null {
        const t = this.peek()
        if (t.kind === "number") {
            this.advance()
            const value = Number(t.value)
            if (!Number.isFinite(value)) {
                this.error(`Invalid number "${t.value}"`, t)
                return null
            }
            return { kind: "number", value }
        }
        if (t.kind === "ident") {
            this.advance()
            return { kind: "ident", name: t.value }
        }
        if (t.kind === "lparen") {
            this.advance()
            const inner = this.parseExpression()
            if (!inner) return null
            if (!this.accept("rparen")) {
                this.error(`Expected ")"`)
                return null
            }
            return inner
        }
        this.error(`Expected number, identifier, or "(", got "${t.value || "end of line"}"`, t)
        return null
    }
}

/** One expression / equation per line; blank and `//` lines are skipped.
 *  A bad line does not poison the rest. */
export function parsePlotSource(source: string): ParseResult {
    const statements: ParsedStatement[] = []
    const errors: ParseError[] = []
    const lines = source.split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i]
        const trimmed = raw.trim()
        if (trimmed.length === 0) continue
        if (trimmed.startsWith("//")) continue
        const tokens = tokenize(raw, i + 1, errors)
        if (tokens.length === 1) continue  // only EOF
        const parser = new Parser(tokens, i + 1, errors)
        const ast = parser.parseStatement()
        if (ast) statements.push({ source: raw, line: i + 1, ast })
    }
    return { statements, errors }
}
