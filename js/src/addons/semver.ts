import type { SemVer } from "./types"
// Addons — SemVer parsing, ordering, and range satisfaction (#365, axis B + C).
//
// Pure, no I/O. Replaces the old dotted-numeric compareVersions, which dropped
// prerelease tags ("1.0.0-beta" === "1.0.0") and had no range syntax. Used for
// two distinct axes:
//   B - addon artifact version ordering (update detection, "newest satisfying").
//   C - host-interface ABI: ADDON_ABI (as "<n>.0.0") vs a build's engines range.
//
// Scope is the subset SemVer 2.0.0 the addon system needs: major.minor.patch
// with optional dot-separated prerelease identifiers, and caret / comparator /
// exact / wildcard ranges. Build metadata ("+...") is parsed and ignored for
// ordering, per spec.

const CORE_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/

/** Parse a SemVer string. Tolerates a leading "v" or "=". Returns null when the
 *  core "major.minor.patch" shape is malformed (callers treat null as "unknown,
 *  don't match"). */
export function parseSemVer(input: string): SemVer | null {
    if (typeof input !== "string") return null
    const s = input.trim().replace(/^[v=]/, "")
    const m = CORE_RE.exec(s)
    if (!m) return null
    const prerelease = m[4] ? m[4].split(".") : []
    // Every prerelease identifier must be non-empty (no "1.0.0-" or "1.0.0-a..b").
    if (prerelease.some(id => id.length === 0)) return null
    return { major: +m[1], minor: +m[2], patch: +m[3], prerelease, raw: s }
}

function isNumericId(id: string): boolean {
    return /^\d+$/.test(id)
}

/** Compare two prerelease identifier lists per SemVer §11.4. A release ([])
 *  outranks any prerelease; numeric ids compare numerically and rank below
 *  alphanumeric; a longer list outranks its shorter prefix. */
function comparePrerelease(a: string[], b: string[]): number {
    if (a.length === 0 && b.length === 0) return 0
    if (a.length === 0) return 1 // release > prerelease
    if (b.length === 0) return -1
    const n = Math.min(a.length, b.length)
    for (let i = 0; i < n; i++) {
        const x = a[i]
        const y = b[i]
        if (x === y) continue
        const xn = isNumericId(x)
        const yn = isNumericId(y)
        if (xn && yn) {
            const d = +x - +y
            if (d !== 0) return d < 0 ? -1 : 1
        } else if (xn) {
            return -1 // numeric < alphanumeric
        } else if (yn) {
            return 1
        } else {
            return x < y ? -1 : 1
        }
    }
    if (a.length === b.length) return 0
    return a.length < b.length ? -1 : 1
}

/** Compare two parsed SemVers: -1 / 0 / 1 (a<b / a==b / a>b). */
function compareParsed(a: SemVer, b: SemVer): number {
    if (a.major !== b.major) return a.major < b.major ? -1 : 1
    if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1
    if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1
    return comparePrerelease(a.prerelease, b.prerelease)
}

/** Compare two version strings: -1 / 0 / 1. Unparseable versions sort BELOW
 *  parseable ones (and equal to each other) so a malformed entry never wins an
 *  "is there a newer version?" check. */
export function compareSemVer(a: string, b: string): number {
    const pa = parseSemVer(a)
    const pb = parseSemVer(b)
    if (pa && pb) return compareParsed(pa, pb)
    if (pa) return 1
    if (pb) return -1
    return 0
}

export function gt(a: string, b: string): boolean { return compareSemVer(a, b) > 0 }
export function eq(a: string, b: string): boolean { return compareSemVer(a, b) === 0 }

// Ranges
// Supported forms (the subset the addon system uses):
//   "*" or ""            any version
//   "1.2.3"              exact (release; a prerelease of the same tuple is < it)
//   "^1.2.3"             caret: >=1.2.3 and < next breaking (2.0.0 / 0.3.0 / 0.0.4)
//   "^1" / "^1.2"        caret with omitted parts (treated as .0)
//   ">=1.2.3" ">1.2.3"   single comparator
//   "<=1.2.3" "<1.2.3"
//   "=1.2.3"             exact (alias)

