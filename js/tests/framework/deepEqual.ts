// Structural equality for `toEqual` / `toHaveBeenCalledWith`.
//
// These used to compare `JSON.stringify(a) === JSON.stringify(b)`, which made
// every Set equal every other Set and every Map equal every other Map (both
// stringify to "{}"), turned NaN into null, and failed on key order. Four
// Set assertions in the suite could never fail (HEALTH_REPORT 2026-09-30 H3).
//
// Semantics follow Jest's `toEqual`:
// - own enumerable keys, in any order; a key whose value is `undefined`
//   equals an absent key; prototypes are not compared (a class instance
//   equals a plain object with the same fields)
// - arrays by index and length; typed arrays by kind and elements
// - Set by membership (deep, order-free), Map by entries (deep, order-free)
// - Date by time, RegExp by source + flags
// - numbers with Object.is except that 0 equals -0; NaN equals NaN
// - functions and symbols by reference

/** First difference between `actual` and `expected`, as a path plus a short
 *  reason, or null when they are equal. */
export function findDifference(actual: unknown, expected: unknown): string | null {
    return diff(actual, expected, "", new Map())
}

export function deepEqual(actual: unknown, expected: unknown): boolean {
    return findDifference(actual, expected) === null
}

/** JSON-like rendering that shows Sets, Maps, NaN, undefined and typed arrays
 *  instead of collapsing them to "{}" / null. For failure messages only. */
export function formatValue(value: unknown, depth = 0): string {
    if (depth > 6) return "…"
    if (value === undefined) return "undefined"
    if (typeof value === "number") return Object.is(value, -0) ? "-0" : String(value)
    if (typeof value === "bigint") return `${value}n`
    if (typeof value === "function") return `[Function ${value.name || "anonymous"}]`
    if (typeof value === "symbol") return value.toString()
    if (typeof value !== "object" || value === null) return JSON.stringify(value)
    if (value instanceof Set) return `Set {${[...value].map(v => formatValue(v, depth + 1)).join(", ")}}`
    if (value instanceof Map) {
        return `Map {${[...value].map(([k, v]) => `${formatValue(k, depth + 1)} => ${formatValue(v, depth + 1)}`).join(", ")}}`
    }
    if (value instanceof Date) return `Date(${value.toISOString()})`
    if (ArrayBuffer.isView(value) && !(value instanceof DataView)) {
        const arr = value as unknown as ArrayLike<number>
        const shown = Array.prototype.slice.call(arr, 0, 16).join(", ") + (arr.length > 16 ? `, … (${arr.length})` : "")
        return `${value.constructor.name} [${shown}]`
    }
    if (Array.isArray(value)) return `[${value.map(v => formatValue(v, depth + 1)).join(", ")}]`
    const entries = Object.keys(value).map(k => `${JSON.stringify(k)}: ${formatValue((value as Record<string, unknown>)[k], depth + 1)}`)
    return `{${entries.join(", ")}}`
}

function at(path: string): string {
    return path === "" ? "(root)" : path
}

function diff(a: unknown, b: unknown, path: string, seen: Map<object, object>): string | null {
    if (a === b) return null
    if (typeof a === "number" && typeof b === "number") {
        if (Number.isNaN(a) && Number.isNaN(b)) return null
        return `${at(path)}: ${formatValue(a)} !== ${formatValue(b)}`
    }
    if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) {
        return `${at(path)}: ${formatValue(a)} !== ${formatValue(b)}`
    }

    // Cycles: a pair already being compared further up is assumed equal.
    if (seen.get(a) === b) return null
    seen.set(a, b)

    if (Array.isArray(a) !== Array.isArray(b)) return `${at(path)}: array vs non-array`
    if ((a instanceof Set) !== (b instanceof Set)) return `${at(path)}: Set vs non-Set`
    if ((a instanceof Map) !== (b instanceof Map)) return `${at(path)}: Map vs non-Map`
    if ((a instanceof Date) !== (b instanceof Date)) return `${at(path)}: Date vs non-Date`
    const aView = ArrayBuffer.isView(a), bView = ArrayBuffer.isView(b)
    if (aView !== bView) return `${at(path)}: typed array vs non-typed array`

    if (a instanceof Date) {
        return a.getTime() === (b as Date).getTime() || (Number.isNaN(a.getTime()) && Number.isNaN((b as Date).getTime()))
            ? null : `${at(path)}: ${formatValue(a)} !== ${formatValue(b)}`
    }
    if (a instanceof RegExp || b instanceof RegExp) {
        return String(a) === String(b) ? null : `${at(path)}: ${String(a)} !== ${String(b)}`
    }
    if (aView) {
        if (a.constructor !== b.constructor) return `${at(path)}: ${a.constructor.name} vs ${b.constructor.name}`
        const x = a as unknown as ArrayLike<number>, y = b as unknown as ArrayLike<number>
        if (x.length !== y.length) return `${at(path)}: length ${x.length} !== ${y.length}`
        for (let i = 0; i < x.length; i++) {
            if (x[i] !== y[i] && !(Number.isNaN(x[i]) && Number.isNaN(y[i]))) {
                return `${path}[${i}]: ${formatValue(x[i])} !== ${formatValue(y[i])}`
            }
        }
        return null
    }
    if (a instanceof Set) {
        const bs = b as Set<unknown>
        if (a.size !== bs.size) return `${at(path)}: Set size ${a.size} !== ${bs.size} (${formatValue(a)} vs ${formatValue(bs)})`
        const unmatched = [...bs]
        for (const item of a) {
            const i = unmatched.findIndex(other => diff(item, other, "", new Map(seen)) === null)
            if (i < 0) return `${at(path)}: Set member ${formatValue(item)} missing from expected ${formatValue(bs)}`
            unmatched.splice(i, 1)
        }
        return null
    }
    if (a instanceof Map) {
        const bm = b as Map<unknown, unknown>
        if (a.size !== bm.size) return `${at(path)}: Map size ${a.size} !== ${bm.size} (${formatValue(a)} vs ${formatValue(bm)})`
        const unmatched = [...bm]
        for (const [k, v] of a) {
            const i = unmatched.findIndex(([k2, v2]) =>
                diff(k, k2, "", new Map(seen)) === null && diff(v, v2, "", new Map(seen)) === null)
            if (i < 0) {
                const sameKey = unmatched.find(([k2]) => diff(k, k2, "", new Map(seen)) === null)
                return sameKey
                    ? (diff(v, sameKey[1], `${path}.get(${formatValue(k)})`, seen) ?? `${at(path)}: Map entry mismatch`)
                    : `${at(path)}: Map key ${formatValue(k)} missing from expected`
            }
            unmatched.splice(i, 1)
        }
        return null
    }
    if (Array.isArray(a)) {
        const bArr = b as unknown[]
        if (a.length !== bArr.length) return `${at(path)}: length ${a.length} !== ${bArr.length}`
        for (let i = 0; i < a.length; i++) {
            const d = diff(a[i], bArr[i], `${path}[${i}]`, seen)
            if (d) return d
        }
        return null
    }

    const ao = a as Record<string, unknown>, bo = b as Record<string, unknown>
    const keys = new Set([...Object.keys(ao), ...Object.keys(bo)])
    for (const k of keys) {
        const d = diff(ao[k], bo[k], path === "" ? k : `${path}.${k}`, seen)
        if (d) return d
    }
    return null
}
