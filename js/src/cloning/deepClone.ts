// Deep clone helper for plain JSON-shaped values.
//
// Walks the structure recursively (no JSON round-trip) so we keep the
// stack-trace and don't choke on the QuickJS lack of `structuredClone`.
// Anything non-JSON (functions, Map/Set, class instances) gets returned
// by reference — callers shouldn't pass those.

export function deepCloneJson<T>(value: T): T {
    if (value === null || typeof value !== "object") return value
    if (Array.isArray(value)) {
        return value.map(deepCloneJson) as unknown as T
    }
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        out[k] = deepCloneJson(v)
    }
    return out as T
}
