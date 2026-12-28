// Between the graph NodeGraph is handed and the one its board renders (#960).
//
// The board renders its own copy of each graph (`board`: the graph with a
// nodes array of its own). A graph whose change only its nodes' slots show
// (paramCommit.slotLocalChange) does not become a new board graph: the shell
// hands the board the SAME object, so the board's memo skips its render, and
// after the commit the board patches its per-node containers in place (the
// nodes array, nodeMap, the slot facts) and renders the changed slots alone
// (boardSlots.ts). A handler that reads the board's nodes at event time reads
// the patched array, so it never sees the old params.
//
// The board says when a patch is unsafe (`canPatch`): a local write or a
// gesture holds its graph, and only a whole new graph replaces that.

import { slotLocalChange } from "./paramCommit"
import type { Graph, GraphNode } from "./types"

export interface BoardPatchTarget {
    /** No local write and no gesture holds the board's graph. */
    canPatch(): boolean
    /** Patches the board in place and renders the slots it changed. */
    apply(changed: readonly GraphNode[]): void
}

export interface GraphArrival {
    /** What the board renders: the last board graph for a patch. */
    board: Graph
    /** The changed nodes to patch in after the commit, or null. */
    patch: readonly GraphNode[] | null
}

export interface GraphChannel {
    /** Called in the shell's render with each graph it is handed. */
    arrive(graph: Graph): GraphArrival
    /** The board registers itself on each render. */
    target: { current: BoardPatchTarget | null }
}

export function createGraphChannel(): GraphChannel {
    let source: Graph | null = null
    let board: Graph | null = null
    const target: GraphChannel["target"] = { current: null }
    return {
        target,
        arrive: graph => {
            if (board && graph === source) return { board, patch: null }
            if (board && source && target.current?.canPatch()) {
                const changed = slotLocalChange(source, graph)
                if (changed) {
                    source = graph
                    return { board, patch: changed.length ? changed : null }
                }
            }
            // The copy is the board's to patch; a graph whose nodes array is
            // the one it copies (an annotation edit) keeps it, so nothing keyed
            // on the board's nodes runs again for it.
            const nodes = board && source && graph.nodes === source.nodes ? board.nodes : graph.nodes.slice()
            source = graph
            board = { ...graph, nodes }
            return { board, patch: null }
        },
    }
}
