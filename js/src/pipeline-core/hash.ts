// FNV-1a: deterministic ids without a crypto dependency (JS generator
// renderables from their source and bindings, Frame state keys, stagger
// order).

/** Fast and non-cryptographic; base36. */
export function fnv1aHash(str: string): string {
    let hash = 2166136261 // FNV offset basis

    for (let i = 0; i < str.length; i++) {
        hash ^= str.charCodeAt(i)
        // Math.imul keeps the product 32-bit.
        hash = Math.imul(hash, 16777619)
    }

    return (hash >>> 0).toString(36)
}