interface Bound { ver: SemVer; inclusive: boolean }

/** Expand a partial version like "1" or "1.2" to a full SemVer (missing parts 0). */
function coerce(partial: string): SemVer | null {
    const s = partial.trim().replace(/^[v=]/, "")
    const parts = s.split("-")[0].split(".")
    if (parts.length === 0 || parts.some(p => !/^\d+$/.test(p))) {
        // May still be a full prerelease version (e.g. "1.2.3-beta") — try full parse.
        return parseSemVer(partial)
    }
    const major = +(parts[0] ?? "0")
    const minor = +(parts[1] ?? "0")
    const patch = +(parts[2] ?? "0")
    const pre = s.includes("-") ? s.split("-").slice(1).join("-").split(".") : []
    return { major, minor, patch, prerelease: pre, raw: s }
}

/** Upper bound implied by a caret on `v` (exclusive): first part that is
 *  non-zero from the left bumps and zeroes the rest (^1.2.3 -> 2.0.0;
 *  ^0.2.3 -> 0.3.0; ^0.0.3 -> 0.0.4). */
function caretUpper(v: SemVer): SemVer {
    if (v.major > 0) return { major: v.major + 1, minor: 0, patch: 0, prerelease: [], raw: "" }
    if (v.minor > 0) return { major: 0, minor: v.minor + 1, patch: 0, prerelease: [], raw: "" }
    return { major: 0, minor: 0, patch: v.patch + 1, prerelease: [], raw: "" }
}

/** True iff `version` satisfies `range`. Conservative: an unparseable version or
 *  range returns false (callers treat that as "incompatible / unknown"). A
 *  prerelease version only satisfies a range whose lower bound is the same
 *  major.minor.patch tuple (SemVer's prerelease-exclusion rule), so e.g.
 *  "2.0.0-beta" does NOT satisfy "^1". */
export function satisfies(version: string, range: string): boolean {
    const v = parseSemVer(version)
    if (!v) return false
    const r = (range ?? "").trim()
    if (r === "" || r === "*" || r === "x" || r === "X") return true

    let lower: Bound | null = null
    let upper: Bound | null = null

    if (r.startsWith("^")) {
        const base = coerce(r.slice(1))
        if (!base) return false
        lower = { ver: base, inclusive: true }
        upper = { ver: caretUpper(base), inclusive: false }
    } else if (r.startsWith(">=")) {
        const base = coerce(r.slice(2)); if (!base) return false
        lower = { ver: base, inclusive: true }
    } else if (r.startsWith(">")) {
        const base = coerce(r.slice(1)); if (!base) return false
        lower = { ver: base, inclusive: false }
    } else if (r.startsWith("<=")) {
        const base = coerce(r.slice(2)); if (!base) return false
        upper = { ver: base, inclusive: true }
    } else if (r.startsWith("<")) {
        const base = coerce(r.slice(1)); if (!base) return false
        upper = { ver: base, inclusive: false }
    } else {
        // Exact (with or without "=").
        const base = coerce(r)
        if (!base) return false
        return compareParsed(v, base) === 0
    }

    // SemVer prerelease rule: a prerelease only matches if a bound shares its
    // exact major.minor.patch tuple (don't let "2.0.0-rc" leak into "^1").
    if (v.prerelease.length > 0) {
        const sameTuple = (b: Bound | null) =>
            b != null && b.ver.major === v.major && b.ver.minor === v.minor && b.ver.patch === v.patch && b.ver.prerelease.length > 0
        if (!sameTuple(lower) && !sameTuple(upper)) return false
    }

    if (lower) {
        const c = compareParsed(v, lower.ver)
        if (lower.inclusive ? c < 0 : c <= 0) return false
    }
    if (upper) {
        const c = compareParsed(v, upper.ver)
        if (upper.inclusive ? c > 0 : c >= 0) return false
    }
    return true
}
