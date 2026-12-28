// The one list of what Plot exposes, for the parser and the compiler.

export const MATH_CONSTANTS: Record<string, number> = {
    pi: Math.PI,
    e: Math.E,
    tau: 2 * Math.PI,
    phi: (1 + Math.sqrt(5)) / 2,
    inf: Infinity,
}

/** Arity is not enforced: a wrong count yields NaN at eval. */
export const MATH_FUNCTIONS: Record<string, (...args: number[]) => number> = {
    sin: Math.sin,
    cos: Math.cos,
    tan: Math.tan,
    asin: Math.asin,
    acos: Math.acos,
    atan: Math.atan,
    atan2: Math.atan2,
    sinh: Math.sinh,
    cosh: Math.cosh,
    tanh: Math.tanh,
    asinh: Math.asinh,
    acosh: Math.acosh,
    atanh: Math.atanh,
    exp: Math.exp,
    // log is base 10, as in Desmos, not JS Math.log.
    ln: Math.log,
    log: (x) => Math.log10(x),
    log2: Math.log2,
    sqrt: Math.sqrt,
    cbrt: Math.cbrt,
    abs: Math.abs,
    sign: Math.sign,
    floor: Math.floor,
    ceil: Math.ceil,
    round: Math.round,
    trunc: Math.trunc,
    mod: (x, y) => x - y * Math.floor(x / y),
    min: Math.min,
    max: Math.max,
    pow: Math.pow,
    hypot: Math.hypot,
    clamp: (x, lo, hi) => Math.min(Math.max(x, lo), hi),
}

export const MATH_ALIASES: Record<string, string> = {
    arcsin: "asin",
    arccos: "acos",
    arctan: "atan",
    arctan2: "atan2",
    arcsinh: "asinh",
    arccosh: "acosh",
    arctanh: "atanh",
}

/** Tells `sin(x)`, a call, from `a(x)`, implicit multiplication. */
export const KNOWN_FUNCTION_NAMES: ReadonlySet<string> = new Set([
    ...Object.keys(MATH_FUNCTIONS),
    ...Object.keys(MATH_ALIASES),
])

/** Anything else is a free variable (a parameter, x, y, t). */
export const KNOWN_IDENTIFIERS: ReadonlySet<string> = new Set([
    ...Object.keys(MATH_CONSTANTS),
    ...Object.keys(MATH_FUNCTIONS),
    ...Object.keys(MATH_ALIASES),
])

export function canonicalName(name: string): string {
    return MATH_ALIASES[name] ?? name
}
