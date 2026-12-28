// How a node's last run went, as its slot shows it (#881). A node that fails
// keeps its last good output, so everything after it keeps showing that: the
// failing node carries the error chip in its title pill, and every node a wire
// leads to from it carries the stale dot. The slot provides this; the title
// pill and the stale dot read it, so every node kind shows both without
// threading props.

import { createContext, useContext } from "react"

export interface NodeStatus {
    /** This node's own error, as a user reads it; undefined when it ran. */
    error: string | undefined
    /** A node before this one has an error: what this shows is its last good result. */
    upstreamError: boolean
    /** A paint tool is active: the marks take no hover, so a stroke started
     *  on one reaches the board. */
    paintActive: boolean
}

export const NO_NODE_STATUS: NodeStatus = Object.freeze({ error: undefined, upstreamError: false, paintActive: false })

export const NodeStatusContext = createContext<NodeStatus>(NO_NODE_STATUS)

export function useNodeStatus(): NodeStatus {
    return useContext(NodeStatusContext)
}

/** The pipeline's message without its "executor threw:" wrapper and the
 *  error's class name, which say nothing to a user. A Subgraph's message is
 *  "<inner node label>: <inner message>" (#882), so both can follow a label. */
export function userErrorMessage(raw: string): string {
    const text = raw
        .replace(/(^|: )executor (?:threw|rejected): /, "$1")
        .replace(/(^|: )[A-Za-z]*Error: /, "$1")
        .trim()
    return text || "This node could not run"
}

/** Every node a wire leads to from the nodes in `errored`, however far. */
export function nodesAfter(errored: Iterable<string>, connections: ReadonlyArray<{ fromNodeId: string; toNodeId: string }>): Set<string> {
    const out = new Map<string, string[]>()
    for (const c of connections) {
        const list = out.get(c.fromNodeId)
        if (list) list.push(c.toNodeId)
        else out.set(c.fromNodeId, [c.toNodeId])
    }
    const reached = new Set<string>()
    const queue = [...errored]
    while (queue.length > 0) {
        for (const to of out.get(queue.pop()!) ?? []) {
            if (reached.has(to)) continue
            reached.add(to)
            queue.push(to)
        }
    }
    return reached
}
