// The scope stack's order (hotkeys review 6.1), pure so the provider's
// dispatch and its snapshot read share one rule.

import type { ScopeId } from "./types"

export interface ScopeEntry {
    id: ScopeId
    modal: boolean
    /** Push order: the newest is the highest. */
    seq: number
}

// Top first. A kind is the id up to its colon.
const RANK: Readonly<Record<string, number>> = {
    text: 0,
    overlay: 1,
    edit: 2,
    members: 3,
    node: 4,
    board: 5,
    app: 6,
}

/** The kind's rank, or undefined for an id that names no kind. */
export function scopeRank(id: string): number | undefined {
    return RANK[id.split(":")[0]]
}

/**
 * How a binding in scope `a` meets one in `b` on the same chord, for the
 * Shortcuts page. "clash": one never fires (one scope, or board and app,
 * which are always up). "over" / "under": `a` ranks above / below `b`, so
 * the upper one, pushed only at times (a node selected, a mode on), takes the
 * key while it is up and the lower one keeps it the rest of the time.
 * "apart": two of a kind (two node types), each on its own node.
 */
export function chordMeeting(a: ScopeId, b: ScopeId): "clash" | "over" | "under" | "apart" {
    if (a === b) return "clash"
    const always = (id: ScopeId) => id === "board" || id === "app"
    if (always(a) && always(b)) return "clash"
    const ra = scopeRank(a) ?? RANK.app
    const rb = scopeRank(b) ?? RANK.app
    if (ra === rb) return "apart"
    return ra < rb ? "over" : "under"
}

/** chordMeeting over two scope lists (a command over several scopes): a
 *  clash in any pair is a clash; else the first pair that meets says how. */
export function scopesMeeting(a: readonly ScopeId[], b: readonly ScopeId[]): "clash" | "over" | "under" | "apart" {
    let out: "over" | "under" | "apart" = "apart"
    for (const x of a) {
        for (const y of b) {
            const m = chordMeeting(x, y)
            if (m === "clash") return m
            if (out === "apart") out = m
        }
    }
    return out
}

/** The pushed scopes in walk order, one per id: by kind, then the newest
 *  push first. An id pushed twice sits at its newest push and is modal if
 *  either push was. */
export function walkOrder(entries: readonly ScopeEntry[]): ScopeEntry[] {
    const byId = new Map<ScopeId, ScopeEntry>()
    for (const e of entries) {
        const had = byId.get(e.id)
        byId.set(e.id, had
            ? { id: e.id, modal: had.modal || e.modal, seq: Math.max(had.seq, e.seq) }
            : e)
    }
    return [...byId.values()].sort((a, b) => scopeRank(a.id)! - scopeRank(b.id)! || b.seq - a.seq)
}

// The mounted provider's stack, for tests (keybindings/testing.ts).
let probe: (() => ScopeId[]) | null = null

/** The provider registers its snapshot read; the returned call unregisters
 *  it if it is still the one registered. */
export function setScopeProbe(read: () => ScopeId[]): () => void {
    probe = read
    return () => {
        if (probe === read) probe = null
    }
}

/** Test-only: the mounted provider's scopes in walk order, [] with none. */
export function scopesForTests(): ScopeId[] {
    return probe ? probe() : []
}

/** Each scope a key reaches, with its place in the walk: a modal scope stops
 *  the walk below it, except for app. */
export function reachableScopes(order: readonly ScopeEntry[]): Map<ScopeId, number> {
    const place = new Map<ScopeId, number>()
    let stopped = false
    order.forEach((e, i) => {
        if (!stopped || e.id === "app") place.set(e.id, i)
        if (e.modal) stopped = true
    })
    return place
}
