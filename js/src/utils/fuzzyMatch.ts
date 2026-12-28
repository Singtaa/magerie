import type { FuzzyMatch } from "./types"
// Fuzzy string matcher. Scores candidates so that better matches rank higher.
//
// Rules:
// - All characters of `query` must appear in `target` in order (case-insensitive).
// - If any query char is missing, returns null.
// - Bonuses are awarded for matches at the start of the string, after a separator
//   (space, dash, underscore, dot, slash), at camelCase boundaries, and for
//   consecutive matches. Shorter targets break ties.

const SEPARATOR = /[\s_\-./]/

function isWordBoundary(target: string, index: number): boolean {
    if (index === 0) return true
    const prev = target[index - 1]
    if (SEPARATOR.test(prev)) return true
    const curr = target[index]
    // camelCase: lower -> upper transition
    return prev === prev.toLowerCase() && prev !== prev.toUpperCase()
        && curr === curr.toUpperCase() && curr !== curr.toLowerCase()
}

export function fuzzyMatch(query: string, target: string): FuzzyMatch | null {
    if (query === "") return { score: 0, indices: [] }
    if (target.length < query.length) return null

    const q = query.toLowerCase()
    const t = target.toLowerCase()

    const indices: number[] = []
    let score = 0
    let qi = 0
    let lastMatchIdx = -1

    for (let ti = 0; ti < target.length && qi < q.length; ti++) {
        if (q[qi] !== t[ti]) continue

        let bonus = 1
        if (ti === 0) bonus += 8
        else if (isWordBoundary(target, ti)) bonus += 3

        if (lastMatchIdx === ti - 1) {
            bonus += 10 // consecutive match — strongly preferred
        } else if (lastMatchIdx >= 0) {
            // Penalize skipped characters between this match and the last.
            score -= (ti - lastMatchIdx - 1)
        }

        score += bonus
        indices.push(ti)
        lastMatchIdx = ti
        qi++
    }

    if (qi < q.length) return null

    // Tie-breaker: prefer shorter targets.
    score -= target.length * 0.01
    return { score, indices }
}
