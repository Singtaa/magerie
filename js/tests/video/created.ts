// Nodes the APP made during a take, so a shot can point at one it could not
// name in advance.
//
// The omni menu's new Image node and the Subgraph a Cmd+G collapses a
// selection into both get ids generated at runtime. `getting-started` used to
// paint its strokes on the canvas that was already on the board for exactly
// this reason - the node the clip had just made was unreachable from a Shot.
//
// Split out of the recorder so it is pinnable without a take (the recorder
// only registers under MAGERIE_RECORD): ../video-shot-created.test.tsx.

import type { NodeRef } from "./types"

interface NodeLike { id: string; type: string }

/** Every node that appeared on the board after the baseline, in the order it
 *  appeared. The recorder takes the baseline right before frame 0 and
 *  `observe`s the live graph at the top of every frame. */
export class CreatedNodes {
    private readonly seen = new Set<string>()
    private readonly order: NodeLike[] = []

    constructor(baseline: Iterable<NodeLike>) {
        for (const n of baseline) this.seen.add(n.id)
    }

    /** Record any node not seen before. Within one call, graph order decides,
     *  which is the order the app appended them - deterministic, unlike ids.
     *
     *  A node that LEAVES the board stays in the list: `nth` counts creations,
     *  so the second image the menu made is nth 1 even after the first was
     *  deleted. And an id seen once is never "created" again, which is what
     *  keeps a subgraph's interior - the SAME nodes Cmd+G moved inside - from
     *  counting as new when the board swaps to it. */
    observe(nodes: Iterable<NodeLike>): void {
        for (const n of nodes) {
            if (this.seen.has(n.id)) continue
            this.seen.add(n.id)
            this.order.push({ id: n.id, type: n.type })
        }
    }

    /** The node id a ref points at now, or null when it names a node that has
     *  not been created (yet). A plain string passes through untouched. */
    resolve(ref: NodeRef): string | null {
        if (typeof ref === "string") return ref
        const matches = this.order.filter(n => n.type === ref.created)
        return matches[ref.nth ?? 0]?.id ?? null
    }

    /** Created nodes so far, for the take line. */
    list(): readonly NodeLike[] {
        return this.order
    }
}

/** Human-readable name for a ref, for the unresolved-targets report. */
export function nodeRefName(ref: NodeRef): string {
    return typeof ref === "string" ? ref : `created:${ref.created}#${ref.nth ?? 0}`
}
