// What one node slot shows that NodeGraph's render does not hand it: one
// store per board, and each slot subscribes to its own node id alone, so a
// change here renders those slots and not NodeGraph.
//
//   - Hydration (#917): a large board mounts every slot as a placeholder
//     (name box) and hydrates a batch per frame, so the open's first frame
//     paints in a fraction of the time. A slot asks `hydrated(id)`.
//   - A param commit (#960): the board's graph is patched in place for a
//     commit only the node shows (paramCommit.ts decides), and the slot
//     reads its node and facts here: `node(id)`, `facts(id)`. Undefined means
//     NodeGraph's render is current, so the slot's props are.
//
// Each id has a version; `notify` bumps it. A slot reads the version through
// useSyncExternalStore, so only a bumped id re-renders.

import type { GraphNode } from "./types"
import type { SlotFacts } from "./graphNodeSlotCtx"

export interface BoardSlots {
    hydrated(id: string): boolean
    /** The ids still placeholders, in the order they will hydrate. */
    pending(): readonly string[]
    /** Starts a skeleton mount: these ids are placeholders until hydrated. */
    beginSkeleton(order: readonly string[]): void
    /** Hydrates the next `count`; returns how many are left. */
    hydrateNext(count: number): number
    hydrateAll(): void
    /** Patched since NodeGraph's last render (#960), or undefined. */
    node(id: string): GraphNode | undefined
    facts(id: string): SlotFacts | undefined
    patch(nodes: readonly GraphNode[], facts: ReadonlyMap<string, SlotFacts>): void
    /** NodeGraph rendered: its props are current again. */
    clearPatches(): void
    version(id: string): number
    subscribe(id: string, listener: () => void): () => void
}

export function createBoardSlots(): BoardSlots {
    let order: string[] = []
    let next = 0
    const placeholders = new Set<string>()
    const nodes = new Map<string, GraphNode>()
    const facts = new Map<string, SlotFacts>()
    const versions = new Map<string, number>()
    const listeners = new Map<string, Set<() => void>>()
    const notify = (ids: Iterable<string>) => {
        const fire: (() => void)[] = []
        for (const id of ids) {
            versions.set(id, (versions.get(id) ?? 0) + 1)
            const set = listeners.get(id)
            if (set) fire.push(...set)
        }
        for (const listener of fire) listener()
    }
    return {
        hydrated: id => !placeholders.has(id),
        pending: () => order.slice(next).filter(id => placeholders.has(id)),
        beginSkeleton: ids => {
            order = [...ids]
            next = 0
            placeholders.clear()
            for (const id of ids) placeholders.add(id)
        },
        hydrateNext: count => {
            const batch: string[] = []
            while (batch.length < count && next < order.length) {
                const id = order[next++]
                if (placeholders.delete(id)) batch.push(id)
            }
            notify(batch)
            return placeholders.size
        },
        hydrateAll: () => {
            const rest = [...placeholders]
            placeholders.clear()
            next = order.length
            notify(rest)
        },
        node: id => nodes.get(id),
        facts: id => facts.get(id),
        patch: (changed, changedFacts) => {
            const ids = new Set<string>()
            for (const n of changed) { nodes.set(n.id, n); ids.add(n.id) }
            for (const [id, f] of changedFacts) { facts.set(id, f); ids.add(id) }
            notify(ids)
        },
        clearPatches: () => {
            nodes.clear()
            facts.clear()
        },
        version: id => versions.get(id) ?? 0,
        subscribe: (id, listener) => {
            let set = listeners.get(id)
            if (!set) listeners.set(id, set = new Set())
            set.add(listener)
            return () => {
                set!.delete(listener)
                if (set!.size === 0) listeners.delete(id)
            }
        },
    }
}
