// Compiles an Expr AST to a JS evaluator with `new Function`: a curve
// samples hundreds of times per frame, and inline JS runs far closer to
// native than a recursive AST walk.
//
// Signature: (x, y, t, params: Record<string, number>) => number. Any
// identifier that is not `x`, `y`, `t` or a math name is a parameter read
// from `params`; an undeclared one is undefined → NaN → a broken polyline,
// the right failure mode.
//
// Cached by structural hash, so the closure lives until the line is edited.

import type { Expr } from "./ast"
import { MATH_CONSTANTS, MATH_FUNCTIONS, canonicalName } from "./mathRuntime"

export type CompiledExpr = (x: number, y: number, t: number, params: Record<string, number>) => number

interface CompileResult {
    fn: CompiledExpr
    /** Identifiers that are neither axes nor math names: parameters the caller
     *  must provide. */
    parameters: ReadonlySet<string>
}

const COMPILE_CACHE = new Map<string, CompileResult>()
const COMPILE_CACHE_MAX = 64

/** Own properties only: `params[name]` would inherit from
 *  Object.prototype. Undefined becomes NaN downstream. */
function readParam(params: Record<string, number>, name: string): number | undefined {
    return Object.prototype.hasOwnProperty.call(params, name)
        ? params[name]
        : undefined
}

export function compileExpression(expr: Expr): CompileResult {
    const cacheKey = hashExpr(expr)
    const cached = COMPILE_CACHE.get(cacheKey)
    if (cached) return cached

    const parameters = new Set<string>()
    const body = emit(expr, parameters)

    // Math names come in as one namespace object, keeping the signature stable
    // for every expression; destructuring in the body would add compile cost.
    const fn = new Function(
        "x", "y", "t", "params", "M", "P",
        `return (${body});`,
    ) as (x: number, y: number, t: number, params: Record<string, number>,
          M: typeof MATH_NAMESPACE, P: typeof readParam) => number

    const wrapped: CompiledExpr = (x, y, t, params) => {
        try {
            return fn(x, y, t, params, MATH_NAMESPACE, readParam)
        } catch {
            // Eval-time errors (an unknown call) give NaN: the polyline breaks there.
            return NaN
        }
    }

    const result: CompileResult = { fn: wrapped, parameters }
    if (COMPILE_CACHE.size >= COMPILE_CACHE_MAX) {
        const firstKey = COMPILE_CACHE.keys().next().value
        if (firstKey !== undefined) COMPILE_CACHE.delete(firstKey)
    }
    COMPILE_CACHE.set(cacheKey, result)
    return result
}

/** Test seam: clear the compile cache between tests. */
export function _resetPlotCompileCacheForTests(): void {
    COMPILE_CACHE.clear()
}

// One `M` argument (`M.sin`, `M.pi`): cheaper than a local per name, one
// property access per use.

const MATH_NAMESPACE = { ...MATH_CONSTANTS, ...MATH_FUNCTIONS } as Readonly<
    Record<string, number | ((...args: number[]) => number)>
>

function emit(expr: Expr, params: Set<string>): string {
    switch (expr.kind) {
        case "number":
            // Keep integer vs float form; a Number → String round-trip must not add
            // precision.
            return formatNumber(expr.value)
        case "ident":
            return emitIdent(expr.name, params)
        case "unary":
            return `(${expr.op}${emit(expr.arg, params)})`
        case "binary":
            return emitBinary(expr.op, expr.left, expr.right, params)
        case "call":
            return emitCall(expr.name, expr.args, params)
    }
}

/** `in` walks the PROTOTYPE CHAIN, so `constructor` / `toString` /
 *  `__proto__` would emit `M.constructor` (a function where a number was
 *  wanted), breaking "unknown identifier -> parameter". Not exploitable: the
 *  grammar has no member access. */
function hasOwn(table: object, name: string): boolean {
    return Object.prototype.hasOwnProperty.call(table, name)
}

function emitIdent(name: string, params: Set<string>): string {
    if (name === "x" || name === "y" || name === "t") return name
    if (hasOwn(MATH_CONSTANTS, name)) return `M.${name}`
    if (hasOwn(MATH_FUNCTIONS, name)) return `M.${name}`
    // `P` is the guarded reader injected beside `M`: a bare
    // params["constructor"] would walk the prototype chain too.
    params.add(name)
    return `P(params, ${JSON.stringify(name)})`
}

function emitBinary(op: string, left: Expr, right: Expr, params: Set<string>): string {
    const l = emit(left, params)
    const r = emit(right, params)
    if (op === "^") return `Math.pow(${l}, ${r})`
    return `(${l} ${op} ${r})`
}

function emitCall(name: string, args: Expr[], params: Set<string>): string {
    const canonical = canonicalName(name)
    if (!hasOwn(MATH_FUNCTIONS, canonical)) {
        // The parser only emits `call` for known names; NaN guards drift instead of
        // a runtime ReferenceError.
        return "NaN"
    }
    const compiledArgs = args.map(a => emit(a, params)).join(", ")
    return `M.${canonical}(${compiledArgs})`
}

function formatNumber(value: number): string {
    if (Number.isInteger(value)) return value.toFixed(0)
    return value.toString()
}

// Hash the AST shape, so whitespace-only edits keep the cache.

function hashExpr(expr: Expr): string {
    switch (expr.kind) {
        case "number": return `n:${expr.value}`
        case "ident":  return `i:${expr.name}`
        case "unary":  return `u:${expr.op}:${hashExpr(expr.arg)}`
        case "binary": return `b:${expr.op}:${hashExpr(expr.left)}:${hashExpr(expr.right)}`
        case "call":   return `c:${expr.name}:${expr.args.map(hashExpr).join(",")}`
    }
}
